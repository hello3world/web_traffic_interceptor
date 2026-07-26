"""
mitmproxy addon: перехват WebSocket-кадров (сервер -> клиент) и подмена JSON
по правилам, которые задаются через веб-интерфейс и хранятся в backend.

Правила:
  - не зашиты в код, а тянутся из backend (GET /api/internal/rules),
    кэшируются с коротким TTL и обновляются на лету;
  - каждый перехват отправляется в backend (POST /api/internal/logs),
    откуда попадает в SQLite и live-стрим браузера.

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
import re
import time
import urllib.request

from mitmproxy import http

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


def apply_rules(data, set_keys: dict, replace_values: dict) -> bool:
    """
    Рекурсивно применить правила «на месте». Возвращает True, если что-то
    изменилось.
    """
    changed = False

    if isinstance(data, dict):
        for key, value in list(data.items()):
            if key in set_keys and value != set_keys[key]:
                data[key] = set_keys[key]
                changed = True
            elif not isinstance(value, (dict, list)) and value in replace_values:
                new_value = replace_values[value]
                if value != new_value:
                    data[key] = new_value
                    changed = True
            elif isinstance(value, (dict, list)):
                if apply_rules(value, set_keys, replace_values):
                    changed = True

    elif isinstance(data, list):
        for i, item in enumerate(data):
            if isinstance(item, (dict, list)):
                if apply_rules(item, set_keys, replace_values):
                    changed = True
            elif item in replace_values and item != replace_values[item]:
                data[i] = replace_values[item]
                changed = True

    return changed


_PATH_PART = re.compile(r"([^.\[\]]+)|\[(\d+)\]")


def _parse_path(path: str) -> list:
    """
    Разобрать JSON-путь в список токенов: строка для ключа, int для
    индекса. Пример: "chains[0].tempChip" -> ["chains", 0, "tempChip"].
    """
    tokens: list = []
    for m in _PATH_PART.finditer(path):
        key, idx = m.group(1), m.group(2)
        if idx is not None:
            tokens.append(int(idx))
        else:
            tokens.append(key)
    return tokens


def _set_by_path(data, tokens: list, value) -> bool:
    """Выставить значение по точному пути. Создаёт True, если изменил."""
    if not tokens:
        return False
    cur = data
    for t in tokens[:-1]:
        if isinstance(t, int):
            if isinstance(cur, list) and 0 <= t < len(cur):
                cur = cur[t]
            else:
                return False
        else:
            if isinstance(cur, dict) and t in cur:
                cur = cur[t]
            else:
                return False
    last = tokens[-1]
    if isinstance(last, int):
        if isinstance(cur, list) and 0 <= last < len(cur) and cur[last] != value:
            cur[last] = value
            return True
    else:
        if isinstance(cur, dict) and last in cur and cur[last] != value:
            cur[last] = value
            return True
    return False


def apply_paths(data, set_paths: dict):
    """Применить точечные подмены по пути. Возвращает (changed, changed_paths)."""
    changed = False
    changed_paths = []
    for path, value in set_paths.items():
        if _set_by_path(data, _parse_path(path), value):
            changed = True
            changed_paths.append(path)
    return changed, changed_paths


def apply_direction(data, dir_cfg: dict):
    """Применить все виды правил из букета направления.

    Возвращает кортеж (changed, data, changed_paths). Тело может быть заменено
    целиком (правило set_body), поэтому возвращаем актуальную ссылку на данные —
    вызывающая сторона сериализует именно её. changed_paths — список путей,
    которые были изменены (для диагностики S4-1).
    """
    if not dir_cfg:
        return False, data, []
    # Полная подмена тела имеет наивысший приоритет: указанное пользователем
    # тело становится ответом ЦЕЛИКОМ (можно добавить больше элементов
    # массива, новые поля и т.п.). Остальные правила (set_keys/
    # replace_values/set_paths) при этом НЕ применяются — иначе они затрут
    # вставленные данные (напр. вернут исходное число элементов/значений).
    body = dir_cfg.get("body")
    if body is not None:
        return (data != body), body, ["__body__"] if data != body else []
    changed = False
    changed_paths = []
    if apply_rules(data, dir_cfg.get("set_keys", {}), dir_cfg.get("replace_values", {})):
        changed = True
    # точечные подмены по пути — после рекурсивных, чтобы иметь приоритет
    paths_changed, paths = apply_paths(data, dir_cfg.get("set_paths", {}))
    if paths_changed:
        changed = True
        changed_paths.extend(paths)
    return changed, data, changed_paths


class Interceptor:
    def __init__(self) -> None:
        self._rules_cache: dict = {}
        self._rules_ts: float = 0.0
        self._lock = asyncio.Lock()

    async def _get_rules(self) -> dict:
        """Правила из backend с TTL-кэшом."""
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
        """
        Определить цель по URL среди целей заданного типа (ws/http).
        Более специфичные подстроки проверяются раньше (сортировка по
        убыванию длины). Для http учитывается метод (NULL = любой).
        """
        candidates = [
            (name, cfg.get("url_match", ""), cfg.get("method"))
            for name, cfg in rules.items()
            if cfg.get("enabled", True)
            and cfg.get("url_match")
            and (cfg.get("kind") or "ws") == kind
        ]
        candidates.sort(key=lambda x: len(x[1]), reverse=True)
        for name, match, want_method in candidates:
            if match not in url:
                continue
            if (
                kind == "http"
                and want_method
                and (method is None or method.upper() != want_method.upper())
            ):
                continue
            return name
        return None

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

    async def request(self, flow: http.HTTPFlow):
        if self._is_ws_handshake(flow):
            return  # WebSocket-рукопожатие обрабатывается websocket_*
        rules = await self._get_rules()
        url = flow.request.pretty_url
        socket = self._detect_socket(
            url, rules, kind="http", method=flow.request.method)
        if socket is None:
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
