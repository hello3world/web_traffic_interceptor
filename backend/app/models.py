"""Pydantic-схемы запросов/ответов API."""

from typing import Optional, Literal
from pydantic import BaseModel

RuleType = Literal["set_key", "replace_value", "set_path"]
ValueType = Literal["string", "number", "boolean", "json"]


class RuleBase(BaseModel):
    socket: str
    rule_type: RuleType
    match_key: Optional[str] = None
    match_value: Optional[str] = None
    new_value: str
    value_type: ValueType = "string"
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
    enabled: Optional[bool] = None


class Rule(RuleBase):
    id: int
    created_at: str


class Setting(BaseModel):
    socket: str
    url_match: str
    enabled: bool = True


class SettingUpdate(BaseModel):
    url_match: Optional[str] = None
    enabled: Optional[bool] = None


class LogIn(BaseModel):
    """Запись, которую пушит аддон mitmproxy."""
    socket: str
    url: Optional[str] = None
    changed: bool = False
    before_json: Optional[str] = None
    after_json: Optional[str] = None
    # тип события: "message" (кадр), "connect" / "disconnect" (открытие/закрытие WS)
    event: str = "message"


class LogOut(LogIn):
    id: int
    ts: str


# --------------------------------------------------------------------------
# Сохранённые сокет-сообщения (шаблоны для генерации правил по пути)
# --------------------------------------------------------------------------
class MessageBase(BaseModel):
    name: str
    socket: Optional[str] = None
    # исходный (сырой) кадр и отредактированный пользователем вариант — оба JSON-строки
    raw_json: str
    edited_json: str


class MessageCreate(MessageBase):
    pass


class MessageUpdate(BaseModel):
    name: Optional[str] = None
    socket: Optional[str] = None
    raw_json: Optional[str] = None
    edited_json: Optional[str] = None


class Message(MessageBase):
    id: int
    created_at: str
    updated_at: str
