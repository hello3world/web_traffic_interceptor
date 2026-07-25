"""Pydantic-схемы запросов/ответов API."""

from typing import Optional, Literal
from pydantic import BaseModel

RuleType = Literal["set_key", "replace_value", "set_path", "set_body"]
ValueType = Literal["string", "number", "boolean", "json"]
Direction = Literal["request", "response", "both"]
Kind = Literal["ws", "http"]
MessageKind = Literal["websocket", "http"]


class RuleBase(BaseModel):
    socket: str
    rule_type: RuleType
    match_key: Optional[str] = None
    match_value: Optional[str] = None
    new_value: str
    value_type: ValueType = "string"
    # направление применения (актуально для HTTP): запрос / ответ / оба
    direction: Direction = "both"
    enabled: bool = True


class RuleCreate(RuleBase):
    pass


class RuleUpdate(BaseModel):
    socket: Optional[str] = None
    rule_type: Optional[RuleType] = None
    match_key: Optional[str] = None
    match_value: Optional[str] = None
    new_value: Optional[str] = None
    value_type: Optional[ValueType] = None
    direction: Optional[Direction] = None
    enabled: Optional[bool] = None


class Rule(RuleBase):
    id: int
    created_at: str
    match_count: int = 0
    last_match_at: Optional[str] = None


class Setting(BaseModel):
    socket: str
    url_match: str
    enabled: bool = True
    kind: Kind = "ws"
    method: Optional[str] = None


class SettingCreate(BaseModel):
    """Создание новой цели (WebSocket или HTTP)."""
    socket: str
    url_match: str
    enabled: bool = True
    kind: Kind = "ws"
    method: Optional[str] = None


class SettingUpdate(BaseModel):
    url_match: Optional[str] = None
    enabled: Optional[bool] = None
    kind: Optional[Kind] = None
    method: Optional[str] = None


class LogIn(BaseModel):
    """Запись, которую пушит аддон mitmproxy."""
    socket: str
    url: Optional[str] = None
    changed: bool = False
    before_json: Optional[str] = None
    after_json: Optional[str] = None
    # тип события: WS — "message"/"connect"/"disconnect"; HTTP — "request"/"response"
    event: str = "message"
    # тип трафика: "ws" | "http"
    kind: str = "ws"
    # пути, которые были изменены правилами (для диагностики S4-1)
    changed_paths: Optional[list[str]] = None


class LogOut(LogIn):
    id: int
    ts: str


# --------------------------------------------------------------------------
# Сохранённые сообщения (шаблоны для генерации правил по пути)
# --------------------------------------------------------------------------
class MessageBase(BaseModel):
    name: str
    socket: Optional[str] = None
    # исходный (сырой) кадр и отредактированный пользователем вариант — оба JSON-строки
    raw_json: str
    edited_json: str
    # метка типа payload и направление (для HTTP: request/response)
    kind: MessageKind = "websocket"
    direction: Direction = "both"


class MessageCreate(MessageBase):
    pass


class MessageUpdate(BaseModel):
    name: Optional[str] = None
    socket: Optional[str] = None
    raw_json: Optional[str] = None
    edited_json: Optional[str] = None
    kind: Optional[MessageKind] = None
    direction: Optional[Direction] = None


class Message(MessageBase):
    id: int
    created_at: str
    updated_at: str
