"""Запросы к БД для сценариев, логов, настроек сокетов и сохранённых сообщений."""

import datetime
import json
import re
from collections.abc import Sequence

import asyncpg

from .database import row_to_dict
from .models import (
    BACKUP_FORMAT,
    BACKUP_VERSION,
    BackupDocument,
    BackupScenarioSection,
    BackupSection,
    LogIn,
    MessageCreate,
    MessageUpdate,
    ScenarioIn,
    ScenarioRuleIn,
    ScenarioSectionCreate,
    ScenarioSectionRename,
    ScenarioSectionReorder,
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


class SectionParentInvalidError(Exception):
    """Родительская секция не существует или создаёт цикл (признак 422, 2.4.0)."""

    def __init__(self, message: str = "invalid parent section"):
        super().__init__(message)


class BackupInvalidError(Exception):
    """Документ бэкапа не прошёл валидацию (признак для HTTP 422)."""

    def __init__(self, message: str = "invalid backup"):
        super().__init__(message)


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


async def delete_setting(pool: asyncpg.Pool, socket: str) -> bool:
    """Удалить цель вместе с её сценариями и их правилами.

    Каскад (миграция 003, отмена защиты ADR-004): FK scenarios.socket →
    settings.socket ON DELETE CASCADE удаляет сценарии цели, а FK
    scenario_rules.scenario_id ON DELETE CASCADE — их правила. Логи цели
    сохраняются: история трафика не привязана FK и переживает удаление.
    """
    result = await pool.execute("DELETE FROM settings WHERE socket = $1", socket)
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


async def rename_setting(pool: asyncpg.Pool, socket: str, new_socket: str) -> dict | None:
    """Переименовать цель (PK settings.socket) одной транзакцией.

    Каскад: scenarios.socket обновляется FK ON UPDATE CASCADE (миграция 004);
    messages.socket и logs.socket FK не имеют — обновляются вручную здесь же,
    чтобы шаблоны и история трафика не потеряли связь с целью. Перехват не
    меняется: matcher матчит по url_match, а не по socket.

    Переименование в то же имя — идемпотентный no-op: UPDATE не выполняется,
    возвращается текущая строка. None — цель исчезла (гонка с удалением);
    UniqueViolationError при дубле пробрасывается наверх (роутер маппит в 409).
    """
    async with pool.acquire() as conn, conn.transaction():
        if new_socket != socket:
            await conn.execute(
                "UPDATE settings SET socket = $1 WHERE socket = $2", new_socket, socket
            )
            await conn.execute(
                "UPDATE messages SET socket = $1 WHERE socket = $2", new_socket, socket
            )
            await conn.execute("UPDATE logs SET socket = $1 WHERE socket = $2", new_socket, socket)
        row = await conn.fetchrow("SELECT * FROM settings WHERE socket = $1", new_socket)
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
    """Создать секцию в конце списка (FR-S-8). Возвращает созданную строку.

    parent_id (2.4.0): None — верхний уровень; несуществующий родитель →
    SectionParentInvalidError (422).
    """
    name = validate_section_name(payload.name)
    parent_id = payload.parent_id
    if parent_id is not None:
        found = await pool.fetchval("SELECT 1 FROM sections WHERE id = $1", parent_id)
        if found is None:
            raise SectionParentInvalidError("parent section not found")
    for attempt in range(_SECTION_INSERT_ATTEMPTS):
        try:
            row = await pool.fetchrow(
                """INSERT INTO sections (name, order_index, parent_id)
                   VALUES ($1, COALESCE((SELECT MAX(order_index) FROM sections), -1) + 1, $2)
                   RETURNING *""",
                name,
                parent_id,
            )
        except asyncpg.ForeignKeyViolationError as exc:
            # Родитель удалён гонкой между проверкой и INSERT.
            raise SectionParentInvalidError(
                "parent section not found") from exc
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
    """Переименовать секцию и/или сменить родителя (2.4.0).

    Поднимает SectionNotFoundError / SectionName*Error / SectionParentInvalidError.
    Порядок проверок сохранён: сначала 404, потом валидация имени. Смена
    parent_id — в транзакции с блокировкой всех строк (FOR UPDATE): цикл
    (родитель = сама секция или её потомок) отклоняется, а параллельные
    перепривязки не могут замкнуть кольцо. parent_id три-состояние: поле
    отсутствует → родитель не меняется; null → верхний уровень; int → новый.
    """
    has_parent = "parent_id" in payload.model_fields_set
    async with pool.acquire() as conn, conn.transaction():
        rows = await conn.fetch("SELECT id, parent_id FROM sections ORDER BY id FOR UPDATE")
        current = next((r for r in rows if r["id"] == section_id), None)
        if current is None:
            raise SectionNotFoundError()
        new_name = validate_section_name(payload.name)
        new_parent = current["parent_id"]
        if has_parent:
            new_parent = payload.parent_id
            if new_parent is not None:
                parents = {r["id"]: r["parent_id"] for r in rows}
                if new_parent not in parents:
                    raise SectionParentInvalidError("parent section not found")
                walker: int | None = new_parent
                seen: set[int] = set()
                while walker is not None and walker not in seen:
                    if walker == section_id:
                        raise SectionParentInvalidError(
                            "parent section would create a cycle")
                    seen.add(walker)
                    walker = parents.get(walker)
        try:
            row = await conn.fetchrow(
                "UPDATE sections SET name = $1, parent_id = $2 WHERE id = $3 RETURNING *",
                new_name,
                new_parent,
                section_id,
            )
        except asyncpg.UniqueViolationError as exc:
            raise SectionNameConflictError() from exc
        except asyncpg.ForeignKeyViolationError as exc:
            raise SectionParentInvalidError(
                "parent section not found") from exc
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
# SCENARIO SECTIONS (секции сценариев: миграция 005, по образцу секций целей)
# --------------------------------------------------------------------------
# Валидация имени (validate_section_name), лимиты и исключения Section*Error
# переиспользуются: контракт ошибок идентичен секциям целей (422/409/404,
# строковый detail). Отличаются только таблица и имена UNIQUE-индексов.
_SCENARIO_SECTION_NAME_INDEX = "uq_scenario_sections_name_lower"
_SCENARIO_SECTION_ORDER_INDEX = "uq_scenario_sections_order"


async def list_scenario_sections(pool: asyncpg.Pool) -> list[dict]:
    """Список секций сценариев: ORDER BY order_index, id."""
    rows = await pool.fetch("SELECT * FROM scenario_sections ORDER BY order_index, id")
    return [row_to_dict(r) for r in rows]


async def create_scenario_section(pool: asyncpg.Pool, payload: ScenarioSectionCreate) -> dict:
    """Создать секцию сценариев в конце списка. Возвращает созданную строку.

    parent_id (2.4.0): None — верхний уровень; несуществующий родитель →
    SectionParentInvalidError (422).
    """
    name = validate_section_name(payload.name)
    parent_id = payload.parent_id
    if parent_id is not None:
        found = await pool.fetchval("SELECT 1 FROM scenario_sections WHERE id = $1", parent_id)
        if found is None:
            raise SectionParentInvalidError("parent section not found")
    for attempt in range(_SECTION_INSERT_ATTEMPTS):
        try:
            row = await pool.fetchrow(
                """INSERT INTO scenario_sections (name, order_index, parent_id)
                   VALUES ($1,
                           COALESCE((SELECT MAX(order_index) FROM scenario_sections), -1) + 1,
                           $2)
                   RETURNING *""",
                name,
                parent_id,
            )
        except asyncpg.ForeignKeyViolationError as exc:
            # Родитель удалён гонкой между проверкой и INSERT.
            raise SectionParentInvalidError(
                "parent section not found") from exc
        except asyncpg.UniqueViolationError as exc:
            if exc.constraint_name == _SCENARIO_SECTION_NAME_INDEX:
                raise SectionNameConflictError() from exc
            if (
                exc.constraint_name == _SCENARIO_SECTION_ORDER_INDEX
                and attempt + 1 < _SECTION_INSERT_ATTEMPTS
            ):
                # Гонка: параллельный create занял тот же order_index.
                continue
            raise
        assert row is not None
        return row_to_dict(row)
    raise SectionNameInvalidError()  # недостижимо при _SECTION_INSERT_ATTEMPTS >= 1


async def rename_scenario_section(
    pool: asyncpg.Pool, section_id: int, payload: ScenarioSectionRename
) -> dict:
    """Переименовать секцию сценариев и/или сменить родителя (2.4.0).

    Зеркало rename_section: 404 → валидация имени → проверка родителя/цикла в
    транзакции с FOR UPDATE → UPDATE. Поднимает SectionNotFoundError /
    SectionName*Error / SectionParentInvalidError.
    """
    has_parent = "parent_id" in payload.model_fields_set
    async with pool.acquire() as conn, conn.transaction():
        rows = await conn.fetch(
            "SELECT id, parent_id FROM scenario_sections ORDER BY id FOR UPDATE"
        )
        current = next((r for r in rows if r["id"] == section_id), None)
        if current is None:
            raise SectionNotFoundError()
        new_name = validate_section_name(payload.name)
        new_parent = current["parent_id"]
        if has_parent:
            new_parent = payload.parent_id
            if new_parent is not None:
                parents = {r["id"]: r["parent_id"] for r in rows}
                if new_parent not in parents:
                    raise SectionParentInvalidError("parent section not found")
                walker: int | None = new_parent
                seen: set[int] = set()
                while walker is not None and walker not in seen:
                    if walker == section_id:
                        raise SectionParentInvalidError(
                            "parent section would create a cycle")
                    seen.add(walker)
                    walker = parents.get(walker)
        try:
            row = await conn.fetchrow(
                "UPDATE scenario_sections SET name = $1, parent_id = $2 WHERE id = $3 RETURNING *",
                new_name,
                new_parent,
                section_id,
            )
        except asyncpg.UniqueViolationError as exc:
            raise SectionNameConflictError() from exc
        except asyncpg.ForeignKeyViolationError as exc:
            raise SectionParentInvalidError(
                "parent section not found") from exc
    assert row is not None
    return row_to_dict(row)


async def delete_scenario_section(pool: asyncpg.Pool, section_id: int) -> int:
    """Удалить секцию одной транзакцией; возвращает число освобождённых сценариев.

    Сценарии НЕ удаляются: FK scenarios.section_id ON DELETE SET NULL снимает
    привязку (миграция 005). Поднимает SectionNotFoundError, если секции нет.
    """
    async with pool.acquire() as conn, conn.transaction():
        released = await conn.fetchval(
            "SELECT COUNT(*) FROM scenarios WHERE section_id = $1", section_id
        )
        result = await conn.execute("DELETE FROM scenario_sections WHERE id = $1", section_id)
        if int(result.split()[-1]) == 0:
            raise SectionNotFoundError()  # → rollback, COUNT не «протекает»
        await _compact_scenario_section_order(conn)
    return int(released)


async def reorder_scenario_sections(
    pool: asyncpg.Pool, payload: ScenarioSectionReorder
) -> list[dict]:
    """Присвоить order_index по переданному списку одной транзакцией.

    Возвращает полный список секций в новом порядке. Поднимает
    SectionOrderInvalidError, если order не является перестановкой id.
    """
    order = payload.order
    if len(order) > _SECTION_ORDER_MAX:
        raise SectionOrderInvalidError()
    async with pool.acquire() as conn, conn.transaction():
        rows = await conn.fetch("SELECT id FROM scenario_sections")
        ids = {r["id"] for r in rows}
        if len(order) != len(ids) or set(order) != ids:
            # Дубли, чужой id, неполное покрытие; [] при 0 секций — валидно.
            raise SectionOrderInvalidError()
        await conn.execute("UPDATE scenario_sections SET order_index = -id - 1")
        await conn.executemany(
            "UPDATE scenario_sections SET order_index = $1 WHERE id = $2",
            list(enumerate(order)),
        )
    return await list_scenario_sections(pool)


async def _compact_scenario_section_order(conn: asyncpg.Connection) -> None:
    """Перенумеровать order_index в 0..N-1 по текущему порядку (двухфазно)."""
    rows = await conn.fetch("SELECT id FROM scenario_sections ORDER BY order_index, id")
    ids = [r["id"] for r in rows]
    if not ids:
        return
    # Фаза 1: отрицательная область, заведомо свободная от UNIQUE-коллизий.
    await conn.execute("UPDATE scenario_sections SET order_index = -id - 1")
    # Фаза 2: целевые значения ≥ 0 и уникальны.
    await conn.executemany(
        "UPDATE scenario_sections SET order_index = $1 WHERE id = $2", list(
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
    rules: Sequence[ScenarioRuleIn],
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
    удалена между проверкой и записью) либо SectionNotFoundError (422,
    section_id ссылается на несуществующую секцию сценариев). Возвращает
    созданный сценарий с правилами.
    """
    if not await _target_exists(pool, scenario.socket):
        raise ScenarioTargetMissingError()
    try:
        async with pool.acquire() as conn, conn.transaction():
            new_id = await conn.fetchval(
                """INSERT INTO scenarios (name, description, socket, status, section_id)
                       VALUES ($1, $2, $3, 'inactive', $4)
                       RETURNING id""",
                scenario.name,
                scenario.description,
                scenario.socket,
                scenario.section_id,
            )
            await _insert_scenario_rules(conn, new_id, scenario.rules)
    except asyncpg.UniqueViolationError as exc:
        raise ScenarioNameConflictError() from exc
    except asyncpg.ForeignKeyViolationError as exc:
        if exc.constraint_name == "scenarios_section_id_fkey":
            raise SectionNotFoundError() from exc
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
    новых; status НЕ меняется (активация — отдельная операция). Диагностика
    матчей (match_count/last_match_at) переживает пересоздание правил:
    снимок до DELETE восстанавливается после INSERT по идентичности правила
    (_restore_rule_counters). section_id — три состояния через exclude_unset:
    поля нет в payload → привязка не меняется; null → снять; int → привязать
    (whole-document контракт ADR-006 для rules не ломается). Возвращает None,
    если сценария с таким id нет. Маппинг исключений — как у create_scenario.
    """
    if not await _target_exists(pool, scenario.socket):
        raise ScenarioTargetMissingError()
    try:
        async with pool.acquire() as conn, conn.transaction():
            fields = scenario.model_dump(exclude_unset=True)
            assignments = "name = $1, description = $2, socket = $3, updated_at = NOW()"
            values: list = [scenario.name,
                            scenario.description, scenario.socket]
            if "section_id" in fields:
                values.append(scenario.section_id)
                assignments += f", section_id = ${len(values)}"
            updated = await conn.execute(
                f"UPDATE scenarios SET {assignments} WHERE id = ${len(values) + 1}",
                *values,
                scenario_id,
            )
            if int(updated.split()[-1]) == 0:
                return None
            # Снимок диагностики матчей до DELETE+INSERT: счётчики сохраняются
            # по идентичности правила, а не по id (строки пересоздаются).
            counters = await conn.fetch(
                """SELECT rule_type, match_key, match_value, direction,
                          SUM(match_count) AS match_count,
                          MAX(last_match_at) AS last_match_at
                   FROM scenario_rules WHERE scenario_id = $1
                   GROUP BY rule_type, match_key, match_value, direction""",
                scenario_id,
            )
            await conn.execute(
                "DELETE FROM scenario_rules WHERE scenario_id = $1",
                scenario_id,
            )
            await _insert_scenario_rules(conn, scenario_id, scenario.rules)
            await _restore_rule_counters(conn, scenario_id, counters)
    except asyncpg.UniqueViolationError as exc:
        raise ScenarioNameConflictError() from exc
    except asyncpg.ForeignKeyViolationError as exc:
        if exc.constraint_name == "scenarios_section_id_fkey":
            raise SectionNotFoundError() from exc
        # Гонка: цель удалена между предварительной проверкой и UPDATE.
        raise ScenarioTargetMissingError() from exc
    result = await get_scenario(pool, scenario_id)
    assert result is not None
    return result


async def _restore_rule_counters(
    conn: asyncpg.Connection,
    scenario_id: int,
    counters: list[asyncpg.Record],
) -> None:
    """Вернуть диагностику матчей после whole-document DELETE+INSERT (ADR-006).

    Ключ идентичности правила: (rule_type, match_key, match_value, direction).
    Счётчики дублей суммируются, last_match_at берётся максимальный;
    восстановленные значения получает первое правило с этим ключом в новом
    порядке (order_index), остальные дубли остаются с нулём. Правила без
    совпадения в снимке начинают диагностику с match_count=0.
    """
    if not counters:
        return
    by_key = {
        (c["rule_type"], c["match_key"], c["match_value"], c["direction"]): c for c in counters
    }
    rows = await conn.fetch(
        "SELECT id, rule_type, match_key, match_value, direction "
        "FROM scenario_rules WHERE scenario_id = $1 ORDER BY order_index",
        scenario_id,
    )
    restored: set[tuple] = set()
    for row in rows:
        key = (row["rule_type"], row["match_key"],
               row["match_value"], row["direction"])
        if key in restored or key not in by_key:
            continue
        restored.add(key)
        snap = by_key[key]
        await conn.execute(
            "UPDATE scenario_rules SET match_count = $1, last_match_at = $2 WHERE id = $3",
            int(snap["match_count"] or 0),
            snap["last_match_at"],
            row["id"],
        )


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
    enabled выполняется в мёрже (арх. §6.2). При отсутствии активных
    сценариев второй запрос к БД не выполняется (арх. §10).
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
    # Диагностика (S4-1): инкрементим match_count всех совпавших правил.
    # Правило атрибуции (миграция 003): учитываются enabled-правила ВСЕХ
    # активных сценариев цели; direction игнорируется (паритет с легаси).
    # Совпадение = set_path с match_key из changed_paths либо set_body при
    # маркере «__body__»: set_key/replace_value путей не дают (как в 1.x).
    if log.changed_paths:
        changed = list(set(log.changed_paths))
        n = len(changed)
        # Плейсхолдеры: $1 = socket, $2..$n+1 = changed_paths; тот же
        # диапазон переиспользуется в set_body-ветке (одни и те же значения).
        ph1 = ", ".join(f"${i + 2}" for i in range(n))
        await pool.execute(
            f"""UPDATE scenario_rules SET match_count = match_count + 1,
                     last_match_at = NOW()
             WHERE enabled = TRUE
               AND scenario_id IN (
                   SELECT id FROM scenarios WHERE socket = $1 AND status = 'active'
               )
               AND (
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
# Генерация правил подмены из шаблона (в сценарий)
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


async def ensure_base_scenario(pool: asyncpg.Pool, socket: str) -> int:
    """Найти или создать базовый сценарий цели (is_base=TRUE, 'active').

    Базовый сценарий — контейнер мигрированных standalone-правил (миграция
    003) и приёмник генерации по умолчанию. Имя: «Базовые правила · {socket}»;
    при коллизии с UNIQUE(name) добавляется суффикс « (2)», « (3)», …
    (паритет с миграцией 003). Существующий базовый сценарий не пересоздаётся,
    его status не меняется (выключение базового сценария — выбор пользователя).
    """
    existing = await pool.fetchval(
        "SELECT id FROM scenarios WHERE socket = $1 AND is_base ORDER BY id LIMIT 1",
        socket,
    )
    if existing is not None:
        return int(existing)
    candidate = f"Базовые правила · {socket}"
    suffix = 1
    while await pool.fetchval("SELECT 1 FROM scenarios WHERE name = $1", candidate):
        suffix += 1
        candidate = f"Базовые правила · {socket} ({suffix})"
    try:
        new_id = await pool.fetchval(
            """INSERT INTO scenarios (name, description, socket, status, is_base)
               VALUES ($1, '', $2, 'active', TRUE)
               RETURNING id""",
            candidate,
            socket,
        )
    except asyncpg.UniqueViolationError:
        # Гонка имени/базового сценария: повторить поиск и вставку.
        return await ensure_base_scenario(pool, socket)
    except asyncpg.ForeignKeyViolationError as exc:
        raise ScenarioTargetMissingError() from exc
    return int(new_id)


async def generate_path_rules(
    pool: asyncpg.Pool,
    msg: dict,
    all_fields: bool = False,
    scenario_id: int | None = None,
    mode: str = "path",
) -> list[dict]:
    """
    Создать/обновить правила подмены по шаблону внутри сценария.

    mode="path": правила set_path по разнице raw ↔ edited; по умолчанию
    только изменённые поля, all_fields=True — каждый лист шаблона.
    mode="body": одно правило set_body — полная подмена тела направления
    отредактированным JSON.

    Upsert внутри сценария: прежнее правило с тем же путём и направлением
    (для body — set_body того же направления) удаляется, новое добавляется
    в конец списка (order_index = MAX+1). Счётчики матчей сброшенных правил
    не переносятся: сгенерированное правило начинает диагностику с нуля.

    scenario_id=None → базовый сценарий цели (ensure_base_scenario);
    конкретный сценарий валидирует роутер (404/400). Возвращает созданные
    правила.
    """
    if scenario_id is None:
        socket = msg.get("socket")
        if not socket:
            raise ValueError("у сообщения не задан сокет")
        scenario_id = await ensure_base_scenario(pool, socket)
    direction = msg.get("direction") or "both"

    entries: list[tuple[str | None, str, str]] = []
    if mode == "body":
        # Валидация тела: некорректный JSON → 400 (роутер ловит JSONDecodeError).
        json.loads(msg["edited_json"])  # noqa: B018 — проверка синтаксиса
        entries.append((None, msg["edited_json"], "json"))
    else:
        raw = _flatten(json.loads(msg["raw_json"]))
        edited = _flatten(json.loads(msg["edited_json"]))
        for path, new_val in edited.items():
            if not all_fields and path in raw and raw[path] == new_val:
                continue  # не менялось (режим «только изменённые»)
            entries.append((path, _to_new_value(
                new_val), _infer_type(new_val)))

    created: list[dict] = []
    async with pool.acquire() as conn, conn.transaction():
        for path, new_value, value_type in entries:
            if mode == "body":
                rule_type = "set_body"
                await conn.execute(
                    "DELETE FROM scenario_rules WHERE scenario_id = $1 "
                    "AND rule_type = 'set_body' AND direction = $2",
                    scenario_id,
                    direction,
                )
            else:
                rule_type = "set_path"
                await conn.execute(
                    "DELETE FROM scenario_rules WHERE scenario_id = $1 "
                    "AND rule_type = 'set_path' AND match_key = $2 AND direction = $3",
                    scenario_id,
                    path,
                    direction,
                )
            new_id = await conn.fetchval(
                """INSERT INTO scenario_rules (scenario_id, rule_type, match_key,
                                               match_value, new_value, value_type,
                                               direction, enabled, order_index)
                   VALUES ($1, $2, $3, NULL, $4, $5, $6, TRUE,
                           COALESCE((SELECT MAX(order_index) FROM scenario_rules
                                     WHERE scenario_id = $1), -1) + 1)
                   RETURNING id""",
                scenario_id,
                rule_type,
                path,
                new_value,
                value_type,
                direction,
            )
            row = await conn.fetchrow("SELECT * FROM scenario_rules WHERE id = $1", new_id)
            assert row is not None
            created.append(row_to_dict(row))
    return created


# --------------------------------------------------------------------------
# BACKUP (полный экспорт/импорт всех данных, 2.3.0)
# --------------------------------------------------------------------------
def _validate_backup_sections(
    sections: Sequence[BackupSection | BackupScenarioSection], label: str
) -> list[tuple[int, str, int, int | None]]:
    """Проверить секции бэкапа и вернуть (old_id, имя, order_index, parent_id).

    Имена нормализуются validate_section_name (trim/длина/контрольные символы),
    уникальность — без учёта регистра после trim. parent_id (2.4.0; в старых
    бэкапах отсутствует → None) обязан ссылаться на секцию этого же списка;
    циклы отклоняются. Порядок — по (order_index, id).
    """
    seen_ids: set[int] = set()
    seen_names: set[str] = set()
    parents: dict[int, int | None] = {}
    normalized: list[tuple[int, str, int, int | None]] = []
    for section in sections:
        if section.id in seen_ids:
            raise BackupInvalidError(f"duplicate {label} id: {section.id}")
        seen_ids.add(section.id)
        try:
            name = validate_section_name(section.name)
        except SectionNameInvalidError as exc:
            raise BackupInvalidError(
                f"invalid {label} name: {section.name!r}") from exc
        key = name.lower()
        if key in seen_names:
            raise BackupInvalidError(f"duplicate {label} name: {name!r}")
        seen_names.add(key)
        parents[section.id] = section.parent_id
        normalized.append(
            (section.id, name, section.order_index, section.parent_id))
    for section_id, parent_id in parents.items():
        if parent_id is None:
            continue
        if parent_id not in seen_ids:
            raise BackupInvalidError(
                f"{label} id {section_id} references unknown parent id {parent_id}"
            )
        # Цикл в parent-ссылках ловится подъёмом к корню с защитой visited.
        seen: set[int] = set()
        walker: int | None = parent_id
        while walker is not None and walker not in seen:
            if walker == section_id:
                raise BackupInvalidError(
                    f"{label} id {section_id} is part of a parent cycle")
            seen.add(walker)
            walker = parents.get(walker)
    normalized.sort(key=lambda item: (item[2], item[0]))
    return normalized


def _validate_backup(
    doc: BackupDocument,
) -> tuple[
    list[tuple[int, str, int, int | None]],
    list[tuple[int, str, int, int | None]],
]:
    """Валидация документа бэкапа ДО деструктивных действий.

    Возвращает нормализованные списки секций целей и секций сценариев
    в порядке (order_index, id). Все ошибки — BackupInvalidError со строкой.
    """
    if doc.format != BACKUP_FORMAT:
        raise BackupInvalidError(f"unsupported backup format: {doc.format!r}")
    if doc.version != BACKUP_VERSION:
        raise BackupInvalidError(f"unsupported backup version: {doc.version}")

    sections = _validate_backup_sections(doc.sections, "section")
    scenario_sections = _validate_backup_sections(
        doc.scenario_sections, "scenario section")
    section_ids = {old_id for old_id, _, _, _ in sections}
    scenario_section_ids = {old_id for old_id, _, _, _ in scenario_sections}

    target_sockets: set[str] = set()
    for target in doc.targets:
        if target.socket in target_sockets:
            raise BackupInvalidError(
                f"duplicate target socket: {target.socket!r}")
        target_sockets.add(target.socket)
        if target.section_id is not None and target.section_id not in section_ids:
            raise BackupInvalidError(
                f"target {target.socket!r} references unknown section id {target.section_id}"
            )

    scenario_names: set[str] = set()
    for scenario in doc.scenarios:
        if not scenario.name.strip():
            raise BackupInvalidError("scenario name must not be empty")
        if scenario.name in scenario_names:
            raise BackupInvalidError(
                f"duplicate scenario name: {scenario.name!r}")
        scenario_names.add(scenario.name)
        if scenario.socket not in target_sockets:
            raise BackupInvalidError(
                f"scenario {scenario.name!r} references unknown target {scenario.socket!r}"
            )
        if scenario.section_id is not None and scenario.section_id not in scenario_section_ids:
            raise BackupInvalidError(
                f"scenario {scenario.name!r} references unknown section id {scenario.section_id}"
            )

    return sections, scenario_sections


async def export_backup(pool: asyncpg.Pool) -> dict:
    """Собрать полный бэкап всех целей/сценариев/секций/шаблонов (без логов).

    Экспорт детерминированный: секции — ORDER BY order_index, id; цели —
    ORDER BY socket; сценарии — ORDER BY id; правила сценария — ORDER BY
    order_index, id; шаблоны — ORDER BY id. Диагностика матчей и timestamps
    не экспортируются.
    """
    section_rows = await pool.fetch(
        "SELECT id, name, order_index, parent_id FROM sections ORDER BY order_index, id"
    )
    scenario_section_rows = await pool.fetch(
        "SELECT id, name, order_index, parent_id FROM scenario_sections ORDER BY order_index, id"
    )
    target_rows = await pool.fetch(
        """SELECT socket, url_match, enabled, kind, method, section_id
           FROM settings ORDER BY socket"""
    )
    scenario_rows = await pool.fetch(
        """SELECT id, name, description, socket, status, is_base, section_id
           FROM scenarios ORDER BY id"""
    )
    rule_rows = await pool.fetch(
        """SELECT scenario_id, rule_type, match_key, match_value, new_value,
                  value_type, direction, enabled
           FROM scenario_rules ORDER BY scenario_id, order_index, id"""
    )
    message_rows = await pool.fetch(
        """SELECT name, socket, raw_json, edited_json, kind, direction
           FROM messages ORDER BY id"""
    )

    rules_by_scenario: dict[int, list[dict]] = {}
    for row in rule_rows:
        rule = row_to_dict(row)
        scenario_id = int(rule.pop("scenario_id"))
        rules_by_scenario.setdefault(scenario_id, []).append(rule)

    scenarios: list[dict] = []
    for row in scenario_rows:
        scenario = row_to_dict(row)
        scenario["rules"] = rules_by_scenario.get(int(scenario["id"]), [])
        scenarios.append(scenario)

    return {
        "format": BACKUP_FORMAT,
        "version": BACKUP_VERSION,
        "exported_at": datetime.datetime.now(datetime.UTC).isoformat(timespec="seconds"),
        "sections": [row_to_dict(r) for r in section_rows],
        "scenario_sections": [row_to_dict(r) for r in scenario_section_rows],
        "targets": [row_to_dict(r) for r in target_rows],
        "scenarios": scenarios,
        "messages": [row_to_dict(r) for r in message_rows],
    }


async def import_backup(pool: asyncpg.Pool, doc: BackupDocument) -> dict:
    """Полностью заменить данные содержимым бэкапа в ОДНОЙ транзакции.

    Replace-all: сценарии (каскадом правила), цели, секции целей, секции
    сценариев и шаблоны удаляются и вставляются заново; логи трафика не
    затрагиваются. Старые id секций/сценариев не сохраняются — назначаются
    новые, ссылки section_id и parent_id маппятся старый id → новый. order_index секций
    нормализуется 0..N-1 в порядке (order_index, id), правила вставляются
    в порядке массива (order_index = позиция). Диагностика матчей сбрасывается.

    Валидация выполняется ДО транзакции; ошибка — BackupInvalidError.
    """
    sections, scenario_sections = _validate_backup(doc)

    async with pool.acquire() as conn, conn.transaction():
        # Дети раньше родителей; scenario_rules удаляются каскадом scenarios.
        # self-FK parent_id обнуляется заранее, чтобы удаление не зависело
        # от порядка обработки строк внутри одной команды DELETE.
        await conn.execute("DELETE FROM scenarios")
        await conn.execute("DELETE FROM settings")
        await conn.execute("UPDATE sections SET parent_id = NULL")
        await conn.execute("DELETE FROM sections")
        await conn.execute("UPDATE scenario_sections SET parent_id = NULL")
        await conn.execute("DELETE FROM scenario_sections")
        await conn.execute("DELETE FROM messages")

        section_map: dict[int, int] = {}
        for order_index, (old_id, name, _, _) in enumerate(sections):
            new_id = await conn.fetchval(
                "INSERT INTO sections (name, order_index) VALUES ($1, $2) RETURNING id",
                name,
                order_index,
            )
            section_map[old_id] = int(new_id)
        # Второй проход: родители уже все вставлены, id известны.
        for old_id, _, _, parent_id in sections:
            if parent_id is not None:
                await conn.execute(
                    "UPDATE sections SET parent_id = $1 WHERE id = $2",
                    section_map[parent_id],
                    section_map[old_id],
                )

        scenario_section_map: dict[int, int] = {}
        for order_index, (old_id, name, _, _) in enumerate(scenario_sections):
            new_id = await conn.fetchval(
                """INSERT INTO scenario_sections (name, order_index)
                   VALUES ($1, $2) RETURNING id""",
                name,
                order_index,
            )
            scenario_section_map[old_id] = int(new_id)
        for old_id, _, _, parent_id in scenario_sections:
            if parent_id is not None:
                await conn.execute(
                    "UPDATE scenario_sections SET parent_id = $1 WHERE id = $2",
                    scenario_section_map[parent_id],
                    scenario_section_map[old_id],
                )

        for target in doc.targets:
            await conn.execute(
                """INSERT INTO settings (socket, url_match, enabled, kind, method, section_id)
                   VALUES ($1, $2, $3, $4, $5, $6)""",
                target.socket,
                target.url_match,
                target.enabled,
                target.kind,
                target.method,
                section_map[target.section_id] if target.section_id is not None else None,
            )

        rules_count = 0
        for scenario in doc.scenarios:
            new_scenario_id = await conn.fetchval(
                """INSERT INTO scenarios
                       (name, description, socket, status, is_base, section_id)
                   VALUES ($1, $2, $3, $4, $5, $6)
                   RETURNING id""",
                scenario.name,
                scenario.description,
                scenario.socket,
                scenario.status,
                scenario.is_base,
                scenario_section_map[scenario.section_id]
                if scenario.section_id is not None
                else None,
            )
            await _insert_scenario_rules(conn, int(new_scenario_id), scenario.rules)
            rules_count += len(scenario.rules)

        for message in doc.messages:
            await conn.execute(
                """INSERT INTO messages
                       (name, socket, raw_json, edited_json, kind, direction)
                   VALUES ($1, $2, $3, $4, $5, $6)""",
                message.name,
                message.socket,
                message.raw_json,
                message.edited_json,
                message.kind,
                message.direction,
            )

    return {
        "ok": True,
        "sections": len(sections),
        "scenario_sections": len(scenario_sections),
        "targets": len(doc.targets),
        "scenarios": len(doc.scenarios),
        "scenario_rules": rules_count,
        "messages": len(doc.messages),
    }
