"""
mitmproxy addon: перехват WebSocket-кадров (сервер -> клиент) и подмена JSON
по правилам, которые задаются через веб-интерфейс и хранятся в backend.

Правила:
  - не зашиты в код, а тянутся из backend (GET /api/internal/rules),
    кэшируются с коротким TTL и обновляются на лету;
  - каждый перехват отправляется в backend (POST /api/internal/logs),
    откуда попадает в live-стрим браузера.

Матчинг и применение правил вынесены в пакет engine/ (арх. §7): аддон
остаётся тонким — хуки, TTL-кэш и I/O. Определения функций применения
живут в движке; здесь сохранены реэкспорты для совместимости (арх. §7.2).

Сетевые вызовы к backend сделаны на стандартной библиотеке (urllib), чтобы
аддон работал с любой установкой mitmproxy — в том числе с бинарной сборкой,
у которой собственный Python без сторонних пакетов.

Запуск (внутри контейнера):
    mitmdump -s /app/addon.py

Конфиг через переменные окружения:
    BACKEND_URL      — базовый URL backend (по умолчанию http://backend:8000)
    RULES_TTL        — сколько секунд кэшировать правила (по умолчанию 2.0)
    INTERNAL_TOKEN   — токен для авторизации на backend (S-001)
"""

import asyncio
import json
import logging
import os
import time
import urllib.request

from mitmproxy import http

# Реэкспорты перенесённых функций движка (арх. §7.2): существующие тесты
# обращаются к addon._parse_path / addon._set_by_path / addon.apply_rules /
# addon.apply_paths. Определения живут в engine/, здесь только совместимость.
from engine.matcher import detect_socket
from engine.rules import apply_direction
from engine.transformations import apply_paths as apply_paths  # noqa: F401
from engine.transformations import apply_rules as apply_rules  # noqa: F401
from engine.transformations import parse_path as _parse_path  # noqa: F401
from engine.transformations import set_by_path as _set_by_path  # noqa: F401

logger = logging.getLogger(__name__)

BACKEND_URL = os.environ.get("BACKEND_URL", "http://backend:8000").rstrip("/")
RULES_TTL = float(os.environ.get("RULES_TTL", "2.0"))
INTERNAL_TOKEN = os.environ.get("INTERNAL_TOKEN", "").strip()
HTTP_TIMEOUT = 3.0

# Метка для соединений, чей URL не совпал ни с одним url_match из настроек.
UNKNOWN_SOCKET = "не распознан"


def _auth_headers() -> dict:
    """Вернуть заголовки авторизации, если токен задан (S-001)."""
    if INTERNAL_TOKEN:
        return {"Authorization": f"Bearer {INTERNAL_TOKEN}"}
    return {}


def _http_get_json(url: str, timeout: float = HTTP_TIMEOUT):
    headers = {"Accept": "application/json"}
    headers.update(_auth_headers())
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _http_post_json(url: str, payload: dict, timeout: float = HTTP_TIMEOUT) -> None:
    data = json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    headers.update(_auth_headers())
    req = urllib.request.Request(
        url, data=data, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        resp.read()


class Interceptor:
    def __init__(self) -> None:
        self._rules_cache: dict = {}
        self._rules_ts: float = 0.0
        self._lock = asyncio.Lock()

    async def _get_rules(self) -> dict:
        """Правила из backend с TTL-кэшем."""
        now = time.monotonic()
        if self._rules_cache and (now - self._rules_ts) < RULES_TTL:
            return self._rules_cache
        async with self._lock:
            now = time.monotonic()
            if self._rules_cache and (now - self._rules_ts) < RULES_TTL:
                return self._rules_cache
            try:
                data = await asyncio.to_thread(_http_get_json, f"{BACKEND_URL}/api/internal/rules")
                self._rules_cache = data
                self._rules_ts = time.monotonic()
            except Exception as exc:  # backend недоступен — не рушим прокси
                logger.warning(
                    "Не удалось получить правила из backend: %s", exc)
            return self._rules_cache

    def _detect_socket(self, url: str, rules: dict, kind: str = "ws", method=None):
        """Определить цель по URL среди целей заданного типа (ws/http).

        Делегирование в engine.matcher.detect_socket (арх. §7.2): сортировка
        по убыванию длины url_match, фильтр kind, метод для http.
        """
        return detect_socket(url, rules, kind=kind, method=method)

    async def _push_log(
        self, socket, url, changed, before, after, event="message", kind="ws", changed_paths=None
    ) -> None:
        try:
            await asyncio.to_thread(
                _http_post_json,
                f"{BACKEND_URL}/api/internal/logs",
                {
                    "socket": socket,
                    "url": url,
                    "changed": changed,
                    "before_json": before,
                    "after_json": after if changed else None,
                    "event": event,
                    "kind": kind,
                    "changed_paths": changed_paths,
                },
            )
        except Exception as exc:
            logger.warning("Не удалось отправить лог в backend: %s", exc)

    async def _log_connection(self, flow: http.HTTPFlow, event: str) -> None:
        """
        Залогировать факт открытия/закрытия WebSocket-соединения — включая
        нераспознанные. Так в UI видно, какие сокеты вообще проходят через прокси.
        """
        rules = await self._get_rules()
        url = flow.request.pretty_url
        socket = self._detect_socket(url, rules, kind="ws") or UNKNOWN_SOCKET
        await self._push_log(socket, url, False, None, None, event=event, kind="ws")

    async def websocket_start(self, flow: http.HTTPFlow):
        await self._log_connection(flow, "connect")

    async def websocket_end(self, flow: http.HTTPFlow):
        await self._log_connection(flow, "disconnect")

    async def websocket_message(self, flow: http.HTTPFlow):
        message = flow.websocket.messages[-1]

        # Только входящие (сервер -> клиент)
        if message.from_client:
            return
        # Только текстовые (JSON) кадры
        if not message.is_text:
            return

        rules = await self._get_rules()
        url = flow.request.pretty_url
        socket = self._detect_socket(url, rules, kind="ws")
        if socket is None:
            return

        raw = message.text
        try:
            data = json.loads(raw)
        except (json.JSONDecodeError, ValueError):
            return  # не JSON — пропускаем без изменений и без лога

        cfg = rules.get(socket, {})
        # WS: сервер→клиент — читаем букет response
        changed, data, changed_paths = apply_direction(
            data, cfg.get("response", {}))
        after_text = None
        if changed:
            after_text = json.dumps(
                data, ensure_ascii=False, separators=(",", ":"))
            message.text = after_text
            logger.info("[%s] изменено", socket)
        else:
            logger.info("[%s] без изменений", socket)

        await self._push_log(
            socket, url, changed, raw, after_text, kind="ws", changed_paths=changed_paths
        )

    # ---------------------------------------------------------------
    # HTTP-хуки: перехват тела запроса и ответа (JSON)
    # ---------------------------------------------------------------
    @staticmethod
    def _is_ws_handshake(flow: http.HTTPFlow) -> bool:
        return flow.request.headers.get("Upgrade", "").lower() == "websocket"

    async def _log_unmatched_http(
        self, message: http.Request | http.Response, url: str, event: str
    ) -> None:
        """
        Залогировать тело HTTP-запроса/ответа, не совпавшее ни с одной целью.

        Гейты те же, что и для распознанных целей: только текстовые тела,
        парсящиеся как JSON (пустые пропускаем; бинарные, где .text кидает
        ValueError, — тоже). Подмены правил не применяются: для
        нераспознанного сокета правил нет. Так нераспознанный HTTP-трафик
        становится видимым в UI — аналогично 🔌-событиям для WS-соединений.
        """
        try:
            raw = message.text
        except ValueError:
            return  # бинарное тело, не декодируемое в текст
        if not raw:
            return
        try:
            json.loads(raw)
        except (json.JSONDecodeError, ValueError):
            return  # не JSON — пропускаем без лога
        await self._push_log(UNKNOWN_SOCKET, url, False, raw, None, event=event, kind="http")

    async def request(self, flow: http.HTTPFlow):
        if self._is_ws_handshake(flow):
            return  # WebSocket-рукопожатие обрабатывается websocket_*
        rules = await self._get_rules()
        url = flow.request.pretty_url
        socket = self._detect_socket(
            url, rules, kind="http", method=flow.request.method)
        if socket is None:
            # HTTP-трафик, не совпавший с целями, не выбрасываем молча:
            # логируем его как «не распознан» (как и нераспознанные
            # WS-соединения), чтобы он был виден в UI. Правила к нему не
            # применяются — для нераспознанного сокета их нет.
            await self._log_unmatched_http(flow.request, url, event="request")
            return
        raw = flow.request.text
        if not raw:
            return
        try:
            data = json.loads(raw)
        except (json.JSONDecodeError, ValueError):
            return  # не JSON — пропускаем

        cfg = rules.get(socket, {})
        changed, data, changed_paths = apply_direction(
            data, cfg.get("request", {}))
        after_text = None
        if changed:
            after_text = json.dumps(
                data, ensure_ascii=False, separators=(",", ":"))
            flow.request.text = after_text
            logger.info("[%s] request изменён", socket)
        await self._push_log(
            socket,
            url,
            changed,
            raw,
            after_text,
            event="request",
            kind="http",
            changed_paths=changed_paths,
        )

    async def response(self, flow: http.HTTPFlow):
        if self._is_ws_handshake(flow):
            return
        if flow.response is None:
            return
        rules = await self._get_rules()
        url = flow.request.pretty_url
        socket = self._detect_socket(
            url, rules, kind="http", method=flow.request.method)
        if socket is None:
            # Нераспознанный ответ тоже виден в логах (см. request()).
            await self._log_unmatched_http(flow.response, url, event="response")
            return
        raw = flow.response.text
        if not raw:
            return
        try:
            data = json.loads(raw)
        except (json.JSONDecodeError, ValueError):
            return  # не JSON — пропускаем

        cfg = rules.get(socket, {})
        changed, data, changed_paths = apply_direction(
            data, cfg.get("response", {}))
        after_text = None
        if changed:
            after_text = json.dumps(
                data, ensure_ascii=False, separators=(",", ":"))
            flow.response.text = after_text
            logger.info("[%s] response изменён", socket)
        await self._push_log(
            socket,
            url,
            changed,
            raw,
            after_text,
            event="response",
            kind="http",
            changed_paths=changed_paths,
        )


addons = [Interceptor()]
