"""Внутренние маршруты API для аддона mitmproxy."""

from fastapi import APIRouter

from .. import crud, database
from ..models import LogIn
from ..services import apply_scenario_overrides, build_internal_rules
from ..ws import manager

router = APIRouter(prefix="/api/internal", tags=["internal"])


@router.get("/rules")
async def internal_rules():
    """
    Сводка для аддона mitmproxy: по каждой цели — тип (ws/http),
    URL-подстрока, метод (для http) и правила, разложенные по
    направлениям request/response (set_keys / replace_values / set_paths).
    Правила активных сценариев мёржатся в ту же схлопнутую структуру
    (арх. §6.1, ADR-001) — форма ответа не меняется.
    WS-обработчик читает букет response (сервер→клиент).
    """
    db = await database.get_db()
    rules = await crud.list_rules(db)
    settings = await crud.list_settings(db)
    grouped = build_internal_rules(rules, settings)
    # Правила активных сценариев (TASK-06, арх. §6.1). При отсутствии активных
    # сценариев второй запрос к БД не выполняется (crud возвращает пустые
    # списки, арх. §10), а payload остаётся идентичен build_internal_rules.
    scenarios, scenario_rules = await crud.list_active_scenarios_with_rules(db)
    if scenarios:
        grouped = apply_scenario_overrides(grouped, scenarios, scenario_rules)
    return grouped


@router.post("/logs")
async def internal_add_log(log: LogIn):
    db = await database.get_db()
    row = await crud.insert_log(db, log)
    row["changed"] = bool(row["changed"])
    await manager.broadcast({"type": "log", "data": row})
    return {"ok": True, "id": row["id"]}
