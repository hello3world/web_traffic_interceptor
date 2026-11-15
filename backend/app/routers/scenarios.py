"""Маршруты API сценариев (MVP «Сценарии», TASK-05).

Тонкий REST-слой над готовым CRUD (арх. §8): whole-document POST/PUT
(ADR-006), идемпотентные activate/deactivate (арх. §8.3). Исключения слоя
данных маппятся в HTTPException (арх. §8.3): ScenarioNameConflictError → 409,
ScenarioTargetMissingError → 422, SectionNotFoundError → 422 (section_id
ссылается на несуществующую секцию сценариев). Прочие ошибки БД не
перехватываются и уходят в error_handling_middleware (500). Auth — существующий
middleware (API_TOKEN, арх. §11), отдельных Depends не требуется.
"""

import logging

from fastapi import APIRouter, HTTPException

from .. import crud, database
from ..models import ScenarioDetail, ScenarioIn, ScenarioListItem

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/scenarios", tags=["scenarios"])


@router.get("", response_model=list[ScenarioListItem])
async def api_list_scenarios():
    """Список сценариев (ORDER BY id) с rules_count-агрегатом, без правил."""
    db = await database.get_db()
    return await crud.list_scenarios(db)


@router.post("", response_model=ScenarioDetail)
async def api_create_scenario(scenario: ScenarioIn):
    """Создать сценарий (whole-document). Новый сценарий всегда inactive."""
    db = await database.get_db()
    try:
        created = await crud.create_scenario(db, scenario)
    except crud.ScenarioNameConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except crud.ScenarioTargetMissingError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except crud.SectionNotFoundError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    logger.info("scenario %s: id=%d name=%s", "created",
                created["id"], created["name"])
    return created


@router.get("/{scenario_id}", response_model=ScenarioDetail)
async def api_get_scenario(scenario_id: int):
    """Детали сценария с правилами (ORDER BY order_index)."""
    db = await database.get_db()
    scenario = await crud.get_scenario(db, scenario_id)
    if scenario is None:
        raise HTTPException(status_code=404, detail="scenario not found")
    return scenario


@router.put("/{scenario_id}", response_model=ScenarioDetail)
async def api_update_scenario(scenario_id: int, scenario: ScenarioIn):
    """Whole-document обновление: метаданные + полная замена правил.

    Status НЕ меняется (активация — отдельная операция, арх. §4.3).
    section_id — три состояния через exclude_unset: поля нет → привязка не
    меняется; null → снять; int → привязать (несуществующая секция → 422).
    """
    db = await database.get_db()
    try:
        updated = await crud.update_scenario(db, scenario_id, scenario)
    except crud.ScenarioNameConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except crud.ScenarioTargetMissingError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except crud.SectionNotFoundError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="scenario not found")
    logger.info("scenario %s: id=%d name=%s", "updated",
                updated["id"], updated["name"])
    return updated


@router.delete("/{scenario_id}")
async def api_delete_scenario(scenario_id: int):
    """Удалить сценарий; правила удаляются FK ON DELETE CASCADE."""
    db = await database.get_db()
    scenario = await crud.get_scenario(db, scenario_id)
    if scenario is None:
        raise HTTPException(status_code=404, detail="scenario not found")
    ok = await crud.delete_scenario(db, scenario_id)
    if not ok:
        # Гонка: сценарий удалён конкурентно между проверкой и DELETE.
        raise HTTPException(status_code=404, detail="scenario not found")
    logger.info("scenario %s: id=%d name=%s", "deleted",
                scenario["id"], scenario["name"])
    return {"ok": True}


@router.post("/{scenario_id}/activate", response_model=ScenarioDetail)
async def api_activate_scenario(scenario_id: int):
    """Активировать сценарий (идемпотентно, арх. §8.3)."""
    db = await database.get_db()
    updated = await crud.set_scenario_status(db, scenario_id, "active")
    if updated is None:
        raise HTTPException(status_code=404, detail="scenario not found")
    logger.info("scenario %s: id=%d name=%s", "activated",
                updated["id"], updated["name"])
    return updated


@router.post("/{scenario_id}/deactivate", response_model=ScenarioDetail)
async def api_deactivate_scenario(scenario_id: int):
    """Деактивировать сценарий (идемпотентно, арх. §8.3)."""
    db = await database.get_db()
    updated = await crud.set_scenario_status(db, scenario_id, "inactive")
    if updated is None:
        raise HTTPException(status_code=404, detail="scenario not found")
    logger.info("scenario %s: id=%d name=%s", "deactivated",
                updated["id"], updated["name"])
    return updated
