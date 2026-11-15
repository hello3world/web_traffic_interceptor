"""Эквивалентность payload аддона после консолидации (R-Q2, жёсткое ограничение).

Легаси-мёрж (standalone rules + сценарии поверх них) ЗАМОРОЖЕН в этом файле
как эталон — копия backend/app/services.py из git HEAD до миграции 003.
Новый мёрж (базовый сценарий вместо standalone rules) обязан давать
ПОБАЙТОВО идентичный payload /api/internal/rules:

* unit: эталонный легаси-мёрж vs build_internal_rules + apply_scenario_overrides
  на одинаковых наборах правил (все типы, направления, кастинг, конфликты);
* integration: реальный GET /api/internal/rules vs эталон, посчитанный по
  тем же правилам, включая случай «базовый + пользовательские сценарии».

Единственная осознанная дельта зафиксирована в TestOrphanDelta: легаси-фантом
для правила без цели исчезает, бакеты реальных целей остаются идентичными.

Контракт аддона (mitmproxy/addon.py, engine/*) не менялся — форма бакета
{url_match, enabled, kind, method, request/response:{set_keys, replace_values,
set_paths, body}} проверяется неявно через deep-equal с эталоном.
"""

import json

import pytest

from app import crud, database
from app.models import ScenarioIn
from app.services import apply_scenario_overrides, build_internal_rules

pytestmark = pytest.mark.asyncio


# --------------------------------------------------------------------------
# Эталон: легаси-мёрж (копия services.py @ git HEAD до миграции 003).
# НЕ рефакторить и не «улучшать» — это замороженное доказательство паритета.
# --------------------------------------------------------------------------
def _legacy_cast_value(raw: str, value_type: str):
    try:
        if value_type == "number":
            f = float(raw)
            return int(f) if f.is_integer() else f
        if value_type == "boolean":
            return str(raw).strip().lower() in ("1", "true", "yes", "on")
        if value_type == "json":
            return json.loads(raw)
    except (ValueError, json.JSONDecodeError):
        return raw
    return raw


def _legacy_empty_dir() -> dict:
    return {"set_keys": {}, "replace_values": {}, "set_paths": {}, "body": None}


def _legacy_new_bucket(url_match: str = "", enabled: bool = True, kind: str = "ws", method=None):
    return {
        "url_match": url_match,
        "enabled": enabled,
        "kind": kind,
        "method": method,
        "request": _legacy_empty_dir(),
        "response": _legacy_empty_dir(),
    }


def _legacy_build_internal_rules(rules: list[dict], settings: list[dict]) -> dict:
    """Легаси: сводка целей + standalone-правила (таблица rules)."""
    grouped: dict[str, dict] = {}
    for s in settings:
        grouped[s["socket"]] = _legacy_new_bucket(
            url_match=s["url_match"],
            enabled=bool(s["enabled"]),
            kind=s.get("kind") or "ws",
            method=s.get("method"),
        )

    for r in rules:
        if not r["enabled"]:
            continue
        socket = r["socket"]
        bucket = grouped.setdefault(socket, _legacy_new_bucket())
        casted = _legacy_cast_value(r["new_value"], r["value_type"])
        direction = r.get("direction") or "both"
        dirs = []
        if direction in ("request", "both"):
            dirs.append("request")
        if direction in ("response", "both"):
            dirs.append("response")
        for d in dirs:
            slot = bucket[d]
            if r["rule_type"] == "set_key" and r["match_key"]:
                slot["set_keys"][r["match_key"]] = casted
            elif r["rule_type"] == "replace_value" and r["match_value"] is not None:
                slot["replace_values"][r["match_value"]] = casted
            elif r["rule_type"] == "set_path" and r["match_key"]:
                slot["set_paths"][r["match_key"]] = casted
            elif r["rule_type"] == "set_body":
                slot["body"] = casted

    return grouped


def _legacy_assign_to_slot(slot: dict, r: dict, casted) -> None:
    if r["rule_type"] == "set_key" and r["match_key"]:
        slot["set_keys"][r["match_key"]] = casted
    elif r["rule_type"] == "replace_value" and r["match_value"] is not None:
        slot["replace_values"][r["match_value"]] = casted
    elif r["rule_type"] == "set_path" and r["match_key"]:
        slot["set_paths"][r["match_key"]] = casted
    elif r["rule_type"] == "set_body":
        slot["body"] = casted


def _legacy_apply_scenario_overrides(
    grouped: dict, scenarios: list[dict], scenario_rules: list[dict]
) -> dict:
    """Легаси: сценарии по id DESC поверх standalone (без is_base)."""
    rules_by_scenario: dict[int, list[dict]] = {}
    for r in scenario_rules:
        rules_by_scenario.setdefault(r["scenario_id"], []).append(r)
    for rules in rules_by_scenario.values():
        rules.sort(key=lambda r: r["order_index"])

    for scenario in sorted(scenarios, key=lambda s: s["id"], reverse=True):
        bucket = grouped[scenario["socket"]]
        for r in rules_by_scenario.get(scenario["id"], []):
            if not r["enabled"]:
                continue
            casted = _legacy_cast_value(r["new_value"], r["value_type"])
            direction = r.get("direction") or "both"
            if direction in ("request", "both"):
                _legacy_assign_to_slot(bucket["request"], r, casted)
            if direction in ("response", "both"):
                _legacy_assign_to_slot(bucket["response"], r, casted)

    return grouped


# --------------------------------------------------------------------------
# Фикстуры данных
# --------------------------------------------------------------------------
def _settings(*sockets: str) -> list[dict]:
    return [
        {
            "socket": s,
            "url_match": f"/{s.lower()}",
            "enabled": True,
            "kind": "ws",
            "method": None,
        }
        for s in sockets
    ]


def _rule(socket: str = "WS1", **overrides) -> dict:
    payload = {
        "socket": socket,
        "rule_type": "set_key",
        "match_key": "status",
        "match_value": None,
        "new_value": "offline",
        "value_type": "string",
        "direction": "both",
        "enabled": True,
    }
    payload.update(overrides)
    return payload


def _as_bases(rules: list[dict]):
    """Легаси-правила → базовый сценарий НА КАЖДУЮ цель (как миграция 003).

    Порядок списка внутри цели становится order_index — ровно как миграция
    (ROW_NUMBER() OVER (ORDER BY id) - 1). id базовых сценариев: 1..N по
    порядку первого появления цели; пользовательские сценарии в тестах
    используют id, не пересекающиеся с ними.
    """
    by_socket: dict[str, list[dict]] = {}
    for r in rules:
        by_socket.setdefault(r["socket"], []).append(r)
    scenarios = []
    base_rules = []
    for scenario_id, (socket, socket_rules) in enumerate(by_socket.items(), start=1):
        scenarios.append(
            {"id": scenario_id, "socket": socket, "is_base": True})
        for order_index, r in enumerate(socket_rules):
            row = {k: v for k, v in r.items() if k != "socket"}
            row.update(scenario_id=scenario_id, order_index=order_index)
            base_rules.append(row)
    return scenarios, base_rules


def _render(payload: dict) -> bytes:
    """Сериализация как у FastAPI JSONResponse (побайтовое сравнение)."""
    return json.dumps(
        payload, ensure_ascii=False, allow_nan=False, indent=None, separators=(",", ":")
    ).encode("utf-8")


def _assert_equivalent(legacy_rules, settings, user_scenarios=(), user_rules=()):
    """Полный паритет: legacy(rules)+overrides vs new(base)+overrides."""
    expected = _legacy_build_internal_rules(legacy_rules, settings)
    if user_scenarios:
        expected = _legacy_apply_scenario_overrides(
            expected, list(user_scenarios), list(user_rules)
        )

    grouped = build_internal_rules(settings)
    scenarios = list(user_scenarios)
    rules = list(user_rules)
    if legacy_rules:
        bases, base_rules = _as_bases(legacy_rules)
        scenarios = bases + scenarios
        rules = base_rules + rules
    actual = apply_scenario_overrides(grouped, scenarios, rules)

    assert actual == expected
    assert _render(actual) == _render(expected)


# --------------------------------------------------------------------------
# Unit: эквивалентность на одинаковых наборах правил
# --------------------------------------------------------------------------
class TestEquivalenceUnit:
    async def test_all_rule_types_directions_and_casts(self):
        rules = [
            _rule(rule_type="set_key", match_key="a",
                  new_value="1", value_type="number"),
            _rule(rule_type="set_key", match_key="flag",
                  new_value="true", value_type="boolean"),
            _rule(
                rule_type="set_key",
                match_key="cfg",
                new_value='{"x": [1, 2]}',
                value_type="json",
                direction="request",
            ),
            _rule(rule_type="set_path",
                  match_key="items[0].name", new_value="x"),
            _rule(
                rule_type="replace_value",
                match_key=None,
                match_value="offline",
                new_value="online",
                direction="response",
            ),
            _rule(
                rule_type="set_body",
                match_key=None,
                new_value='{"replaced": true}',
                value_type="json",
                direction="both",
            ),
            # Некорректный JSON: кастинг возвращает сырую строку (паритет).
            _rule(rule_type="set_body", match_key=None,
                  new_value="{bad", value_type="json"),
        ]
        _assert_equivalent(rules, _settings("WS1"))

    async def test_conflicts_last_rule_wins(self):
        """Конфликт слотов: легаси — последнее правило списка; новый — больший order_index."""
        rules = [
            _rule(match_key="k", new_value="first"),
            _rule(match_key="k", new_value="second"),
            _rule(rule_type="set_body",
                  new_value='{"v": 1}', value_type="json"),
            _rule(rule_type="set_body",
                  new_value='{"v": 2}', value_type="json"),
        ]
        _assert_equivalent(rules, _settings("WS1"))

    async def test_disabled_and_empty_fields(self):
        rules = [
            _rule(enabled=False),
            _rule(match_key=None),
            _rule(rule_type="set_path", match_key=""),
            _rule(rule_type="replace_value", match_key=None, match_value=None),
            _rule(match_key="ok", new_value="kept"),
        ]
        _assert_equivalent(rules, _settings("WS1"))

    async def test_multiple_targets_including_http(self):
        settings = _settings("WS1", "WS2")
        settings.append(
            {
                "socket": "API",
                "url_match": "/api/v1",
                "enabled": False,
                "kind": "http",
                "method": "POST",
            }
        )
        rules = [
            _rule("WS1", new_value="one"),
            _rule("WS2", match_key="other",
                  new_value="two", direction="request"),
            _rule("API", rule_type="set_path", match_key="p.q",
                  new_value="3", value_type="number"),
        ]
        _assert_equivalent(rules, settings)

    async def test_no_rules_empty_buckets(self):
        _assert_equivalent([], _settings("WS1", "WS2"))

    async def test_base_plus_user_scenarios(self):
        """Базовый сценарий = легаси-подмена; пользовательские — поверх неё."""
        legacy_rules = [
            _rule(match_key="status", new_value="base"),
            _rule(rule_type="set_path", match_key="x.y",
                  new_value="1", value_type="number"),
        ]
        user_scenarios = [
            {"id": 2, "socket": "WS1"},
            {"id": 3, "socket": "WS1"},
        ]
        user_rules = [
            {
                "scenario_id": 2,
                "order_index": 0,
                "rule_type": "set_key",
                "match_key": "status",
                "match_value": None,
                "new_value": "user",
                "value_type": "string",
                "direction": "both",
                "enabled": True,
            },
        ]
        _assert_equivalent(legacy_rules, _settings(
            "WS1"), user_scenarios, user_rules)

    async def test_user_scenario_conflict_smaller_id_wins(self):
        legacy_rules = [_rule(match_key="k", new_value="base")]
        user_scenarios = [{"id": 5, "socket": "WS1"},
                          {"id": 9, "socket": "WS1"}]
        user_rules = [
            {
                "scenario_id": sid,
                "order_index": 0,
                "rule_type": "set_key",
                "match_key": "k",
                "match_value": None,
                "new_value": f"from_{sid}",
                "value_type": "string",
                "direction": "both",
                "enabled": True,
            }
            for sid in (5, 9)
        ]
        _assert_equivalent(legacy_rules, _settings(
            "WS1"), user_scenarios, user_rules)


# --------------------------------------------------------------------------
# Осознанная дельта: сиротские правила (socket без цели в settings)
# --------------------------------------------------------------------------
class TestOrphanDelta:
    """Единственное расхождение с легаси — исчезновение фантомного бакета.

    Легаси `grouped.setdefault(socket, _new_bucket())` создавал catch-all бакет
    (url_match="") для правила, чей socket отсутствовал в settings. Миграция 003
    архивирует такие правила в rules_orphaned_003 и удаляет таблицу rules, а
    scenarios.socket ссылается на settings(socket) ON DELETE CASCADE — новый
    мёрж физически не может породить фантом. Бакеты реальных целей при этом
    остаются побайтово идентичными.
    """

    async def test_orphan_phantom_bucket_gone_real_targets_identical(self):
        settings = _settings("WS1", "WS2")
        real = [
            _rule("WS1", match_key="status", new_value="offline"),
            _rule(
                "WS2",
                rule_type="set_path",
                match_key="a.b",
                new_value="1",
                value_type="number",
            ),
        ]
        orphan = _rule("GHOST", match_key="status", new_value="gone")

        expected = _legacy_build_internal_rules(real + [orphan], settings)
        phantom = expected["GHOST"]
        assert phantom["url_match"] == ""
        assert phantom["enabled"] is True
        assert phantom["kind"] == "ws"
        assert phantom["method"] is None
        assert phantom["response"]["set_keys"] == {"status": "gone"}

        bases, base_rules = _as_bases(real)
        actual = apply_scenario_overrides(
            build_internal_rules(settings), bases, base_rules)

        assert set(actual) == {"WS1", "WS2"}
        for socket in ("WS1", "WS2"):
            assert _render(actual[socket]) == _render(expected[socket])

    async def test_scenario_without_target_raises_not_creates_bucket(self):
        """ARCH-010: сценарий без цели — программная ошибка, а не catch-all бакет."""
        grouped = build_internal_rules(_settings("WS1"))
        with pytest.raises(KeyError):
            apply_scenario_overrides(
                grouped, [{"id": 1, "socket": "GHOST", "is_base": True}], [])


# --------------------------------------------------------------------------
# Integration: реальный эндпоинт против эталона
# --------------------------------------------------------------------------
class TestEquivalenceIntegration:
    async def test_internal_rules_byte_identical_to_legacy(self, client):
        """GET /api/internal/rules побайтово равен легаси-эталону (база+юзер)."""
        resp = await client.post(
            "/api/settings",
            json={"socket": "WS1", "url_match": "/ws1",
                  "enabled": True, "kind": "ws"},
        )
        assert resp.status_code == 200, resp.text

        base_rules = [
            _rule(match_key="status", new_value="base"),
            _rule(rule_type="set_path", match_key="a.b",
                  new_value="42", value_type="number"),
            _rule(
                rule_type="set_body",
                match_key=None,
                new_value='{"body": true}',
                value_type="json",
                direction="response",
            ),
        ]
        pool = await database.get_db()
        base_id = await crud.ensure_base_scenario(pool, "WS1")
        await crud.update_scenario(
            pool,
            base_id,
            ScenarioIn(
                name="Базовые правила · WS1",
                socket="WS1",
                rules=[{k: v for k, v in r.items() if k != "socket"}
                       for r in base_rules],
            ),
        )

        # Пользовательский сценарий поверх базового.
        user_payload = {
            "name": "User",
            "socket": "WS1",
            "rules": [
                {
                    "rule_type": "set_key",
                    "match_key": "status",
                    "new_value": "user",
                    "direction": "both",
                }
            ],
        }
        created = (await client.post("/api/scenarios", json=user_payload)).json()
        assert (await client.post(f"/api/scenarios/{created['id']}/activate")).status_code == 200

        resp = await client.get("/api/internal/rules")
        assert resp.status_code == 200

        settings = await crud.list_settings(pool)
        expected = _legacy_build_internal_rules(base_rules, settings)
        expected = _legacy_apply_scenario_overrides(
            expected,
            [{"id": created["id"], "socket": "WS1"}],
            [
                {
                    "scenario_id": created["id"],
                    "order_index": 0,
                    "rule_type": "set_key",
                    "match_key": "status",
                    "match_value": None,
                    "new_value": "user",
                    "value_type": "string",
                    "direction": "both",
                    "enabled": True,
                }
            ],
        )
        assert resp.json() == expected
        assert resp.content == _render(expected)

    async def test_empty_target_byte_identical(self, client):
        """Цель без сценариев: payload = пустые бакеты, побайтово как легаси."""
        resp = await client.post(
            "/api/settings",
            json={"socket": "WS1", "url_match": "/ws1",
                  "enabled": True, "kind": "ws"},
        )
        assert resp.status_code == 200, resp.text
        resp = await client.get("/api/internal/rules")
        assert resp.status_code == 200
        expected = _legacy_build_internal_rules(
            [], await crud.list_settings(await database.get_db())
        )
        assert resp.content == _render(expected)

    async def test_deleted_target_leaves_no_phantom_bucket(self, client):
        """CASCADE-удаление цели убирает её бакет; фантомов не остаётся."""
        for socket in ("WS1", "WS2"):
            resp = await client.post(
                "/api/settings",
                json={
                    "socket": socket,
                    "url_match": f"/{socket.lower()}",
                    "enabled": True,
                    "kind": "ws",
                },
            )
            assert resp.status_code == 200, resp.text

        pool = await database.get_db()
        base_id = await crud.ensure_base_scenario(pool, "WS1")
        legacy_rule = _rule("WS1", match_key="status", new_value="offline")
        await crud.update_scenario(
            pool,
            base_id,
            ScenarioIn(
                name="Базовые правила · WS1",
                socket="WS1",
                rules=[{k: v for k, v in legacy_rule.items() if k != "socket"}],
            ),
        )

        before = (await client.get("/api/internal/rules")).json()
        assert set(before) == {"WS1", "WS2"}
        assert before["WS1"]["response"]["set_keys"] == {"status": "offline"}

        assert (await client.delete("/api/settings/WS1")).status_code == 200
        after = (await client.get("/api/internal/rules")).json()
        assert set(after) == {"WS2"}
        assert after["WS2"] == before["WS2"]
