"""Запросы к БД для правил, логов, настроек сокетов и сохранённых сообщений."""

import json

import aiosqlite

from .models import (
    LogIn,
    MessageCreate,
    MessageUpdate,
    RuleCreate,
    RuleUpdate,
    SettingCreate,
    SettingUpdate,
)


# --------------------------------------------------------------------------
# RULES
# --------------------------------------------------------------------------
async def list_rules(db: aiosqlite.Connection) -> list[dict]:
    cur = await db.execute("SELECT * FROM rules ORDER BY socket, id")
    rows = await cur.fetchall()
    return [dict(r) for r in rows]


async def get_rule(db: aiosqlite.Connection, rule_id: int) -> dict | None:
    cur = await db.execute("SELECT * FROM rules WHERE id = ?", (rule_id,))
    row = await cur.fetchone()
    return dict(row) if row else None


async def create_rule(db: aiosqlite.Connection, rule: RuleCreate) -> dict:
    cur = await db.execute(
        """INSERT INTO rules (socket, rule_type, match_key, match_value,
                              new_value, value_type, direction, enabled)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            rule.socket,
            rule.rule_type,
            rule.match_key,
            rule.match_value,
            rule.new_value,
            rule.value_type,
            rule.direction,
            int(rule.enabled),
        ),
    )
    await db.commit()
    assert cur.lastrowid is not None
    result = await get_rule(db, cur.lastrowid)
    assert result is not None
    return result


async def update_rule(db: aiosqlite.Connection, rule_id: int, patch: RuleUpdate) -> dict | None:
    fields = patch.model_dump(exclude_unset=True)
    if not fields:
        return await get_rule(db, rule_id)
    if "enabled" in fields:
        fields["enabled"] = int(fields["enabled"])
    # S-009: f-string безопасен — имена колонок берутся из Pydantic-модели, а не из пользовательского ввода.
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


async def create_setting(db: aiosqlite.Connection, s: SettingCreate) -> dict:
    await db.execute(
        """INSERT INTO settings (socket, url_match, enabled, kind, method)
           VALUES (?, ?, ?, ?, ?)""",
        (s.socket, s.url_match, int(s.enabled), s.kind, s.method),
    )
    await db.commit()
    cur = await db.execute("SELECT * FROM settings WHERE socket = ?", (s.socket,))
    row = await cur.fetchone()
    assert row is not None
    return dict(row)


async def delete_setting(db: aiosqlite.Connection, socket: str) -> bool:
    # Удаляем цель вместе с её правилами.
    await db.execute("DELETE FROM rules WHERE socket = ?", (socket,))
    cur = await db.execute("DELETE FROM settings WHERE socket = ?", (socket,))
    await db.commit()
    return cur.rowcount > 0


async def update_setting(
    db: aiosqlite.Connection, socket: str, patch: SettingUpdate
) -> dict | None:
    fields = patch.model_dump(exclude_unset=True)
    if fields:
        if "enabled" in fields:
            fields["enabled"] = int(fields["enabled"])
        # S-009: f-string безопасен — имена колонок берутся из Pydantic-модели, а не из пользовательского ввода.
        assignments = ", ".join(f"{k} = ?" for k in fields)
        values = list(fields.values()) + [socket]
        await db.execute(f"UPDATE settings SET {assignments} WHERE socket = ?", values)
        await db.commit()
    cur = await db.execute("SELECT * FROM settings WHERE socket = ?", (socket,))
    row = await cur.fetchone()
    return dict(row) if row else None


# --------------------------------------------------------------------------
# LOGS
# --------------------------------------------------------------------------
async def insert_log(db: aiosqlite.Connection, log: LogIn) -> dict:
    cur = await db.execute(
        """INSERT INTO logs (socket, url, changed, before_json, after_json, event, kind)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        (
            log.socket,
            log.url,
            int(log.changed),
            log.before_json,
            log.after_json,
            log.event,
            log.kind,
        ),
    )
    # Диагностика (S4-1): инкрементим match_count для правил, которые сработали.
    if log.changed_paths:
        changed = set(log.changed_paths)
        ph = ",".join("?" * len(changed))
        await db.execute(
            f"""UPDATE rules SET match_count = match_count + 1,
                 last_match_at = datetime('now')
             WHERE socket = ? AND enabled = 1 AND (
                 (rule_type = 'set_path' AND match_key IN ({ph}))
                 OR (rule_type = 'set_body' AND '__body__' IN ({ph}))
             )""",
            [log.socket] + list(changed) + list(changed),
        )
    await db.commit()
    assert cur.lastrowid is not None
    row_cur = await db.execute("SELECT * FROM logs WHERE id = ?", (cur.lastrowid,))
    row = await row_cur.fetchone()
    assert row is not None
    return dict(row)


async def list_logs(
    db: aiosqlite.Connection,
    limit: int = 100,
    socket: str | None = None,
    changed_only: bool = False,
    kind: str | None = None,
) -> list[dict]:
    query = "SELECT * FROM logs"
    conditions = []
    params: list = []
    if socket:
        conditions.append("socket = ?")
        params.append(socket)
    if kind:
        conditions.append("kind = ?")
        params.append(kind)
    if changed_only:
        conditions.append("changed = 1")
    if conditions:
        query += " WHERE " + " AND ".join(conditions)
    query += " ORDER BY id DESC LIMIT ?"
    params.append(limit)
    cur = await db.execute(query, params)
    rows = await cur.fetchall()
    # Отдаём в хронологическом порядке (старые -> новые).
    return [dict(r) for r in reversed(list(rows))]


async def clear_logs(db: aiosqlite.Connection) -> int:
    cur = await db.execute("DELETE FROM logs")
    await db.commit()
    return cur.rowcount


# --------------------------------------------------------------------------
# MESSAGES (сохранённые сокет-сообщения)
# --------------------------------------------------------------------------
async def list_messages(db: aiosqlite.Connection) -> list[dict]:
    cur = await db.execute("SELECT * FROM messages ORDER BY id DESC")
    rows = await cur.fetchall()
    return [dict(r) for r in rows]


async def get_message(db: aiosqlite.Connection, message_id: int) -> dict | None:
    cur = await db.execute("SELECT * FROM messages WHERE id = ?", (message_id,))
    row = await cur.fetchone()
    return dict(row) if row else None


async def create_message(db: aiosqlite.Connection, msg: MessageCreate) -> dict:
    cur = await db.execute(
        """INSERT INTO messages (name, socket, raw_json, edited_json, kind, direction)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (msg.name, msg.socket, msg.raw_json, msg.edited_json, msg.kind, msg.direction),
    )
    await db.commit()
    assert cur.lastrowid is not None
    result = await get_message(db, cur.lastrowid)
    assert result is not None
    return result


async def update_message(
    db: aiosqlite.Connection, message_id: int, patch: MessageUpdate
) -> dict | None:
    fields = patch.model_dump(exclude_unset=True)
    if fields:
        fields["updated_at"] = None  # перепишем ниже через datetime('now')
        assignments = ", ".join(
            "updated_at = datetime('now')" if k == "updated_at" else f"{k} = ?" for k in fields
        )
        values = [v for k, v in fields.items() if k != "updated_at"] + [message_id]
        await db.execute(f"UPDATE messages SET {assignments} WHERE id = ?", values)
        await db.commit()
    return await get_message(db, message_id)


async def delete_message(db: aiosqlite.Connection, message_id: int) -> bool:
    cur = await db.execute("DELETE FROM messages WHERE id = ?", (message_id,))
    await db.commit()
    return cur.rowcount > 0


# --------------------------------------------------------------------------
# Генерация правил по пути из разницы raw ↔ edited
# --------------------------------------------------------------------------
def _flatten(obj, prefix: str = "") -> dict:
    """Разложить JSON в плоскую карту {path: скаляр}. Путь: a.b, a[0].c."""
    out: dict = {}
    if isinstance(obj, dict):
        for k, v in obj.items():
            p = f"{prefix}.{k}" if prefix else str(k)
            if isinstance(v, (dict, list)):
                out.update(_flatten(v, p))
            else:
                out[p] = v
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            p = f"{prefix}[{i}]"
            if isinstance(v, (dict, list)):
                out.update(_flatten(v, p))
            else:
                out[p] = v
    else:
        if prefix:
            out[prefix] = obj
    return out


def _infer_type(v) -> str:
    if isinstance(v, bool):
        return "boolean"
    if isinstance(v, (int, float)):
        return "number"
    return "string"


def _to_new_value(v) -> str:
    if isinstance(v, bool):
        return "true" if v else "false"
    return str(v)


async def generate_path_rules(
    db: aiosqlite.Connection, msg: dict, all_fields: bool = False
) -> list[dict]:
    """
    Создать/обновить правила set_path по шаблону.

    По умолчанию (all_fields=False) правила создаются только для изменённых
    полей (raw ≠ edited). При all_fields=True правило создаётся для каждого
    листа шаблона (шаблон целиком становится подменой). Возвращает созданные правила.
    """
    socket = msg.get("socket")
    if not socket:
        raise ValueError("у сообщения не задан сокет")
    direction = msg.get("direction") or "both"
    raw = _flatten(json.loads(msg["raw_json"]))
    edited = _flatten(json.loads(msg["edited_json"]))

    created: list[dict] = []
    for path, new_val in edited.items():
        if not all_fields and path in raw and raw[path] == new_val:
            continue  # не менялось (режим «только изменённые»)
        value_type = _infer_type(new_val)
        new_value = _to_new_value(new_val)
        # upsert: убираем прежнее set_path-правило с тем же сокетом, путём и направлением
        await db.execute(
            "DELETE FROM rules WHERE socket = ? AND rule_type = 'set_path' "
            "AND match_key = ? AND direction = ?",
            (socket, path, direction),
        )
        cur = await db.execute(
            """INSERT INTO rules (socket, rule_type, match_key, match_value,
                                  new_value, value_type, direction, enabled)
               VALUES (?, 'set_path', ?, NULL, ?, ?, ?, 1)""",
            (socket, path, new_value, value_type, direction),
        )
        assert cur.lastrowid is not None
        r = await get_rule(db, cur.lastrowid)
        if r:
            created.append(r)
    await db.commit()
    return created
