"""
Слой данных сценариев, защита целей (TASK-04) и REST API сценариев (TASK-05).

CRUD-слой (арх. §4, §8.3, ARCH-002): атомарность создания, order_index
по позиции, whole-document PUT без смены status, каскад правил,
уникальность имени (409), проверка цели (422) и FK-гонки.
Удаление цели (миграция 003, R-Q3; отмена ADR-004): DELETE
/api/settings/{socket} каскадно удаляет сценарии цели и их правила;
без сценариев поведение прежнее (404/200).

REST API (арх. §8): GET списка с rules_count; POST/PUT whole-document
(200 + ScenarioDetail; 404/409/422); DELETE {"ok": true}; идемпотентные
activate/deactivate; auth 401 (арх. §11); эндпоинты в OpenAPI (FR-M3).

Примечание: pytest.ini задаёт asyncio_mode=auto, поэтому явный маркер
pytest.mark.asyncio на модуль не требуется (в файле есть и sync-тесты).

TASK-06 (арх. §6, FR-M4): delivery активных сценариев аддону — unit-тесты
чистой функции apply_scenario_overrides (AC1–AC7) и integration-тесты
GET /api/internal/rules с мёржем сценариев (AC8–AC11).
"""

import json
import types

import asyncpg
import httpx
import pytest
import pytest_asyncio
from pydantic import ValidationError

from app import crud, database
from app.main import app
from app.models import ScenarioIn, ScenarioRuleIn
from app.services import apply_scenario_overrides, build_internal_rules


# --------------------------------------------------------------------------
# Вспомогательные
# --------------------------------------------------------------------------
async def _pool():
    return await database.get_db()


async def _create_target(socket: str = "WS1", url_match: str = "/ws/test") -> None:
    conn = await database.get_db()
    await conn.execute(
        "INSERT INTO settings (socket, url_match) VALUES ($1, $2)",
        socket,
        url_match,
    )


async def _create_target_api(client, socket: str = "WS1", url: str = "/ws/test") -> None:
    resp = await client.post(
        "/api/settings",
        json={
            "socket": socket,
            "url_match": url,
            "enabled": True,
            "kind": "ws",
            "method": None,
        },
    )
    assert resp.status_code == 200, resp.text


def _rule(**overrides) -> dict:
    """Черновик правила для документа сценария (валидируется ScenarioIn)."""
    payload = {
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


async def _create_scenario_api(
    client,
    name: str = "S",
    socket: str = "WS1",
    rules: list | None = None,
    description: str = "",
) -> dict:
    """Создать сценарий через POST /api/scenarios; ожидает 200."""
    resp = await client.post(
        "/api/scenarios",
        json={
            "name": name,
            "description": description,
            "socket": socket,
            "rules": rules or [],
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


# --------------------------------------------------------------------------
# Pydantic-модели сценариев
# --------------------------------------------------------------------------
class TestScenarioModels:
    def test_empty_name_rejected(self):
        """Пустое имя отклоняется Field(min_length=1)."""
        with pytest.raises(ValidationError):
            ScenarioIn(name="", socket="WS1")

    def test_defaults(self):
        s = ScenarioIn(name="X", socket="WS1")
        assert s.description == ""
        assert s.rules == []
        r = ScenarioRuleIn(rule_type="set_key", new_value="1")
        assert r.value_type == "string"
        assert r.direction == "both"
        assert r.enabled is True
        assert r.match_key is None
        assert r.match_value is None

    def test_invalid_literals_rejected(self):
        """Некорректные rule_type/value_type/direction → ValidationError (422)."""
        with pytest.raises(ValidationError):
            ScenarioRuleIn(rule_type="bad", new_value="1")
        with pytest.raises(ValidationError):
            ScenarioRuleIn(rule_type="set_key",
                           new_value="1", value_type="bad")
        with pytest.raises(ValidationError):
            ScenarioRuleIn(rule_type="set_key", new_value="1", direction="bad")


# --------------------------------------------------------------------------
# AC1: атомарность создания (успех + негативный тест PR-03)
# --------------------------------------------------------------------------
class TestCreateScenario:
    async def test_success_path(self):
        """Сценарий + правила записаны одной транзакцией, status=inactive."""
        await _create_target("WS1")
        pool = await _pool()
        created = await crud.create_scenario(
            pool,
            ScenarioIn(
                name="Miner Offline",
                description="Майнеры в offline",
                socket="WS1",
                rules=[
                    _rule(
                        rule_type="set_path",
                        match_key="miners[0].status",
                        new_value="offline",
                        direction="response",
                    ),
                    _rule(match_key="hashrate",
                          new_value="0", value_type="number"),
                ],
            ),
        )
        assert created["name"] == "Miner Offline"
        assert created["description"] == "Майнеры в offline"
        assert created["socket"] == "WS1"
        assert created["status"] == "inactive"
        assert len(created["rules"]) == 2
        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM scenarios") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_rules") == 2

    async def test_without_rules_allowed(self):
        """Сценарий без правил допускается (арх. §8.3)."""
        await _create_target("WS1")
        pool = await _pool()
        created = await crud.create_scenario(pool, ScenarioIn(name="Empty", socket="WS1"))
        assert created["rules"] == []


class TestCreateScenarioAtomicity:
    async def test_check_violation_rolls_back_scenario_row(self):
        """AC1/PR-03: create_scenario (минуя Pydantic) с правилом, нарушающим
        CHECK БД (rule_type='bad'), падает; строки сценария нет (откат)."""
        await _create_target("WS1")
        pool = await _pool()
        bad_rule = types.SimpleNamespace(
            rule_type="bad",  # нарушает CHECK rule_type
            match_key=None,
            match_value=None,
            new_value="x",
            value_type="string",
            direction="both",
            enabled=True,
        )
        scenario = ScenarioIn.model_construct(
            name="Atomic", description="", socket="WS1", rules=[bad_rule]
        )
        with pytest.raises(asyncpg.CheckViolationError):
            await crud.create_scenario(pool, scenario)
        # После отката транзакции нет ни сценария, ни его правил.
        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM scenarios") == 0
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_rules") == 0


# --------------------------------------------------------------------------
# AC2: order_index по позиции в массиве (0-based)
# --------------------------------------------------------------------------
class TestOrderIndex:
    async def test_order_index_by_position(self):
        await _create_target("WS1")
        pool = await _pool()
        created = await crud.create_scenario(
            pool,
            ScenarioIn(
                name="Order",
                socket="WS1",
                rules=[
                    _rule(match_key="k0"),
                    _rule(match_key="k1"),
                    _rule(match_key="k2"),
                ],
            ),
        )
        assert [r["order_index"] for r in created["rules"]] == [0, 1, 2]
        assert [r["match_key"] for r in created["rules"]] == ["k0", "k1", "k2"]


# --------------------------------------------------------------------------
# get_scenario / list_scenarios
# --------------------------------------------------------------------------
class TestGetScenario:
    async def test_missing_returns_none(self):
        pool = await _pool()
        assert await crud.get_scenario(pool, 99999) is None

    async def test_rules_ordered_by_order_index(self):
        """Правила отдаются по order_index, даже если вставлены вразнобой."""
        await _create_target("WS1")
        conn = await database.get_db()
        sid = await conn.fetchval(
            "INSERT INTO scenarios (name, socket) VALUES ($1, $2) RETURNING id",
            "Manual",
            "WS1",
        )
        for order in (2, 0, 1):
            await conn.execute(
                "INSERT INTO scenario_rules (scenario_id, rule_type, new_value, "
                "order_index) VALUES ($1, 'set_key', $2, $3)",
                sid,
                f"v{order}",
                order,
            )
        pool = await _pool()
        detail = await crud.get_scenario(pool, sid)
        assert detail is not None
        assert [r["order_index"] for r in detail["rules"]] == [0, 1, 2]
        assert [r["new_value"] for r in detail["rules"]] == ["v0", "v1", "v2"]


class TestListScenarios:
    async def test_order_by_id_and_rules_count(self):
        await _create_target("WS1")
        await _create_target("WS2", "/ws2")
        pool = await _pool()
        await crud.create_scenario(
            pool,
            ScenarioIn(name="A", socket="WS1", rules=[
                       _rule(), _rule(match_key="x")]),
        )
        await crud.create_scenario(pool, ScenarioIn(name="B", socket="WS2", rules=[]))
        items = await crud.list_scenarios(pool)
        assert [x["name"] for x in items] == ["A", "B"]  # ORDER BY id
        assert [x["rules_count"] for x in items] == [2, 0]  # агрегат COUNT
        # правила в список не входят
        assert all("rules" not in x for x in items)


# --------------------------------------------------------------------------
# AC3: PUT заменяет правила целиком, status не меняется
# --------------------------------------------------------------------------
class TestUpdateScenario:
    async def test_replaces_rules_and_keeps_status(self):
        await _create_target("WS1")
        pool = await _pool()
        created = await crud.create_scenario(
            pool,
            ScenarioIn(name="S1", description="d1", socket="WS1",
                       rules=[_rule(match_key="old")]),
        )
        await crud.set_scenario_status(pool, created["id"], "active")
        updated = await crud.update_scenario(
            pool,
            created["id"],
            ScenarioIn(
                name="S1 renamed",
                description="d2",
                socket="WS1",
                rules=[_rule(match_key="new1"), _rule(match_key="new2")],
            ),
        )
        assert updated is not None
        assert updated["name"] == "S1 renamed"
        assert updated["description"] == "d2"
        assert updated["status"] == "active"  # status НЕ меняется
        assert [r["match_key"] for r in updated["rules"]] == ["new1", "new2"]
        assert [r["order_index"] for r in updated["rules"]] == [0, 1]
        conn = await database.get_db()
        assert (
            await conn.fetchval(
                "SELECT COUNT(*) FROM scenario_rules WHERE scenario_id = $1",
                created["id"],
            )
            == 2
        )

    async def test_missing_scenario_returns_none(self):
        await _create_target("WS1")
        pool = await _pool()
        result = await crud.update_scenario(pool, 99999, ScenarioIn(name="X", socket="WS1"))
        assert result is None

    async def test_missing_target_raises(self):
        await _create_target("WS1")
        pool = await _pool()
        created = await crud.create_scenario(pool, ScenarioIn(name="S", socket="WS1", rules=[]))
        with pytest.raises(crud.ScenarioTargetMissingError):
            await crud.update_scenario(pool, created["id"], ScenarioIn(name="S", socket="ghost"))

    async def test_duplicate_name_conflict(self):
        await _create_target("WS1")
        pool = await _pool()
        await crud.create_scenario(pool, ScenarioIn(name="A", socket="WS1", rules=[]))
        b = await crud.create_scenario(pool, ScenarioIn(name="B", socket="WS1", rules=[]))
        with pytest.raises(crud.ScenarioNameConflictError):
            await crud.update_scenario(pool, b["id"], ScenarioIn(name="A", socket="WS1"))

    async def test_fk_race_maps_to_missing_target(self, monkeypatch):
        """Гонка: цель удалена между проверкой и UPDATE (FK) → признак 422."""
        await _create_target("WS1")
        pool = await _pool()
        created = await crud.create_scenario(pool, ScenarioIn(name="S", socket="WS1", rules=[]))

        async def _fake_target_exists(pool_, socket):
            return True  # проверка «видит» цель, но к UPDATE её уже нет

        monkeypatch.setattr(crud, "_target_exists", _fake_target_exists)
        with pytest.raises(crud.ScenarioTargetMissingError):
            await crud.update_scenario(pool, created["id"], ScenarioIn(name="S", socket="ghost"))

    async def test_refreshes_updated_at(self):
        await _create_target("WS1")
        pool = await _pool()
        created = await crud.create_scenario(pool, ScenarioIn(name="S", socket="WS1", rules=[]))
        updated = await crud.update_scenario(
            pool, created["id"], ScenarioIn(name="S2", socket="WS1")
        )
        assert updated is not None
        assert updated["updated_at"] > created["updated_at"]
        assert updated["created_at"] == created["created_at"]


# --------------------------------------------------------------------------
# AC4: удаление сценария каскадно удаляет правила
# --------------------------------------------------------------------------
class TestDeleteScenario:
    async def test_cascades_rules(self):
        await _create_target("WS1")
        pool = await _pool()
        created = await crud.create_scenario(
            pool,
            ScenarioIn(name="S", socket="WS1", rules=[
                       _rule(), _rule(match_key="x")]),
        )
        assert await crud.delete_scenario(pool, created["id"]) is True
        conn = await database.get_db()
        assert (
            await conn.fetchval(
                "SELECT COUNT(*) FROM scenario_rules WHERE scenario_id = $1",
                created["id"],
            )
            == 0
        )
        assert await crud.get_scenario(pool, created["id"]) is None

    async def test_missing_returns_false(self):
        pool = await _pool()
        assert await crud.delete_scenario(pool, 99999) is False


# --------------------------------------------------------------------------
# AC5: дубль имени → признак 409
# --------------------------------------------------------------------------
class TestNameUniqueness:
    async def test_duplicate_name_conflict(self):
        await _create_target("WS1")
        pool = await _pool()
        await crud.create_scenario(pool, ScenarioIn(name="Dup", socket="WS1", rules=[]))
        with pytest.raises(crud.ScenarioNameConflictError):
            await crud.create_scenario(pool, ScenarioIn(name="Dup", socket="WS1", rules=[]))


# --------------------------------------------------------------------------
# AC6: несуществующий target → признак 422; FK-гонка → тоже 422
# --------------------------------------------------------------------------
class TestTargetChecks:
    async def test_create_missing_target(self):
        pool = await _pool()
        with pytest.raises(crud.ScenarioTargetMissingError):
            await crud.create_scenario(pool, ScenarioIn(name="Ghost", socket="no-such", rules=[]))

    async def test_create_fk_race_maps_to_missing_target(self, monkeypatch):
        """Гонка: цель удалена между проверкой и INSERT (FK) → признак 422."""
        pool = await _pool()

        async def _fake_target_exists(pool_, socket):
            return True  # проверка «видит» цель, но к INSERT её уже нет

        monkeypatch.setattr(crud, "_target_exists", _fake_target_exists)
        with pytest.raises(crud.ScenarioTargetMissingError):
            await crud.create_scenario(pool, ScenarioIn(name="Race", socket="no-such", rules=[]))
        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM scenarios") == 0


# --------------------------------------------------------------------------
# set_scenario_status (идемпотентно, updated_at = NOW())
# --------------------------------------------------------------------------
class TestSetScenarioStatus:
    async def test_activate_deactivate_idempotent(self):
        await _create_target("WS1")
        pool = await _pool()
        created = await crud.create_scenario(pool, ScenarioIn(name="S", socket="WS1", rules=[]))
        first = await crud.set_scenario_status(pool, created["id"], "active")
        assert first is not None
        assert first["status"] == "active"
        second = await crud.set_scenario_status(pool, created["id"], "active")
        assert second is not None
        assert second["status"] == "active"
        assert second["updated_at"] >= first["updated_at"]
        back = await crud.set_scenario_status(pool, created["id"], "inactive")
        assert back is not None
        assert back["status"] == "inactive"
        # возвращается полный сценарий с правилами (ScenarioDetail)
        assert back["rules"] == []

    async def test_missing_returns_none(self):
        pool = await _pool()
        assert await crud.set_scenario_status(pool, 99999, "active") is None


# --------------------------------------------------------------------------
# list_active_scenarios_with_rules (для delivery, TASK-06)
# --------------------------------------------------------------------------
class TestListActiveScenariosWithRules:
    async def test_empty_when_no_active_scenarios(self):
        await _create_target("WS1")
        pool = await _pool()
        await crud.create_scenario(pool, ScenarioIn(name="Idle", socket="WS1", rules=[_rule()]))
        scenarios, rules = await crud.list_active_scenarios_with_rules(pool)
        assert scenarios == []
        assert rules == []

    async def test_only_active_with_enabled_and_disabled_rules(self):
        await _create_target("WS1")
        pool = await _pool()
        await crud.create_scenario(pool, ScenarioIn(name="Inactive", socket="WS1", rules=[_rule()]))
        active = await crud.create_scenario(
            pool,
            ScenarioIn(
                name="Active",
                socket="WS1",
                rules=[_rule(match_key="on"), _rule(
                    match_key="off", enabled=False)],
            ),
        )
        await crud.set_scenario_status(pool, active["id"], "active")
        scenarios, rules = await crud.list_active_scenarios_with_rules(pool)
        assert [s["id"] for s in scenarios] == [active["id"]]
        assert scenarios[0]["status"] == "active"
        # правила возвращаются полностью: включённые и выключенные
        # (фильтр enabled — в мёрже, паритет с rules; арх. §6.2)
        assert len(rules) == 2
        assert {r["scenario_id"] for r in rules} == {active["id"]}
        assert {r["enabled"] for r in rules} == {True, False}
        assert [r["order_index"] for r in rules] == [0, 1]


# --------------------------------------------------------------------------
# Удаление цели: каскад сценариев (миграция 003, R-Q3): CRUD-слой
# --------------------------------------------------------------------------
class TestDeleteSettingCascade:
    async def test_cascades_scenarios_and_rules(self):
        await _create_target("WS1")
        pool = await _pool()
        await crud.create_scenario(pool, ScenarioIn(name="Guard", socket="WS1", rules=[_rule()]))
        assert await crud.delete_setting(pool, "WS1") is True
        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM settings") == 0
        assert await conn.fetchval("SELECT COUNT(*) FROM scenarios") == 0
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_rules") == 0

    async def test_fk_is_cascade(self):
        """Схема: scenarios.socket → settings.socket ON DELETE CASCADE ('c')."""
        conn = await database.get_db()
        fk = await conn.fetchrow(
            "SELECT confdeltype::text AS confdeltype FROM pg_constraint "
            "WHERE conrelid = 'scenarios'::regclass AND contype = 'f' AND conname = $1",
            "scenarios_socket_fkey",
        )
        assert fk is not None, "FK scenarios_socket_fkey не создан"
        assert fk["confdeltype"] == "c", "ожидался ON DELETE CASCADE ('c')"

    async def test_without_scenarios_unchanged(self):
        """Регрессия: цель без сценариев удаляется как раньше."""
        await _create_target("WS1")
        pool = await _pool()
        assert await crud.delete_setting(pool, "WS1") is True
        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM settings") == 0


# --------------------------------------------------------------------------
# R-Q3: удаление цели через API — каскад вместо 409
# --------------------------------------------------------------------------
class TestTargetDeleteCascadeAPI:
    @pytest.mark.parametrize("status", ["inactive", "active"])
    async def test_delete_target_with_scenario_cascades(self, client, status):
        """DELETE цели при сценарии любого статуса → 200; сценарий удалён."""
        await _create_target_api(client)
        pool = await _pool()
        created = await crud.create_scenario(
            pool, ScenarioIn(name="Guard", socket="WS1", rules=[_rule()])
        )
        if status == "active":
            await crud.set_scenario_status(pool, created["id"], "active")

        resp = await client.delete("/api/settings/WS1")
        assert resp.status_code == 200
        assert resp.json() == {"ok": True}
        # Цель, сценарий и его правила удалены каскадно.
        assert (await client.get("/api/settings")).json() == []
        assert (await client.get("/api/scenarios")).json() == []
        assert await crud.get_scenario(pool, created["id"]) is None
        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_rules") == 0

    async def test_delete_target_without_scenarios_regression(self, client):
        """Без сценариев поведение прежнее — 200; повторное удаление — 404."""
        await _create_target_api(client)
        resp = await client.delete("/api/settings/WS1")
        assert resp.status_code == 200
        assert resp.json() == {"ok": True}
        assert (await client.get("/api/scenarios")).json() == []
        assert (await client.get("/api/settings")).json() == []
        # Повторное удаление — 404, как раньше.
        assert (await client.delete("/api/settings/WS1")).status_code == 404


# ==========================================================================
# TASK-05: REST API сценариев (/api/scenarios)
# ==========================================================================
# --------------------------------------------------------------------------
# AC1: GET /api/scenarios — список с rules_count, без массивов правил
# --------------------------------------------------------------------------
class TestScenariosListAPI:
    async def test_list_with_rules_count_without_rules(self, client):
        await _create_target_api(client)
        await _create_scenario_api(client, name="A", rules=[_rule(), _rule(match_key="x")])
        await _create_scenario_api(client, name="B")
        resp = await client.get("/api/scenarios")
        assert resp.status_code == 200
        items = resp.json()
        assert [x["name"] for x in items] == ["A", "B"]  # ORDER BY id
        assert [x["rules_count"] for x in items] == [2, 0]  # агрегат COUNT
        # Форма — ScenarioListItem: правила в список не включаются.
        # ОБНОВЛЕНО при группировке сценариев (миграция 005): добавлен
        # section_id — список обязан отдавать привязку к секции сценариев.
        for x in items:
            assert "rules" not in x
            assert set(x) == {
                "id",
                "name",
                "description",
                "socket",
                "status",
                "is_base",
                "section_id",
                "rules_count",
                "created_at",
                "updated_at",
            }

    async def test_empty_list(self, client):
        resp = await client.get("/api/scenarios")
        assert resp.status_code == 200
        assert resp.json() == []


# --------------------------------------------------------------------------
# AC2/AC7: POST /api/scenarios — 200 + ScenarioDetail
# --------------------------------------------------------------------------
class TestScenarioCreateAPI:
    async def test_create_returns_detail_with_rules(self, client):
        """AC2: валидный документ создаёт сценарий (inactive) + правила."""
        await _create_target_api(client)
        resp = await client.post(
            "/api/scenarios",
            json={
                "name": "Miner Offline",
                "description": "Майнеры в offline",
                "socket": "WS1",
                "rules": [
                    _rule(
                        rule_type="set_path",
                        match_key="miners[0].status",
                        new_value="offline",
                        direction="response",
                    ),
                    _rule(match_key="hashrate",
                          new_value="0", value_type="number"),
                ],
            },
        )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["name"] == "Miner Offline"
        assert data["description"] == "Майнеры в offline"
        assert data["socket"] == "WS1"
        assert data["status"] == "inactive"
        # ScenarioDetail: правила с id и order_index по позиции массива.
        assert [r["order_index"] for r in data["rules"]] == [0, 1]
        assert [r["rule_type"]
                for r in data["rules"]] == ["set_path", "set_key"]
        assert all(isinstance(r["id"], int) for r in data["rules"])
        # Сохранённые правила видны в GET деталей.
        detail = (await client.get(f"/api/scenarios/{data['id']}")).json()
        assert [r["match_key"] for r in detail["rules"]] == [
            "miners[0].status",
            "hashrate",
        ]

    async def test_create_without_rules(self, client):
        """AC7: сценарий без правил создаётся и сохраняется (200)."""
        await _create_target_api(client)
        resp = await client.post("/api/scenarios", json={"name": "Empty", "socket": "WS1"})
        assert resp.status_code == 200, resp.text
        assert resp.json()["rules"] == []
        items = (await client.get("/api/scenarios")).json()
        assert items[0]["rules_count"] == 0


# --------------------------------------------------------------------------
# AC3: валидация — 422 (пустое имя / target / Literal) и 409 (дубль имени)
# --------------------------------------------------------------------------
class TestScenarioValidationAPI:
    async def test_empty_name_422(self, client):
        await _create_target_api(client)
        resp = await client.post("/api/scenarios", json={"name": "", "socket": "WS1"})
        assert resp.status_code == 422

    async def test_missing_target_422(self, client):
        resp = await client.post("/api/scenarios", json={"name": "X", "socket": "ghost"})
        assert resp.status_code == 422
        assert resp.json()["detail"] == "target not found"

    async def test_duplicate_name_409(self, client):
        await _create_target_api(client)
        await _create_scenario_api(client, name="Dup")
        resp = await client.post("/api/scenarios", json={"name": "Dup", "socket": "WS1"})
        assert resp.status_code == 409
        assert resp.json()["detail"] == "scenario name already exists"
        # Конфликт не создал второй сценарий.
        items = (await client.get("/api/scenarios")).json()
        assert len(items) == 1

    @pytest.mark.parametrize(
        ("field", "value"),
        [
            ("rule_type", "bad"),
            ("value_type", "bad"),
            ("direction", "bad"),
        ],
    )
    async def test_invalid_literals_422(self, client, field, value):
        await _create_target_api(client)
        resp = await client.post(
            "/api/scenarios",
            json={"name": "X", "socket": "WS1",
                  "rules": [_rule(**{field: value})]},
        )
        assert resp.status_code == 422


# --------------------------------------------------------------------------
# AC4: GET/PUT/DELETE /{id} при отсутствии id → 404
# --------------------------------------------------------------------------
class TestScenarioNotFoundAPI:
    async def test_get_missing_404(self, client):
        resp = await client.get("/api/scenarios/99999")
        assert resp.status_code == 404
        assert resp.json()["detail"] == "scenario not found"

    async def test_put_missing_404(self, client):
        await _create_target_api(client)
        resp = await client.put("/api/scenarios/99999", json={"name": "X", "socket": "WS1"})
        assert resp.status_code == 404

    async def test_delete_missing_404(self, client):
        resp = await client.delete("/api/scenarios/99999")
        assert resp.status_code == 404

    async def test_activate_missing_404(self, client):
        resp = await client.post("/api/scenarios/99999/activate")
        assert resp.status_code == 404

    async def test_deactivate_missing_404(self, client):
        resp = await client.post("/api/scenarios/99999/deactivate")
        assert resp.status_code == 404


# --------------------------------------------------------------------------
# AC5: PUT whole-document — замена правил, status не меняется; 409/422
# --------------------------------------------------------------------------
class TestScenarioPutAPI:
    async def test_put_replaces_rules_keeps_status(self, client):
        await _create_target_api(client)
        created = await _create_scenario_api(
            client, name="S", description="d1", rules=[_rule(match_key="old")]
        )
        assert (await client.post(f"/api/scenarios/{created['id']}/activate")).status_code == 200
        resp = await client.put(
            f"/api/scenarios/{created['id']}",
            json={
                "name": "S renamed",
                "description": "d2",
                "socket": "WS1",
                "rules": [_rule(match_key="new1"), _rule(match_key="new2")],
            },
        )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["name"] == "S renamed"
        assert data["description"] == "d2"
        assert data["status"] == "active"  # PUT status НЕ меняет
        assert [r["match_key"] for r in data["rules"]] == ["new1", "new2"]
        assert [r["order_index"] for r in data["rules"]] == [0, 1]
        # Старых правил больше нет (полная замена).
        conn = await database.get_db()
        assert (
            await conn.fetchval(
                "SELECT COUNT(*) FROM scenario_rules WHERE scenario_id = $1",
                created["id"],
            )
            == 2
        )

    async def test_put_duplicate_name_409(self, client):
        await _create_target_api(client)
        await _create_scenario_api(client, name="A")
        b = await _create_scenario_api(client, name="B")
        resp = await client.put(f"/api/scenarios/{b['id']}", json={"name": "A", "socket": "WS1"})
        assert resp.status_code == 409
        assert resp.json()["detail"] == "scenario name already exists"

    async def test_put_missing_target_422(self, client):
        await _create_target_api(client)
        created = await _create_scenario_api(client, name="S")
        resp = await client.put(
            f"/api/scenarios/{created['id']}", json={"name": "S", "socket": "ghost"}
        )
        assert resp.status_code == 422
        assert resp.json()["detail"] == "target not found"


# --------------------------------------------------------------------------
# DELETE /api/scenarios/{id} — {"ok": true}; затем 404
# --------------------------------------------------------------------------
class TestScenarioDeleteAPI:
    async def test_delete_ok_then_gone(self, client):
        await _create_target_api(client)
        created = await _create_scenario_api(client, name="S", rules=[_rule()])
        resp = await client.delete(f"/api/scenarios/{created['id']}")
        assert resp.status_code == 200
        assert resp.json() == {"ok": True}
        assert (await client.get(f"/api/scenarios/{created['id']}")).status_code == 404
        assert (await client.get("/api/scenarios")).json() == []
        # Правила удалены каскадом (FK ON DELETE CASCADE).
        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_rules") == 0


# --------------------------------------------------------------------------
# AC6: activate/deactivate идемпотентны — 200 + ScenarioDetail
# --------------------------------------------------------------------------
class TestScenarioToggleAPI:
    async def test_activate_idempotent(self, client):
        await _create_target_api(client)
        created = await _create_scenario_api(client, name="S", rules=[_rule()])
        first = await client.post(f"/api/scenarios/{created['id']}/activate")
        assert first.status_code == 200
        assert first.json()["status"] == "active"
        # Повторный вызов — 200 с тем же статусом.
        second = await client.post(f"/api/scenarios/{created['id']}/activate")
        assert second.status_code == 200
        assert second.json()["status"] == "active"
        assert second.json()["id"] == created["id"]
        # Ответ — ScenarioDetail с правилами.
        assert len(second.json()["rules"]) == 1

    async def test_deactivate_idempotent(self, client):
        await _create_target_api(client)
        created = await _create_scenario_api(client, name="S")
        # deactivate из inactive — тоже 200 (идемпотентно).
        first = await client.post(f"/api/scenarios/{created['id']}/deactivate")
        assert first.status_code == 200
        assert first.json()["status"] == "inactive"
        await client.post(f"/api/scenarios/{created['id']}/activate")
        back = await client.post(f"/api/scenarios/{created['id']}/deactivate")
        assert back.status_code == 200
        assert back.json()["status"] == "inactive"
        # Статус подтверждается GET деталей.
        detail = await client.get(f"/api/scenarios/{created['id']}")
        assert detail.json()["status"] == "inactive"


# --------------------------------------------------------------------------
# AC8: auth — при включённом API_TOKEN /api/scenarios защищён (арх. §11).
# Паттерн monkeypatch из test_phase0.py.
# --------------------------------------------------------------------------
class TestScenarioAuth:
    @pytest_asyncio.fixture
    async def auth_client(self):
        """Клиент с включённой аутентификацией (временно установленный токен)."""
        import app.main as main_mod

        original_api_token = main_mod.API_TOKEN
        main_mod.API_TOKEN = "test-secret-token"
        try:
            transport = httpx.ASGITransport(app=main_mod.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
                yield c
        finally:
            main_mod.API_TOKEN = original_api_token

    async def test_no_token_401(self, auth_client):
        resp = await auth_client.get("/api/scenarios")
        assert resp.status_code == 401
        assert resp.json() == {"detail": "unauthorized"}

    async def test_wrong_token_401(self, auth_client):
        resp = await auth_client.get(
            "/api/scenarios",
            headers={"Authorization": "Bearer wrong-token"},
        )
        assert resp.status_code == 401
        assert resp.json()["detail"] == "unauthorized"

    async def test_correct_token_200(self, auth_client):
        resp = await auth_client.get(
            "/api/scenarios",
            headers={"Authorization": "Bearer test-secret-token"},
        )
        assert resp.status_code == 200

    async def test_write_endpoints_protected(self, auth_client):
        """Запись и переключение статуса без токена тоже 401."""
        post = await auth_client.post("/api/scenarios", json={"name": "X", "socket": "WS1"})
        assert post.status_code == 401
        assert (
            await auth_client.put("/api/scenarios/1", json={"name": "X", "socket": "WS1"})
        ).status_code == 401
        assert (await auth_client.delete("/api/scenarios/1")).status_code == 401
        assert (await auth_client.post("/api/scenarios/1/activate")).status_code == 401
        assert (await auth_client.post("/api/scenarios/1/deactivate")).status_code == 401


# --------------------------------------------------------------------------
# AC9: эндпоинты сценариев в автогенерируемом OpenAPI (FR-M3)
# --------------------------------------------------------------------------
class TestScenarioOpenAPI:
    def test_endpoints_documented(self):
        spec = app.openapi()
        paths = spec["paths"]
        assert {"get", "post"} <= set(paths["/api/scenarios"])
        assert {"get", "put", "delete"} <= set(
            paths["/api/scenarios/{scenario_id}"])
        assert "post" in paths["/api/scenarios/{scenario_id}/activate"]
        assert "post" in paths["/api/scenarios/{scenario_id}/deactivate"]
        # Схемы запросов/ответов задокументированы (whole-document, ADR-006).
        schemas = spec["components"]["schemas"]
        assert "ScenarioIn" in schemas
        assert "ScenarioDetail" in schemas
        assert "ScenarioListItem" in schemas


# --------------------------------------------------------------------------
# TASK-06. Delivery активных сценариев аддону: мёрж в /api/internal/rules
# (арх. §6, FR-M4, ADR-001). Unit-тесты чистой функции
# apply_scenario_overrides (AC1–AC7) и integration-тесты эндпоинта (AC8–AC11).
# --------------------------------------------------------------------------
def _sr(**overrides) -> dict:
    """Строка правила сценария для unit-тестов apply_scenario_overrides."""
    payload = {
        "scenario_id": 1,
        "order_index": 0,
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


def _ws_settings(*sockets: str) -> list[dict]:
    """Строки settings для build_internal_rules в unit-тестах."""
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


def _base_scenario(scenario_id: int = 1, socket: str = "WS1") -> dict:
    """Строка базового сценария для unit-тестов (миграция 003: is_base)."""
    return {"id": scenario_id, "socket": socket, "is_base": True}


class TestApplyScenarioOverrides:
    """Unit: чистая функция apply_scenario_overrides (арх. §6.2, без БД)."""

    def test_user_scenario_overwrites_base_slot(self):
        """AC1: правило пользовательского сценария перезаписывает базовый слот."""
        grouped = build_internal_rules(_ws_settings("WS1"))
        scenarios = [_base_scenario(1), {"id": 2, "socket": "WS1"}]
        rules = [
            _sr(scenario_id=1, new_value="base", direction="response"),
            _sr(scenario_id=2, new_value="scenario", direction="response"),
        ]
        result = apply_scenario_overrides(grouped, scenarios, rules)
        assert result["WS1"]["response"]["set_keys"]["status"] == "scenario"

    def test_base_applied_before_user_even_with_larger_id(self):
        """Базовый сценарий применяется первым независимо от id (инвариант мёржа)."""
        grouped = build_internal_rules(_ws_settings("WS1"))
        # У базового id БОЛЬШЕ — без флага is_base он выиграл бы по id DESC.
        scenarios = [{"id": 1, "socket": "WS1"}, _base_scenario(2)]
        rules = [
            _sr(scenario_id=1, new_value="user", direction="response"),
            _sr(scenario_id=2, new_value="base", direction="response"),
        ]
        result = apply_scenario_overrides(grouped, scenarios, rules)
        assert result["WS1"]["response"]["set_keys"]["status"] == "user"

    def test_smaller_scenario_id_wins(self):
        """AC2: конфликт двух активных сценариев в слоте — выигрывает меньший id."""
        grouped = build_internal_rules(_ws_settings("WS1"))
        scenarios = [{"id": 1, "socket": "WS1"}, {"id": 2, "socket": "WS1"}]
        rules = [
            _sr(scenario_id=1, new_value="from_s1", direction="response"),
            _sr(scenario_id=2, new_value="from_s2", direction="response"),
        ]
        result = apply_scenario_overrides(grouped, scenarios, rules)
        assert result["WS1"]["response"]["set_keys"]["status"] == "from_s1"

    def test_larger_order_index_wins_within_scenario(self):
        """AC3: внутри сценария выигрывает больший order_index (вход вразнобой)."""
        grouped = build_internal_rules(_ws_settings("WS1"))
        rules = [
            _sr(order_index=1, new_value="second", direction="response"),
            _sr(order_index=0, new_value="first", direction="response"),
        ]
        result = apply_scenario_overrides(
            grouped, [{"id": 1, "socket": "WS1"}], rules)
        assert result["WS1"]["response"]["set_keys"]["status"] == "second"

    def test_disabled_rules_ignored(self):
        """AC4: правила с enabled=FALSE не учитываются."""
        grouped = build_internal_rules(_ws_settings("WS1"))
        rules = [
            _sr(new_value="on", direction="response"),
            # Выключенное правило с большим order_index не должно перезаписать.
            _sr(order_index=1, new_value="off",
                direction="response", enabled=False),
        ]
        result = apply_scenario_overrides(
            grouped, [{"id": 1, "socket": "WS1"}], rules)
        assert result["WS1"]["response"]["set_keys"]["status"] == "on"

    def test_scenario_without_enabled_rules_does_not_affect_payload(self):
        """AC5: сценарий без включённых правил не влияет на payload."""
        grouped = build_internal_rules(_ws_settings("WS1"))
        before = json.dumps(grouped, sort_keys=True)
        result = apply_scenario_overrides(
            grouped,
            [_base_scenario()],
            [_sr(enabled=False), _sr(order_index=1, enabled=False)],
        )
        assert json.dumps(result, sort_keys=True) == before

    def test_value_casting_parity(self):
        """AC6: кастинг value_type выполняется при мёрже (паритет со standalone)."""
        grouped = build_internal_rules(_ws_settings("WS1"))
        rules = [
            _sr(match_key="count", new_value="42",
                value_type="number", direction="response"),
            _sr(match_key="flag", new_value="true",
                value_type="boolean", direction="response"),
            _sr(
                match_key="cfg",
                new_value='{"a": 1}',
                value_type="json",
                direction="response",
            ),
        ]
        result = apply_scenario_overrides(
            grouped, [{"id": 1, "socket": "WS1"}], rules)
        slot = result["WS1"]["response"]["set_keys"]
        assert slot["count"] == 42 and isinstance(slot["count"], int)
        assert slot["flag"] is True
        assert slot["cfg"] == {"a": 1}

    def test_direction_distribution(self):
        """AC7: direction раскладывается в request/response/both как в build_internal_rules."""
        grouped = build_internal_rules(_ws_settings("WS1"))
        rules = [
            _sr(match_key="req", direction="request"),
            _sr(match_key="resp", direction="response"),
            _sr(match_key="shared", direction="both"),
        ]
        result = apply_scenario_overrides(
            grouped, [{"id": 1, "socket": "WS1"}], rules)
        assert result["WS1"]["request"]["set_keys"] == {
            "req": "offline", "shared": "offline"}
        assert result["WS1"]["response"]["set_keys"] == {
            "resp": "offline", "shared": "offline"}

    def test_missing_required_fields_skipped(self):
        """Пропуск правил с пустыми обязательными полями — как в build_internal_rules."""
        grouped = build_internal_rules(_ws_settings("WS1"))
        rules = [
            _sr(rule_type="set_key", match_key=None, direction="response"),
            _sr(rule_type="set_path", match_key="", direction="response"),
            _sr(rule_type="replace_value", match_key=None,
                match_value=None, direction="response"),
        ]
        result = apply_scenario_overrides(
            grouped, [{"id": 1, "socket": "WS1"}], rules)
        assert result["WS1"]["response"] == {
            "set_keys": {},
            "replace_values": {},
            "set_paths": {},
            "body": None,
        }

    def test_missing_bucket_is_keyerror(self):
        """ARCH-010: без защитного setdefault отсутствующий сокет — KeyError."""
        grouped = build_internal_rules(_ws_settings("WS1"))
        with pytest.raises(KeyError):
            apply_scenario_overrides(
                grouped, [{"id": 1, "socket": "GHOST"}], [_sr()])


class TestInternalRulesScenarioDelivery:
    """Integration: GET /api/internal/rules с активными сценариями (арх. §6.1)."""

    async def test_no_scenarios_payload_byte_identical(self, client):
        """AC8/R2: сценариев нет → payload побайтово идентичен build_internal_rules."""
        await _create_target_api(client, "WS1")

        resp = await client.get("/api/internal/rules")
        assert resp.status_code == 200

        pool = await _pool()
        expected = build_internal_rules(await crud.list_settings(pool))
        assert resp.json() == expected
        # Побайтовая идентичность: сериализация FastAPI (JSONResponse) совпадает.
        rendered = json.dumps(
            expected, ensure_ascii=False, allow_nan=False, indent=None, separators=(",", ":")
        )
        assert resp.content == rendered.encode("utf-8")

    async def test_active_scenario_rules_in_payload(self, client):
        """AC9: правила активного сценария в payload той же цели в той же структуре."""
        await _create_target_api(client, "WS1")
        # Базовая подмена живёт в активном сценарии (миграция 003).
        base = await _create_scenario_api(
            client, name="Base", rules=[_rule(match_key="a", new_value="b")]
        )
        activate_base = await client.post(f"/api/scenarios/{base['id']}/activate")
        assert activate_base.status_code == 200
        created = await _create_scenario_api(
            client,
            name="Miner Offline",
            rules=[
                _rule(
                    rule_type="set_path",
                    match_key="miners[0].status",
                    new_value="offline",
                    direction="response",
                ),
                _rule(
                    match_key="hashrate", new_value="0", value_type="number", direction="response"
                ),
            ],
        )
        activate = await client.post(f"/api/scenarios/{created['id']}/activate")
        assert activate.status_code == 200

        grouped = (await client.get("/api/internal/rules")).json()
        bucket = grouped["WS1"]
        # Та же схлопнутая структура: метаданные цели не изменены.
        assert bucket["url_match"] == "/ws/test"
        assert bucket["kind"] == "ws"
        # Правила сценария присутствуют в бакете цели.
        assert bucket["response"]["set_paths"]["miners[0].status"] == "offline"
        # кастинг number
        assert bucket["response"]["set_keys"]["hashrate"] == 0
        # Правило базового сценария осталось в том же бакете (direction=both).
        assert bucket["request"]["set_keys"]["a"] == "b"
        assert bucket["response"]["set_keys"]["a"] == "b"

    async def test_deactivate_removes_scenario_rules(self, client):
        """AC10: после deactivate правила сценария исчезают из payload."""
        await _create_target_api(client, "WS1")
        base = await _create_scenario_api(
            client, name="Base", rules=[_rule(match_key="a", new_value="b")]
        )
        await client.post(f"/api/scenarios/{base['id']}/activate")
        created = await _create_scenario_api(
            client,
            name="S",
            rules=[
                _rule(
                    rule_type="set_path",
                    match_key="x.y",
                    new_value="1",
                    value_type="number",
                    direction="response",
                )
            ],
        )
        await client.post(f"/api/scenarios/{created['id']}/activate")
        active_payload = (await client.get("/api/internal/rules")).json()
        assert active_payload["WS1"]["response"]["set_paths"] == {"x.y": 1}

        deactivate = await client.post(f"/api/scenarios/{created['id']}/deactivate")
        assert deactivate.status_code == 200
        resp = await client.get("/api/internal/rules")
        assert resp.status_code == 200
        # Осталась только подмена базового сценария: payload как без «S».
        pool = await _pool()
        scenarios, rules = await crud.list_active_scenarios_with_rules(pool)
        expected = apply_scenario_overrides(
            build_internal_rules(await crud.list_settings(pool)), scenarios, rules
        )
        assert resp.json() == expected
        assert resp.json()["WS1"]["response"]["set_paths"] == {}

    async def test_inactive_scenario_not_in_payload(self, client):
        """AC11: неактивный сценарий в payload не попадает."""
        await _create_target_api(client, "WS1")
        await _create_scenario_api(
            client, name="Idle", rules=[_rule(match_key="flag", new_value="on")]
        )
        grouped = (await client.get("/api/internal/rules")).json()
        # direction=both: ни в request, ни в response правила не появились.
        assert grouped["WS1"]["request"]["set_keys"] == {}
        assert grouped["WS1"]["response"]["set_keys"] == {}
        assert grouped["WS1"]["response"]["body"] is None
