"""Запросы к БД для правил, логов, настроек сокетов, сохранённых сообщений
и сценариев."""

import json
import re

import asyncpg

from .database import row_to_dict
from .models import (
    LogIn,
    MessageCreate,
    MessageUpdate,
    RuleCreate,
    RuleUpdate,
    ScenarioIn,
    ScenarioRuleIn,
    ScenarioStatus,
    SectionCreate,
    SectionRename,
    SectionReorder,
    SettingCreate,
    SettingUpdate,
)


# --------------------------------------------------------------------------
# Исключения слоя данных: «признаки» для маппинга в HTTP-коды роутерами
# (арх. §8.3, ARCH-002). Прочие ошибки БД здесь не перехватываются и уходят
# в error_handling_middleware (500).
# --------------------------------------------------------------------------
class ScenarioNameConflictError(Exception):
    """Дубль имени сценария (признак для HTTP 409)."""

    def __init__(self, message: str = "scenario name already exists"):
        super().__init__(message)


class ScenarioTargetMissingError(Exception):
    """Цель (settings.socket) не существует (признак для HTTP 422)."""

    def __init__(self, message: str = "target not found"):
        super().__init__(message)


class TargetHasScenariosError(Exception):
    """Удаление цели заблокировано: есть ссылающиеся сценарии (признак 409)."""

    def __init__(self, message: str = "target has scenarios"):
        super().__init__(message)


class SectionNameInvalidError(Exception):
    """Имя секции не прошло нормализацию/валидацию (признак для HTTP 422)."""

    def __init__(self, message: str = "section name is invalid"):
        super().__init__(message)


class SectionNameConflictError(Exception):
    """Дубль имени секции без учёта регистра после trim (признак для HTTP 409)."""

    def __init__(self, message: str = "section name already exists"):
        super().__init__(message)


class SectionNotFoundError(Exception):
    """Секция не найдена: 404 как ресурс пути, 422 как ссылка в теле (BR-12)."""

    def __init__(self, message: str = "section not found"):
        super().__init__(message)


class SectionOrderInvalidError(Exception):
    """Переданный порядок не является перестановкой id существующих секций (422)."""

    def __init__(self, message: str = "invalid section order"):
        super().__init__(message)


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
    try:
        await pool.execute(
            """INSERT INTO settings (socket, url_match, enabled, kind, method, section_id)
               VALUES ($1, $2, $3, $4, $5, $6)""",
            s.socket,
            s.url_match,
            s.enabled,
            s.kind,
            s.method,
            s.section_id,
        )
    except asyncpg.ForeignKeyViolationError as exc:
        # section_id ссылается на несуществующую секцию (BR-12, PD-23).
        raise SectionNotFoundError() from exc
    row = await pool.fetchrow("SELECT * FROM settings WHERE socket = $1", s.socket)
    assert row is not None
    return row_to_dict(row)


async def _has_scenarios(pool: asyncpg.Pool, socket: str) -> bool:
    """Есть ли сценарии, ссылающиеся на socket (защита целей, ADR-004)."""
    count = await pool.fetchval("SELECT COUNT(*) FROM scenarios WHERE socket = $1", socket)
    return bool(count)


async def delete_setting(pool: asyncpg.Pool, socket: str) -> bool:
    """Удалить цель вместе с её правилами.

    Защита целей (ADR-004): при наличии сценариев, ссылающихся на socket,
    удаление блокируется — поднимается TargetHasScenariosError (признак 409;
    политика ARCH-001 — любой сценарий, активный или нет). FK ON DELETE
    RESTRICT — второй барьер на гонку (ARCH-002): ForeignKeyViolationError
    маппится в тот же признак.
    """
    if await _has_scenarios(pool, socket):
        raise TargetHasScenariosError()
    try:
        # Удаляем цель вместе с её правилами.
        await pool.execute("DELETE FROM rules WHERE socket = $1", socket)
        result = await pool.execute("DELETE FROM settings WHERE socket = $1", socket)
    except asyncpg.ForeignKeyViolationError as exc:
        # Гонка: сценарий на socket появился между проверкой и удалением.
        raise TargetHasScenariosError() from exc
    return result and int(result.split()[-1]) > 0


async def update_setting(pool: asyncpg.Pool, socket: str, patch: SettingUpdate) -> dict | None:
    fields = patch.model_dump(exclude_unset=True)
    if fields:
        parts: list[str] = []
        values: list = []
        for i, (k, v) in enumerate(fields.items(), start=1):
            parts.append(f"{k} = ${i}")
            values.append(v)
        idx = len(values) + 1
        values.append(socket)
        assignments = ", ".join(parts)
        try:
            await pool.execute(f"UPDATE settings SET {assignments} WHERE socket = ${idx}", *values)
        except asyncpg.ForeignKeyViolationError as exc:
            raise SectionNotFoundError() from exc
    row = await pool.fetchrow("SELECT * FROM settings WHERE socket = $1", socket)
    return row_to_dict(row) if row else None


# --------------------------------------------------------------------------
# SECTIONS (секции целей: миграция 002, FR-S-6…FR-S-13, FR-S-22…FR-S-24)
# --------------------------------------------------------------------------
# --- Секции (миграция 002, TSM-001/TSM-009/TSM-010) ---
SECTION_NAME_MAX = 60  # кодовых точек Unicode (FR-S-6.2, PD-02)
_SECTION_ORDER_MAX = 1000  # защитная граница длины order (PD-13: ≤ 20 секций)
_SECTION_NAME_INDEX = "uq_sections_name_lower"
_SECTION_ORDER_INDEX = "uq_sections_order"
# Бюджет ретрая на гонку order_index (TSM-010, Р-34). Каждый раунд гарантирует
# победу ровно одного INSERT: uq_sections_order сериализует конкурентов, поэтому
# K одновременных созданий сходятся за K попыток. 8 — нормативный предел
# клиентской конкурентности allSettledLimited(tasks, 8) (03 §8.7), выведенный из
# asyncpg max_size=10; значение 2 не покрывало даже нормативный PY-п.12 (5 клиентов).
_SECTION_INSERT_ATTEMPTS = 8
# PostgreSQL не хранит U+0000; C0/DEL ломают рендер и toast (К-5).
_SECTION_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")


def normalize_section_name(raw: str) -> str:
    """Нормализация имени секции: удаление пробельных символов по краям.

    Python ``str.strip()`` убирает все Unicode-пробелы (включая U+00A0,
    U+2028), тогда как SQL ``btrim(name)`` — только ASCII-пробел. Расхождение
    снимается тем, что в БД ВСЕГДА пишется уже strip-нутое значение: выражение
    ``lower(btrim(name))`` для такого значения равно ``lower(name)``.
    """
    return raw.strip()


def validate_section_name(raw: str) -> str:
    """Нормализовать и проверить имя секции. Возвращает нормализованное имя.

    Поднимает SectionNameInvalidError (признак 422) если:
      * после strip длина 0 или > SECTION_NAME_MAX кодовых точек;
      * имя содержит управляющие символы C0/DEL/U+0000 (К-5).
    Уникальность без учёта регистра здесь НЕ проверяется — это состояние БД,
    её гарантирует uq_sections_name_lower (BR-10).
    """
    name = normalize_section_name(raw)
    if not name or len(name) > SECTION_NAME_MAX:
        raise SectionNameInvalidError()
    if _SECTION_CONTROL_RE.search(name):
        raise SectionNameInvalidError()
    return name


async def list_sections(pool: asyncpg.Pool) -> list[dict]:
    """Список секций: ORDER BY order_index, id (FR-S-12)."""
    rows = await pool.fetch("SELECT * FROM sections ORDER BY order_index, id")
    return [row_to_dict(r) for r in rows]


async def create_section(pool: asyncpg.Pool, payload: SectionCreate) -> dict:
    """Создать секцию в конце списка (FR-S-8). Возвращает созданную строку."""
    name = validate_section_name(payload.name)
    for attempt in range(_SECTION_INSERT_ATTEMPTS):
        try:
            row = await pool.fetchrow(
                """INSERT INTO sections (name, order_index)
                   VALUES ($1, COALESCE((SELECT MAX(order_index) FROM sections), -1) + 1)
                   RETURNING *""",
                name,
            )
        except asyncpg.UniqueViolationError as exc:
            if exc.constraint_name == _SECTION_NAME_INDEX:
                raise SectionNameConflictError() from exc
            if (
                exc.constraint_name == _SECTION_ORDER_INDEX
                and attempt + 1 < _SECTION_INSERT_ATTEMPTS
            ):
                # Гонка: параллельный create_section занял тот же order_index.
                continue
            raise
        assert row is not None
        return row_to_dict(row)
    raise SectionNameInvalidError()  # недостижимо при _SECTION_INSERT_ATTEMPTS >= 1


async def rename_section(pool: asyncpg.Pool, section_id: int, payload: SectionRename) -> dict:
    """Переименовать секцию. Поднимает SectionNotFoundError / SectionName*Error."""
    name = await pool.fetchval("SELECT name FROM sections WHERE id = $1", section_id)
    if name is None:
        raise SectionNotFoundError()
    new_name = validate_section_name(payload.name)
    try:
        row = await pool.fetchrow(
            "UPDATE sections SET name = $1 WHERE id = $2 RETURNING *", new_name, section_id
        )
    except asyncpg.UniqueViolationError as exc:
        raise SectionNameConflictError() from exc
    assert row is not None
    return row_to_dict(row)


async def delete_section(pool: asyncpg.Pool, section_id: int) -> int:
    """Удалить секцию одной транзакцией; возвращает число освобождённых целей.

    Поднимает SectionNotFoundError, если секции нет (транзакция откатывается).
    """
    async with pool.acquire() as conn, conn.transaction():
        released = await conn.fetchval(
            "SELECT COUNT(*) FROM settings WHERE section_id = $1", section_id
        )
        result = await conn.execute("DELETE FROM sections WHERE id = $1", section_id)
        if int(result.split()[-1]) == 0:
            raise SectionNotFoundError()  # → rollback, COUNT не «протекает»
        await _compact_order_index(conn)
    return int(released)


async def reorder_sections(pool: asyncpg.Pool, payload: SectionReorder) -> list[dict]:
    """Присвоить order_index по переданному списку одной транзакцией.

    Возвращает полный список секций в новом порядке. Поднимает
    SectionOrderInvalidError, если order не является перестановкой id.
    """
    order = payload.order
    # AR-05: ТОЛЬКО верхняя граница (DoS-guard, §10.5). Пустота списка сама по себе
    # ошибкой не является: при 0 секций [] — точная перестановка пустого множества (§4.4).
    if len(order) > _SECTION_ORDER_MAX:
        raise SectionOrderInvalidError()
    async with pool.acquire() as conn, conn.transaction():
        rows = await conn.fetch("SELECT id FROM sections")
        ids = {r["id"] for r in rows}
        if len(order) != len(ids) or set(order) != ids:
            # Дубли, чужой id, неполное покрытие, пустой список при N>0 — всё сюда (AC-24).
            # Пустой список при N==0 сюда НЕ попадает: 0 == 0 и set() == set() → 200 [] (§4.4, AR-05).
            raise SectionOrderInvalidError()
        await conn.execute("UPDATE sections SET order_index = -id - 1")
        await conn.executemany(
            "UPDATE sections SET order_index = $1 WHERE id = $2", list(
                enumerate(order))
        )
    return await list_sections(pool)


async def _compact_order_index(conn: asyncpg.Connection) -> None:
    """Перенумеровать order_index в 0..N-1 по текущему порядку (FR-S-24)."""
    rows = await conn.fetch("SELECT id FROM sections ORDER BY order_index, id")
    ids = [r["id"] for r in rows]
    if not ids:
        return
    # Фаза 1: уводим все значения в отрицательную область, заведомо свободную.
    # Без этого присваивание 0,1,2… «в лоб» задевает uq_sections_order на
    # промежуточных шагах (напр. порядок [2,0,1] → UPDATE 2→0 конфликтует с существующим 0).
    await conn.execute("UPDATE sections SET order_index = -id - 1")
    # Фаза 2: расставляем целевые значения. Все они ≥ 0 и уникальны.
    await conn.executemany(
        "UPDATE sections SET order_index = $1 WHERE id = $2", list(
            enumerate(ids))
    )


# --------------------------------------------------------------------------
# SCENARIOS (MVP «Сценарии»: арх. §4, §8.2/8.3, ADR-002/004/006)
# --------------------------------------------------------------------------
async def _target_exists(pool: asyncpg.Pool, socket: str) -> bool:
    """Предварительная проверка существования цели (арх. §8.3)."""
    row = await pool.fetchrow("SELECT 1 FROM settings WHERE socket = $1", socket)
    return row is not None


async def _insert_scenario_rules(
    conn: asyncpg.Connection,
    scenario_id: int,
    rules: list[ScenarioRuleIn],
) -> None:
    """INSERT правил сценария; order_index = позиция в массиве (0-based)."""
    for order_index, rule in enumerate(rules):
        await conn.execute(
            """INSERT INTO scenario_rules (scenario_id, rule_type, match_key,
                                           match_value, new_value, value_type,
                                           direction, enabled, order_index)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)""",
            scenario_id,
            rule.rule_type,
            rule.match_key,
            rule.match_value,
            rule.new_value,
            rule.value_type,
            rule.direction,
            rule.enabled,
            order_index,
        )


async def create_scenario(pool: asyncpg.Pool, scenario: ScenarioIn) -> dict:
    """Создать сценарий и его правила одной транзакцией (арх. §4.3).

    Новый сценарий всегда status='inactive'. Маппинг исключений (ARCH-002):
    UniqueViolationError → ScenarioNameConflictError (409),
    ForeignKeyViolationError → ScenarioTargetMissingError (422, гонка: цель
    удалена между проверкой и записью). Возвращает созданный сценарий
    с правилами.
    """
    if not await _target_exists(pool, scenario.socket):
        raise ScenarioTargetMissingError()
    try:
        async with pool.acquire() as conn, conn.transaction():
            new_id = await conn.fetchval(
                """INSERT INTO scenarios (name, description, socket, status)
                       VALUES ($1, $2, $3, 'inactive')
                       RETURNING id""",
                scenario.name,
                scenario.description,
                scenario.socket,
            )
            await _insert_scenario_rules(conn, new_id, scenario.rules)
    except asyncpg.UniqueViolationError as exc:
        raise ScenarioNameConflictError() from exc
    except asyncpg.ForeignKeyViolationError as exc:
        # Гонка: цель удалена между предварительной проверкой и INSERT.
        raise ScenarioTargetMissingError() from exc
    result = await get_scenario(pool, new_id)
    assert result is not None
    return result


async def list_scenarios(pool: asyncpg.Pool) -> list[dict]:
    """Список сценариев (ORDER BY id) с rules_count-агрегатом, без правил."""
    rows = await pool.fetch(
        """SELECT s.*, COUNT(r.id) AS rules_count
           FROM scenarios s
           LEFT JOIN scenario_rules r ON r.scenario_id = s.id
           GROUP BY s.id
           ORDER BY s.id"""
    )
    return [row_to_dict(r) for r in rows]


async def get_scenario(pool: asyncpg.Pool, scenario_id: int) -> dict | None:
    """Сценарий + правила (ORDER BY order_index); None при отсутствии."""
    row = await pool.fetchrow("SELECT * FROM scenarios WHERE id = $1", scenario_id)
    if row is None:
        return None
    result = row_to_dict(row)
    rule_rows = await pool.fetch(
        "SELECT * FROM scenario_rules WHERE scenario_id = $1 ORDER BY order_index",
        scenario_id,
    )
    result["rules"] = [row_to_dict(r) for r in rule_rows]
    return result


async def update_scenario(
    pool: asyncpg.Pool, scenario_id: int, scenario: ScenarioIn
) -> dict | None:
    """Whole-document обновление одной транзакцией (ADR-006, арх. §4.3).

    UPDATE метаданных (updated_at = NOW()) + DELETE всех правил + INSERT
    новых; status НЕ меняется (активация — отдельная операция). Возвращает
    None, если сценария с таким id нет. Маппинг исключений — как у
    create_scenario (ARCH-002).
    """
    if not await _target_exists(pool, scenario.socket):
        raise ScenarioTargetMissingError()
    try:
        async with pool.acquire() as conn, conn.transaction():
            updated = await conn.execute(
                """UPDATE scenarios
                       SET name = $1, description = $2, socket = $3,
                           updated_at = NOW()
                       WHERE id = $4""",
                scenario.name,
                scenario.description,
                scenario.socket,
                scenario_id,
            )
            if int(updated.split()[-1]) == 0:
                return None
            await conn.execute(
                "DELETE FROM scenario_rules WHERE scenario_id = $1",
                scenario_id,
            )
            await _insert_scenario_rules(conn, scenario_id, scenario.rules)
    except asyncpg.UniqueViolationError as exc:
        raise ScenarioNameConflictError() from exc
    except asyncpg.ForeignKeyViolationError as exc:
        # Гонка: цель удалена между предварительной проверкой и UPDATE.
        raise ScenarioTargetMissingError() from exc
    result = await get_scenario(pool, scenario_id)
    assert result is not None
    return result


async def delete_scenario(pool: asyncpg.Pool, scenario_id: int) -> bool:
    """Удалить сценарий; правила удаляются FK ON DELETE CASCADE (FR-M1)."""
    result = await pool.execute("DELETE FROM scenarios WHERE id = $1", scenario_id)
    return int(result.split()[-1]) > 0


async def set_scenario_status(
    pool: asyncpg.Pool, scenario_id: int, status: ScenarioStatus
) -> dict | None:
    """Установить статус сценария: UPDATE без предусловий (идемпотентно)
    + updated_at = NOW(). Возвращает обновлённый сценарий с правилами
    или None при отсутствии id."""
    result = await pool.execute(
        "UPDATE scenarios SET status = $1, updated_at = NOW() WHERE id = $2",
        status,
        scenario_id,
    )
    if int(result.split()[-1]) == 0:
        return None
    updated = await get_scenario(pool, scenario_id)
    assert updated is not None
    return updated


async def list_active_scenarios_with_rules(
    pool: asyncpg.Pool,
) -> tuple[list[dict], list[dict]]:
    """Активные сценарии (ORDER BY id) и их правила для delivery (TASK-06).

    Правила возвращаются полностью — включённые и выключенные: фильтр
    enabled выполняется в мёрже, паритет с rules (арх. §6.2). При отсутствии
    активных сценариев второй запрос к БД не выполняется (арх. §10).
    """
    scenario_rows = await pool.fetch("SELECT * FROM scenarios WHERE status = 'active' ORDER BY id")
    scenarios = [row_to_dict(r) for r in scenario_rows]
    if not scenarios:
        return [], []
    ids = [s["id"] for s in scenarios]
    rule_rows = await pool.fetch(
        "SELECT * FROM scenario_rules WHERE scenario_id = ANY($1) "
        "ORDER BY scenario_id, order_index",
        ids,
    )
    rules = [row_to_dict(r) for r in rule_rows]
    return scenarios, rules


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
        # Плейсхолдеры: $1 = socket, $2..$n+1 = changed_paths; тот же
        # диапазон переиспользуется в set_body-ветке (одни и те же значения).
        ph1 = ", ".join(f"${i + 2}" for i in range(n))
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


async def update_message(pool: asyncpg.Pool, message_id: int, patch: MessageUpdate) -> dict | None:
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
        await pool.execute(f"UPDATE messages SET {assignments} WHERE id = ${idx}", *values)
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
