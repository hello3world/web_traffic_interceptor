"""Консолидация подмены: атрибуция матчей и сохранность счётчиков.

Правило атрибуции (миграция 003, утверждено владельцем): лог с
changed_paths инкрементит match_count ВСЕХ enabled-правил set_path/set_body
ВО ВСЕХ активных сценариях цели; direction игнорируется (паритет с легаси).
set_body матчится маркером «__body__».

Whole-document PUT (ADR-006) пересоздаёт правила, но диагностика матчей
переживает пересоздание: снимок по ключу идентичности
(rule_type, match_key, match_value, direction), дубли суммируются,
восстановленные значения получает первое правило в новом порядке.

ensure_base_scenario: идемпотентный контейнер «Базовые правила · {цель}»
(is_base, active), суффикс при коллизии имени, статус существующего
базового сценария не меняется.
"""

import pathlib

import pytest

from app import crud, database
from app.models import LogIn, ScenarioIn

pytestmark = pytest.mark.asyncio


# --------------------------------------------------------------------------
# Вспомогательные
# --------------------------------------------------------------------------
async def _target(socket: str = "WS1") -> None:
    conn = await database.get_db()
    await conn.execute(
        "INSERT INTO settings (socket, url_match) VALUES ($1, $2)", socket, "/ws/test"
    )


def _rule(**overrides) -> dict:
    payload = {
        "rule_type": "set_path",
        "match_key": "x",
        "match_value": None,
        "new_value": "1",
        "value_type": "number",
        "direction": "both",
        "enabled": True,
    }
    payload.update(overrides)
    return payload


async def _scenario(name: str, rules: list[dict], socket: str = "WS1", active: bool = True) -> dict:
    pool = await database.get_db()
    created = await crud.create_scenario(pool, ScenarioIn(name=name, socket=socket, rules=rules))
    if active:
        await crud.set_scenario_status(pool, created["id"], "active")
    return created


async def _log(socket: str = "WS1", changed_paths: list[str] | None = None, **kw) -> None:
    pool = await database.get_db()
    await crud.insert_log(
        pool,
        LogIn(socket=socket, changed=True, changed_paths=changed_paths, **kw),
    )


async def _counters(scenario_id: int) -> list[tuple]:
    conn = await database.get_db()
    rows = await conn.fetch(
        "SELECT match_key, match_count, last_match_at FROM scenario_rules "
        "WHERE scenario_id = $1 ORDER BY order_index",
        scenario_id,
    )
    return [(r["match_key"], r["match_count"], r["last_match_at"]) for r in rows]


# --------------------------------------------------------------------------
# Атрибуция матчей: все совпавшие правила всех активных сценариев
# --------------------------------------------------------------------------
class TestMatchAttribution:
    async def test_all_matching_rules_across_active_scenarios(self):
        """Совпавший путь инкрементит правила ОБЕИХ активных сценариев."""
        await _target()
        first = await _scenario("A", [_rule(new_value="1")])
        second = await _scenario("B", [_rule(new_value="2")])

        await _log(changed_paths=["x"])

        for scenario in (first, second):
            counters = await _counters(scenario["id"])
            assert counters[0][1] == 1
            assert counters[0][2] is not None

    async def test_inactive_scenario_excluded(self):
        await _target()
        active = await _scenario("A", [_rule()])
        idle = await _scenario("Idle", [_rule()], active=False)

        await _log(changed_paths=["x"])

        assert (await _counters(active["id"]))[0][1] == 1
        assert (await _counters(idle["id"]))[0][1] == 0

    async def test_disabled_rule_excluded(self):
        await _target()
        scenario = await _scenario("A", [_rule(), _rule(match_key="x", enabled=False)])

        await _log(changed_paths=["x"])

        counters = await _counters(scenario["id"])
        assert counters[0][1] == 1
        assert counters[1][1] == 0

    async def test_body_marker(self):
        """set_body матчится маркером «__body__», set_path — нет."""
        await _target()
        scenario = await _scenario(
            "A",
            [
                _rule(
                    rule_type="set_body", match_key=None, new_value='{"a": 1}', value_type="json"
                ),
                _rule(match_key="__body__"),
            ],
        )

        await _log(changed_paths=["__body__"])

        counters = await _counters(scenario["id"])
        assert counters[0][1] == 1  # set_body
        assert counters[1][1] == 1  # set_path с путём «__body__» — тоже совпал

    async def test_body_not_matched_by_regular_path(self):
        """Обычный путь не инкрементит set_body."""
        await _target()
        scenario = await _scenario(
            "A", [_rule(rule_type="set_body", match_key=None,
                        new_value="{}", value_type="json")]
        )

        await _log(changed_paths=["x"])

        assert (await _counters(scenario["id"]))[0][1] == 0

    async def test_direction_ignored(self):
        """direction правила не влияет на атрибуцию (паритет с легаси)."""
        await _target()
        scenario = await _scenario("A", [_rule(direction="request")])

        await _log(changed_paths=["x"], event="response")

        assert (await _counters(scenario["id"]))[0][1] == 1

    async def test_other_socket_unaffected(self):
        await _target("WS1")
        await _target("WS2")
        other = await _scenario("Other", [_rule()], socket="WS2")

        await _log(socket="WS1", changed_paths=["x"])

        assert (await _counters(other["id"]))[0][1] == 0

    async def test_no_changed_paths_no_increment(self):
        await _target()
        scenario = await _scenario("A", [_rule()])

        await _log(changed_paths=None)

        assert (await _counters(scenario["id"]))[0][1] == 0

    async def test_duplicate_paths_counted_once(self):
        """Дубли в changed_paths схлопываются: +1, а не +2."""
        await _target()
        scenario = await _scenario("A", [_rule()])

        await _log(changed_paths=["x", "x"])

        assert (await _counters(scenario["id"]))[0][1] == 1


# --------------------------------------------------------------------------
# Сохранность счётчиков при whole-document PUT (ADR-006)
# --------------------------------------------------------------------------
class TestCounterPreservationOnPut:
    async def test_counters_survive_put(self):
        """PUT пересоздаёт правила, но match_count/last_match_at сохраняются."""
        await _target()
        scenario = await _scenario("A", [_rule()])
        await _log(changed_paths=["x"])
        await _log(changed_paths=["x"])
        before = await _counters(scenario["id"])
        assert before[0][1] == 2

        pool = await database.get_db()
        updated = await crud.update_scenario(
            pool,
            scenario["id"],
            ScenarioIn(name="A", socket="WS1", rules=[_rule(new_value="99")]),
        )

        assert updated is not None
        after = await _counters(scenario["id"])
        assert after[0][1] == 2
        assert after[0][2] == before[0][2]
        # Значение правила обновилось — идентичность не включает new_value.
        assert updated["rules"][0]["new_value"] == "99"

    async def test_changed_identity_resets_counter(self):
        """Правило с другим match_key начинает диагностику с нуля."""
        await _target()
        scenario = await _scenario("A", [_rule(match_key="x")])
        await _log(changed_paths=["x"])

        pool = await database.get_db()
        await crud.update_scenario(
            pool, scenario["id"], ScenarioIn(
                name="A", socket="WS1", rules=[_rule(match_key="y")])
        )

        assert (await _counters(scenario["id"]))[0][1] == 0

    async def test_duplicates_summed_first_by_order_gets_them(self):
        """Дубли: счётчики суммируются, получает первое правило в порядке."""
        await _target()
        scenario = await _scenario("A", [_rule(), _rule()])
        for _ in range(5):
            await _log(changed_paths=["x"])
        # Оба дубля получили по 5 (атрибуция — всем совпавшим).
        assert [c[1] for c in await _counters(scenario["id"])] == [5, 5]

        pool = await database.get_db()
        await crud.update_scenario(
            pool, scenario["id"], ScenarioIn(
                name="A", socket="WS1", rules=[_rule(), _rule()])
        )

        # SUM(5, 5) = 10 → первому по order_index, второй с нулём.
        assert [c[1] for c in await _counters(scenario["id"])] == [10, 0]

    async def test_new_rule_starts_zero(self):
        await _target()
        scenario = await _scenario("A", [_rule(match_key="x")])
        await _log(changed_paths=["x"])

        pool = await database.get_db()
        await crud.update_scenario(
            pool,
            scenario["id"],
            ScenarioIn(name="A", socket="WS1", rules=[
                       _rule(match_key="x"), _rule(match_key="y")]),
        )

        counters = await _counters(scenario["id"])
        assert counters[0][1] == 1
        assert counters[1][1] == 0
        assert counters[1][2] is None


# --------------------------------------------------------------------------
# ensure_base_scenario: контейнер мигрированных правил
# --------------------------------------------------------------------------
class TestEnsureBaseScenario:
    async def test_creates_active_base_with_canonical_name(self):
        await _target()
        pool = await database.get_db()
        base_id = await crud.ensure_base_scenario(pool, "WS1")
        conn = await database.get_db()
        row = await conn.fetchrow("SELECT * FROM scenarios WHERE id = $1", base_id)
        assert row["name"] == "Базовые правила · WS1"
        assert row["is_base"] is True
        assert row["status"] == "active"
        assert row["socket"] == "WS1"

    async def test_idempotent(self):
        await _target()
        pool = await database.get_db()
        first = await crud.ensure_base_scenario(pool, "WS1")
        second = await crud.ensure_base_scenario(pool, "WS1")
        assert first == second
        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM scenarios") == 1

    async def test_name_collision_gets_suffix(self):
        """Имя занято пользовательским сценарием → суффикс « (2)»."""
        await _target()
        await _scenario("Базовые правила · WS1", [], active=False)
        pool = await database.get_db()
        base_id = await crud.ensure_base_scenario(pool, "WS1")
        conn = await database.get_db()
        name = await conn.fetchval("SELECT name FROM scenarios WHERE id = $1", base_id)
        assert name == "Базовые правила · WS1 (2)"

    async def test_missing_target_raises(self):
        pool = await database.get_db()
        with pytest.raises(crud.ScenarioTargetMissingError):
            await crud.ensure_base_scenario(pool, "GHOST")

    async def test_existing_deactivated_base_keeps_status(self):
        """Выключение базового сценария — выбор пользователя; ensure не включает."""
        await _target()
        pool = await database.get_db()
        base_id = await crud.ensure_base_scenario(pool, "WS1")
        await crud.set_scenario_status(pool, base_id, "inactive")

        again = await crud.ensure_base_scenario(pool, "WS1")

        assert again == base_id
        conn = await database.get_db()
        status = await conn.fetchval("SELECT status FROM scenarios WHERE id = $1", base_id)
        assert status == "inactive"


# --------------------------------------------------------------------------
# UI-гард: редактор сценария рисует правила сразу при открытии
# --------------------------------------------------------------------------
SCENARIOS_JS = (
    pathlib.Path(__file__).resolve().parent.parent /
    "static" / "modules" / "scenarios.js"
)


class TestScenarioEditorRender:
    """Регрессия 2.0.0: черновик правил виден СРАЗУ при открытии редактора.

    buildBody() создаёт пустые контейнеры, строки рисует renderRulesSection().
    Без вызова из buildModal() редактор открывался с пустым списком правил до
    первого клика, а смена языка стирала список у открытого редактора. В 2.0.0
    это единственное место, где правила видны и правятся (вкладка «Правила»
    удалена). DOM-тестов в проекте нет (node --test — только чистые модули),
    поэтому гард текстовый — как паритет i18n в test_sections.py.
    """

    async def test_build_modal_renders_rules_section(self):
        source = SCENARIOS_JS.read_text(encoding="utf-8")
        body = source.split("function buildModal() {", 1)[1].split("\n}", 1)[0]
        assert "renderRulesSection();" in body, "buildModal обязан рисовать черновик правил"
