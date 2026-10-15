"""Маршруты API настроек целей (settings/targets)."""

from fastapi import APIRouter, HTTPException

from .. import crud, database
from ..models import SettingCreate, SettingUpdate

router = APIRouter(prefix="/api/settings", tags=["settings"])


@router.get("")
async def api_list_settings():
    db = await database.get_db()
    return await crud.list_settings(db)


@router.post("")
async def api_create_setting(s: SettingCreate):
    db = await database.get_db()
    existing = await crud.list_settings(db)
    if any(x["socket"] == s.socket for x in existing):
        raise HTTPException(status_code=409, detail="target already exists")
    return await crud.create_setting(db, s)


# Конвертер :path — обязателен: socket (имя цели) может содержать слэши
# (напр. «/api/v1/miners/dashboard_ws»). Uvicorn декодирует %2F в «/» ДО
# роутинга, поэтому односегментный {socket} такие имена не матчил и отдавал
# 404 ещё до хендлера (баг: нельзя выключить/удалить цель со слэшами в имени).
@router.put("/{socket:path}")
async def api_update_setting(socket: str, patch: SettingUpdate):
    db = await database.get_db()
    updated = await crud.update_setting(db, socket, patch)
    if updated is None:
        raise HTTPException(status_code=404, detail="socket not found")
    return updated


@router.delete("/{socket:path}")
async def api_delete_setting(socket: str):
    db = await database.get_db()
    try:
        ok = await crud.delete_setting(db, socket)
    except crud.TargetHasScenariosError as exc:
        # ADR-004: цель со сценариями не удаляется. Политика ARCH-001 —
        # блокирует любой сценарий (активный или неактивный).
        raise HTTPException(
            status_code=409, detail="target has scenarios") from exc
    if not ok:
        raise HTTPException(status_code=404, detail="socket not found")
    return {"ok": True}
