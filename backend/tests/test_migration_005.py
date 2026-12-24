"""Миграция 005 (scenario_sections): секции сценариев по образцу секций целей.

Тестовая БД уже мигрирована фикстурой fresh_db, поэтому состояние «до 005»
восстанавливается вручную: колонка scenarios.section_id и таблица
scenario_sections удаляются, затем SQL миграции 005 выполняется напрямую
из database.MIGRATIONS — в одной транзакции, как это делает init_db().

Каноны:
* таблица scenario_sections и UNIQUE-индексы (lower(btrim(name)), order_index)
  создаются по образцу миграции 002;
* scenarios.section_id — nullable FK ON DELETE SET NULL: удаление секции
  освобождает сценарии, но НЕ удаляет их и их правила;
* обратная совместимость: существующие сценарии остаются без секции,
  данные всех таблиц не теряются;
* повторный прогон идемпотентен (IF NOT EXISTS).

Фикстура _restore_005_after_test обязательна: fresh_db чистит только СТРОКИ,
поэтому тест, удаливший колонку/таблицу, иначе сломал бы схему следующим
тестам.
"""

import asyncpg
import pytest
import pytest_asyncio

from app import database

pytestmark = pytest.mark.asyncio


# --------------------------------------------------------------------------
# Вспомогательные
# --------------------------------------------------------------------------
def _sql_005() -> str:
    for version, _name, sql in database.MIGRATIONS:
        if version == 5:
            return sql
    raise AssertionError("миграция 005 отсутствует в MIGRATIONS")


def _sql_006() -> str:
    """SQL миграции 006 — восстанавливает parent_id после удаления таблицы."""
    for version, _name, sql in database.MIGRATIONS:
        if version == 6:
            return sql
    raise AssertionError("миграция 006 отсутствует в MIGRATIONS")


async def _run_005() -> None:
    """Выполнить SQL 005 одной транзакцией — как это делает init_db()."""
    pool = await database.get_db()
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute(_sql_005())


async def _run_006() -> None:
    """Выполнить SQL 006 (идемпотентно): вернуть parent_id и индекс."""
    pool = await database.get_db()
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute(_sql_006())


async def _drop_005_objects() -> None:
    """Вернуть состояние «до 005»: убрать колонку и таблицу секций сценариев."""
    pool = await database.get_db()
    async with pool.acquire() as conn:
        await conn.execute("ALTER TABLE scenarios DROP COLUMN IF EXISTS section_id")
        await conn.execute("DROP TABLE IF EXISTS scenario_sections")


async def _fk_delete_action() -> str:
    """confdeltype FK scenarios_section_id_fkey: 'n' = SET NULL.

    Приведение ::text обязательно: asyncpg отдаёт колонки типа "char" как bytes.
    """
    pool = await database.get_db()
    row = await pool.fetchrow(
        "SELECT confdeltype::text AS del "
        "FROM pg_constraint WHERE conname = 'scenarios_section_id_fkey'"
    )
    assert row is not None
    return row["del"]


async def _create_target(socket: str, url_match: str = "/ws/test") -> None:
    conn = await database.get_db()
    await conn.execute(
        "INSERT INTO settings (socket, url_match) VALUES ($1, $2)", socket, url_match
    )


async def _create_scenario(name: str, socket: str) -> int:
    conn = await database.get_db()
    return await conn.fetchval(
        "INSERT INTO scenarios (name, socket) VALUES ($1, $2) RETURNING id", name, socket
    )


async def _create_section(name: str, order_index: int = 0) -> int:
    conn = await database.get_db()
    return await conn.fetchval(
        "INSERT INTO scenario_sections (name, order_index) VALUES ($1, $2) RETURNING id",
        name,
        order_index,
    )


@pytest_asyncio.fixture(autouse=True)
async def _restore_005_after_test():
    """Гарантировать схему состояния «после 005» после каждого теста файла.

    fresh_db (conftest) очищает только строки; схему между тестами никто не
    пересоздаёт (реестр schema_migrations считает 005 применённой). Без этой
    фикстуры тест, удаливший колонку/таблицу, ломал бы схему всем следующим.
    После 005 повторно применяется идемпотентная 006: пересозданная
    _run_005() таблица scenario_sections не содержит parent_id (2.4.0).
    """
    yield
    await _run_005()
    await _run_006()


# --------------------------------------------------------------------------
# Реестр: версия 5 добавлена append-only, имя нормативное
# --------------------------------------------------------------------------
class TestMigration005Registry:
    async def test_registry_contains_version_5(self):
        conn = await database.get_db()
        row = await conn.fetchrow(
            "SELECT version, name, applied_at FROM schema_migrations WHERE version = 5"
        )
        assert row is not None
        assert row["name"] == "scenario_sections"
        assert row["applied_at"] is not None

    async def test_migrations_registry_append_only(self):
        """Предыдущие версии не изменены: порядок возрастает, имена стабильны."""
        versions = [v for v, _name, _sql in database.MIGRATIONS]
        assert versions == [1, 2, 3, 4, 5, 6]
        names = {v: name for v, name, _sql in database.MIGRATIONS}
        assert names[4] == "target_rename_cascade"
        assert names[5] == "scenario_sections"
        assert names[6] == "nested_sections"


# --------------------------------------------------------------------------
# DDL: таблица, индексы, FK SET NULL
# --------------------------------------------------------------------------
class TestMigration005Schema:
    async def test_scenario_sections_table_and_indexes_exist(self):
        conn = await database.get_db()
        for obj in (
            "scenario_sections",
            "uq_scenario_sections_name_lower",
            "uq_scenario_sections_order",
            "idx_scenarios_section",
        ):
            exists = await conn.fetchval("SELECT to_regclass($1) IS NOT NULL", obj)
            assert exists, f"объект {obj} не создан"

    async def test_section_id_nullable_fk_set_null(self):
        """scenarios.section_id — nullable, FK ON DELETE SET NULL ('n')."""
        conn = await database.get_db()
        nullable = await conn.fetchval(
            "SELECT is_nullable FROM information_schema.columns "
            "WHERE table_name = 'scenarios' AND column_name = 'section_id'"
        )
        assert nullable == "YES"
        assert await _fk_delete_action() == "n"

    async def test_name_unique_case_insensitive_after_trim(self):
        """lower(btrim(name)): «Auth», «auth» и « AUTH » — одно имя."""
        await _create_section("Auth")
        conn = await database.get_db()
        with pytest.raises(asyncpg.UniqueViolationError) as exc_info:
            await conn.execute(
                "INSERT INTO scenario_sections (name, order_index) VALUES (' AUTH ', 1)"
            )
        assert exc_info.value.constraint_name == "uq_scenario_sections_name_lower"

    async def test_order_index_unique(self):
        await _create_section("A", order_index=0)
        conn = await database.get_db()
        with pytest.raises(asyncpg.UniqueViolationError) as exc_info:
            await conn.execute("INSERT INTO scenario_sections (name, order_index) VALUES ('B', 0)")
        assert exc_info.value.constraint_name == "uq_scenario_sections_order"


# --------------------------------------------------------------------------
# Семантика SET NULL: удаление секции освобождает сценарии, не удаляя их
# --------------------------------------------------------------------------
class TestMigration005SetNull:
    async def test_delete_section_releases_scenarios(self):
        await _create_target("WS1")
        scen_id = await _create_scenario("S1", "WS1")
        section_id = await _create_section("Auth")
        conn = await database.get_db()
        await conn.execute(
            "INSERT INTO scenario_rules (scenario_id, rule_type, new_value) "
            "VALUES ($1, 'set_key', '42')",
            scen_id,
        )
        await conn.execute(
            "UPDATE scenarios SET section_id = $1 WHERE id = $2", section_id, scen_id
        )

        await conn.execute("DELETE FROM scenario_sections WHERE id = $1", section_id)

        # Сценарий и его правило живы, привязка снята.
        assert await conn.fetchval("SELECT COUNT(*) FROM scenarios") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_rules") == 1
        assert (
            await conn.fetchval("SELECT section_id FROM scenarios WHERE id = $1", scen_id) is None
        )

    async def test_bind_nonexistent_section_rejected(self):
        """FK запрещает привязку к несуществующей секции."""
        await _create_target("WS1")
        scen_id = await _create_scenario("S1", "WS1")
        conn = await database.get_db()
        with pytest.raises(asyncpg.ForeignKeyViolationError):
            await conn.execute("UPDATE scenarios SET section_id = 999999 WHERE id = $1", scen_id)


# --------------------------------------------------------------------------
# Обратная совместимость: данные не теряются, повторный прогон безопасен
# --------------------------------------------------------------------------
class TestMigration005Compat:
    async def test_existing_scenarios_stay_sectionless(self):
        """Сценарии, созданные ДО 005, переживают миграцию без секции."""
        await _create_target("WS1", "/ws1")
        scen_id = await _create_scenario("S1", "WS1")
        conn = await database.get_db()
        await conn.execute(
            "INSERT INTO scenario_rules (scenario_id, rule_type, new_value) "
            "VALUES ($1, 'set_key', '42')",
            scen_id,
        )
        await conn.execute(
            "INSERT INTO messages (name, socket, raw_json, edited_json) "
            "VALUES ('M1', 'WS1', '{}', '{}')"
        )
        await conn.execute("INSERT INTO logs (socket) VALUES ('WS1')")

        # Состояние «до 005» → применение миграции поверх существующих данных.
        await _drop_005_objects()
        await _run_005()

        assert await conn.fetchval("SELECT COUNT(*) FROM settings") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM scenarios") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_rules") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM messages") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM logs") == 1
        assert (
            await conn.fetchval("SELECT section_id FROM scenarios WHERE id = $1", scen_id) is None
        )
        assert await _fk_delete_action() == "n"

    async def test_rerun_is_idempotent(self):
        """Повторное выполнение SQL 005 не падает и не меняет семантику FK."""
        await _run_005()
        await _run_005()
        assert await _fk_delete_action() == "n"
