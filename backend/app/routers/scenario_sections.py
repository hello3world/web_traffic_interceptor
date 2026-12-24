"""Маршруты API секций сценариев (группировка по аналогии с секциями целей).

Тонкий REST-слой над готовым CRUD — зеркало ``routers/sections.py``: вся
бизнес-логика (валидация имени, уникальность без учёта регистра,
перенумерация ``order_index``, транзакционность reorder) живёт в ``crud.py``.
Здесь только маппинг доменных исключений в ``HTTPException`` со **строковым**
``detail`` и ``logger.info`` на успешные мутации. Прочие ошибки БД не
перехватываются и уходят в ``error_handling_middleware`` (500). Auth —
существующий middleware (``API_TOKEN``): префикс ``/api/scenario-sections``
попадает под правило ``path.startswith("/api")`` автоматически, в
``_AUTH_EXEMPT_PREFIXES`` НЕ добавляется.

Порядок объявления маршрутов НОРМАТИВЕН (как в sections.py): статический
``PUT /reorder`` обязан идти РАНЬШЕ ``PUT /{section_id}``, иначе FastAPI
сопоставит ``"reorder"`` с ``section_id: int`` и вернёт 422 с массивным
``detail`` внутренней валидации, сделав reorder недостижимым.
"""

import logging

from fastapi import APIRouter, HTTPException

from .. import crud, database
from ..models import ScenarioSectionCreate, ScenarioSectionRename, ScenarioSectionReorder

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/scenario-sections", tags=["scenario-sections"])


@router.get("")
async def api_list_scenario_sections():
    """Список секций сценариев ``ORDER BY order_index, id``.

    Всегда массив, даже при 0 секций: клиент опирается на ``[]``.
    Модель ответа намеренно не объявляется — как в ``routers/sections.py``:
    ответ приходит сырым dict из ``SELECT *``.
    """
    db = await database.get_db()
    return await crud.list_scenario_sections(db)


@router.post("")
async def api_create_scenario_section(payload: ScenarioSectionCreate):
    """Создать секцию в конце списка. Имя нормализуется на сервере."""
    db = await database.get_db()
    try:
        created = await crud.create_scenario_section(db, payload)
    except crud.SectionNameInvalidError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except crud.SectionNameConflictError as exc:
        # lower(btrim(name)) уникально — «Auth», «auth» и « AUTH » одно имя.
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except crud.SectionParentInvalidError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    # Без имени в логе: имя — пользовательские данные.
    logger.info("scenario section %s: id=%d", "created", created["id"])
    return created


@router.put("/reorder")
async def api_reorder_scenario_sections(payload: ScenarioSectionReorder):
    """Сохранить полный новый порядок секций сценариев.

    Возвращает полный список секций в новом порядке — клиент перерисовывается
    из ответа. Код успеха 200. Пустой ``order`` при 0 секций — 200 ``[]``,
    при N > 0 — 422 (частный случай перестановки, как в sections.py).
    """
    db = await database.get_db()
    try:
        sections = await crud.reorder_scenario_sections(db, payload)
    except crud.SectionOrderInvalidError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    logger.info("scenario sections %s: count=%d", "reordered", len(sections))
    return sections


@router.put("/{section_id}")
async def api_rename_scenario_section(section_id: int, payload: ScenarioSectionRename):
    """Переименовать секцию сценариев. Привязка сценариев сохраняется.

    Порядок проверок — в ``crud.rename_scenario_section``: сначала 404,
    потом валидация имени, потом уникальность.
    """
    db = await database.get_db()
    try:
        updated = await crud.rename_scenario_section(db, section_id, payload)
    except crud.SectionNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except crud.SectionNameInvalidError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except crud.SectionNameConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except crud.SectionParentInvalidError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    logger.info("scenario section %s: id=%d", "renamed", updated["id"])
    return updated


@router.delete("/{section_id}")
async def api_delete_scenario_section(section_id: int):
    """Удалить секцию, освободив сценарии.

    ``released`` — число сценариев, привязанных ДО удаления (FK ``ON DELETE
    SET NULL``). Сценарии и их правила не удаляются — привязка снимается.
    """
    db = await database.get_db()
    try:
        released = await crud.delete_scenario_section(db, section_id)
    except crud.SectionNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    logger.info("scenario section %s: id=%d released=%d",
                "deleted", section_id, released)
    return {"ok": True, "released": released}
