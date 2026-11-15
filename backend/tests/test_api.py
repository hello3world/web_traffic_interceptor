"""
Тесты API: покрытие багов и регрессий.

Баг #3: шаблоны без цели (socket=null) присутствуют в /api/messages —
         фронтенд показывает их в select «Подтянуть шаблон» для любой цели.
Баг #6: правило set_body создаётся корректно (match_key/match_value = null,
         value_type = json, new_value — валидный JSON), а внутренний API
         отдаёт его как body для соответствующих направлений.

Консолидация подмены (миграция 003): правила живут только в сценариях;
/api/rules удалён, генерация из шаблонов пишет в сценарий (базовый или
выбранный), удаление цели каскадно удаляет её сценарии.
"""

import json

import httpx
import pytest
import pytest_asyncio

from app import database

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


async def create_scenario(client, socket, name, rules, activate=False):
    """Создать сценарий с правилами; при activate — сразу активировать."""
    resp = await client.post(
        "/api/scenarios",
        json={"name": name, "socket": socket, "rules": rules},
    )
    assert resp.status_code == 200, resp.text
    scenario = resp.json()
    if activate:
        resp = await client.post(f"/api/scenarios/{scenario['id']}/activate")
        assert resp.status_code == 200, resp.text
        scenario = resp.json()
    return scenario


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
# Баг #6: корректное создание правила set_body (в сценарии)
# --------------------------------------------------------------------------
class TestSetBodyRule:
    async def test_create_set_body_rule(self, client):
        """Правило set_body: match_key/match_value null, value_type json."""
        await create_target(client, "WS1", "/ws1")
        body = {"status": "online", "items": [1, 2, 3]}
        scenario = await create_scenario(
            client,
            "WS1",
            "Body",
            [
                {
                    "rule_type": "set_body",
                    "match_key": None,
                    "match_value": None,
                    "new_value": json.dumps(body),
                    "value_type": "json",
                    "direction": "both",
                    "enabled": True,
                }
            ],
        )
        rule = scenario["rules"][0]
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
        scenario = await create_scenario(
            client,
            "WS1",
            "Body",
            [{"rule_type": "set_body", "new_value": "{invalid", "value_type": "json"}],
        )
        assert scenario["rules"][0]["new_value"] == "{invalid"

    async def test_set_body_direction_stored(self, client):
        """Направление set_body сохраняется (request/response/both)."""
        await create_target(client, "HTTP1", "/api", kind="http", method="GET")
        for direction in ("request", "response", "both"):
            scenario = await create_scenario(
                client,
                "HTTP1",
                f"Body {direction}",
                [
                    {
                        "rule_type": "set_body",
                        "new_value": '{"ok":true}',
                        "value_type": "json",
                        "direction": direction,
                    }
                ],
            )
            assert scenario["rules"][0]["direction"] == direction

    async def test_internal_rules_contains_body(self, client):
        """Внутренний API отдаёт set_body как body для обоих направлений."""
        await create_target(client, "WS1", "/ws1")
        body = {"level": 99}
        await create_scenario(
            client,
            "WS1",
            "Body",
            [
                {
                    "rule_type": "set_body",
                    "new_value": json.dumps(body),
                    "value_type": "json",
                    "direction": "both",
                }
            ],
            activate=True,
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
        await create_scenario(
            client,
            "H1",
            "Body",
            [
                {
                    "rule_type": "set_body",
                    "new_value": json.dumps(body),
                    "value_type": "json",
                    "direction": "response",
                }
            ],
            activate=True,
        )
        grouped = (await client.get("/api/internal/rules")).json()
        assert grouped["H1"]["response"]["body"] == body
        assert grouped["H1"]["request"]["body"] is None

    async def test_disabled_set_body_not_in_internal(self, client):
        """Отключённое set_body-правило не попадает во внутренний API."""
        await create_target(client, "WS1", "/ws1")
        await create_scenario(
            client,
            "WS1",
            "Body",
            [
                {
                    "rule_type": "set_body",
                    "new_value": '{"x":1}',
                    "value_type": "json",
                    "enabled": False,
                }
            ],
            activate=True,
        )
        grouped = (await client.get("/api/internal/rules")).json()
        assert grouped["WS1"]["response"]["body"] is None


# --------------------------------------------------------------------------
# Консолидация: standalone /api/rules удалён (R-Q7)
# --------------------------------------------------------------------------
class TestRulesApiRemoved:
    async def test_get_rules_404(self, client):
        assert (await client.get("/api/rules")).status_code == 404

    async def test_post_rules_404(self, client):
        resp = await client.post(
            "/api/rules",
            json={"socket": "WS1", "rule_type": "set_key", "new_value": "x"},
        )
        assert resp.status_code == 404

    async def test_put_rules_404(self, client):
        assert (await client.put("/api/rules/1", json={"enabled": False})).status_code == 404

    async def test_delete_rules_404(self, client):
        assert (await client.delete("/api/rules/1")).status_code == 404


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

    async def test_delete_cascades_scenarios(self, client):
        """Удаление цели каскадно удаляет её сценарии и правила (миграция 003)."""
        await create_target(client, "WS1", "/ws1")
        await create_scenario(
            client,
            "WS1",
            "S1",
            [{"rule_type": "set_key", "match_key": "a", "new_value": "b"}],
        )
        resp = await client.delete("/api/settings/WS1")
        assert resp.status_code == 200
        assert (await client.get("/api/scenarios")).json() == []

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
# Переименование целей (миграция 004): POST /api/settings/{socket:path}/rename
# --------------------------------------------------------------------------
class TestSettingsRename:
    async def test_rename_success_and_cascade(self, client):
        """Успех: PK переименован, каскад в scenarios/messages/logs одной
        транзакцией; url_match/kind/method/enabled не меняются (перехват
        матчит по url_match, а не по socket)."""
        await create_target(client, "Old", "/ws/old", kind="http", method="POST")
        scenario = await create_scenario(
            client,
            "Old",
            "S1",
            [{"rule_type": "set_key", "match_key": "a", "new_value": "b"}],
        )
        await create_template(client, "T1", "Old", {"x": 1})
        db = await database.get_db()
        await db.execute("INSERT INTO logs (socket) VALUES ('Old'), ('Old')")

        resp = await client.post("/api/settings/Old/rename", json={"new_socket": "New"})
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["socket"] == "New"
        assert data["url_match"] == "/ws/old"
        assert data["kind"] == "http"
        assert data["method"] == "POST"
        assert data["enabled"] is True

        settings = (await client.get("/api/settings")).json()
        assert [s["socket"] for s in settings] == ["New"]
        scenarios = (await client.get("/api/scenarios")).json()
        assert len(scenarios) == 1
        assert scenarios[0]["socket"] == "New"
        assert scenarios[0]["rules_count"] == 1
        detail = (await client.get(f"/api/scenarios/{scenario['id']}")).json()
        assert detail["rules"][0]["match_key"] == "a"
        messages = (await client.get("/api/messages")).json()
        assert [m["socket"] for m in messages] == ["New"]
        logs = (await client.get("/api/logs")).json()
        assert len(logs) == 2
        assert all(log["socket"] == "New" for log in logs)
        # Старое имя больше не существует.
        assert (await client.put("/api/settings/Old", json={"enabled": False})).status_code == 404

    async def test_rename_duplicate_409(self, client):
        await create_target(client, "A", "/a")
        await create_target(client, "B", "/b")
        resp = await client.post("/api/settings/A/rename", json={"new_socket": "B"})
        assert resp.status_code == 409
        # Исходная цель не пострадала.
        sockets = {s["socket"] for s in (await client.get("/api/settings")).json()}
        assert sockets == {"A", "B"}

    async def test_rename_missing_404(self, client):
        resp = await client.post("/api/settings/Nope/rename", json={"new_socket": "X"})
        assert resp.status_code == 404

    async def test_rename_empty_422(self, client):
        """Пустое имя и имя из одних пробелов (trim) → 422."""
        await create_target(client, "A", "/a")
        for bad in ("", "   "):
            resp = await client.post("/api/settings/A/rename", json={"new_socket": bad})
            assert resp.status_code == 422, bad
        assert (await client.get("/api/settings")).json()[0]["socket"] == "A"

    async def test_rename_same_name_noop(self, client):
        """Переименование в то же имя — идемпотентный no-op: 200, без изменений.

        Каскад не выполняется (crud.rename_setting пропускает UPDATE), данные
        scenarios/messages/logs остаются на месте.
        """
        await create_target(client, "Same", "/same")
        await create_scenario(client, "Same", "S", [])
        db = await database.get_db()
        await db.execute("INSERT INTO logs (socket) VALUES ('Same')")
        for name in ("Same", "  Same  "):
            resp = await client.post("/api/settings/Same/rename", json={"new_socket": name})
            assert resp.status_code == 200, resp.text
            assert resp.json()["socket"] == "Same"
        assert len((await client.get("/api/scenarios")).json()) == 1
        assert len((await client.get("/api/logs")).json()) == 1

    async def test_rename_trims_new_name(self, client):
        await create_target(client, "A", "/a")
        resp = await client.post("/api/settings/A/rename", json={"new_socket": "  B  "})
        assert resp.status_code == 200
        assert resp.json()["socket"] == "B"

    async def test_rename_slashes_both_directions(self, client):
        """Регрессия :path-конвертера: имена со слэшами в обе стороны.

        Путь закодирован ровно так, как это делает фронтенд через
        encodeURIComponent (uvicorn декодирует %2F до роутинга).
        """
        await create_target(client, "plain", "/ws")
        resp = await client.post(
            "/api/settings/plain/rename",
            json={"new_socket": "/api/v1/miners/dashboard_ws"},
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["socket"] == "/api/v1/miners/dashboard_ws"
        resp = await client.post(
            "/api/settings/%2Fapi%2Fv1%2Fminers%2Fdashboard_ws/rename",
            json={"new_socket": "plain-again"},
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["socket"] == "plain-again"

    async def test_rename_missing_target_empty_name_404(self, client):
        """Приоритет проверок: 404 (нет цели) раньше 422 (пустое имя) —
        тот же порядок, что в секциях."""
        resp = await client.post("/api/settings/Nope/rename", json={"new_socket": "  "})
        assert resp.status_code == 404

    async def test_rename_preserves_section(self, client):
        """Привязка к секции (settings.section_id) переживает переименование."""
        section = (await client.post("/api/sections", json={"name": "Sec"})).json()
        await create_target(client, "A", "/a")
        await client.put("/api/settings/A", json={"section_id": section["id"]})
        resp = await client.post("/api/settings/A/rename", json={"new_socket": "B"})
        assert resp.status_code == 200
        assert resp.json()["section_id"] == section["id"]


class TestSettingsRenameAuth:
    """Переименование защищено общим middleware /api (в exempt-список НЕ входит).

    Паттерн monkeypatch из test_scenarios.py (TestScenarioAuth).
    """

    @pytest_asyncio.fixture
    async def auth_client(self):
        import app.main as main_mod

        original_api_token = main_mod.API_TOKEN
        main_mod.API_TOKEN = "test-secret-token"
        try:
            transport = httpx.ASGITransport(app=main_mod.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
                yield c
        finally:
            main_mod.API_TOKEN = original_api_token

    async def test_rename_no_token_401(self, auth_client):
        resp = await auth_client.post("/api/settings/A/rename", json={"new_socket": "B"})
        assert resp.status_code == 401
        assert resp.json() == {"detail": "unauthorized"}

    async def test_rename_correct_token_200(self, auth_client):
        db = await database.get_db()
        await db.execute("INSERT INTO settings (socket, url_match) VALUES ('A', '/a')")
        resp = await auth_client.post(
            "/api/settings/A/rename",
            json={"new_socket": "B"},
            headers={"Authorization": "Bearer test-secret-token"},
        )
        assert resp.status_code == 200
        assert resp.json()["socket"] == "B"


# --------------------------------------------------------------------------
# Регрессии: генерация правил из шаблона
# --------------------------------------------------------------------------
class TestGenerateRules:
    async def test_generate_only_changed(self, client):
        """По умолчанию — правила только для изменённых полей (в базовый сценарий)."""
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
        # Правила создаются в базовом сценарии цели (is_base, active).
        scenarios = (await client.get("/api/scenarios")).json()
        assert len(scenarios) == 1
        assert scenarios[0]["is_base"] is True
        assert scenarios[0]["status"] == "active"
        assert scenarios[0]["name"] == "Базовые правила · WS1"
        assert scenarios[0]["rules_count"] == 1

    async def test_generate_all_fields(self, client):
        """all=true — правила для всех листьев шаблона."""
        await create_target(client, "WS1", "/ws1")
        msg = await create_template(client, "T", "WS1", raw={"a": 1, "b": 2})
        resp = await client.post(f"/api/messages/{msg['id']}/generate-rules?all=true")
        assert resp.json()["created"] == 2

    async def test_generate_upsert_no_duplicates(self, client):
        """Повторная генерация не дублирует правила (upsert по пути в сценарии)."""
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
        scenarios = (await client.get("/api/scenarios")).json()
        assert len(scenarios) == 1
        assert scenarios[0]["rules_count"] == 1

    async def test_generate_no_socket_400(self, client):
        """Шаблон без цели и без сценария — генерация невозможна."""
        msg = await create_template(client, "T", None, {"a": 1}, {"a": 2})
        resp = await client.post(f"/api/messages/{msg['id']}/generate-rules")
        assert resp.status_code == 400

    async def test_generate_into_selected_scenario(self, client):
        """scenario_id — генерация в выбранный сценарий, не в базовый."""
        await create_target(client, "WS1", "/ws1")
        scenario = await create_scenario(client, "WS1", "Selected", [])
        msg = await create_template(client, "T", "WS1", raw={"a": 1}, edited={"a": 5})
        resp = await client.post(
            f"/api/messages/{msg['id']}/generate-rules?scenario_id={scenario['id']}"
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["created"] == 1
        detail = (await client.get(f"/api/scenarios/{scenario['id']}")).json()
        assert len(detail["rules"]) == 1
        assert detail["rules"][0]["match_key"] == "a"
        # Базовый сценарий не создаётся, когда задан явный приёмник.
        scenarios = (await client.get("/api/scenarios")).json()
        assert all(not s["is_base"] for s in scenarios)

    async def test_generate_unassigned_message_into_scenario(self, client):
        """Шаблон без цели + выбранный сценарий — генерация работает."""
        await create_target(client, "WS1", "/ws1")
        scenario = await create_scenario(client, "WS1", "Selected", [])
        msg = await create_template(client, "T", None, raw={"a": 1}, edited={"a": 5})
        resp = await client.post(
            f"/api/messages/{msg['id']}/generate-rules?scenario_id={scenario['id']}"
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["created"] == 1

    async def test_generate_scenario_not_found_404(self, client):
        await create_target(client, "WS1", "/ws1")
        msg = await create_template(client, "T", "WS1", raw={"a": 1}, edited={"a": 5})
        resp = await client.post(f"/api/messages/{msg['id']}/generate-rules?scenario_id=99999")
        assert resp.status_code == 404

    async def test_generate_scenario_socket_mismatch_400(self, client):
        await create_target(client, "WS1", "/ws1")
        await create_target(client, "WS2", "/ws2")
        scenario = await create_scenario(client, "WS2", "Other", [])
        msg = await create_template(client, "T", "WS1", raw={"a": 1}, edited={"a": 5})
        resp = await client.post(
            f"/api/messages/{msg['id']}/generate-rules?scenario_id={scenario['id']}"
        )
        assert resp.status_code == 400

    async def test_generate_mode_body(self, client):
        """mode=body — одно правило set_body с полным edited_json."""
        await create_target(client, "WS1", "/ws1")
        body = {"a": 5, "nested": {"x": True}}
        msg = await create_template(
            client, "T", "WS1", raw={"a": 1}, edited=body, direction="response"
        )
        resp = await client.post(f"/api/messages/{msg['id']}/generate-rules?mode=body")
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["created"] == 1
        rule = data["rules"][0]
        assert rule["rule_type"] == "set_body"
        assert rule["value_type"] == "json"
        assert rule["direction"] == "response"
        assert json.loads(rule["new_value"]) == body
        # Повторная генерация body заменяет прежнее правило того же направления.
        await client.post(f"/api/messages/{msg['id']}/generate-rules?mode=body")
        scenarios = (await client.get("/api/scenarios")).json()
        assert scenarios[0]["rules_count"] == 1

    async def test_generate_invalid_mode_400(self, client):
        await create_target(client, "WS1", "/ws1")
        msg = await create_template(client, "T", "WS1", raw={"a": 1}, edited={"a": 5})
        resp = await client.post(f"/api/messages/{msg['id']}/generate-rules?mode=bogus")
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
        """Диагностика: match_count растёт при changed_paths (правило сценария)."""
        await create_target(client, "WS1", "/ws1")
        scenario = await create_scenario(
            client,
            "WS1",
            "Diag",
            [{"rule_type": "set_path", "match_key": "status", "new_value": "on"}],
            activate=True,
        )
        await client.post(
            "/api/internal/logs",
            json={
                "socket": "WS1",
                "changed": True,
                "changed_paths": ["status"],
            },
        )
        detail = (await client.get(f"/api/scenarios/{scenario['id']}")).json()
        target = detail["rules"][0]
        assert target["match_count"] == 1
        assert target["last_match_at"] is not None

    async def test_clear_logs(self, client):
        await client.post("/api/internal/logs", json={"socket": "S", "changed": False})
        resp = await client.delete("/api/logs")
        assert resp.json()["removed"] == 1
