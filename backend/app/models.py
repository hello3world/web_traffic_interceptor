"""Pydantic-схемы запросов/ответов API."""

from typing import Literal

from pydantic import BaseModel, Field

RuleType = Literal["set_key", "replace_value", "set_path", "set_body"]
ValueType = Literal["string", "number", "boolean", "json"]
Direction = Literal["request", "response", "both"]
Kind = Literal["ws", "http"]
MessageKind = Literal["websocket", "http"]


class Setting(BaseModel):
    socket: str
    url_match: str
    enabled: bool = True
    kind: Kind = "ws"
    method: str | None = None
    # Привязка к секции; None = виртуальная группа «Без секции» (FR-S-2, FR-S-3).
    section_id: int | None = None


class SettingCreate(BaseModel):
    """Создание новой цели (WebSocket или HTTP)."""

    socket: str
    url_match: str
    enabled: bool = True
    kind: Kind = "ws"
    method: str | None = None
    section_id: int | None = None


class SettingUpdate(BaseModel):
    url_match: str | None = None
    enabled: bool | None = None
    kind: Kind | None = None
    method: str | None = None
    # Три состояния: поле отсутствует → не менять; null → снять привязку;
    # int → привязать (BR-12). Реализуемо ТОЛЬКО через exclude_unset (§5.3).
    section_id: int | None = None


class SettingRename(BaseModel):
    """Переименование цели: новое значение PK settings.socket.

    Отдельная модель, а не поле SettingUpdate: смена PK — каскадная операция
    (миграция 004), а не частичный патч строки.
    """

    new_socket: str


class LogIn(BaseModel):
    """Запись, которую пушит аддон mitmproxy."""

    socket: str
    url: str | None = None
    changed: bool = False
    before_json: str | None = None
    after_json: str | None = None
    # тип события: WS — "message"/"connect"/"disconnect"; HTTP — "request"/"response"
    event: str = "message"
    # тип трафика: "ws" | "http"
    kind: str = "ws"
    # пути, которые были изменены правилами (для диагностики S4-1)
    changed_paths: list[str] | None = None


class LogOut(LogIn):
    id: int
    ts: str


# --------------------------------------------------------------------------
# Сохранённые сообщения (шаблоны для генерации правил по пути)
# --------------------------------------------------------------------------
class MessageBase(BaseModel):
    name: str
    socket: str | None = None
    # исходный (сырой) кадр и отредактированный пользователем вариант — оба JSON-строки
    raw_json: str
    edited_json: str
    # метка типа payload и направление (для HTTP: request/response)
    kind: MessageKind = "websocket"
    direction: Direction = "both"


class MessageCreate(MessageBase):
    pass


class MessageUpdate(BaseModel):
    name: str | None = None
    socket: str | None = None
    raw_json: str | None = None
    edited_json: str | None = None
    kind: MessageKind | None = None
    direction: Direction | None = None


class Message(MessageBase):
    id: int
    created_at: str
    updated_at: str


# --------------------------------------------------------------------------
# Сценарии (MVP «Сценарии»: арх. §4, §8.2, ADR-002/006)
# --------------------------------------------------------------------------
ScenarioStatus = Literal["inactive", "active"]


class ScenarioRuleIn(BaseModel):
    """Поля правила в документе сценария (без socket — он берётся из сценария)."""

    rule_type: RuleType
    # match_key хранит путь для set_path (ADR-002/U3)
    match_key: str | None = None
    match_value: str | None = None
    new_value: str
    value_type: ValueType = "string"
    direction: Direction = "both"
    enabled: bool = True


class ScenarioIn(BaseModel):
    """Whole-document запрос создания/обновления сценария (ADR-006).

    Порядок массива rules задаёт order_index правил (0-based).
    """

    name: str = Field(min_length=1)
    description: str = ""
    socket: str
    rules: list[ScenarioRuleIn] = []
    # Три состояния: поле отсутствует → не менять привязку; null → снять;
    # int → привязать (по аналогии с SettingUpdate.section_id). Реализуемо
    # ТОЛЬКО через exclude_unset — whole-document контракт (ADR-006) не ломается.
    section_id: int | None = None


class ScenarioRuleOut(BaseModel):
    """Правило в ответе сценария (с id, порядком и диагностикой матчей)."""

    id: int
    order_index: int
    rule_type: RuleType
    match_key: str | None = None
    match_value: str | None = None
    new_value: str
    value_type: ValueType
    direction: Direction
    enabled: bool
    match_count: int = 0
    last_match_at: str | None = None


class ScenarioDetail(BaseModel):
    """Сценарий с полным набором правил (POST/GET/{id}/PUT/activate/deactivate)."""

    id: int
    name: str
    description: str
    socket: str
    status: ScenarioStatus
    # базовый сценарий цели — контейнер мигрированных standalone-правил (миграция 003)
    is_base: bool = False
    # секция сценария; None = виртуальная группа «Без секции» (миграция 005)
    section_id: int | None = None
    created_at: str
    updated_at: str
    rules: list[ScenarioRuleOut]


class ScenarioListItem(BaseModel):
    """Элемент списка сценариев (GET /api/scenarios) с rules_count-агрегатом."""

    id: int
    name: str
    description: str
    socket: str
    status: ScenarioStatus
    is_base: bool = False
    section_id: int | None = None
    rules_count: int
    created_at: str
    updated_at: str


# --------------------------------------------------------------------------
# Секции целей (MVP «Секции»: FR-S-1…FR-S-24, миграция 002, TSM-001)
# --------------------------------------------------------------------------
class Section(BaseModel):
    """Секция — именованная группа целей (FR-S-1). Не влияет на перехват (BR-1)."""

    id: int
    name: str
    order_index: int
    # Родительская секция (миграция 006); None — верхний уровень.
    parent_id: int | None = None
    created_at: str


class SectionCreate(BaseModel):
    """Запрос создания секции. Валидация имени — в crud.validate_section_name
    (TSM-009): Field(min_length/max_length) дал бы массивный detail вместо
    требуемого строкового (FR-S-7)."""

    name: str
    parent_id: int | None = None


class SectionRename(BaseModel):
    """Запрос переименования секции (FR-S-10). Привязка целей сохраняется.

    parent_id — три состояния (exclude_unset): поле отсутствует → родитель не
    меняется; null → верхний уровень; int → новая родительская секция.
    """

    name: str
    parent_id: int | None = None


class SectionReorder(BaseModel):
    """Полный список id всех секций в новом порядке (FR-S-13, PD-04)."""

    order: list[int]


class SectionDeleteResult(BaseModel):
    """Результат удаления секции: released — число освобождённых целей (PD-03)."""

    ok: bool
    released: int


# --------------------------------------------------------------------------
# Секции сценариев (группировка по аналогии с секциями целей, миграция 005)
# --------------------------------------------------------------------------
class ScenarioSection(BaseModel):
    """Секция — именованная группа сценариев. Не влияет на перехват."""

    id: int
    name: str
    order_index: int
    parent_id: int | None = None
    created_at: str


class ScenarioSectionCreate(BaseModel):
    """Запрос создания секции сценариев. Валидация имени — в
    crud.validate_section_name (строковый detail, как у секций целей)."""

    name: str
    parent_id: int | None = None


class ScenarioSectionRename(BaseModel):
    """Запрос переименования секции сценариев. Привязка сценариев сохраняется.

    parent_id — три состояния (exclude_unset), как у SectionRename.
    """

    name: str
    parent_id: int | None = None


class ScenarioSectionReorder(BaseModel):
    """Полный список id всех секций сценариев в новом порядке."""

    order: list[int]


class ScenarioSectionDeleteResult(BaseModel):
    """Результат удаления секции: released — число освобождённых сценариев."""

    ok: bool
    released: int


# --------------------------------------------------------------------------
# Полный бэкап/восстановление всех данных (экспорт/импорт, 2.3.0)
# --------------------------------------------------------------------------
BACKUP_FORMAT = "web-traffic-interceptor-backup"
BACKUP_VERSION = 1


class BackupSection(BaseModel):
    """Секция целей в файле бэкапа.

    parent_id отсутствует в старых бэкапах (до 2.4.0) → None (верхний уровень).
    """

    id: int
    name: str
    order_index: int = 0
    parent_id: int | None = None


class BackupScenarioSection(BaseModel):
    """Секция сценариев в файле бэкапа."""

    id: int
    name: str
    order_index: int = 0
    parent_id: int | None = None


class BackupTarget(BaseModel):
    """Цель перехвата в файле бэкапа."""

    socket: str
    url_match: str
    enabled: bool = True
    kind: Kind = "ws"
    method: str | None = None
    section_id: int | None = None


class BackupScenarioRule(ScenarioRuleIn):
    """Правило сценария в файле бэкапа (без id/диагностики)."""


class BackupScenario(BaseModel):
    """Сценарий с правилами в файле бэкапа.

    name — обычная строка (без min_length), чтобы пустое имя отлавливалось
    в crud.import_backup с понятной строковой ошибкой.
    """

    id: int
    name: str
    description: str = ""
    socket: str
    status: ScenarioStatus = "inactive"
    is_base: bool = False
    section_id: int | None = None
    rules: list[BackupScenarioRule] = []


class BackupMessage(BaseModel):
    """Шаблон сообщения в файле бэкапа."""

    name: str
    socket: str | None = None
    raw_json: str
    edited_json: str
    kind: MessageKind = "websocket"
    direction: Direction = "both"


class BackupDocument(BaseModel):
    """Документ полного бэкапа (format/version + все сущности, кроме логов)."""

    format: str
    version: int
    exported_at: str
    sections: list[BackupSection]
    scenario_sections: list[BackupScenarioSection]
    targets: list[BackupTarget]
    scenarios: list[BackupScenario]
    messages: list[BackupMessage]


class BackupImportResult(BaseModel):
    """Счётчики восстановленных сущностей."""

    ok: bool = True
    sections: int
    scenario_sections: int
    targets: int
    scenarios: int
    scenario_rules: int
    messages: int
