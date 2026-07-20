"""Запросы к БД для правил, логов и настроек сокетов."""

from typing import Optional
import aiosqlite

from .models import RuleCreate, RuleUpdate, LogIn, SettingUpdate


# --------------------------------------------------------------------------
# RULES
# --------------------------------------------------------------------------
async def list_rules(db: aiosqlite.Connection) -> list[dict]:
    cur = await db.execute("SELECT * FROM rules ORDER BY socket, id")
    rows = await cur.fetchall()
    return [dict(r) for r in rows]


async def get_rule(db: aiosqlite.Connection, rule_id: int) -> Optional[dict]:
    cur = await db.execute("SELECT * FROM rules WHERE id = ?", (rule_id,))
    row = await cur.fetchone()
    return dict(row) if row else None


async def create_rule(db: aiosqlite.Connection, rule: RuleCreate) -> dict:
    cur = await db.execute(
        """INSERT INTO rules (socket, rule_type, match_key, match_value,
                              new_value, value_type, enabled)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        (
            rule.socket,
            rule.rule_type,
            rule.match_key,
            rule.match_value,
            rule.new_value,
            rule.value_type,
            int(rule.enabled),
        ),
    )
    await db.commit()
    return await get_rule(db, cur.lastrowid)


async def update_rule(
    db: aiosqlite.Connection, rule_id: int, patch: RuleUpdate
) -> Optional[dict]:
    fields = patch.model_dump(exclude_unset=True)
    if not fields:
        return await get_rule(db, rule_id)
    if "enabled" in fields:
        fields["enabled"] = int(fields["enabled"])
    assignments = ", ".join(f"{k} = ?" for k in fields)
    values = list(fields.values()) + [rule_id]
    await db.execute(f"UPDATE rules SET {assignments} WHERE id = ?", values)
    await db.commit()
    return await get_rule(db, rule_id)


async def delete_rule(db: aiosqlite.Connection, rule_id: int) -> bool:
    cur = await db.execute("DELETE FROM rules WHERE id = ?", (rule_id,))
    await db.commit()
    return cur.rowcount > 0


# --------------------------------------------------------------------------
# SETTINGS
# --------------------------------------------------------------------------
async def list_settings(db: aiosqlite.Connection) -> list[dict]:
    cur = await db.execute("SELECT * FROM settings ORDER BY socket")
    rows = await cur.fetchall()
    return [dict(r) for r in rows]


async def update_setting(
    db: aiosqlite.Connection, socket: str, patch: SettingUpdate
) -> Optional[dict]:
    fields = patch.model_dump(exclude_unset=True)
    if fields:
        if "enabled" in fields:
            fields["enabled"] = int(fields["enabled"])
        assignments = ", ".join(f"{k} = ?" for k in fields)
        values = list(fields.values()) + [socket]
        await db.execute(
            f"UPDATE settings SET {assignments} WHERE socket = ?", values
        )
        await db.commit()
    cur = await db.execute("SELECT * FROM settings WHERE socket = ?", (socket,))
    row = await cur.fetchone()
    return dict(row) if row else None


# --------------------------------------------------------------------------
# LOGS
# --------------------------------------------------------------------------
async def insert_log(db: aiosqlite.Connection, log: LogIn) -> dict:
    cur = await db.execute(
        """INSERT INTO logs (socket, url, changed, before_json, after_json, event)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (log.socket, log.url, int(log.changed), log.before_json, log.after_json, log.event),
    )
    await db.commit()
    row_cur = await db.execute("SELECT * FROM logs WHERE id = ?", (cur.lastrowid,))
    row = await row_cur.fetchone()
    return dict(row)


async def list_logs(
    db: aiosqlite.Connection,
    limit: int = 100,
    socket: Optional[str] = None,
    changed_only: bool = False,
) -> list[dict]:
    query = "SELECT * FROM logs"
    conditions = []
    params: list = []
    if socket:
        conditions.append("socket = ?")
        params.append(socket)
    if changed_only:
        conditions.append("changed = 1")
    if conditions:
        query += " WHERE " + " AND ".join(conditions)
    query += " ORDER BY id DESC LIMIT ?"
    params.append(limit)
    cur = await db.execute(query, params)
    rows = await cur.fetchall()
    # Отдаём в хронологическом порядке (старые -> новые).
    return [dict(r) for r in reversed(rows)]


async def clear_logs(db: aiosqlite.Connection) -> int:
    cur = await db.execute("DELETE FROM logs")
    await db.commit()
    return cur.rowcount
