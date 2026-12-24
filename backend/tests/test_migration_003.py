"""Миграция 003 (rules → сценарии): точность переноса и идемпотентность.

Тестовая БД уже мигрирована фикстурой fresh_db, поэтому легаси-состояние
восстанавливается вручную: таблица rules создаётся по легаси-DDL (git HEAD
до миграции 003), заполняется данными, затем SQL миграции 003 выполняется
напрямую из database.MIGRATIONS — в одной транзакции, как это делает init_db().

Каноны:
* перенос сохраняет ВСЕ поля правила, enabled, порядок (id → order_index),
  match_count и last_match_at (R-Q2, «нет потери данных»);
* повторный прогон ничего не меняет (идемпотентность);
* свежая БД без таблицы rules не падает и не создаёт архив;
* коллизия имени базового сценария решается суффиксом « (2)»;
* правила без цели архивируются в rules_orphaned_003, таблица rules удаляется;
* SQL уже применённых миграций 001/002 заморожен (append-only).
"""

import datetime
import hashlib

import pytest
import pytest_asyncio

from app import database

pytestmark = pytest.mark.asyncio

# Замороженные SHA-256 применённых миграций 001/002 (append-only канарейка):
# любая правка уже применённого SQL ломает этот тест.
_FROZEN_HASHES = {
    1: "af31b2473e8e37353bad19a72e3a90044825a26c9a30074b23973395603fe7f3",
    2: "8839999f373116466a874c12f439c1f66519ee3e7463c26915f6e652b19911f7",
}

# Легаси-DDЛ таблицы rules (git HEAD до миграции 003).
_LEGACY_RULES_DDL = """
CREATE TABLE IF NOT EXISTS rules (
    id          SERIAL PRIMARY KEY,
    socket      TEXT NOT NULL,
    rule_type   TEXT NOT NULL
                CHECK (rule_type IN ('set_key', 'replace_value', 'set_path', 'set_body')),
    match_key   TEXT,
    match_value TEXT,
    new_value   TEXT NOT NULL,
    value_type  TEXT NOT NULL DEFAULT 'string'
                CHECK (value_type IN ('string', 'number', 'boolean', 'json')),
    direction   TEXT NOT NULL DEFAULT 'both'
                CHECK (direction IN ('request', 'response', 'both')),
    enabled     BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMP NOT NULL DEFAULT NOW(),
    match_count INTEGER NOT NULL DEFAULT 0,
    last_match_at TIMESTAMP
)
"""

_MIGRATED_FIELDS = (
    "rule_type",
    "match_key",
    "match_value",
    "new_value",
    "value_type",
    "direction",
    "enabled",
    "match_count",
    "last_match_at",
)


# --------------------------------------------------------------------------
# Вспомогательные
# --------------------------------------------------------------------------
def _sql_003() -> str:
    for version, _name, sql in database.MIGRATIONS:
        if version == 3:
            return sql
    raise AssertionError("миграция 003 отсутствует в MIGRATIONS")


async def _run_003() -> None:
    """Выполнить SQL 003 одной транзакцией — как это делает init_db()."""
    pool = await database.get_db()
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute(_sql_003())


async def _create_target(socket: str, url_match: str = "/ws/test") -> None:
    conn = await database.get_db()
    await conn.execute(
        "INSERT INTO settings (socket, url_match) VALUES ($1, $2)", socket, url_match
    )


async def _legacy_rule(socket: str, **kw) -> int:
    """Строка легаси-правила; поля по умолчанию как в легаси-схеме."""
    conn = await database.get_db()
    return await conn.fetchval(
        """INSERT INTO rules (socket, rule_type, match_key, match_value, new_value,
                              value_type, direction, enabled, match_count, last_match_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id""",
        socket,
        kw.get("rule_type", "set_key"),
        kw.get("match_key", "status"),
        kw.get("match_value"),
        kw.get("new_value", "x"),
        kw.get("value_type", "string"),
        kw.get("direction", "both"),
        kw.get("enabled", True),
        kw.get("match_count", 0),
        kw.get("last_match_at"),
    )


@pytest_asyncio.fixture(autouse=True)
async def _legacy_artifacts():
    """Убрать легаси-таблицу и архив после каждого теста.

    rules_orphaned_003 намеренно нет в CLEANUP_TABLES (conftest): архив может
    отсутствовать, а тесты этого файла создают его сами и убирают за собой.
    """
    yield
    conn = await database.get_db()
    await conn.execute("DROP TABLE IF EXISTS rules")
    await conn.execute("DROP TABLE IF EXISTS rules_orphaned_003")


# --------------------------------------------------------------------------
# Точность переноса (R-Q2: нет потери данных)
# --------------------------------------------------------------------------
class TestMigration003Fidelity:
    async def test_rules_migrated_preserving_fields_and_order(self):
        """Все поля, enabled, порядок id → order_index, счётчики — сохранены."""
        await _create_target("WS1")
        conn = await database.get_db()
        await conn.execute(_LEGACY_RULES_DDL)
        ts = datetime.datetime(2026, 1, 2, 3, 4, 5)
        first = await _legacy_rule(
            "WS1",
            rule_type="set_path",
            match_key="chains[0].temp",
            new_value="42",
            value_type="number",
            direction="response",
            match_count=7,
            last_match_at=ts,
        )
        second = await _legacy_rule(
            "WS1",
            rule_type="replace_value",
            match_key=None,
            match_value="offline",
            new_value="online",
            enabled=False,
        )
        third = await _legacy_rule(
            "WS1", rule_type="set_body", match_key=None, new_value='{"a": 1}', value_type="json"
        )

        await _run_003()

        # Таблица rules удалена.
        assert await conn.fetchval("SELECT to_regclass('public.rules')") is None
        # Базовый сценарий: имя, флаг, статус.
        base = await conn.fetchrow("SELECT * FROM scenarios WHERE socket = 'WS1'")
        assert base is not None
        assert base["name"] == "Базовые правила · WS1"
        assert base["is_base"] is True
        assert base["status"] == "active"
        # Правила перенесены в порядке id с полными полями.
        rows = await conn.fetch(
            "SELECT * FROM scenario_rules WHERE scenario_id = $1 ORDER BY order_index",
            base["id"],
        )
        assert [r["id"] for r in rows] != [
            first, second, third]  # строки пересозданы
        assert len(rows) == 3
        # Порядок легаси-id сохранён в order_index (0-based).
        assert [r["order_index"] for r in rows] == [0, 1, 2]
        # Попарное сравнение полей с легаси-значениями.
        expected = [
            {
                "rule_type": "set_path",
                "match_key": "chains[0].temp",
                "match_value": None,
                "new_value": "42",
                "value_type": "number",
                "direction": "response",
                "enabled": True,
                "match_count": 7,
                "last_match_at": ts,
            },
            {
                "rule_type": "replace_value",
                "match_key": None,
                "match_value": "offline",
                "new_value": "online",
                "value_type": "string",
                "direction": "both",
                "enabled": False,
                "match_count": 0,
                "last_match_at": None,
            },
            {
                "rule_type": "set_body",
                "match_key": None,
                "match_value": None,
                "new_value": '{"a": 1}',
                "value_type": "json",
                "direction": "both",
                "enabled": True,
                "match_count": 0,
                "last_match_at": None,
            },
        ]
        for row, want in zip(rows, expected, strict=True):
            assert {k: row[k] for k in _MIGRATED_FIELDS} == want

    async def test_multiple_targets_get_own_base_scenarios(self):
        """Каждая цель получает свой базовый сценарий со своими правилами."""
        await _create_target("WS1")
        await _create_target("WS2", "/ws/two")
        conn = await database.get_db()
        await conn.execute(_LEGACY_RULES_DDL)
        await _legacy_rule("WS1", new_value="one")
        await _legacy_rule("WS2", new_value="two")
        await _legacy_rule("WS2", match_key="other", new_value="three")

        await _run_003()

        bases = await conn.fetch("SELECT * FROM scenarios ORDER BY socket")
        assert [b["socket"] for b in bases] == ["WS1", "WS2"]
        assert all(b["is_base"] and b["status"] == "active" for b in bases)
        by_socket = {b["socket"]: b["id"] for b in bases}
        rules = await conn.fetch("SELECT * FROM scenario_rules ORDER BY id")
        assert [r["scenario_id"] for r in rules] == [
            by_socket["WS1"],
            by_socket["WS2"],
            by_socket["WS2"],
        ]
        assert [r["new_value"] for r in rules] == ["one", "two", "three"]


# --------------------------------------------------------------------------
# Идемпотентность
# --------------------------------------------------------------------------
class TestMigration003Idempotency:
    async def test_second_run_no_changes(self):
        """Повторный прогон 003 не меняет ни сценарии, ни правила."""
        await _create_target("WS1")
        conn = await database.get_db()
        await conn.execute(_LEGACY_RULES_DDL)
        await _legacy_rule("WS1", match_count=3)
        await _run_003()

        scenarios_before = await conn.fetch("SELECT * FROM scenarios ORDER BY id")
        rules_before = await conn.fetch("SELECT * FROM scenario_rules ORDER BY id")

        await _run_003()

        assert await conn.fetch("SELECT * FROM scenarios ORDER BY id") == scenarios_before
        assert await conn.fetch("SELECT * FROM scenario_rules ORDER BY id") == rules_before

    async def test_existing_base_not_duplicated(self):
        """Базовый сценарий уже есть → второй не создаётся (ветка CONTINUE)."""
        await _create_target("WS1")
        conn = await database.get_db()
        await conn.execute(
            """INSERT INTO scenarios (name, socket, status, is_base)
               VALUES ('Базовые правила · WS1', 'WS1', 'active', TRUE)"""
        )
        await conn.execute(_LEGACY_RULES_DDL)
        await _legacy_rule("WS1")

        await _run_003()

        assert await conn.fetchval("SELECT COUNT(*) FROM scenarios") == 1


# --------------------------------------------------------------------------
# Крайние случаи: свежая БД, коллизия имени, сироты
# --------------------------------------------------------------------------
class TestMigration003EdgeCases:
    async def test_fresh_db_without_rules_table(self):
        """Свежая БД: таблицы rules нет → базовый сценарий создан пустым,
        архив не создаётся, прогон не падает."""
        await _create_target("WS1")
        conn = await database.get_db()

        await _run_003()

        base = await conn.fetchrow("SELECT * FROM scenarios WHERE socket = 'WS1'")
        assert base is not None and base["is_base"] is True
        assert (
            await conn.fetchval(
                "SELECT COUNT(*) FROM scenario_rules WHERE scenario_id = $1", base["id"]
            )
            == 0
        )
        assert await conn.fetchval("SELECT to_regclass('public.rules')") is None
        assert await conn.fetchval("SELECT to_regclass('public.rules_orphaned_003')") is None

    async def test_name_collision_gets_suffix(self):
        """Имя «Базовые правила · WS1» занято → базовый получает « (2)»."""
        await _create_target("WS1")
        conn = await database.get_db()
        await conn.execute(
            """INSERT INTO scenarios (name, socket, status)
               VALUES ('Базовые правила · WS1', 'WS1', 'inactive')"""
        )
        await conn.execute(_LEGACY_RULES_DDL)
        await _legacy_rule("WS1")

        await _run_003()

        base = await conn.fetchrow("SELECT * FROM scenarios WHERE is_base")
        assert base["name"] == "Базовые правила · WS1 (2)"
        assert (
            await conn.fetchval(
                "SELECT COUNT(*) FROM scenario_rules WHERE scenario_id = $1", base["id"]
            )
            == 1
        )

    async def test_orphan_rules_archived(self):
        """Правило без цели → rules_orphaned_003; таблица rules удалена."""
        await _create_target("WS1")
        conn = await database.get_db()
        await conn.execute(_LEGACY_RULES_DDL)
        await _legacy_rule("WS1")
        orphan_id = await _legacy_rule("GHOST", new_value="orphaned", match_count=5)

        await _run_003()

        assert await conn.fetchval("SELECT to_regclass('public.rules')") is None
        archive = await conn.fetchrow("SELECT * FROM rules_orphaned_003")
        assert archive is not None
        assert archive["id"] == orphan_id
        assert archive["socket"] == "GHOST"
        assert archive["new_value"] == "orphaned"
        assert archive["match_count"] == 5
        # Правила существующей цели перенесены, а не архивированы.
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_rules") == 1

    async def test_empty_rules_table_creates_empty_archive(self):
        """Пустая таблица rules → пустой архив, базовый сценарий без правил."""
        await _create_target("WS1")
        conn = await database.get_db()
        await conn.execute(_LEGACY_RULES_DDL)

        await _run_003()

        assert await conn.fetchval("SELECT to_regclass('public.rules')") is None
        assert await conn.fetchval("SELECT COUNT(*) FROM rules_orphaned_003") == 0
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_rules") == 0


# --------------------------------------------------------------------------
# Append-only: применённые миграции заморожены
# --------------------------------------------------------------------------
class TestMigrationsAppendOnly:
    async def test_applied_migrations_frozen(self):
        """SHA-256 SQL миграций 001/002 не изменился (правка применённых запрещена)."""
        for version, _name, sql in database.MIGRATIONS:
            if version in _FROZEN_HASHES:
                digest = hashlib.sha256(sql.encode("utf-8")).hexdigest()
                assert digest == _FROZEN_HASHES[version], f"миграция {version} изменена"

    async def test_registry_versions_and_names(self):
        """Реестр: версии 1..6 с каноническими именами, по одной строке.

        Список расширяется при добавлении миграций (append-only, И-14):
        004 — каскадное переименование целей (target_rename_cascade);
        005 — секции сценариев (scenario_sections);
        006 — вложенные секции (nested_sections).
        """
        conn = await database.get_db()
        rows = await conn.fetch("SELECT version, name FROM schema_migrations ORDER BY version")
        assert [(r["version"], r["name"]) for r in rows] == [
            (1, "scenarios"),
            (2, "sections"),
            (3, "rules_to_scenarios"),
            (4, "target_rename_cascade"),
            (5, "scenario_sections"),
            (6, "nested_sections"),
        ]
