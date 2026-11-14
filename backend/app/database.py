"""
PostgreSQL-хранилище инструмента: подключение, схема и сиды по умолчанию.

Backend — единственный владелец БД, поэтому все обращения к PostgreSQL
проходят здесь.

Архитектура подключения:
    Один asyncpg connection pool, управляемый через lifespan.
    init_db()  — создаёт пул и схему.
    get_db()   — возвращает пул (без закрытия).
    close_db() — закрывает пул при shutdown.
"""

import datetime
import logging
import os

import asyncpg

logger = logging.getLogger(__name__)

DATABASE_URL = os.environ.get("DATABASE_URL", "postgresql://app:app_secret@localhost:5432/app")
MAX_LOGS = int(os.environ.get("MAX_LOGS", "50000"))

# Персистентный пул подключений. Создаётся в init_db(), закрывается в close_db().
_pool: asyncpg.Pool | None = None


# -------------------------------------------------------------------------
# Вспомогательные функции
# -------------------------------------------------------------------------
def row_to_dict(record: asyncpg.Record) -> dict:
    """Преобразовать asyncpg.Record в обычный dict.

    datetime-значения приводятся к ISO-строке, чтобы dict был JSON-сериализуем.
    """
    result = dict(record)
    for key, value in result.items():
        if isinstance(value, (datetime.datetime, datetime.date)):
            result[key] = value.isoformat()
    return result


# -------------------------------------------------------------------------
# Схема PostgreSQL
# -------------------------------------------------------------------------
SCHEMA = """
CREATE TABLE IF NOT EXISTS rules (
    id          SERIAL PRIMARY KEY,
    socket      TEXT NOT NULL,
    rule_type   TEXT NOT NULL CHECK (rule_type IN ('set_key', 'replace_value', 'set_path', 'set_body')),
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
);

CREATE TABLE IF NOT EXISTS logs (
    id          SERIAL PRIMARY KEY,
    ts          TIMESTAMP NOT NULL DEFAULT NOW(),
    socket      TEXT NOT NULL,
    url         TEXT,
    changed     BOOLEAN NOT NULL DEFAULT FALSE,
    before_json TEXT,
    after_json  TEXT,
    event       TEXT NOT NULL DEFAULT 'message',
    kind        TEXT NOT NULL DEFAULT 'ws'
);
CREATE INDEX IF NOT EXISTS idx_logs_ts ON logs (ts);
CREATE INDEX IF NOT EXISTS idx_logs_socket_kind_ts ON logs(socket, kind, ts);

CREATE TABLE IF NOT EXISTS settings (
    socket    TEXT PRIMARY KEY,
    url_match TEXT NOT NULL,
    enabled   BOOLEAN NOT NULL DEFAULT TRUE,
    kind      TEXT NOT NULL DEFAULT 'ws',
    method    TEXT
);

CREATE TABLE IF NOT EXISTS messages (
    id          SERIAL PRIMARY KEY,
    name        TEXT NOT NULL,
    socket      TEXT,
    raw_json    TEXT NOT NULL,
    edited_json TEXT NOT NULL,
    kind        TEXT NOT NULL DEFAULT 'websocket',
    direction   TEXT NOT NULL DEFAULT 'both',
    created_at  TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMP NOT NULL DEFAULT NOW()
);
"""


# -------------------------------------------------------------------------
# Версионированные миграции (арх. §5, ADR-005)
# -------------------------------------------------------------------------
# Список только пополняется: применённые версии никогда не редактируются.
# Легаси-таблицы описаны замороженными SCHEMA/_migrate(); новые объекты
# добавляются только здесь.
MIGRATIONS: list[tuple[int, str, str]] = [
    (
        1,
        "scenarios",
        """
-- Миграция 001: сценарии
CREATE TABLE IF NOT EXISTS scenarios (
    id          SERIAL PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,              -- уникальность имени (FR-M1, 409)
    description TEXT NOT NULL DEFAULT '',
    socket      TEXT NOT NULL
                REFERENCES settings(socket) ON DELETE RESTRICT,  -- ADR-004
    status      TEXT NOT NULL DEFAULT 'inactive'
                CHECK (status IN ('inactive', 'active')),
    project_id  INTEGER,                           -- зарезервировано (решение C1):
                                                   -- в MVP не используется, CRUD проектов нет
    created_at  TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_scenarios_status ON scenarios(status);

-- Миграция 001: правила сценариев
CREATE TABLE IF NOT EXISTS scenario_rules (
    id          SERIAL PRIMARY KEY,
    scenario_id INTEGER NOT NULL
                REFERENCES scenarios(id) ON DELETE CASCADE,      -- FR-M1: каскад
    rule_type   TEXT NOT NULL
                CHECK (rule_type IN ('set_key','replace_value','set_path','set_body')),
    match_key   TEXT,          -- ключ для set_key; ПУТЬ для set_path (ADR-002/U3)
    match_value TEXT,          -- искомое значение для replace_value
    new_value   TEXT NOT NULL,
    value_type  TEXT NOT NULL DEFAULT 'string'
                CHECK (value_type IN ('string','number','boolean','json')),
    direction   TEXT NOT NULL DEFAULT 'both'
                CHECK (direction IN ('request','response','both')),
    enabled     BOOLEAN NOT NULL DEFAULT TRUE,
    order_index INTEGER NOT NULL DEFAULT 0        -- порядок в редакторе; детерминизм мёржа (§6)
);
CREATE INDEX IF NOT EXISTS idx_scenario_rules_scenario
    ON scenario_rules(scenario_id, order_index);
""",
    ),
    (
        2,
        "sections",
        """
-- Миграция 002: секции целей (группировка, FR-S-1…FR-S-3)
CREATE TABLE IF NOT EXISTS sections (
    id          SERIAL PRIMARY KEY,
    name        TEXT NOT NULL,
    order_index INTEGER NOT NULL DEFAULT 0,   -- серверный ручной порядок (PD-04, BR-15)
    created_at  TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Уникальность имени без учёта регистра после trim (BR-10, FR-S-6.3, AC-6).
-- Выражение иммутабельно: lower() и btrim(text) — IMMUTABLE в PostgreSQL.
CREATE UNIQUE INDEX IF NOT EXISTS uq_sections_name_lower
    ON sections (lower(btrim(name)));

-- Уникальность позиции: порядок секций без дублей (BR-22, AC-12). См. TSM-010.
CREATE UNIQUE INDEX IF NOT EXISTS uq_sections_order
    ON sections (order_index);

-- Привязка цели к секции. ON DELETE SET NULL — удаление секции ОСВОБОЖДАЕТ
-- цели, каскадное удаление целей запрещено (BR-3, PD-03, AC-10).
ALTER TABLE settings
    ADD COLUMN IF NOT EXISTS section_id INTEGER
        REFERENCES sections(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_settings_section
    ON settings (section_id);
""",
    ),
    # будущие фазы добавляют (3, ...) — только append,
    # никогда правка применённых
]


async def _new_pool() -> asyncpg.Pool:
    """Создать новый пул подключений."""
    return await asyncpg.create_pool(
        DATABASE_URL,
        min_size=1,
        max_size=10,
        command_timeout=60,
    )


async def get_db() -> asyncpg.Pool:
    """Вернуть пул подключений.

    Если пул ещё не создан (например, в тестах), создать новый.
    Вызывающий код НЕ должен закрывать этот пул.
    """
    global _pool
    if _pool is None:
        _pool = await _new_pool()
    return _pool


async def close_db() -> None:
    """Закрыть пул подключений. Вызывается при shutdown."""
    global _pool
    if _pool is not None:
        await _pool.close()
        _pool = None
        logger.info("Database pool closed")


async def _migrate(conn: asyncpg.Connection) -> None:
    """Лёгкие миграции: добавить недостающие колонки/индексы."""

    # --- logs: event + kind ---
    cols = {
        r["column_name"]
        for r in await conn.fetch(
            "SELECT column_name FROM information_schema.columns WHERE table_name = 'logs'"
        )
    }
    if "event" not in cols:
        await conn.execute("ALTER TABLE logs ADD COLUMN event TEXT NOT NULL DEFAULT 'message'")
    if "kind" not in cols:
        await conn.execute("ALTER TABLE logs ADD COLUMN kind TEXT NOT NULL DEFAULT 'ws'")

    # --- settings: kind + method ---
    scols = {
        r["column_name"]
        for r in await conn.fetch(
            "SELECT column_name FROM information_schema.columns WHERE table_name = 'settings'"
        )
    }
    if "kind" not in scols:
        await conn.execute("ALTER TABLE settings ADD COLUMN kind TEXT NOT NULL DEFAULT 'ws'")
    if "method" not in scols:
        await conn.execute("ALTER TABLE settings ADD COLUMN method TEXT")

    # --- messages: kind + direction ---
    mcols = {
        r["column_name"]
        for r in await conn.fetch(
            "SELECT column_name FROM information_schema.columns WHERE table_name = 'messages'"
        )
    }
    if "kind" not in mcols:
        await conn.execute("ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'websocket'")
    if "direction" not in mcols:
        await conn.execute("ALTER TABLE messages ADD COLUMN direction TEXT NOT NULL DEFAULT 'both'")

    # --- rules: rule_type CHECK (set_path) ---
    # Получаем текущее определение CHECK-ограничения для rule_type.
    rule_def_row = await conn.fetchrow(
        "SELECT pg_catalog.pg_get_constraintdef(oid) AS def "
        "FROM pg_constraint "
        "WHERE conrelid = 'rules'::regclass AND contype = 'c' "
        "LIMIT 1"
    )
    rule_def = rule_def_row["def"] if rule_def_row else ""

    if "set_path" not in rule_def:
        # Пересоздать CHECK для rule_type с добавлением set_path
        # Сначала удаляем старый CHECK
        check_name_row = await conn.fetchrow(
            "SELECT conname FROM pg_constraint "
            "WHERE conrelid = 'rules'::regclass AND contype = 'c' "
            "AND pg_get_constraintdef(oid) LIKE '%rule_type%'"
        )
        if check_name_row:
            await conn.execute(f'ALTER TABLE rules DROP CONSTRAINT "{check_name_row["conname"]}"')
        await conn.execute(
            "ALTER TABLE rules ADD CONSTRAINT rules_rule_type_check "
            "CHECK (rule_type IN ('set_key', 'replace_value', 'set_path', 'set_body'))"
        )

    # --- rules: direction ---
    rcols = {
        r["column_name"]
        for r in await conn.fetch(
            "SELECT column_name FROM information_schema.columns WHERE table_name = 'rules'"
        )
    }
    if "direction" not in rcols:
        await conn.execute("ALTER TABLE rules ADD COLUMN direction TEXT NOT NULL DEFAULT 'both'")

    # --- rules: set_body (добавить в CHECK, если ещё нет) ---
    rule_def_row2 = await conn.fetchrow(
        "SELECT pg_catalog.pg_get_constraintdef(oid) AS def "
        "FROM pg_constraint "
        "WHERE conrelid = 'rules'::regclass AND contype = 'c' "
        "AND pg_get_constraintdef(oid) LIKE '%rule_type%'"
    )
    rule_def2 = rule_def_row2["def"] if rule_def_row2 else ""
    if "set_body" not in rule_def2:
        check_name_row = await conn.fetchrow(
            "SELECT conname FROM pg_constraint "
            "WHERE conrelid = 'rules'::regclass AND contype = 'c' "
            "AND pg_get_constraintdef(oid) LIKE '%rule_type%'"
        )
        if check_name_row:
            await conn.execute(f'ALTER TABLE rules DROP CONSTRAINT "{check_name_row["conname"]}"')
            await conn.execute(
                "ALTER TABLE rules ADD CONSTRAINT rules_rule_type_check "
                "CHECK (rule_type IN ('set_key', 'replace_value', 'set_path', 'set_body'))"
            )

    # --- rules: match_count + last_match_at ---
    rcols2 = {
        r["column_name"]
        for r in await conn.fetch(
            "SELECT column_name FROM information_schema.columns WHERE table_name = 'rules'"
        )
    }
    if "match_count" not in rcols2:
        await conn.execute("ALTER TABLE rules ADD COLUMN match_count INTEGER NOT NULL DEFAULT 0")
    if "last_match_at" not in rcols2:
        await conn.execute("ALTER TABLE rules ADD COLUMN last_match_at TIMESTAMP")

    # Составной индекс для фильтрованных запросов логов (socket + kind + ts).
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_logs_socket_kind_ts ON logs(socket, kind, ts)"
    )


async def _run_versioned_migrations(conn: asyncpg.Connection) -> None:
    """Применить неприменённые версионированные миграции (арх. §5, ADR-005).

    Реестр применённых версий хранится в schema_migrations. Неприменённые
    миграции выполняются по возрастанию версий, каждая — в отдельной
    транзакции. Повторный запуск идемпотентен: IF NOT EXISTS в DDL плюс
    реестр версий исключают повторное применение.
    """
    await conn.execute(
        """
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version    INTEGER PRIMARY KEY,
            name       TEXT NOT NULL,
            applied_at TIMESTAMP NOT NULL DEFAULT NOW()
        )
        """
    )
    applied = {row["version"] for row in await conn.fetch("SELECT version FROM schema_migrations")}
    for version, name, sql in sorted(MIGRATIONS, key=lambda m: m[0]):
        if version in applied:
            continue
        async with conn.transaction():
            await conn.execute(sql)
            await conn.execute(
                "INSERT INTO schema_migrations (version, name) VALUES ($1, $2)",
                version,
                name,
            )
        logger.info("Applied migration %d: %s", version, name)


async def _enforce_log_retention(conn: asyncpg.Connection) -> None:
    """Удалить старые логи, превышающие MAX_LOGS. Запускается при старте."""
    if MAX_LOGS <= 0:
        return
    count = await conn.fetchval("SELECT COUNT(*) FROM logs")
    if count > MAX_LOGS:
        await conn.execute(
            "DELETE FROM logs WHERE id NOT IN (SELECT id FROM logs ORDER BY id DESC LIMIT $1)",
            MAX_LOGS,
        )
        removed = count - MAX_LOGS
        logger.info("Log retention: removed %d old log entries (kept %d)", removed, MAX_LOGS)


async def init_db() -> None:
    """Создать пул, применить схему и миграции, очистить старые логи."""
    global _pool
    # Закрываем предыдущий пул, если есть (для тестов).
    if _pool is not None:
        await _pool.close()
    pool = await _new_pool()
    try:
        async with pool.acquire() as conn:
            # Схема
            for stmt in SCHEMA.strip().split(";"):
                stmt = stmt.strip()
                if stmt:
                    await conn.execute(stmt)
            # Миграции
            await _migrate(conn)
            # Версионированные миграции (арх. §5, ADR-005)
            await _run_versioned_migrations(conn)
            # Retention
            await _enforce_log_retention(conn)
    except Exception:
        await pool.close()
        raise
    _pool = pool
    logger.info("Database initialized (PostgreSQL): %s", DATABASE_URL.split("@")[-1])
