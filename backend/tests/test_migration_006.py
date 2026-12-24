"""Миграция 006 (nested_sections): вложенные секции целей и сценариев.

Тестовая БД уже мигрирована фикстурой fresh_db, поэтому состояние «до 006»
восстанавливается вручную: колонки parent_id удаляются, затем SQL миграции 006
выполняется напрямую из database.MIGRATIONS — в одной транзакции, как init_db().

Каноны:
* parent_id — nullable self-FK ON DELETE SET NULL: удаление родителя поднимает
  дочерние секции на верхний уровень, НЕ удаляя их и не снимая привязки целей
  и сценариев;
* миграция аддитивна: существующие секции остаются верхнеуровневыми
  (parent_id IS NULL), данные всех таблиц не теряются;
* повторный прогон идемпотентен (IF NOT EXISTS).

Фикстура _restore_006_after_test обязательна: fresh_db чистит только СТРОКИ,
поэтому тест, удаливший колонки, иначе сломал бы схему следующим тестам.
"""

import asyncpg
import pytest
import pytest_asyncio

from app import database

pytestmark = pytest.mark.asyncio


# --------------------------------------------------------------------------
# Вспомогательные
# --------------------------------------------------------------------------
def _sql_006() -> str:
    for version, _name, sql in database.MIGRATIONS:
        if version == 6:
            return sql
    raise AssertionError("миграция 006 отсутствует в MIGRATIONS")


async def _run_006() -> None:
    """Выполнить SQL 006 одной транзакцией — как это делает init_db()."""
    pool = await database.get_db()
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute(_sql_006())


async def _drop_006_objects() -> None:
    """Вернуть состояние «до 006»: убрать parent_id (индекс и FK уйдут с ним)."""
    pool = await database.get_db()
    async with pool.acquire() as conn:
        await conn.execute("ALTER TABLE sections DROP COLUMN IF EXISTS parent_id")
        await conn.execute("ALTER TABLE scenario_sections DROP COLUMN IF EXISTS parent_id")


async def _fk_delete_action(name: str) -> str:
    """confdeltype FK: 'n' = ON DELETE SET NULL."""
    pool = await database.get_db()
    row = await pool.fetchrow(
        "SELECT confdeltype::text AS del FROM pg_constraint WHERE conname = $1", name
    )
    assert row is not None, f"FK {name} не найден"
    return row["del"]


@pytest_asyncio.fixture(autouse=True)
async def _restore_006_after_test():
    """Гарантировать схему состояния «после 006» после каждого теста файла."""
    yield
    await _run_006()


# --------------------------------------------------------------------------
# Реестр: версия 6 добавлена append-only, имя нормативное
# --------------------------------------------------------------------------
class TestMigration006Registry:
    async def test_registry_contains_version_6(self):
        conn = await database.get_db()
        row = await conn.fetchrow(
            "SELECT version, name, applied_at FROM schema_migrations WHERE version = 6"
        )
        assert row is not None
        assert row["name"] == "nested_sections"
        assert row["applied_at"] is not None


# --------------------------------------------------------------------------
# DDL: колонки, индексы, self-FK SET NULL
# --------------------------------------------------------------------------
class TestMigration006Schema:
    async def test_parent_columns_indexes_and_fk_set_null(self):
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
            assert await _fk_delete_action(fk_name) == "n"

    async def test_delete_parent_promotes_children(self):
        """ON DELETE SET NULL: дочерние секции сценариев поднимаются наверх."""
        conn = await database.get_db()
        parent = await conn.fetchval(
            "INSERT INTO scenario_sections (name, order_index) VALUES ('Parent', 0) RETURNING id"
        )
        child = await conn.fetchval(
            "INSERT INTO scenario_sections (name, order_index, parent_id) "
            "VALUES ('Child', 1, $1) RETURNING id",
            parent,
        )
        await conn.execute("DELETE FROM scenario_sections WHERE id = $1", parent)
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_sections") == 1
        assert (
            await conn.fetchval("SELECT parent_id FROM scenario_sections WHERE id = $1", child)
            is None
        )

    async def test_unknown_parent_rejected_by_fk(self):
        conn = await database.get_db()
        with pytest.raises(asyncpg.ForeignKeyViolationError):
            await conn.execute(
                "INSERT INTO sections (name, order_index, parent_id) VALUES ('Orphan', 0, 999999)"
            )


# --------------------------------------------------------------------------
# Обратная совместимость: данные не теряются, привязки целы, повтор безопасен
# --------------------------------------------------------------------------
class TestMigration006Compat:
    async def test_existing_rows_survive_migration_as_top_level(self):
        """Секции и привязки, созданные ДО 006, переживают миграцию."""
        conn = await database.get_db()
        await conn.execute("INSERT INTO settings (socket, url_match) VALUES ('WS1', '/ws1')")
        section_id = await conn.fetchval(
            "INSERT INTO sections (name, order_index) VALUES ('Auth', 0) RETURNING id"
        )
        await conn.execute("UPDATE settings SET section_id = $1 WHERE socket = 'WS1'", section_id)
        ss_id = await conn.fetchval(
            "INSERT INTO scenario_sections (name, order_index) VALUES ('Group', 0) RETURNING id"
        )
        scenario_id = await conn.fetchval(
            "INSERT INTO scenarios (name, socket, status, section_id) "
            "VALUES ('S1', 'WS1', 'active', $1) RETURNING id",
            ss_id,
        )
        await conn.execute(
            "INSERT INTO scenario_rules (scenario_id, order_index, rule_type, match_key, new_value) "
            "VALUES ($1, 0, 'set_key', 'status', 'offline')",
            scenario_id,
        )
        await conn.execute(
            "INSERT INTO messages (name, socket, raw_json, edited_json) "
            "VALUES ('M1', 'WS1', '{}', '{}')"
        )
        await conn.execute("INSERT INTO logs (socket) VALUES ('WS1')")

        # Состояние «до 006» → применение миграции поверх заполненной БД.
        await _drop_006_objects()
        await _run_006()

        assert await conn.fetchval("SELECT COUNT(*) FROM settings") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM sections") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_sections") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM scenarios") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_rules") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM messages") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM logs") == 1
        assert (
            await conn.fetchval("SELECT section_id FROM settings WHERE socket = 'WS1'")
            == section_id
        )
        assert (
            await conn.fetchval("SELECT section_id FROM scenarios WHERE id = $1", scenario_id)
            == ss_id
        )
        assert (
            await conn.fetchval("SELECT parent_id FROM sections WHERE id = $1", section_id) is None
        )
        assert (
            await conn.fetchval("SELECT parent_id FROM scenario_sections WHERE id = $1", ss_id)
            is None
        )
        assert await _fk_delete_action("sections_parent_id_fkey") == "n"
        assert await _fk_delete_action("scenario_sections_parent_id_fkey") == "n"

    async def test_rerun_is_idempotent(self):
        """Повторное выполнение SQL 006 не падает и не меняет семантику FK."""
        await _run_006()
        await _run_006()
        assert await _fk_delete_action("sections_parent_id_fkey") == "n"
        assert await _fk_delete_action("scenario_sections_parent_id_fkey") == "n"
