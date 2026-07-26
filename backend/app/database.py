"""
SQLite-хранилище инструмента: подключение, схема и сиды по умолчанию.

Backend — единственный владелец БД (см. план), поэтому все обращения к SQLite
проходят здесь. Включаем WAL для более дружелюбной конкурентности чтения.

Архитектура подключения (Phase 1 — F-005):
    Одно персистентное aiosqlite-соединение, управляемое через lifespan.
    init_db() — создаёт и сохраняет подключение.
    get_db()  — возвращает общее подключение (без закрытия).
    close_db() — закрывает подключение при shutdown.
"""

import logging
import os

import aiosqlite

logger = logging.getLogger(__name__)

DB_PATH = os.environ.get("DB_PATH", "/data/app.db")
MAX_LOGS = int(os.environ.get("MAX_LOGS", "50000"))

# Персистентное подключение. Создаётся в init_db(), закрывается в close_db().
_pool: aiosqlite.Connection | None = None

# Целей по умолчанию нет: пользователь создаёт свои цели в UI («+ Новая цель»)
# или через POST /api/settings. Инструмент не привязан к каким-либо сокетам.

SCHEMA = """
CREATE TABLE IF NOT EXISTS rules (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    socket      TEXT NOT NULL,
    rule_type   TEXT NOT NULL CHECK (rule_type IN ('set_key', 'replace_value', 'set_path', 'set_body')),
    match_key   TEXT,
    match_value TEXT,
    new_value   TEXT NOT NULL,
    value_type  TEXT NOT NULL DEFAULT 'string'
                CHECK (value_type IN ('string', 'number', 'boolean', 'json')),
    direction   TEXT NOT NULL DEFAULT 'both'
                CHECK (direction IN ('request', 'response', 'both')),
    enabled     INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    match_count INTEGER NOT NULL DEFAULT 0,
    last_match_at TEXT
);

CREATE TABLE IF NOT EXISTS logs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    ts          TEXT NOT NULL DEFAULT (datetime('now')),
    socket      TEXT NOT NULL,
    url         TEXT,
    changed     INTEGER NOT NULL DEFAULT 0,
    before_json TEXT,
    after_json  TEXT,
    event       TEXT NOT NULL DEFAULT 'message',
    kind        TEXT NOT NULL DEFAULT 'ws'
);
CREATE INDEX IF NOT EXISTS idx_logs_ts ON logs (ts);

CREATE TABLE IF NOT EXISTS settings (
    socket    TEXT PRIMARY KEY,
    url_match TEXT NOT NULL,
    enabled   INTEGER NOT NULL DEFAULT 1,
    kind      TEXT NOT NULL DEFAULT 'ws',
    method    TEXT
);

CREATE TABLE IF NOT EXISTS messages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    socket      TEXT,
    raw_json    TEXT NOT NULL,
    edited_json TEXT NOT NULL,
    kind        TEXT NOT NULL DEFAULT 'websocket',
    direction   TEXT NOT NULL DEFAULT 'both',
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
"""


async def _new_connection() -> aiosqlite.Connection:
    """Открыть новое подключение с включённым WAL и row_factory."""
    conn = await aiosqlite.connect(DB_PATH)
    conn.row_factory = aiosqlite.Row
    await conn.execute("PRAGMA journal_mode=WAL;")
    await conn.execute("PRAGMA foreign_keys=ON;")
    return conn


async def get_db() -> aiosqlite.Connection:
    """Вернуть персистентное подключение (F-005).

    Если подключение ещё не создано (например, в тестах), создать новое.
    Вызывающий код НЕ должен закрывать это подключение.
    """
    global _pool
    if _pool is None:
        _pool = await _new_connection()
    return _pool


async def close_db() -> None:
    """Закрыть персистентное подключение. Вызывается при shutdown."""
    global _pool
    if _pool is not None:
        await _pool.close()
        _pool = None
        logger.info("Database connection closed")


async def _migrate(conn: aiosqlite.Connection) -> None:
    """Лёгкие миграции для уже существующих баз (новые колонки/типы)."""
    # logs.event — добавление колонки события
    cur = await conn.execute("PRAGMA table_info(logs)")
    cols = {row[1] for row in await cur.fetchall()}
    if "event" not in cols:
        await conn.execute("ALTER TABLE logs ADD COLUMN event TEXT NOT NULL DEFAULT 'message'")
    if "kind" not in cols:
        await conn.execute("ALTER TABLE logs ADD COLUMN kind TEXT NOT NULL DEFAULT 'ws'")

    # settings: kind / method для HTTP-целей
    cur = await conn.execute("PRAGMA table_info(settings)")
    scols = {row[1] for row in await cur.fetchall()}
    if "kind" not in scols:
        await conn.execute("ALTER TABLE settings ADD COLUMN kind TEXT NOT NULL DEFAULT 'ws'")
    if "method" not in scols:
        await conn.execute("ALTER TABLE settings ADD COLUMN method TEXT")

    # messages: kind (websocket/http) + direction
    cur = await conn.execute("PRAGMA table_info(messages)")
    mcols = {row[1] for row in await cur.fetchall()}
    if "kind" not in mcols:
        await conn.execute("ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'websocket'")
    if "direction" not in mcols:
        await conn.execute("ALTER TABLE messages ADD COLUMN direction TEXT NOT NULL DEFAULT 'both'")

    # rules.rule_type — старый CHECK не знает 'set_path'. SQLite не умеет
    # менять CHECK — пересоздаём таблицу с сохранением данных.
    cur = await conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='rules'")
    row = await cur.fetchone()
    if row and row[0] and "set_path" not in row[0]:
        await conn.executescript(
            """
            ALTER TABLE rules RENAME TO rules_old;
            CREATE TABLE rules (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                socket      TEXT NOT NULL,
                rule_type   TEXT NOT NULL CHECK (rule_type IN ('set_key', 'replace_value', 'set_path')),
                match_key   TEXT,
                match_value TEXT,
                new_value   TEXT NOT NULL,
                value_type  TEXT NOT NULL DEFAULT 'string'
                            CHECK (value_type IN ('string', 'number', 'boolean', 'json')),
                enabled     INTEGER NOT NULL DEFAULT 1,
                created_at  TEXT NOT NULL DEFAULT (datetime('now'))
            );
            INSERT INTO rules (id, socket, rule_type, match_key, match_value,
                               new_value, value_type, enabled, created_at)
                SELECT id, socket, rule_type, match_key, match_value,
                       new_value, value_type, enabled, created_at FROM rules_old;
            DROP TABLE rules_old;
            """
        )

    # rules.direction — направление применения (для HTTP).
    # Добавляем ПОСЛЕ возможного пересоздания таблицы выше.
    cur = await conn.execute("PRAGMA table_info(rules)")
    rcols = {row[1] for row in await cur.fetchall()}
    if "direction" not in rcols:
        await conn.execute("ALTER TABLE rules ADD COLUMN direction TEXT NOT NULL DEFAULT 'both'")

    # rules.rule_type — добавление 'set_body' (полная подмена тела). Старый CHECK
    # его не знает; SQLite не умеет менять CHECK — пересоздаём таблицу, сохраняя
    # данные и колонку direction (она уже гарантированно есть после блока выше).
    cur = await conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='rules'")
    row = await cur.fetchone()
    if row and row[0] and "set_body" not in row[0]:
        await conn.executescript(
            """
            ALTER TABLE rules RENAME TO rules_old;
            CREATE TABLE rules (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                socket      TEXT NOT NULL,
                rule_type   TEXT NOT NULL CHECK (rule_type IN ('set_key', 'replace_value', 'set_path', 'set_body')),
                match_key   TEXT,
                match_value TEXT,
                new_value   TEXT NOT NULL,
                value_type  TEXT NOT NULL DEFAULT 'string'
                            CHECK (value_type IN ('string', 'number', 'boolean', 'json')),
                direction   TEXT NOT NULL DEFAULT 'both'
                            CHECK (direction IN ('request', 'response', 'both')),
                enabled     INTEGER NOT NULL DEFAULT 1,
                created_at  TEXT NOT NULL DEFAULT (datetime('now'))
            );
            INSERT INTO rules (id, socket, rule_type, match_key, match_value,
                               new_value, value_type, direction, enabled, created_at)
                SELECT id, socket, rule_type, match_key, match_value,
                       new_value, value_type, direction, enabled, created_at FROM rules_old;
            DROP TABLE rules_old;
            """
        )

    # rules: match_count / last_match_at for diagnostics (S4-1)
    cur = await conn.execute("PRAGMA table_info(rules)")
    rcols = {row[1] for row in await cur.fetchall()}
    if "match_count" not in rcols:
        await conn.execute("ALTER TABLE rules ADD COLUMN match_count INTEGER NOT NULL DEFAULT 0")
    if "last_match_at" not in rcols:
        await conn.execute("ALTER TABLE rules ADD COLUMN last_match_at TEXT")

    # Составной индекс для фильтрованных запросов логов (socket + kind + ts).
    # Существенно ускоряет SELECT с WHERE socket=? и/или kind=? (PERF-E).
    await conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_logs_socket_kind_ts ON logs(socket, kind, ts)"
    )


async def _enforce_log_retention(conn: aiosqlite.Connection) -> None:
    """Удалить старые логи, превышающие MAX_LOGS. Запускается при старте. (F-003)"""
    if MAX_LOGS <= 0:
        return
    cur = await conn.execute("SELECT COUNT(*) FROM logs")
    row = await cur.fetchone()
    count = row[0] if row else 0
    if count > MAX_LOGS:
        await conn.execute(
            "DELETE FROM logs WHERE id NOT IN (SELECT id FROM logs ORDER BY id DESC LIMIT ?)",
            (MAX_LOGS,),
        )
        await conn.commit()
        removed = count - MAX_LOGS
        logger.info(
            "Log retention: removed %d old log entries (kept %d)", removed, MAX_LOGS)


async def init_db() -> None:
    """Создать схему, применить миграции, очистить старые логи и сохранить подключение. (F-003, F-005)"""
    global _pool
    os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
    # Закрываем предыдущее подключение, если есть (для тестов).
    if _pool is not None:
        await _pool.close()
    conn = await _new_connection()
    try:
        await conn.executescript(SCHEMA)
        await _migrate(conn)
        await _enforce_log_retention(conn)
        await conn.commit()
    except Exception:
        await conn.close()
        raise
    _pool = conn
    logger.info("Database initialized: %s", DB_PATH)
