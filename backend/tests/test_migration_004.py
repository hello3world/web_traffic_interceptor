"""Миграция 004 (target_rename_cascade): каскадное переименование целей.

Тестовая БД уже мигрирована фикстурой fresh_db, поэтому состояние «до 004»
восстанавливается вручную: FK scenarios.socket пересоздаётся без ON UPDATE
CASCADE (как после миграции 003), затем SQL миграции 004 выполняется напрямую
из database.MIGRATIONS — в одной транзакции, как это делает init_db().

Каноны:
* до 004 UPDATE PK settings.socket блокируется FK (ForeignKeyViolationError) —
  миграция необходима, а не косметика;
* после 004 UPDATE PK каскадно обновляет scenarios.socket;
* ON DELETE CASCADE миграции 003 сохраняется (удаление цели удаляет сценарии);
* легаси-данные (settings/scenarios/scenario_rules/messages/logs) не теряются;
* повторный прогон идемпотентен (DROP CONSTRAINT IF EXISTS + ADD).

Фикстура _restore_004_after_test обязательна: fresh_db чистит только СТРОКИ,
поэтому тест, вернувший старый FK, иначе сломал бы каскад следующим тестам.
"""

import asyncpg
import pytest
import pytest_asyncio

from app import database

pytestmark = pytest.mark.asyncio


# --------------------------------------------------------------------------
# Вспомогательные
# --------------------------------------------------------------------------
def _sql_004() -> str:
    for version, _name, sql in database.MIGRATIONS:
        if version == 4:
            return sql
    raise AssertionError("миграция 004 отсутствует в MIGRATIONS")


async def _run_004() -> None:
    """Выполнить SQL 004 одной транзакцией — как это делает init_db()."""
    pool = await database.get_db()
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute(_sql_004())


async def _restore_pre_004_fk() -> None:
    """Вернуть FK состояния «после 003»: ON DELETE CASCADE, без ON UPDATE."""
    pool = await database.get_db()
    async with pool.acquire() as conn:
        await conn.execute("ALTER TABLE scenarios DROP CONSTRAINT IF EXISTS scenarios_socket_fkey")
        await conn.execute(
            "ALTER TABLE scenarios ADD CONSTRAINT scenarios_socket_fkey "
            "FOREIGN KEY (socket) REFERENCES settings(socket) ON DELETE CASCADE"
        )


async def _fk_actions() -> tuple[str, str]:
    """(confupdtype, confdeltype) FK scenarios_socket_fkey: 'c' = CASCADE.

    Приведение ::text обязательно: asyncpg отдаёт колонки типа "char" как bytes.
    """
    pool = await database.get_db()
    row = await pool.fetchrow(
        "SELECT confupdtype::text AS upd, confdeltype::text AS del "
        "FROM pg_constraint WHERE conname = 'scenarios_socket_fkey'"
    )
    assert row is not None
    return row["upd"], row["del"]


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


@pytest_asyncio.fixture(autouse=True)
async def _restore_004_after_test():
    """Гарантировать FK состояния «после 004» после каждого теста файла.

    fresh_db (conftest) очищает только строки; схему между тестами никто не
    пересоздаёт (реестр schema_migrations считает 004 применённой). Без этой
    фикстуры тест, восстановивший старый FK, ломал бы каскад всем следующим.
    """
    yield
    await _run_004()


# --------------------------------------------------------------------------
# Необходимость: до 004 UPDATE PK блокируется FK
# --------------------------------------------------------------------------
class TestPre004BlocksRename:
    async def test_update_pk_blocked_without_on_update_cascade(self):
        await _create_target("WS1")
        await _create_scenario("S1", "WS1")
        await _restore_pre_004_fk()

        conn = await database.get_db()
        with pytest.raises(asyncpg.ForeignKeyViolationError):
            await conn.execute("UPDATE settings SET socket = 'WS2' WHERE socket = 'WS1'")

        # Миграция снимает блокировку: тот же UPDATE проходит и каскадит.
        await _run_004()
        await conn.execute("UPDATE settings SET socket = 'WS2' WHERE socket = 'WS1'")
        assert await conn.fetchval("SELECT socket FROM scenarios WHERE name = 'S1'") == "WS2"


# --------------------------------------------------------------------------
# Каскад и семантика FK после 004
# --------------------------------------------------------------------------
class TestPost004Cascade:
    async def test_fk_has_on_update_and_on_delete_cascade(self):
        """init_db() (fresh_db) уже применил 004: оба правила CASCADE на месте."""
        assert await _fk_actions() == ("c", "c")

    async def test_update_pk_cascades_to_scenarios(self):
        await _create_target("WS1")
        scen_id = await _create_scenario("S1", "WS1")
        conn = await database.get_db()
        await conn.execute("UPDATE settings SET socket = 'WS2' WHERE socket = 'WS1'")
        assert await conn.fetchval("SELECT socket FROM scenarios WHERE id = $1", scen_id) == "WS2"

    async def test_delete_cascade_preserved(self):
        """ON DELETE CASCADE миграции 003 не потерян при пересоздании FK."""
        await _create_target("WS1")
        scen_id = await _create_scenario("S1", "WS1")
        conn = await database.get_db()
        await conn.execute(
            "INSERT INTO scenario_rules (scenario_id, rule_type, new_value) "
            "VALUES ($1, 'set_key', '42')",
            scen_id,
        )
        await conn.execute("INSERT INTO logs (socket) VALUES ('WS1')")
        await conn.execute("DELETE FROM settings WHERE socket = 'WS1'")
        assert await conn.fetchval("SELECT COUNT(*) FROM scenarios") == 0
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_rules") == 0
        # Логи не привязаны FK — история переживает удаление цели.
        assert await conn.fetchval("SELECT COUNT(*) FROM logs") == 1


# --------------------------------------------------------------------------
# Обратная совместимость: данные не теряются, повторный прогон безопасен
# --------------------------------------------------------------------------
class TestMigration004Compat:
    async def test_legacy_data_preserved(self):
        """Строки всех таблиц переживают применение 004 поверх существующих данных."""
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

        await _run_004()

        assert await conn.fetchval("SELECT COUNT(*) FROM settings") == 1
        assert await conn.fetchval("SELECT url_match FROM settings") == "/ws1"
        assert await conn.fetchval("SELECT COUNT(*) FROM scenarios") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_rules") == 1
        assert await conn.fetchval("SELECT socket FROM messages") == "WS1"
        assert await conn.fetchval("SELECT socket FROM logs") == "WS1"
        assert await _fk_actions() == ("c", "c")

    async def test_rerun_is_idempotent(self):
        """Повторное выполнение SQL 004 не падает и не меняет семантику FK."""
        await _run_004()
        await _run_004()
        assert await _fk_actions() == ("c", "c")
