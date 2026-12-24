"""Маршруты API секций целей (MVP «Секции», TASK-009).

Тонкий REST-слой над готовым CRUD (арх. §4): вся бизнес-логика — валидация
имени, уникальность без учёта регистра, перенумерация ``order_index``,
транзакционность reorder — живёт в ``crud.py`` (TSM-009). Здесь только маппинг
доменных исключений в ``HTTPException`` со **строковым** ``detail`` (FR-S-7)
и ``logger.info`` на успешные мутации. Прочие ошибки БД не перехватываются и
уходят в ``error_handling_middleware`` (500). Auth — существующий middleware
(``API_TOKEN``, арх. §10.1): префикс ``/api/sections`` попадает под правило
``path.startswith("/api")`` автоматически, в ``_AUTH_EXEMPT_PREFIXES`` НЕ
добавляется (И-8, BR-18, PD-24, AC-29).

Порядок объявления маршрутов НОРМАТИВЕН (арх. §4.1, BR-17): статический
``PUT /reorder`` обязан идти РАНЬШЕ ``PUT /{section_id}``, иначе FastAPI
сопоставит ``"reorder"`` с ``section_id: int`` и вернёт 422 с массивным
``detail`` внутренней валидации, сделав reorder недостижимым.
"""

import logging

from fastapi import APIRouter, HTTPException

from .. import crud, database
from ..models import SectionCreate, SectionRename, SectionReorder

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/sections", tags=["sections"])


@router.get("")
async def api_list_sections():
    """Список секций ``ORDER BY order_index, id`` (FR-S-12, FR-S-22).

    Всегда массив, даже при 0 секций: клиент опирается на ``[]`` (AC-3, BR-20).
    Модель ответа намеренно не объявляется — как и в ``routers/settings.py``
    (AR-04): ответ приходит сырым dict из ``SELECT *``.
    """
    db = await database.get_db()
    return await crud.list_sections(db)


@router.post("")
async def api_create_section(payload: SectionCreate):
    """Создать секцию в конце списка (FR-S-8). Имя нормализуется на сервере."""
    db = await database.get_db()
    try:
        created = await crud.create_section(db, payload)
    except crud.SectionNameInvalidError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except crud.SectionNameConflictError as exc:
        # BR-10: lower(btrim(name)) уникально — «Auth», «auth» и « AUTH » одно имя.
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except crud.SectionParentInvalidError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    # Без имени в логе: имя — пользовательские данные (арх. §10.4).
    logger.info("section %s: id=%d", "created", created["id"])
    return created


@router.put("/reorder")
async def api_reorder_sections(payload: SectionReorder):
    """Сохранить полный новый порядок секций (FR-S-13, PD-04).

    Возвращает полный список секций в новом порядке — клиент перерисовывается
    из ответа (PD-22). Код успеха 200, а не 201 (AR-11). Пустой ``order`` —
    не отдельный случай, а частный случай перестановки: при 0 секций это 200
    ``[]``, при N > 0 — 422 (AR-05, арх. §4.4). 404 здесь не вводится: чужой
    ``id`` в теле — ошибка валидации, а не отсутствующий ресурс пути (PD-23).
    """
    db = await database.get_db()
    try:
        sections = await crud.reorder_sections(db, payload)
    except crud.SectionOrderInvalidError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    logger.info("sections %s: count=%d", "reordered", len(sections))
    return sections


@router.put("/{section_id}")
async def api_rename_section(section_id: int, payload: SectionRename):
    """Переименовать секцию (FR-S-10). Привязка целей сохраняется.

    Порядок проверок — в ``crud.rename_section``: сначала 404, потом валидация
    имени, потом уникальность (арх. §4.5).
    """
    db = await database.get_db()
    try:
        updated = await crud.rename_section(db, section_id, payload)
    except crud.SectionNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except crud.SectionNameInvalidError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except crud.SectionNameConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except crud.SectionParentInvalidError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    logger.info("section %s: id=%d", "renamed", updated["id"])
    return updated


@router.delete("/{section_id}")
async def api_delete_section(section_id: int):
    """Удалить секцию, освободив цели (FR-S-11, BR-3, PD-03).

    ``released`` — число целей, привязанных ДО удаления (FK ``ON DELETE SET
    NULL``). Форма ответа нужна клиенту для выбора текста toast
    (``deletedReleased`` vs ``deletedEmpty``). Цели и их правила не удаляются.
    """
    db = await database.get_db()
    try:
        released = await crud.delete_section(db, section_id)
    except crud.SectionNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    logger.info("section %s: id=%d released=%d",
                "deleted", section_id, released)
    return {"ok": True, "released": released}
