"""Запросы к БД для правил, логов, настроек сокетов и сохранённых сообщений."""

import json

import asyncpg

from .database import row_to_dict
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
async def list_rules(pool: asyncpg.Pool) -> list[dict]:
    rows = await pool.fetch("SELECT * FROM rules ORDER BY socket, id")
    return [row_to_dict(r) for r in rows]


async def get_rule(pool: asyncpg.Pool, rule_id: int) -> dict | None:
    row = await pool.fetchrow("SELECT * FROM rules WHERE id = $1", rule_id)
    return row_to_dict(row) if row else None


async def create_rule(pool: asyncpg.Pool, rule: RuleCreate) -> dict:
    new_id = await pool.fetchval(
        """INSERT INTO rules (socket, rule_type, match_key, match_value,
                              new_value, value_type, direction, enabled)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id""",
        rule.socket,
        rule.rule_type,
        rule.match_key,
        rule.match_value,
        rule.new_value,
        rule.value_type,
        rule.direction,
        rule.enabled,
    )
    result = await get_rule(pool, new_id)
    assert result is not None
    return result


async def update_rule(pool: asyncpg.Pool, rule_id: int, patch: RuleUpdate) -> dict | None:
    fields = patch.model_dump(exclude_unset=True)
    if not fields:
        return await get_rule(pool, rule_id)
    # Строим UPDATE с нумерованными плейсхолдерами ($1, $2, ...).
    parts = []
    values = []
    for i, (k, v) in enumerate(fields.items(), start=1):
        parts.append(f"{k} = ${i}")
        values.append(v)
    idx = len(values) + 1
    values.append(rule_id)
    assignments = ", ".join(parts)
    await pool.execute(f"UPDATE rules SET {assignments} WHERE id = ${idx}", *values)
    return await get_rule(pool, rule_id)


async def delete_rule(pool: asyncpg.Pool, rule_id: int) -> bool:
    result = await pool.execute("DELETE FROM rules WHERE id = $1", rule_id)
    # asyncpg возвращает "DELETE N"
    return result and result.endswith(" 0") is False and int(result.split()[-1]) > 0


# --------------------------------------------------------------------------
# SETTINGS
# --------------------------------------------------------------------------
async def list_settings(pool: asyncpg.Pool) -> list[dict]:
    rows = await pool.fetch("SELECT * FROM settings ORDER BY socket")
    return [row_to_dict(r) for r in rows]


async def create_setting(pool: asyncpg.Pool, s: SettingCreate) -> dict:
    await pool.execute(
        """INSERT INTO settings (socket, url_match, enabled, kind, method)
           VALUES ($1, $2, $3, $4, $5)""",
        s.socket,
        s.url_match,
        s.enabled,
        s.kind,
        s.method,
    )
    row = await pool.fetchrow("SELECT * FROM settings WHERE socket = $1", s.socket)
    assert row is not None
    return row_to_dict(row)


async def delete_setting(pool: asyncpg.Pool, socket: str) -> bool:
    # Удаляем цель вместе с её правилами.
    await pool.execute("DELETE FROM rules WHERE socket = $1", socket)
    result = await pool.execute("DELETE FROM settings WHERE socket = $1", socket)
    return result and int(result.split()[-1]) > 0


async def update_setting(
    pool: asyncpg.Pool, socket: str, patch: SettingUpdate
) -> dict | None:
    fields = patch.model_dump(exclude_unset=True)
    if fields:
        parts = []
        values = []
        for i, (k, v) in enumerate(fields.items(), start=1):
            parts.append(f"{k} = ${i}")
            values.append(v)
        idx = len(values) + 1
        values.append(socket)
        assignments = ", ".join(parts)
        await pool.execute(
            f"UPDATE settings SET {assignments} WHERE socket = ${idx}", *values
        )
    row = await pool.fetchrow("SELECT * FROM settings WHERE socket = $1", socket)
    return row_to_dict(row) if row else None


# --------------------------------------------------------------------------
# LOGS
# --------------------------------------------------------------------------
async def insert_log(pool: asyncpg.Pool, log: LogIn) -> dict:
    new_id = await pool.fetchval(
        """INSERT INTO logs (socket, url, changed, before_json, after_json, event, kind)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id""",
        log.socket,
        log.url,
        log.changed,
        log.before_json,
        log.after_json,
        log.event,
        log.kind,
    )
    # Диагностика (S4-1): инкрементим match_count для правил, которые сработали.
    if log.changed_paths:
        changed = list(set(log.changed_paths))
        n = len(changed)
        # Плейсхолдеры: $1 = socket, $2..$n+1 = changed_paths (для match_key),
        # $n+2..$2n+1 = те же changed_paths (для set_body check).
        ph1 = ", ".join(f"${i+1}" for i in range(n))
        await pool.execute(
            f"""UPDATE rules SET match_count = match_count + 1,
                     last_match_at = NOW()
             WHERE socket = $1 AND enabled = TRUE AND (
                 (rule_type = 'set_path' AND match_key IN ({ph1}))
                 OR (rule_type = 'set_body' AND '__body__' IN ({ph1}))
             )""",
            log.socket,
            *changed,
        )
    row = await pool.fetchrow("SELECT * FROM logs WHERE id = $1", new_id)
    assert row is not None
    return row_to_dict(row)


async def list_logs(
    pool: asyncpg.Pool,
    limit: int = 100,
    socket: str | None = None,
    changed_only: bool = False,
    kind: str | None = None,
) -> list[dict]:
    query = "SELECT * FROM logs"
    conditions = []
    params: list = []
    idx = 1
    if socket:
        conditions.append(f"socket = ${idx}")
        params.append(socket)
        idx += 1
    if kind:
        conditions.append(f"kind = ${idx}")
        params.append(kind)
        idx += 1
    if changed_only:
        conditions.append("changed = TRUE")
    if conditions:
        query += " WHERE " + " AND ".join(conditions)
    query += f" ORDER BY id DESC LIMIT ${idx}"
    params.append(limit)
    rows = await pool.fetch(query, *params)
    # Отдаём в хронологическом порядке (старые -> новые).
    return [row_to_dict(r) for r in reversed(list(rows))]


async def clear_logs(pool: asyncpg.Pool) -> int:
    result = await pool.execute("DELETE FROM logs")
    return int(result.split()[-1])


# --------------------------------------------------------------------------
# MESSAGES (сохранённые сокет-сообщения)
# --------------------------------------------------------------------------
async def list_messages(pool: asyncpg.Pool) -> list[dict]:
    rows = await pool.fetch("SELECT * FROM messages ORDER BY id DESC")
    return [row_to_dict(r) for r in rows]


async def get_message(pool: asyncpg.Pool, message_id: int) -> dict | None:
    row = await pool.fetchrow("SELECT * FROM messages WHERE id = $1", message_id)
    return row_to_dict(row) if row else None


async def create_message(pool: asyncpg.Pool, msg: MessageCreate) -> dict:
    new_id = await pool.fetchval(
        """INSERT INTO messages (name, socket, raw_json, edited_json, kind, direction)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id""",
        msg.name,
        msg.socket,
        msg.raw_json,
        msg.edited_json,
        msg.kind,
        msg.direction,
    )
    result = await get_message(pool, new_id)
    assert result is not None
    return result


async def update_message(
    pool: asyncpg.Pool, message_id: int, patch: MessageUpdate
) -> dict | None:
    fields = patch.model_dump(exclude_unset=True)
    if fields:
        parts = []
        values = []
        idx = 1
        for k, v in fields.items():
            if k == "updated_at":
                # updated_at устанавливается серверным NOW()
                parts.append("updated_at = NOW()")
            else:
                parts.append(f"{k} = ${idx}")
                values.append(v)
                idx += 1
        values.append(message_id)
        assignments = ", ".join(parts)
        await pool.execute(
            f"UPDATE messages SET {assignments} WHERE id = ${idx}", *values
        )
    return await get_message(pool, message_id)


async def delete_message(pool: asyncpg.Pool, message_id: int) -> bool:
    result = await pool.execute("DELETE FROM messages WHERE id = $1", message_id)
    return result and int(result.split()[-1]) > 0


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
    pool: asyncpg.Pool, msg: dict, all_fields: bool = False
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
        await pool.execute(
            "DELETE FROM rules WHERE socket = $1 AND rule_type = 'set_path' "
            "AND match_key = $2 AND direction = $3",
            socket,
            path,
            direction,
        )
        new_id = await pool.fetchval(
            """INSERT INTO rules (socket, rule_type, match_key, match_value,
                                  new_value, value_type, direction, enabled)
               VALUES ($1, 'set_path', $2, NULL, $3, $4, $5, TRUE)
               RETURNING id""",
            socket,
            path,
            new_value,
            value_type,
            direction,
        )
        r = await get_rule(pool, new_id)
        if r:
            created.append(r)
    return created
