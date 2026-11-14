"""Маршруты API настроек целей (settings/targets)."""

from fastapi import APIRouter, HTTPException

from .. import crud, database
from ..models import SettingCreate, SettingUpdate

router = APIRouter(prefix="/api/settings", tags=["settings"])

# Контракт целей и секций (арх. §4.7, §5.2, §5.3, AR-04):
# — GET отдаёт сырой dict из ``SELECT *`` (crud.list_settings), поэтому колонка
#   settings.section_id попадает в ответ автоматически. Модель ответа здесь
#   намеренно НЕ объявляется: иначе любая новая колонка переставала бы доходить
#   до клиента без правки схемы.
# — PUT строит динамический UPDATE исключительно из exclude_unset-полей
#   SettingUpdate, то есть «поле отсутствует» ≠ «поле = null». Для section_id
#   это три состояния: отсутствует → не менять, null → снять привязку (BR-12),
#   int → привязать. Замена на exclude_none сделала бы снятие привязки
#   невыразимой через API.
# — section_id, ссылающийся на несуществующую секцию, отклоняется с 422, а НЕ
#   404 (арх. §4.7): 404 здесь означал бы «нет ресурса пути», а ресурс пути —
#   settings/цель; отсутствующая секция — ошибка валидации ТЕЛА (BR-12, PD-23).
#   Признак даёт crud: ForeignKeyViolationError → SectionNotFoundError
#   (перенесено из TASK-004 в TASK-009 по Р-24 — crud.SectionNotFoundError
#   появился только в TASK-006).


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
    try:
        return await crud.create_setting(db, s)
    except crud.SectionNotFoundError as exc:
        raise HTTPException(status_code=422, detail="section not found") from exc


# Конвертер :path — обязателен: socket (имя цели) может содержать слэши
# (напр. «/api/v1/miners/dashboard_ws»). Uvicorn декодирует %2F в «/» ДО
# роутинга, поэтому односегментный {socket} такие имена не матчил и отдавал
# 404 ещё до хендлера (баг: нельзя выключить/удалить цель со слэшами в имени).
@router.put("/{socket:path}")
async def api_update_setting(socket: str, patch: SettingUpdate):
    db = await database.get_db()
    try:
        updated = await crud.update_setting(db, socket, patch)
    except crud.SectionNotFoundError as exc:
        raise HTTPException(status_code=422, detail="section not found") from exc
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
        raise HTTPException(status_code=409, detail="target has scenarios") from exc
    if not ok:
        raise HTTPException(status_code=404, detail="socket not found")
    return {"ok": True}
