"""
SQLite-хранилище инструмента: подключение, схема и сиды по умолчанию.

Backend — единственный владелец БД (см. план), поэтому все обращения к SQLite
проходят здесь. Включаем WAL для более дружелюбной конкурентности чтения.
"""

import os
import aiosqlite

DB_PATH = os.environ.get("DB_PATH", "/data/app.db")

# Сокеты по умолчанию и их URL-подстроки для определения соединения.
DEFAULT_SETTINGS = [
    ("Chip WS", "/chip-ws", 1),
    ("List WS", "/list-ws", 1),
    ("WS", "/ws", 1),
]

SCHEMA = """
CREATE TABLE IF NOT EXISTS rules (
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

CREATE TABLE IF NOT EXISTS logs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    ts          TEXT NOT NULL DEFAULT (datetime('now')),
    socket      TEXT NOT NULL,
    url         TEXT,
    changed     INTEGER NOT NULL DEFAULT 0,
    before_json TEXT,
    after_json  TEXT,
    event       TEXT NOT NULL DEFAULT 'message'
);
CREATE INDEX IF NOT EXISTS idx_logs_ts ON logs (ts);

CREATE TABLE IF NOT EXISTS settings (
    socket    TEXT PRIMARY KEY,
    url_match TEXT NOT NULL,
    enabled   INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS messages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    socket      TEXT,
    raw_json    TEXT NOT NULL,
    edited_json TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
"""


async def get_db() -> aiosqlite.Connection:
    """Открыть подключение с включённым WAL и row_factory."""
    conn = await aiosqlite.connect(DB_PATH)
    conn.row_factory = aiosqlite.Row
    await conn.execute("PRAGMA journal_mode=WAL;")
    await conn.execute("PRAGMA foreign_keys=ON;")
    return conn


async def _migrate(conn: aiosqlite.Connection) -> None:
    """Лёгкие миграции для уже существующих баз (новые колонки/типы)."""
    # logs.event — добавление колонки события
    cur = await conn.execute("PRAGMA table_info(logs)")
    cols = {row[1] for row in await cur.fetchall()}
    if "event" not in cols:
        await conn.execute(
            "ALTER TABLE logs ADD COLUMN event TEXT NOT NULL DEFAULT 'message'"
        )

    # rules.rule_type — старый CHECK не знает 'set_path'. SQLite не умеет
    # менять CHECK — пересоздаём таблицу с сохранением данных.
    cur = await conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='rules'"
    )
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


async def init_db() -> None:
    """Создать схему и засеять настройки сокетов по умолчанию."""
    os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
    conn = await get_db()
    try:
        await conn.executescript(SCHEMA)
        await _migrate(conn)
        for socket, url_match, enabled in DEFAULT_SETTINGS:
            await conn.execute(
                "INSERT OR IGNORE INTO settings (socket, url_match, enabled) "
                "VALUES (?, ?, ?)",
                (socket, url_match, enabled),
            )
        await conn.commit()
    finally:
        await conn.close()
