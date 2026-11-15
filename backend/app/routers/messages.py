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
async def api_generate_rules(
    message_id: int,
    all: bool = False,
    scenario_id: int | None = None,
    mode: str = "path",
):
    """Создать правила подмены по шаблону внутри сценария.

    mode="path": set_path по изменённым полям (all=true — все листья);
    mode="body": одно set_body — полная подмена тела направления.
    scenario_id не задан → базовый сценарий цели сообщения.
    """
    if mode not in ("path", "body"):
        raise HTTPException(
            status_code=400, detail="неизвестный режим генерации")
    db = await database.get_db()
    msg = await crud.get_message(db, message_id)
    if msg is None:
        raise HTTPException(status_code=404, detail="message not found")
    if scenario_id is not None:
        scenario = await crud.get_scenario(db, scenario_id)
        if scenario is None:
            raise HTTPException(status_code=404, detail="scenario not found")
        if msg.get("socket") and scenario["socket"] != msg["socket"]:
            raise HTTPException(
                status_code=400, detail="сценарий принадлежит другой цели")
    try:
        created = await crud.generate_path_rules(
            db, msg, all_fields=all, scenario_id=scenario_id, mode=mode
        )
    except json.JSONDecodeError:
        raise HTTPException(
            status_code=400, detail="некорректный JSON в сообщении") from None
    except crud.ScenarioTargetMissingError as exc:
        raise HTTPException(
            status_code=422, detail="target not found") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"created": len(created), "rules": created}
