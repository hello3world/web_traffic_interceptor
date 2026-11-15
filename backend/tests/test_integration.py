"""Интеграционные тесты: полные потоки через API.

Source: REFACTORING_ROADMAP.md — Phase 2.6 (Интеграционные тесты).

Тесты покрывают:
- Полный поток: цель → правило в активном сценарии → лог → match_count
- Rules engine с различными JSON-структурами
- Сценарии ошибок (validation, missing data, etc.)

Консолидация подмены (миграция 003): standalone /api/rules удалён,
правила живут только в сценариях; удаление цели каскадно удаляет сценарии.
"""

import json

import pytest

pytestmark = pytest.mark.asyncio


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
async def _create_target(
    client, socket="TestWS", url="/ws/test", kind="ws", method=None, enabled=True
):
    resp = await client.post(
        "/api/settings",
        json={
            "socket": socket,
            "url_match": url,
            "enabled": enabled,
            "kind": kind,
            "method": method,
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


_scenario_seq = 0


async def _create_rule(
    client,
    socket="TestWS",
    rule_type="set_key",
    match_key=None,
    match_value=None,
    new_value="x",
    value_type="string",
    direction="response",
    enabled=True,
):
    """Правило в активном сценарии (миграция 003: standalone rules удалены).

    Возвращает строку правила с добавленным ``scenario_id`` — по нему
    читается актуальное состояние через GET /api/scenarios/{id}.
    """
    global _scenario_seq
    _scenario_seq += 1
    resp = await client.post(
        "/api/scenarios",
        json={
            "name": f"Сценарий {_scenario_seq}",
            "socket": socket,
            "rules": [
                {
                    "rule_type": rule_type,
                    "match_key": match_key,
                    "match_value": match_value,
                    "new_value": new_value,
                    "value_type": value_type,
                    "direction": direction,
                    "enabled": enabled,
                }
            ],
        },
    )
    assert resp.status_code == 200, resp.text
    scenario = resp.json()
    resp = await client.post(f"/api/scenarios/{scenario['id']}/activate")
    assert resp.status_code == 200, resp.text
    rule = resp.json()["rules"][0]
    rule["scenario_id"] = scenario["id"]
    return rule


async def _get_rule(client, rule):
    """Актуальная строка правила из документа его сценария."""
    resp = await client.get(f"/api/scenarios/{rule['scenario_id']}")
    assert resp.status_code == 200, resp.text
    return next(r for r in resp.json()["rules"] if r["id"] == rule["id"])


async def _push_log(
    client,
    socket="TestWS",
    changed=False,
    before_json=None,
    after_json=None,
    event="message",
    kind="ws",
    changed_paths=None,
):
    resp = await client.post(
        "/api/internal/logs",
        json={
            "socket": socket,
            "url": "ws://test",
            "changed": changed,
            "before_json": before_json,
            "after_json": after_json,
            "event": event,
            "kind": kind,
            "changed_paths": changed_paths,
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


# ===========================================================================
# Full flow: create target → create rule → simulate log → verify match_count
# ===========================================================================
class TestFullFlow:
    """Сквозной поток: цель → правило → лог → match_count."""

    async def test_ws_set_path_flow(self, client):
        """WS: создать цель, set_path правило, лог с changed_paths → match_count=1."""
        # 1. Создать цель.
        target = await _create_target(client, "SensorWS", "wss://sensor.example.com/ws")
        assert target["socket"] == "SensorWS"

        # 2. Создать правило: chains[0].tempChip → 42.
        rule = await _create_rule(
            client,
            socket="SensorWS",
            rule_type="set_path",
            match_key="chains[0].tempChip",
            new_value="42",
            value_type="number",
            direction="response",
        )
        assert rule["match_count"] == 0

        # 3. Симулировать лог (как от аддона mitmproxy).
        before = json.dumps({"chains": [{"tempChip": 36.5}]})
        after = json.dumps({"chains": [{"tempChip": 42}]})
        log_resp = await _push_log(
            client,
            socket="SensorWS",
            changed=True,
            before_json=before,
            after_json=after,
            changed_paths=["chains[0].tempChip"],
        )
        assert log_resp["ok"] is True

        # 4. Проверить match_count.
        updated = await _get_rule(client, rule)
        assert updated["match_count"] == 1
        assert updated["last_match_at"] is not None

    async def test_http_set_key_flow(self, client):
        """HTTP: цель с методом POST, set_key правило, лог → match_count."""
        await _create_target(
            client,
            "HttpAPI",
            "/api/v1/data",
            kind="http",
            method="POST",
        )
        rule = await _create_rule(
            client,
            socket="HttpAPI",
            rule_type="set_key",
            match_key="status",
            new_value="active",
            direction="request",
        )

        # Симулировать лог HTTP-запроса.
        await _push_log(
            client,
            socket="HttpAPI",
            changed=True,
            event="request",
            kind="http",
            before_json='{"status":"inactive"}',
            after_json='{"status":"active"}',
            # set_key doesn't track changed_paths, so match_count stays 0.
        )

        updated = await _get_rule(client, rule)
        # set_key rules don't get match_count incremented (only set_path/set_body do).
        assert updated["match_count"] == 0

    async def test_multiple_logs_accumulate_match_count(self, client):
        """Несколько логов с тем же changed_paths → match_count растёт."""
        await _create_target(client, "WS1", "/ws1")
        rule = await _create_rule(
            client,
            socket="WS1",
            rule_type="set_path",
            match_key="value",
            new_value="99",
            value_type="number",
        )

        # Три лога с тем же путём.
        for _ in range(3):
            await _push_log(
                client,
                socket="WS1",
                changed=True,
                before_json='{"value": 1}',
                after_json='{"value": 99}',
                changed_paths=["value"],
            )

        updated = await _get_rule(client, rule)
        assert updated["match_count"] == 3

    async def test_body_rule_match_count(self, client):
        """set_body правило: changed_paths=['__body__'] → match_count=1."""
        await _create_target(client, "WS1", "/ws1")
        rule = await _create_rule(
            client,
            socket="WS1",
            rule_type="set_body",
            new_value='{"replaced": true}',
            value_type="json",
        )

        await _push_log(
            client,
            socket="WS1",
            changed=True,
            before_json='{"original": true}',
            after_json='{"replaced": true}',
            changed_paths=["__body__"],
        )

        updated = await _get_rule(client, rule)
        assert updated["match_count"] == 1

    async def test_flow_with_disabled_rule(self, client):
        """Отключённое правило — match_count не растёт."""
        await _create_target(client, "WS1", "/ws1")
        rule = await _create_rule(
            client,
            socket="WS1",
            rule_type="set_path",
            match_key="x",
            new_value="y",
            enabled=False,
        )

        await _push_log(
            client,
            socket="WS1",
            changed=True,
            changed_paths=["x"],
        )

        updated = await _get_rule(client, rule)
        assert updated["match_count"] == 0


# ===========================================================================
# Rules engine with various JSON structures
# ===========================================================================
class TestRulesEngineStructures:
    """Тестирование правил с различными JSON-структурами через внутренний API."""

    async def test_deeply_nested_json(self, client):
        """Правила для глубоко вложенного JSON."""
        await _create_target(client, "WS1", "/ws1")
        await _create_rule(
            client,
            socket="WS1",
            rule_type="set_path",
            match_key="a.b.c.d.e",
            new_value="deep",
            value_type="string",
        )

        grouped = (await client.get("/api/internal/rules")).json()
        assert grouped["WS1"]["response"]["set_paths"]["a.b.c.d.e"] == "deep"

    async def test_array_index_path(self, client):
        """Правило с индексом массива."""
        await _create_target(client, "WS1", "/ws1")
        await _create_rule(
            client,
            socket="WS1",
            rule_type="set_path",
            match_key="items[2].name",
            new_value="modified",
        )

        grouped = (await client.get("/api/internal/rules")).json()
        assert grouped["WS1"]["response"]["set_paths"]["items[2].name"] == "modified"

    async def test_boolean_value_cast(self, client):
        """Boolean значение правильно приводится."""
        await _create_target(client, "WS1", "/ws1")
        await _create_rule(
            client,
            socket="WS1",
            rule_type="set_key",
            match_key="enabled",
            new_value="true",
            value_type="boolean",
        )

        grouped = (await client.get("/api/internal/rules")).json()
        assert grouped["WS1"]["response"]["set_keys"]["enabled"] is True

    async def test_number_value_cast(self, client):
        """Числовые значения приводятся к int/float."""
        await _create_target(client, "WS1", "/ws1")

        # Integer.
        await _create_rule(
            client,
            socket="WS1",
            rule_type="set_key",
            match_key="count",
            new_value="42",
            value_type="number",
        )
        # Float.
        await _create_rule(
            client,
            socket="WS1",
            rule_type="set_key",
            match_key="ratio",
            new_value="3.14",
            value_type="number",
        )

        grouped = (await client.get("/api/internal/rules")).json()
        assert grouped["WS1"]["response"]["set_keys"]["count"] == 42
        assert isinstance(grouped["WS1"]["response"]["set_keys"]["count"], int)
        assert grouped["WS1"]["response"]["set_keys"]["ratio"] == 3.14
        assert isinstance(grouped["WS1"]["response"]
                          ["set_keys"]["ratio"], float)

    async def test_json_value_cast(self, client):
        """JSON-значение парсится в объект."""
        await _create_target(client, "WS1", "/ws1")
        await _create_rule(
            client,
            socket="WS1",
            rule_type="set_key",
            match_key="config",
            new_value='{"level": 5, "mode": "auto"}',
            value_type="json",
        )

        grouped = (await client.get("/api/internal/rules")).json()
        assert grouped["WS1"]["response"]["set_keys"]["config"] == {
            "level": 5, "mode": "auto"}

    async def test_replace_value_rules(self, client):
        """replace_value: замена конкретных значений."""
        await _create_target(client, "WS1", "/ws1")
        await _create_rule(
            client,
            socket="WS1",
            rule_type="replace_value",
            match_value="offline",
            new_value="online",
        )

        grouped = (await client.get("/api/internal/rules")).json()
        assert grouped["WS1"]["response"]["replace_values"]["offline"] == "online"

    async def test_multiple_rules_same_target(self, client):
        """Несколько правил для одной цели накапливаются."""
        await _create_target(client, "WS1", "/ws1")
        await _create_rule(
            client,
            socket="WS1",
            rule_type="set_key",
            match_key="a",
            new_value="1",
            value_type="number",
        )
        await _create_rule(
            client,
            socket="WS1",
            rule_type="set_key",
            match_key="b",
            new_value="2",
            value_type="number",
        )
        await _create_rule(
            client,
            socket="WS1",
            rule_type="set_path",
            match_key="c.d",
            new_value="hello",
        )

        grouped = (await client.get("/api/internal/rules")).json()
        assert grouped["WS1"]["response"]["set_keys"] == {"a": 1, "b": 2}
        assert grouped["WS1"]["response"]["set_paths"] == {"c.d": "hello"}

    async def test_http_request_and_response_separate(self, client):
        """HTTP: правила request и response — отдельные букеты."""
        await _create_target(client, "API1", "/api", kind="http")
        await _create_rule(
            client,
            socket="API1",
            rule_type="set_key",
            match_key="req_flag",
            new_value="1",
            value_type="number",
            direction="request",
        )
        await _create_rule(
            client,
            socket="API1",
            rule_type="set_key",
            match_key="resp_flag",
            new_value="1",
            value_type="number",
            direction="response",
        )

        grouped = (await client.get("/api/internal/rules")).json()
        assert grouped["API1"]["request"]["set_keys"] == {"req_flag": 1}
        assert grouped["API1"]["response"]["set_keys"] == {"resp_flag": 1}
        # No cross-contamination.
        assert "resp_flag" not in grouped["API1"]["request"]["set_keys"]
        assert "req_flag" not in grouped["API1"]["response"]["set_keys"]

    async def test_both_direction_populates_both(self, client):
        """direction=both → правила в request и response."""
        await _create_target(client, "API1", "/api", kind="http")
        await _create_rule(
            client,
            socket="API1",
            rule_type="set_path",
            match_key="shared",
            new_value="yes",
            direction="both",
        )

        grouped = (await client.get("/api/internal/rules")).json()
        assert grouped["API1"]["request"]["set_paths"]["shared"] == "yes"
        assert grouped["API1"]["response"]["set_paths"]["shared"] == "yes"

    async def test_disabled_target_not_in_internal(self, client):
        """Отключённая цель не попадает во внутренний API... но правила есть."""
        await _create_target(client, "WS1", "/ws1", enabled=False)
        await _create_rule(
            client,
            socket="WS1",
            rule_type="set_key",
            match_key="x",
            new_value="y",
        )

        grouped = (await client.get("/api/internal/rules")).json()
        # Цель отключена → enabled=False в сводке.
        assert grouped["WS1"]["enabled"] is False


# ===========================================================================
# Error scenarios
# ===========================================================================
class TestErrorScenarios:
    """Сценарии ошибок: валидация, отсутствующие данные, etc."""

    async def test_create_scenario_missing_socket(self, client):
        """Создание сценария без socket — 422 (Pydantic validation)."""
        resp = await client.post(
            "/api/scenarios",
            json={
                "name": "X",
                "rules": [{"rule_type": "set_key", "match_key": "x", "new_value": "y"}],
            },
        )
        assert resp.status_code == 422

    async def test_create_rule_invalid_rule_type(self, client):
        """Невалидный rule_type в правиле сценария — 422."""
        resp = await client.post(
            "/api/scenarios",
            json={
                "name": "X",
                "socket": "WS1",
                "rules": [{"rule_type": "invalid_type", "match_key": "x", "new_value": "y"}],
            },
        )
        assert resp.status_code == 422

    async def test_create_rule_invalid_direction(self, client):
        """Невалидный direction в правиле сценария — 422."""
        resp = await client.post(
            "/api/scenarios",
            json={
                "name": "X",
                "socket": "WS1",
                "rules": [
                    {
                        "rule_type": "set_key",
                        "match_key": "x",
                        "new_value": "y",
                        "direction": "sideways",
                    }
                ],
            },
        )
        assert resp.status_code == 422

    async def test_create_rule_invalid_value_type(self, client):
        """Невалидный value_type в правиле сценария — 422."""
        resp = await client.post(
            "/api/scenarios",
            json={
                "name": "X",
                "socket": "WS1",
                "rules": [
                    {
                        "rule_type": "set_key",
                        "match_key": "x",
                        "new_value": "y",
                        "value_type": "binary",
                    }
                ],
            },
        )
        assert resp.status_code == 422

    async def test_create_target_missing_url_match(self, client):
        """Создание цели без url_match — 422."""
        resp = await client.post(
            "/api/settings",
            json={"socket": "WS1"},
        )
        assert resp.status_code == 422

    async def test_create_target_duplicate_409(self, client):
        """Дубликат цели — 409."""
        await _create_target(client, "Dup", "/dup")
        resp = await client.post(
            "/api/settings",
            json={"socket": "Dup", "url_match": "/dup2"},
        )
        assert resp.status_code == 409

    async def test_update_nonexistent_scenario_404(self, client):
        """Обновление несуществующего сценария — 404 (цель существует)."""
        await _create_target(client, "WS1", "/ws1")
        resp = await client.put(
            "/api/scenarios/99999", json={"name": "X", "socket": "WS1", "rules": []}
        )
        assert resp.status_code == 404

    async def test_delete_nonexistent_scenario_404(self, client):
        """Удаление несуществующего сценария — 404."""
        resp = await client.delete("/api/scenarios/99999")
        assert resp.status_code == 404

    async def test_update_nonexistent_target_404(self, client):
        """Обновление несуществующей цели — 404."""
        resp = await client.put("/api/settings/NonExistent", json={"url_match": "/new"})
        assert resp.status_code == 404

    async def test_delete_nonexistent_target_404(self, client):
        """Удаление несуществующей цели — 404."""
        resp = await client.delete("/api/settings/NonExistent")
        assert resp.status_code == 404

    async def test_log_minimal_payload(self, client):
        """Минимальный лог (только socket и changed) — принимается."""
        resp = await client.post(
            "/api/internal/logs",
            json={"socket": "any_socket", "changed": False},
        )
        assert resp.status_code == 200
        assert resp.json()["ok"] is True

    async def test_generate_rules_for_nonexistent_message(self, client):
        """Генерация правил для несуществующего шаблона — 404."""
        resp = await client.post("/api/messages/99999/generate-rules")
        assert resp.status_code == 404

    async def test_update_nonexistent_message_404(self, client):
        """Обновление несуществующего шаблона — 404."""
        resp = await client.put("/api/messages/99999", json={"name": "x"})
        assert resp.status_code == 404

    async def test_delete_nonexistent_message_404(self, client):
        """Удаление несуществующего шаблона — 404."""
        resp = await client.delete("/api/messages/99999")
        assert resp.status_code == 404


# ===========================================================================
# Generate rules integration: template → generate → internal rules
# ===========================================================================
class TestGenerateRulesIntegration:
    """Интеграция: шаблон → генерация правил → internal API сводка."""

    async def test_generate_then_apply(self, client):
        """Полный поток: шаблон → генерация → сводка содержит set_path."""
        await _create_target(client, "WS1", "/ws1")

        raw = {"device": {"temp": 36.5, "status": "online"}}
        edited = {"device": {"temp": 42.0, "status": "online"}}

        msg_resp = await client.post(
            "/api/messages",
            json={
                "name": "SensorTemplate",
                "socket": "WS1",
                "raw_json": json.dumps(raw),
                "edited_json": json.dumps(edited),
                "kind": "websocket",
                "direction": "response",
            },
        )
        msg = msg_resp.json()

        # Генерация правил (только для изменённых полей).
        gen_resp = await client.post(f"/api/messages/{msg['id']}/generate-rules")
        assert gen_resp.json()["created"] == 1

        # Проверить internal API.
        grouped = (await client.get("/api/internal/rules")).json()
        assert "device.temp" in grouped["WS1"]["response"]["set_paths"]
        assert grouped["WS1"]["response"]["set_paths"]["device.temp"] == 42.0

    async def test_generate_nested_array_paths(self, client):
        """Генерация правил для массивов в JSON."""
        await _create_target(client, "WS1", "/ws1")

        raw = {"items": [{"name": "a", "val": 1}, {"name": "b", "val": 2}]}
        edited = {"items": [{"name": "a", "val": 10}, {"name": "b", "val": 2}]}

        msg = (
            await client.post(
                "/api/messages",
                json={
                    "name": "ArrayTpl",
                    "socket": "WS1",
                    "raw_json": json.dumps(raw),
                    "edited_json": json.dumps(edited),
                    "kind": "websocket",
                    "direction": "response",
                },
            )
        ).json()

        gen = (await client.post(f"/api/messages/{msg['id']}/generate-rules")).json()
        assert gen["created"] == 1

        grouped = (await client.get("/api/internal/rules")).json()
        assert "items[0].val" in grouped["WS1"]["response"]["set_paths"]


# ===========================================================================
# Cascade deletion flow
# ===========================================================================
class TestCascadeDeletion:
    """Удаление цели каскадно удаляет её сценарии и правила (R-Q3)."""

    async def test_delete_target_removes_scenarios_and_keeps_logs(self, client):
        """Удаление цели: сценарии с правилами удаляются, логи остаются."""
        await _create_target(client, "WS1", "/ws1")
        await _create_rule(client, socket="WS1", rule_type="set_key", match_key="x", new_value="y")
        await _push_log(client, socket="WS1", changed=False)

        # Удалить цель.
        resp = await client.delete("/api/settings/WS1")
        assert resp.status_code == 200

        # Сценарии и их правила удалены каскадно.
        scenarios = (await client.get("/api/scenarios")).json()
        assert len(scenarios) == 0

        # Логи остались.
        logs = (await client.get("/api/logs")).json()
        assert len(logs) == 1


# ===========================================================================
# Health + Config endpoints still work after refactoring
# ===========================================================================
class TestCoreEndpoints:
    """Проверка работоспособности базовых эндпоинтов после рефакторинга."""

    async def test_health(self, client):
        resp = await client.get("/api/health")
        assert resp.status_code == 200
        assert resp.json() == {"status": "ok"}

    async def test_config(self, client):
        resp = await client.get("/api/config")
        assert resp.status_code == 200
        assert "apiToken" in resp.json()

    async def test_internal_rules_empty(self, client):
        resp = await client.get("/api/internal/rules")
        assert resp.status_code == 200
        assert resp.json() == {}

    async def test_list_scenarios_empty(self, client):
        resp = await client.get("/api/scenarios")
        assert resp.status_code == 200
        assert resp.json() == []

    async def test_list_logs_empty(self, client):
        resp = await client.get("/api/logs")
        assert resp.status_code == 200
        assert resp.json() == []

    async def test_list_messages_empty(self, client):
        resp = await client.get("/api/messages")
        assert resp.status_code == 200
        assert resp.json() == []
