"""
Тесты API: покрытие багов и регрессий.

Баг #3: шаблоны без цели (socket=null) присутствуют в /api/messages —
         фронтенд показывает их в select «Подтянуть шаблон» для любой цели.
Баг #6: правило set_body создаётся корректно (match_key/match_value = null,
         value_type = json, new_value — валидный JSON), а внутренний API
         отдаёт его как body для соответствующих направлений.
"""

import json

import pytest

pytestmark = pytest.mark.asyncio


# --------------------------------------------------------------------------
# Вспомогательные
# --------------------------------------------------------------------------
async def create_target(client, socket="Test WS", url="/ws/test", kind="ws", method=None):
    resp = await client.post(
        "/api/settings",
        json={
            "socket": socket,
            "url_match": url,
            "enabled": True,
            "kind": kind,
            "method": method,
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def create_template(
    client, name, socket, raw, edited=None, direction="both", kind="websocket"
):
    resp = await client.post(
        "/api/messages",
        json={
            "name": name,
            "socket": socket,
            "raw_json": json.dumps(raw),
            "edited_json": json.dumps(edited or raw),
            "kind": kind,
            "direction": direction,
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


# --------------------------------------------------------------------------
# Баг #3: шаблоны без цели видны в списке сообщений
# --------------------------------------------------------------------------
class TestTemplatesWithoutTarget:
    async def test_message_with_null_socket_listed(self, client):
        """Шаблон без цели (socket=null) возвращается в /api/messages."""
        await create_template(client, "Без цели", None, {"status": "offline"})
        resp = await client.get("/api/messages")
        msgs = resp.json()
        assert len(msgs) == 1
        assert msgs[0]["name"] == "Без цели"
        assert msgs[0]["socket"] is None

    async def test_messages_for_socket_and_unassigned_both_listed(self, client):
        """И целевые, и бесцелевые шаблоны доступны одновременно."""
        await create_target(client, "API", "/api")
        await create_template(client, "Целевой", "API", {"a": 1})
        await create_template(client, "Общий", None, {"b": 2})
        resp = await client.get("/api/messages")
        msgs = resp.json()
        names = {m["name"] for m in msgs}
        assert names == {"Целевой", "Общий"}

    async def test_message_socket_update(self, client):
        """Шаблону можно назначить цель позже (PUT socket)."""
        msg = await create_template(client, "Без цели", None, {"x": 1})
        await create_target(client, "WS1", "/ws1")
        resp = await client.put(f"/api/messages/{msg['id']}", json={"socket": "WS1"})
        assert resp.status_code == 200
        assert resp.json()["socket"] == "WS1"


# --------------------------------------------------------------------------
# Баг #6: корректное создание правила set_body
# --------------------------------------------------------------------------
class TestSetBodyRule:
    async def test_create_set_body_rule(self, client):
        """Правило set_body: match_key/match_value null, value_type json."""
        await create_target(client, "WS1", "/ws1")
        body = {"status": "online", "items": [1, 2, 3]}
        resp = await client.post(
            "/api/rules",
            json={
                "socket": "WS1",
                "rule_type": "set_body",
                "match_key": None,
                "match_value": None,
                "new_value": json.dumps(body),
                "value_type": "json",
                "direction": "both",
                "enabled": True,
            },
        )
        assert resp.status_code == 200, resp.text
        rule = resp.json()
        assert rule["rule_type"] == "set_body"
        assert rule["match_key"] is None
        assert rule["match_value"] is None
        assert rule["value_type"] == "json"
        assert json.loads(rule["new_value"]) == body

    async def test_set_body_invalid_json_rejected_by_frontend_contract(self, client):
        """new_value для set_body должен быть строкой (фронт валидирует JSON)."""
        await create_target(client, "WS1", "/ws1")
        # Некорректный JSON в new_value — бэкенд принимает как строку,
        # но _cast_value вернёт сырую строку (не сломает аддон).
        resp = await client.post(
            "/api/rules",
            json={
                "socket": "WS1",
                "rule_type": "set_body",
                "new_value": "{invalid",
                "value_type": "json",
            },
        )
        assert resp.status_code == 200
        rule = resp.json()
        assert rule["new_value"] == "{invalid"

    async def test_set_body_direction_stored(self, client):
        """Направление set_body сохраняется (request/response/both)."""
        await create_target(client, "HTTP1", "/api", kind="http", method="GET")
        for direction in ("request", "response", "both"):
            resp = await client.post(
                "/api/rules",
                json={
                    "socket": "HTTP1",
                    "rule_type": "set_body",
                    "new_value": '{"ok":true}',
                    "value_type": "json",
                    "direction": direction,
                },
            )
            assert resp.status_code == 200
            assert resp.json()["direction"] == direction

    async def test_internal_rules_contains_body(self, client):
        """Внутренний API отдаёт set_body как body для обоих направлений."""
        await create_target(client, "WS1", "/ws1")
        body = {"level": 99}
        await client.post(
            "/api/rules",
            json={
                "socket": "WS1",
                "rule_type": "set_body",
                "new_value": json.dumps(body),
                "value_type": "json",
                "direction": "both",
            },
        )
        resp = await client.get("/api/internal/rules")
        grouped = resp.json()
        assert "WS1" in grouped
        assert grouped["WS1"]["response"]["body"] == body
        assert grouped["WS1"]["request"]["body"] == body

    async def test_internal_rules_body_response_only(self, client):
        """set_body с direction=response попадает только в response."""
        await create_target(client, "H1", "/api", kind="http")
        body = {"patched": True}
        await client.post(
            "/api/rules",
            json={
                "socket": "H1",
                "rule_type": "set_body",
                "new_value": json.dumps(body),
                "value_type": "json",
                "direction": "response",
            },
        )
        grouped = (await client.get("/api/internal/rules")).json()
        assert grouped["H1"]["response"]["body"] == body
        assert grouped["H1"]["request"]["body"] is None

    async def test_disabled_set_body_not_in_internal(self, client):
        """Отключённое set_body-правило не попадает во внутренний API."""
        await create_target(client, "WS1", "/ws1")
        await client.post(
            "/api/rules",
            json={
                "socket": "WS1",
                "rule_type": "set_body",
                "new_value": '{"x":1}',
                "value_type": "json",
                "enabled": False,
            },
        )
        grouped = (await client.get("/api/internal/rules")).json()
        assert grouped["WS1"]["response"]["body"] is None


# --------------------------------------------------------------------------
# Регрессии: CRUD правил
# --------------------------------------------------------------------------
class TestRulesCRUD:
    async def test_create_and_list(self, client):
        await create_target(client, "WS1", "/ws1")
        await client.post(
            "/api/rules",
            json={
                "socket": "WS1",
                "rule_type": "set_path",
                "match_key": "device.status",
                "new_value": "online",
                "value_type": "string",
            },
        )
        rules = (await client.get("/api/rules")).json()
        assert len(rules) == 1
        assert rules[0]["match_key"] == "device.status"

    async def test_update_toggle(self, client):
        await create_target(client, "WS1", "/ws1")
        r = (
            await client.post(
                "/api/rules",
                json={
                    "socket": "WS1",
                    "rule_type": "set_key",
                    "match_key": "status",
                    "new_value": "vip",
                },
            )
        ).json()
        upd = (await client.put(f"/api/rules/{r['id']}", json={"enabled": False})).json()
        assert not upd["enabled"]  # SQLite хранит как 0/1

    async def test_delete(self, client):
        await create_target(client, "WS1", "/ws1")
        r = (
            await client.post(
                "/api/rules",
                json={
                    "socket": "WS1",
                    "rule_type": "replace_value",
                    "match_value": "offline",
                    "new_value": "online",
                },
            )
        ).json()
        resp = await client.delete(f"/api/rules/{r['id']}")
        assert resp.status_code == 200
        assert (await client.get("/api/rules")).json() == []

    async def test_delete_nonexistent_404(self, client):
        resp = await client.delete("/api/rules/99999")
        assert resp.status_code == 404


# --------------------------------------------------------------------------
# Регрессии: цели (settings)
# --------------------------------------------------------------------------
class TestSettingsCRUD:
    async def test_create_duplicate_409(self, client):
        await create_target(client, "Dup", "/dup")
        resp = await client.post(
            "/api/settings",
            json={
                "socket": "Dup",
                "url_match": "/dup2",
            },
        )
        assert resp.status_code == 409

    async def test_update_url_and_method(self, client):
        await create_target(client, "H1", "/old", kind="http", method="GET")
        resp = await client.put(
            "/api/settings/H1",
            json={
                "url_match": "/new",
                "method": "POST",
            },
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["url_match"] == "/new"
        assert data["method"] == "POST"

    async def test_delete_cascades_rules(self, client):
        await create_target(client, "WS1", "/ws1")
        await client.post(
            "/api/rules",
            json={
                "socket": "WS1",
                "rule_type": "set_key",
                "match_key": "a",
                "new_value": "b",
            },
        )
        await client.delete("/api/settings/WS1")
        assert (await client.get("/api/rules")).json() == []

    async def test_update_socket_with_slashes(self, client):
        """Регрессия: toggle цели со слэшами в имени (/api/v1/miners/dashboard_ws).

        Uvicorn декодирует %2F в «/» ДО роутинга, поэтому односегментный роут
        /api/settings/{socket} такие имена не матчил → 404 ещё до хендлера.
        Фикс: конвертер {socket:path}. Путь закодирован ровно так, как это
        делает фронтенд через encodeURIComponent.
        """
        await create_target(
            client,
            "/api/v1/miners/dashboard_ws",
            "/api/v1/miners/dashboard_ws",
        )
        resp = await client.put(
            "/api/settings/%2Fapi%2Fv1%2Fminers%2Fdashboard_ws",
            json={"enabled": False},
        )
        assert resp.status_code == 200
        assert resp.json()["enabled"] is False

    async def test_delete_socket_with_slashes(self, client):
        """Регрессия: удаление цели со слэшами в имени (та же причина 404)."""
        await create_target(
            client,
            "/api/v1/miners/dashboard_ws",
            "/api/v1/miners/dashboard_ws",
        )
        resp = await client.delete("/api/settings/%2Fapi%2Fv1%2Fminers%2Fdashboard_ws")
        assert resp.status_code == 200
        assert (await client.get("/api/settings")).json() == []


# --------------------------------------------------------------------------
# Регрессии: генерация правил из шаблона
# --------------------------------------------------------------------------
class TestGenerateRules:
    async def test_generate_only_changed(self, client):
        """По умолчанию — правила только для изменённых полей."""
        await create_target(client, "WS1", "/ws1")
        msg = await create_template(
            client,
            "T",
            "WS1",
            raw={"a": 1, "b": 2},
            edited={"a": 1, "b": 99},
        )
        resp = await client.post(f"/api/messages/{msg['id']}/generate-rules")
        data = resp.json()
        assert data["created"] == 1
        assert data["rules"][0]["match_key"] == "b"
        assert data["rules"][0]["new_value"] == "99"

    async def test_generate_all_fields(self, client):
        """all=true — правила для всех листьев шаблона."""
        await create_target(client, "WS1", "/ws1")
        msg = await create_template(client, "T", "WS1", raw={"a": 1, "b": 2})
        resp = await client.post(f"/api/messages/{msg['id']}/generate-rules?all=true")
        assert resp.json()["created"] == 2

    async def test_generate_upsert_no_duplicates(self, client):
        """Повторная генерация не дублирует правила (upsert по пути)."""
        await create_target(client, "WS1", "/ws1")
        msg = await create_template(
            client,
            "T",
            "WS1",
            raw={"a": 1},
            edited={"a": 5},
        )
        await client.post(f"/api/messages/{msg['id']}/generate-rules")
        await client.post(f"/api/messages/{msg['id']}/generate-rules")
        rules = (await client.get("/api/rules")).json()
        assert len(rules) == 1

    async def test_generate_no_socket_400(self, client):
        """Шаблон без цели — генерация правил невозможна."""
        msg = await create_template(client, "T", None, {"a": 1}, {"a": 2})
        resp = await client.post(f"/api/messages/{msg['id']}/generate-rules")
        assert resp.status_code == 400


# --------------------------------------------------------------------------
# Регрессии: логи
# --------------------------------------------------------------------------
class TestLogs:
    async def test_insert_and_filter(self, client):
        await client.post(
            "/api/internal/logs",
            json={
                "socket": "WS1",
                "event": "message",
                "kind": "ws",
                "before_json": '{"a":1}',
                "changed": False,
            },
        )
        await client.post(
            "/api/internal/logs",
            json={
                "socket": "WS1",
                "event": "response",
                "kind": "http",
                "before_json": '{"b":2}',
                "changed": True,
                "after_json": '{"b":3}',
            },
        )
        all_logs = (await client.get("/api/logs")).json()
        assert len(all_logs) == 2
        http_logs = (await client.get("/api/logs?kind=http")).json()
        assert len(http_logs) == 1
        changed = (await client.get("/api/logs?changed_only=true")).json()
        assert len(changed) == 1

    async def test_match_count_increment(self, client):
        """Диагностика: match_count растёт при changed_paths."""
        await create_target(client, "WS1", "/ws1")
        r = (
            await client.post(
                "/api/rules",
                json={
                    "socket": "WS1",
                    "rule_type": "set_path",
                    "match_key": "status",
                    "new_value": "on",
                },
            )
        ).json()
        await client.post(
            "/api/internal/logs",
            json={
                "socket": "WS1",
                "changed": True,
                "changed_paths": ["status"],
            },
        )
        rules = (await client.get("/api/rules")).json()
        target = [x for x in rules if x["id"] == r["id"]][0]
        assert target["match_count"] == 1
        assert target["last_match_at"] is not None

    async def test_clear_logs(self, client):
        await client.post("/api/internal/logs", json={"socket": "S", "changed": False})
        resp = await client.delete("/api/logs")
        assert resp.json()["removed"] == 1
