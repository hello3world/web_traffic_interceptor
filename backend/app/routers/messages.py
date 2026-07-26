"""Маршруты API сохранённых сообщений (templates/messages)."""

import json

from fastapi import APIRouter, HTTPException

from .. import crud, database
from ..models import MessageCreate, MessageUpdate

router = APIRouter(prefix="/api/messages", tags=["messages"])


@router.get("")
async def api_list_messages():
    db = await database.get_db()
    return await crud.list_messages(db)


@router.post("")
async def api_create_message(msg: MessageCreate):
    db = await database.get_db()
    return await crud.create_message(db, msg)


@router.get("/{message_id}")
async def api_get_message(message_id: int):
    db = await database.get_db()
    row = await crud.get_message(db, message_id)
    if row is None:
        raise HTTPException(status_code=404, detail="message not found")
    return row


@router.put("/{message_id}")
async def api_update_message(message_id: int, patch: MessageUpdate):
    db = await database.get_db()
    updated = await crud.update_message(db, message_id, patch)
    if updated is None:
        raise HTTPException(status_code=404, detail="message not found")
    return updated


@router.delete("/{message_id}")
async def api_delete_message(message_id: int):
    db = await database.get_db()
    ok = await crud.delete_message(db, message_id)
    if not ok:
        raise HTTPException(status_code=404, detail="message not found")
    return {"ok": True}


@router.post("/{message_id}/generate-rules")
async def api_generate_rules(message_id: int, all: bool = False):
    """Создать правила set_path по шаблону.

    all=false — только изменённые поля (raw ≠ edited);
    all=true — все листья шаблона (шаблон целиком становится подменой).
    """
    db = await database.get_db()
    msg = await crud.get_message(db, message_id)
    if msg is None:
        raise HTTPException(status_code=404, detail="message not found")
    try:
        created = await crud.generate_path_rules(db, msg, all_fields=all)
    except json.JSONDecodeError:
        raise HTTPException(
            status_code=400, detail="некорректный JSON в сообщении") from None
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"created": len(created), "rules": created}
