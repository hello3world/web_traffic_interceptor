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

DATABASE_URL = os.environ.get(
    "DATABASE_URL", "postgresql://app:app_secret@localhost:5432/app")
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
# Схема PostgreSQL (легаси).
# Таблица rules удалена миграцией 003: подмены живут только в scenario_rules.
# -------------------------------------------------------------------------
SCHEMA = """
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
# Легаси-таблицы описаны SCHEMA/_migrate(); новые объекты добавляются только
# здесь. Исключение — миграция 003 (Variant B): блоки таблицы rules удалены
# из SCHEMA/_migrate, иначе DROP TABLE rules откатывался бы при каждом старте.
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
    (
        3,
        "rules_to_scenarios",
        """
-- Миграция 003: консолидация подмены — standalone rules → сценарии.
-- Аддитивна и идемпотентна; выполняется в одной транзакции.

-- Диагностика матчей переезжает на правила сценариев.
ALTER TABLE scenario_rules ADD COLUMN IF NOT EXISTS match_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE scenario_rules ADD COLUMN IF NOT EXISTS last_match_at TIMESTAMP;

-- Базовый сценарий цели: контейнер мигрированных standalone-правил.
ALTER TABLE scenarios ADD COLUMN IF NOT EXISTS is_base BOOLEAN NOT NULL DEFAULT FALSE;

-- Удаление цели каскадно удаляет её сценарии (отмена RESTRICT из ADR-004).
ALTER TABLE scenarios DROP CONSTRAINT IF EXISTS scenarios_socket_fkey;
ALTER TABLE scenarios ADD CONSTRAINT scenarios_socket_fkey
    FOREIGN KEY (socket) REFERENCES settings(socket) ON DELETE CASCADE;

DO $$
DECLARE
    t RECORD;
    base_id INTEGER;
    candidate TEXT;
    suffix INTEGER;
BEGIN
    FOR t IN SELECT socket FROM settings LOOP
        base_id := NULL;
        SELECT id INTO base_id FROM scenarios
            WHERE socket = t.socket AND is_base LIMIT 1;
        IF base_id IS NOT NULL THEN
            CONTINUE;
        END IF;

        -- Имя базового сценария; суффикс при коллизии с UNIQUE(name).
        candidate := 'Базовые правила · ' || t.socket;
        suffix := 1;
        WHILE EXISTS (SELECT 1 FROM scenarios WHERE name = candidate) LOOP
            suffix := suffix + 1;
            candidate := 'Базовые правила · ' || t.socket || ' (' || suffix || ')';
        END LOOP;

        INSERT INTO scenarios (name, description, socket, status, is_base)
        VALUES (candidate, '', t.socket, 'active', TRUE)
        RETURNING id INTO base_id;

        -- Перенос правил: enabled и порядок (id → order_index) сохраняются.
        IF to_regclass('public.rules') IS NOT NULL THEN
            INSERT INTO scenario_rules (scenario_id, rule_type, match_key, match_value,
                                        new_value, value_type, direction, enabled,
                                        order_index, match_count, last_match_at)
            SELECT base_id, rule_type, match_key, match_value, new_value, value_type,
                   direction, enabled, ROW_NUMBER() OVER (ORDER BY id) - 1,
                   match_count, last_match_at
            FROM rules WHERE socket = t.socket;
        END IF;
    END LOOP;

    -- Правила без цели (socket без FK) архивируются, затем таблица удаляется.
    IF to_regclass('public.rules') IS NOT NULL THEN
        CREATE TABLE IF NOT EXISTS rules_orphaned_003 AS
            SELECT * FROM rules WHERE socket NOT IN (SELECT socket FROM settings);
        DROP TABLE rules;
    END IF;
END $$;
""",
    ),
    (
        4,
        "target_rename_cascade",
        """
-- Миграция 004: каскадное переименование целей (settings.socket — PRIMARY KEY).
-- FK scenarios.socket пересоздаётся с ON UPDATE CASCADE: UPDATE PK теперь
-- автоматически обновляет scenarios.socket. ON DELETE CASCADE миграции 003
-- сохраняется. messages.socket и logs.socket FK не имеют — их каскад выполняет
-- crud.rename_setting вручную в той же транзакции. Миграция аддитивна и
-- идемпотентна: данные не изменяются, только правило обновления FK.
ALTER TABLE scenarios DROP CONSTRAINT IF EXISTS scenarios_socket_fkey;
ALTER TABLE scenarios ADD CONSTRAINT scenarios_socket_fkey
    FOREIGN KEY (socket) REFERENCES settings(socket)
    ON UPDATE CASCADE ON DELETE CASCADE;
""",
    ),
    (
        5,
        "scenario_sections",
        """
-- Миграция 005: секции сценариев (группировка по аналогии с секциями целей, 002).
-- Аддитивна и идемпотентна; выполняется в одной транзакции.
CREATE TABLE IF NOT EXISTS scenario_sections (
    id          SERIAL PRIMARY KEY,
    name        TEXT NOT NULL,
    order_index INTEGER NOT NULL DEFAULT 0,   -- серверный ручной порядок
    created_at  TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Уникальность имени без учёта регистра после trim (как uq_sections_name_lower).
CREATE UNIQUE INDEX IF NOT EXISTS uq_scenario_sections_name_lower
    ON scenario_sections (lower(btrim(name)));

-- Уникальность позиции: порядок секций без дублей (как uq_sections_order).
CREATE UNIQUE INDEX IF NOT EXISTS uq_scenario_sections_order
    ON scenario_sections (order_index);

-- Привязка сценария к секции. ON DELETE SET NULL — удаление секции
-- ОСВОБОЖДАЕТ сценарии, каскадное удаление сценариев запрещено.
-- Существующие сценарии остаются без секции (колонка NULL по умолчанию).
ALTER TABLE scenarios
    ADD COLUMN IF NOT EXISTS section_id INTEGER
        REFERENCES scenario_sections(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_scenarios_section
    ON scenarios (section_id);
""",
    ),
    (
        6,
        "nested_sections",
        """
-- Миграция 006: вложенные секции целей и сценариев (parent_id).
-- Аддитивна и идемпотентна; существующие секции остаются верхнеуровневыми
-- (parent_id IS NULL), привязки целей и сценариев не меняются.
-- ON DELETE SET NULL: удаление родителя поднимает дочерние секции на верхний
-- уровень, не удаляя ни секции, ни цели/сценарии.
ALTER TABLE sections
    ADD COLUMN IF NOT EXISTS parent_id INTEGER
        REFERENCES sections(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_sections_parent
    ON sections (parent_id);

ALTER TABLE scenario_sections
    ADD COLUMN IF NOT EXISTS parent_id INTEGER
        REFERENCES scenario_sections(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_scenario_sections_parent
    ON scenario_sections (parent_id);
""",
    ),
    # будущие фазы добавляют (7, ...) — только append,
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
        logger.info(
            "Log retention: removed %d old log entries (kept %d)", removed, MAX_LOGS)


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
    logger.info("Database initialized (PostgreSQL): %s",
                DATABASE_URL.split("@")[-1])
