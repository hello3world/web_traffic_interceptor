"""Маршруты API логов (logs)."""

from fastapi import APIRouter, Query

from .. import crud, database

router = APIRouter(prefix="/api/logs", tags=["logs"])


@router.get("")
async def api_list_logs(
    limit: int = Query(100, ge=1, le=1000),
    socket: str | None = None,
    changed_only: bool = False,
    kind: str | None = None,
):
    db = await database.get_db()
    return await crud.list_logs(db, limit, socket, changed_only, kind)


@router.delete("")
async def api_clear_logs():
    db = await database.get_db()
    removed = await crud.clear_logs(db)
    return {"removed": removed}
