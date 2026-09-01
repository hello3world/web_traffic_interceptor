"""Регрессионные тесты: нераспознанный HTTP-трафик должен логироваться.

Баг: в хуках ``request()``/``response()`` при ``socket is None`` аддон делал
``return`` — HTTP-трафик, не совпавший ни с одной целью, молча выбрасывался,
поэтому в веб-интерфейсе пользователь видел только события WebSocket
(нераспознанные WS-соединения логируются как 🔌 «не распознан»).

Фикс: несовпавшие с целями запросы/ответы с телом, парсящимся как JSON,
логируются с ``socket=UNKNOWN_SOCKET`` («не распознан»), ``changed=False``,
без применения правил. Гейты сохранены: только текстовые тела, парсящиеся
как JSON; пустые тела и WS-рукопожатия пропускаются. Распознанные цели
ведут себя как раньше.
"""

import pathlib
import sys
from unittest.mock import patch

import pytest

# Добавляем mitmproxy/ в sys.path для импорта аддона (приём из test_addon.py).
_mitm_dir = str(pathlib.Path(
    __file__).resolve().parent.parent.parent / "mitmproxy")
if _mitm_dir not in sys.path:
    sys.path.insert(0, _mitm_dir)

import addon  # noqa: E402


# ---------------------------------------------------------------------------
# Имитация объектов mitmproxy: хуки аддона используют только
# flow.request.pretty_url / .method / .headers / .text и flow.response.text
# ---------------------------------------------------------------------------
class _FakeMessage:
    """Тело HTTP-сообщения (запрос или ответ)."""

    def __init__(self, text=None, headers=None):
        self.text = text
        self.headers = headers or {}


class _FakeRequest(_FakeMessage):
    def __init__(self, url, method="POST", text=None, headers=None):
        super().__init__(text=text, headers=headers)
        self.pretty_url = url
        self.method = method


class _FakeFlow:
    def __init__(self, request, response=None):
        self.request = request
        self.response = response


class _BinaryRequest:
    """Бинарное тело: обращение к .text кидает ValueError, как в mitmproxy."""

    def __init__(self, url, method="GET"):
        self.pretty_url = url
        self.method = method
        self.headers = {}

    @property
    def text(self):
        raise ValueError("content is not decodable as text")


# ---------------------------------------------------------------------------
# Фикстуры
# ---------------------------------------------------------------------------
def _http_bucket(url_match="example.com/known", method=None):
    """Букет цели формата /api/internal/rules (см. app.services.build_internal_rules)."""
    return {
        "url_match": url_match,
        "enabled": True,
        "kind": "http",
        "method": method,
        "request": {"set_keys": {}, "replace_values": {}, "set_paths": {}, "body": None},
        "response": {"set_keys": {}, "replace_values": {}, "set_paths": {}, "body": None},
    }


@pytest.fixture
def interceptor():
    """Interceptor с предзаполненным кэшем правил (обращения к backend нет)."""
    ic = addon.Interceptor()
    ic._rules_cache = {}
    return ic


@pytest.fixture
def posts():
    """Перехват _http_post_json: логи, отправленные аддоном в backend."""
    sent = []

    def fake_post(url, payload, timeout=addon.HTTP_TIMEOUT):
        sent.append(payload)

    with patch.object(addon, "_http_post_json", side_effect=fake_post):
        yield sent


def _prime_rules(ic, rules):
    """Положить правила в TTL-кэш, чтобы хуки не ходили в backend."""
    ic._rules_cache = rules
    import time

    ic._rules_ts = time.monotonic()


# ---------------------------------------------------------------------------
# (а) Нераспознанный трафик с JSON-телом логируется как «не распознан»
# ---------------------------------------------------------------------------
class TestUnmatchedHttpLogged:
    @pytest.mark.asyncio
    async def test_unknown_request_logged(self, interceptor, posts):
        _prime_rules(interceptor, {})
        flow = _FakeFlow(_FakeRequest(
            "http://site.test/api/health", "POST", text='{"qa":"probe"}'))
        await interceptor.request(flow)

        assert len(posts) == 1
        p = posts[0]
        assert p["socket"] == addon.UNKNOWN_SOCKET
        assert p["kind"] == "http"
        assert p["event"] == "request"
        assert p["changed"] is False
        assert p["before_json"] == '{"qa":"probe"}'
        assert p["after_json"] is None
        assert p["changed_paths"] is None
        assert p["url"] == "http://site.test/api/health"

    @pytest.mark.asyncio
    async def test_unknown_response_logged(self, interceptor, posts):
        _prime_rules(interceptor, {})
        flow = _FakeFlow(
            _FakeRequest("http://site.test/api/health", "GET"),
            response=_FakeMessage(text='{"status":"ok"}'),
        )
        await interceptor.response(flow)

        assert len(posts) == 1
        p = posts[0]
        assert p["socket"] == addon.UNKNOWN_SOCKET
        assert p["kind"] == "http"
        assert p["event"] == "response"
        assert p["changed"] is False
        assert p["before_json"] == '{"status":"ok"}'
        assert p["after_json"] is None

    @pytest.mark.asyncio
    async def test_unknown_logged_when_only_ws_targets_exist(self, interceptor, posts):
        """Есть только WS-цели — чужой HTTP-трафик всё равно виден в логах."""
        _prime_rules(
            interceptor,
            {"ws1": {"url_match": "site.test", "enabled": True,
                     "kind": "ws", "response": {}}},
        )
        flow = _FakeFlow(_FakeRequest(
            "http://site.test/api/data", "POST", text='{"a":1}'))
        await interceptor.request(flow)

        assert len(posts) == 1
        assert posts[0]["socket"] == addon.UNKNOWN_SOCKET
        assert posts[0]["kind"] == "http"


# ---------------------------------------------------------------------------
# (б) Гейты сохранены: не-JSON, пустые тела, бинарные тела, WS-рукопожатие
# ---------------------------------------------------------------------------
class TestUnmatchedHttpGates:
    @pytest.mark.asyncio
    async def test_non_json_request_not_logged(self, interceptor, posts):
        _prime_rules(interceptor, {})
        flow = _FakeFlow(_FakeRequest(
            "http://site.test/page", "GET", text="<html></html>"))
        await interceptor.request(flow)
        assert posts == []

    @pytest.mark.asyncio
    async def test_non_json_response_not_logged(self, interceptor, posts):
        _prime_rules(interceptor, {})
        flow = _FakeFlow(
            _FakeRequest("http://site.test/page", "GET"),
            response=_FakeMessage(text="plain text, not json"),
        )
        await interceptor.response(flow)
        assert posts == []

    @pytest.mark.asyncio
    async def test_empty_body_not_logged(self, interceptor, posts):
        _prime_rules(interceptor, {})
        await interceptor.request(_FakeFlow(_FakeRequest("http://site.test/", "GET", text="")))
        await interceptor.request(_FakeFlow(_FakeRequest("http://site.test/", "GET", text=None)))
        await interceptor.response(
            _FakeFlow(_FakeRequest("http://site.test/", "GET"),
                      response=_FakeMessage(text=""))
        )
        assert posts == []

    @pytest.mark.asyncio
    async def test_binary_body_not_logged_and_no_crash(self, interceptor, posts):
        """Бинарное тело (.text кидает ValueError) — пропускаем молча."""
        _prime_rules(interceptor, {})
        await interceptor.request(_FakeFlow(_BinaryRequest("http://site.test/img.png")))
        assert posts == []

    @pytest.mark.asyncio
    async def test_ws_handshake_skipped(self, interceptor, posts):
        _prime_rules(interceptor, {})
        flow = _FakeFlow(
            _FakeRequest(
                "ws://site.test/ws", "GET", text='{"a":1}', headers={"Upgrade": "websocket"}
            )
        )
        await interceptor.request(flow)
        assert posts == []


# ---------------------------------------------------------------------------
# (в) Распознанная цель ведёт себя как раньше: правила применяются и логируются
# ---------------------------------------------------------------------------
class TestMatchedHttpUnchanged:
    @pytest.mark.asyncio
    async def test_known_request_rules_applied(self, interceptor, posts):
        rules = {"known-api": _http_bucket()}
        rules["known-api"]["request"]["set_keys"] = {"a": 7}
        _prime_rules(interceptor, rules)
        req = _FakeRequest(
            "http://site.test/example.com/known/data", "POST", text='{"a":1}')
        await interceptor.request(_FakeFlow(req))

        assert len(posts) == 1
        p = posts[0]
        assert p["socket"] == "known-api"
        assert p["kind"] == "http"
        assert p["event"] == "request"
        assert p["changed"] is True
        assert p["before_json"] == '{"a":1}'
        assert p["after_json"] == '{"a":7}'
        # тело запроса перезаписано правилами
        assert req.text == '{"a":7}'

    @pytest.mark.asyncio
    async def test_known_response_without_changes(self, interceptor, posts):
        _prime_rules(interceptor, {"known-api": _http_bucket()})
        flow = _FakeFlow(
            _FakeRequest("http://site.test/example.com/known/data", "GET"),
            response=_FakeMessage(text='{"ok":true}'),
        )
        await interceptor.response(flow)

        assert len(posts) == 1
        p = posts[0]
        assert p["socket"] == "known-api"
        assert p["event"] == "response"
        assert p["changed"] is False
        assert p["before_json"] == '{"ok":true}'
        assert p["after_json"] is None
        # тело ответа не тронуто
        assert flow.response.text == '{"ok":true}'
