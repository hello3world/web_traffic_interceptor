"""Маршруты API правил (rules)."""

from fastapi import APIRouter, HTTPException

from .. import crud, database
from ..models import RuleCreate, RuleUpdate

router = APIRouter(prefix="/api/rules", tags=["rules"])


@router.get("")
async def api_list_rules():
    db = await database.get_db()
    return await crud.list_rules(db)


@router.post("")
async def api_create_rule(rule: RuleCreate):
    db = await database.get_db()
    return await crud.create_rule(db, rule)


@router.put("/{rule_id}")
async def api_update_rule(rule_id: int, patch: RuleUpdate):
    db = await database.get_db()
    updated = await crud.update_rule(db, rule_id, patch)
    if updated is None:
        raise HTTPException(status_code=404, detail="rule not found")
    return updated


@router.delete("/{rule_id}")
async def api_delete_rule(rule_id: int):
    db = await database.get_db()
    ok = await crud.delete_rule(db, rule_id)
    if not ok:
        raise HTTPException(status_code=404, detail="rule not found")
    return {"ok": True}
