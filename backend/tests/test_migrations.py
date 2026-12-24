"""
Тесты версионированных миграций БД и схемы сценариев (TASK-01).

Проверяют механизм миграций (арх. §5, ADR-005) и DDL сценариев (арх. §4.1):
идемпотентность init_db(), реестр версий, сохранность легаси-данных,
FK-семантику (CASCADE), UNIQUE имени и аддитивность изменений
в database.py. Миграция 003 удалила standalone rules: цель со сценариями
теперь удаляется каскадом (бывший RESTRICT отменён).
"""

import inspect

import asyncpg
import pytest

from app import database

pytestmark = pytest.mark.asyncio


# --------------------------------------------------------------------------
# Вспомогательные
# --------------------------------------------------------------------------
async def _count(table: str) -> int:
    conn = await database.get_db()
    return await conn.fetchval(f"SELECT COUNT(*) FROM {table}")


async def _create_target(socket: str, url_match: str = "/ws/test") -> None:
    conn = await database.get_db()
    await conn.execute(
        "INSERT INTO settings (socket, url_match) VALUES ($1, $2)",
        socket,
        url_match,
    )


async def _create_scenario(name: str, socket: str) -> int:
    conn = await database.get_db()
    return await conn.fetchval(
        "INSERT INTO scenarios (name, socket) VALUES ($1, $2) RETURNING id",
        name,
        socket,
    )


async def _create_scenario_rule(scenario_id: int, order_index: int = 0) -> int:
    conn = await database.get_db()
    return await conn.fetchval(
        "INSERT INTO scenario_rules (scenario_id, rule_type, new_value, order_index) "
        "VALUES ($1, 'set_key', '42', $2) RETURNING id",
        scenario_id,
        order_index,
    )


# --------------------------------------------------------------------------
# AC1: идемпотентность init_db()
# --------------------------------------------------------------------------
class TestMigrationIdempotency:
    async def test_init_db_twice_is_safe_and_registry_not_duplicated(self):
        """Повторный вызов init_db() (дважды подряд) не падает и не
        дублирует записи в schema_migrations.

        ОБНОВЛЕНО в TASK-002 (К-3, PY-п.29): в MIGRATIONS добавлена версия 2
        ``sections``; при консолидации подмены — версия 3 ``rules_to_scenarios``;
        при переименовании целей — версия 4 ``target_rename_cascade``;
        при группировке сценариев — версия 5 ``scenario_sections``;
        вложенные секции — версия 6 ``nested_sections``.
        Тест НЕ удалён и НЕ ослаблен: проверяется нормативное «множество
        версий = {1, 2, 3, 4, 5, 6}, дублей нет, каждая версия встречается ровно
        один раз» плюс соответствие версий именам миграций.
        """
        # fresh_db уже выполнил init_db() один раз; два вызова ниже —
        # повторные применения поверх существующей схемы.
        await database.init_db()
        await database.init_db()

        conn = await database.get_db()
        rows = await conn.fetch("SELECT version, name FROM schema_migrations ORDER BY version")
        versions = [row["version"] for row in rows]
        # Множество версий ровно {1, 2, 3, 4, 5, 6}.
        assert set(versions) == {1, 2, 3, 4, 5, 6}
        # Дублей нет: каждая версия встречается ровно один раз.
        assert len(versions) == len(set(versions))
        assert versions == [1, 2, 3, 4, 5, 6]
        # Имена миграций соответствуют версиям.
        assert {row["version"]: row["name"] for row in rows} == {
            1: "scenarios",
            2: "sections",
            3: "rules_to_scenarios",
            4: "target_rename_cascade",
            5: "scenario_sections",
            6: "nested_sections",
        }


# --------------------------------------------------------------------------
# AC2: таблицы и реестр версий существуют
# --------------------------------------------------------------------------
class TestScenarioSchemaCreated:
    async def test_scenario_tables_exist(self):
        """После init_db() таблицы scenarios/scenario_rules/schema_migrations
        существуют."""
        conn = await database.get_db()
        for table in ("scenarios", "scenario_rules", "schema_migrations"):
            exists = await conn.fetchval("SELECT to_regclass($1) IS NOT NULL", table)
            assert exists, f"таблица {table} не создана"

    async def test_scenario_indexes_exist(self):
        """Индексы из DDL миграции 001 созданы."""
        conn = await database.get_db()
        for index in ("idx_scenarios_status", "idx_scenario_rules_scenario"):
            exists = await conn.fetchval("SELECT to_regclass($1) IS NOT NULL", index)
            assert exists, f"индекс {index} не создан"

    async def test_registry_contains_version_1(self):
        """В реестре миграций присутствует версия 1 ('scenarios')."""
        conn = await database.get_db()
        row = await conn.fetchrow(
            "SELECT version, name, applied_at FROM schema_migrations WHERE version = 1"
        )
        assert row is not None
        assert row["name"] == "scenarios"
        assert row["applied_at"] is not None


# --------------------------------------------------------------------------
# AC3: легаси-данные не затрагиваются; таблица rules не воскрешается
# --------------------------------------------------------------------------
class TestLegacyDataPreserved:
    async def test_legacy_rows_survive_repeated_init_db(self):
        """Заполнить легаси-таблицы → init_db → данные на месте.

        ОБНОВЛЕНО при консолидации подмены: таблица rules удалена миграцией
        003, вместо неё проверяется сохранность settings/logs/messages и
        отсутствие повторного создания rules (Variant B: блоки rules удалены
        из SCHEMA/_migrate).
        """
        conn = await database.get_db()
        await conn.execute(
            "INSERT INTO settings (socket, url_match) VALUES ($1, $2)",
            "Legacy WS",
            "/legacy",
        )
        await conn.execute("INSERT INTO logs (socket) VALUES ($1)", "Legacy WS")
        await conn.execute(
            "INSERT INTO messages (name, raw_json, edited_json) VALUES ($1, '{}', '{}')",
            "legacy msg",
        )

        # Повторный init_db применяет миграции поверх существующих данных.
        await database.init_db()

        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM settings") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM logs") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM messages") == 1
        assert (
            await conn.fetchval("SELECT socket FROM settings WHERE socket = $1", "Legacy WS")
            == "Legacy WS"
        )
        # rules НЕ пересоздаётся ни SCHEMA, ни _migrate, ни миграциями.
        assert await conn.fetchval("SELECT to_regclass('public.rules')") is None


# --------------------------------------------------------------------------
# AC4: CASCADE — удаление сценария удаляет его правила
# --------------------------------------------------------------------------
class TestScenarioRulesCascade:
    async def test_delete_scenario_cascades_to_scenario_rules(self):
        """FK ON DELETE CASCADE: удаление строки из scenarios удаляет её
        scenario_rules."""
        await _create_target("WS1")
        scen_id = await _create_scenario("Cascade", "WS1")
        await _create_scenario_rule(scen_id, order_index=0)
        await _create_scenario_rule(scen_id, order_index=1)

        conn = await database.get_db()
        assert (
            await conn.fetchval(
                "SELECT COUNT(*) FROM scenario_rules WHERE scenario_id = $1", scen_id
            )
            == 2
        )
        await conn.execute("DELETE FROM scenarios WHERE id = $1", scen_id)
        assert (
            await conn.fetchval(
                "SELECT COUNT(*) FROM scenario_rules WHERE scenario_id = $1", scen_id
            )
            == 0
        )


# --------------------------------------------------------------------------
# AC5: UNIQUE имени сценария
# --------------------------------------------------------------------------
class TestScenarioNameUnique:
    async def test_duplicate_scenario_name_rejected(self):
        """Второй INSERT с тем же name отклоняется БД (UniqueViolationError)."""
        await _create_target("WS1")
        await _create_scenario("Dup", "WS1")
        with pytest.raises(asyncpg.UniqueViolationError):
            await _create_scenario("Dup", "WS1")


# --------------------------------------------------------------------------
# AC6: FK CASCADE — удаление цели удаляет её сценарии и правила (миграция 003)
# --------------------------------------------------------------------------
class TestTargetDeleteCascade:
    async def test_delete_target_cascades_to_scenarios_and_rules(self):
        """Удаление settings.socket каскадно удаляет сценарии цели и их
        правила; логи цели сохраняются (история трафика не привязана FK).

        ОБНОВЛЕНО при консолидации подмены: прежний RESTRICT (ADR-004)
        отменён миграцией 003 — защита 409 заменена каскадом.
        """
        await _create_target("WS1")
        scen_id = await _create_scenario("Cascaded", "WS1")
        await _create_scenario_rule(scen_id, order_index=0)
        await _create_scenario_rule(scen_id, order_index=1)
        conn = await database.get_db()
        await conn.execute("INSERT INTO logs (socket) VALUES ($1)", "WS1")

        await conn.execute("DELETE FROM settings WHERE socket = $1", "WS1")

        assert await _count("scenarios") == 0
        assert await _count("scenario_rules") == 0
        assert await conn.fetchval("SELECT COUNT(*) FROM logs WHERE socket = 'WS1'") == 1


# --------------------------------------------------------------------------
# AC7 (часть): fresh_db чистит новые таблицы в FK-корректном порядке
# --------------------------------------------------------------------------
class TestFreshDbCleansScenarioTables:
    async def test_cleanup_step1_populate_scenario_tables(self):
        """Создаём данные в новых таблицах — fresh_db обязан очистить их
        после теста (иначе следующий тест увидит остатки)."""
        await _create_target("WS1")
        scen_id = await _create_scenario("Cleanup", "WS1")
        await _create_scenario_rule(scen_id)
        assert await _count("scenarios") == 1
        assert await _count("scenario_rules") == 1

    async def test_cleanup_step2_tables_are_empty(self):
        """Если бы порядок очистки нарушал FK (родители раньше детей),
        DELETE упал бы и данные остались бы."""
        assert await _count("scenario_rules") == 0
        assert await _count("scenarios") == 0
        assert await _count("settings") == 0


# --------------------------------------------------------------------------
# AC8: SCHEMA и _migrate() не изменены (только добавления); после миграции 003
# в них нет блоков таблицы rules (Variant B — иначе DROP откатывался бы).
# --------------------------------------------------------------------------
class TestLegacySchemaCodeFrozen:
    async def test_schema_constant_has_no_scenario_objects(self):
        """SCHEMA описывает только легаси-таблицы."""
        assert "scenario" not in database.SCHEMA
        assert "schema_migrations" not in database.SCHEMA

    async def test_migrate_function_has_no_scenario_objects(self):
        """_migrate() не упоминает объекты сценариев/реестра."""
        source = inspect.getsource(database._migrate)
        assert "scenario" not in source
        assert "schema_migrations" not in source

    async def test_schema_and_migrate_have_no_rules_blocks(self):
        """Блоки rules удалены из SCHEMA/_migrate (миграция 003, Variant B)."""
        assert "rules" not in database.SCHEMA
        assert "rules" not in inspect.getsource(database._migrate)


# --------------------------------------------------------------------------
# Миграция 006: вложенные секции (parent_id, self-FK ON DELETE SET NULL)
# --------------------------------------------------------------------------
class TestNestedSectionsSchema:
    async def test_parent_id_columns_indexes_and_fk_set_null(self):
        """parent_id nullable, FK ON DELETE SET NULL ('n'), индексы созданы."""
        conn = await database.get_db()
        for table, index, fk_name in (
            ("sections", "idx_sections_parent", "sections_parent_id_fkey"),
            (
                "scenario_sections",
                "idx_scenario_sections_parent",
                "scenario_sections_parent_id_fkey",
            ),
        ):
            nullable = await conn.fetchval(
                "SELECT is_nullable FROM information_schema.columns "
                "WHERE table_name = $1 AND column_name = 'parent_id'",
                table,
            )
            assert nullable == "YES", f"{table}.parent_id не создан"
            exists = await conn.fetchval("SELECT to_regclass($1) IS NOT NULL", index)
            assert exists, f"индекс {index} не создан"
            row = await conn.fetchrow(
                "SELECT confdeltype::text AS del FROM pg_constraint WHERE conname = $1",
                fk_name,
            )
            assert row is not None, f"FK {fk_name} не создан"
            assert row["del"] == "n", f"FK {fk_name} должен быть ON DELETE SET NULL"

    async def test_delete_parent_promotes_children_without_losing_data(self):
        """Удаление родителя поднимает дочерние секции наверх (SET NULL)."""
        conn = await database.get_db()
        parent = await conn.fetchval(
            "INSERT INTO sections (name, order_index) VALUES ('QA', 0) RETURNING id"
        )
        child = await conn.fetchval(
            "INSERT INTO sections (name, order_index, parent_id) VALUES ('Page', 1, $1) RETURNING id",
            parent,
        )
        await conn.execute(
            "INSERT INTO settings (socket, url_match, section_id) VALUES ('WS1', '/ws1', $1)",
            child,
        )
        await conn.execute("DELETE FROM sections WHERE id = $1", parent)
        assert await conn.fetchval("SELECT COUNT(*) FROM sections") == 1
        assert await conn.fetchval("SELECT parent_id FROM sections WHERE id = $1", child) is None
        assert await conn.fetchval("SELECT section_id FROM settings WHERE socket = 'WS1'") == child
