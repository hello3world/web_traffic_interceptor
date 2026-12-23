"""Маршруты API полного бэкапа/восстановления данных (2.3.0).

GET  /api/backup/export — JSON-документ всех целей/сценариев/правил/секций/
                          шаблонов (без логов трафика), скачивается файлом.
POST /api/backup/import — полная замена данных содержимым файла в одной
                          транзакции (replace-all).

Ошибки структуры и валидации — 422 со **строковым** ``detail`` (префикс
``invalid backup: ...``). Auth — существующий middleware по префиксу ``/api``.
"""

import datetime
import logging
from typing import Any

from fastapi import APIRouter, Body, HTTPException
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from .. import crud, database
from ..models import BackupDocument, BackupImportResult

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/backup", tags=["backup"])


def _validation_detail(exc: ValidationError) -> str:
    """Собрать ошибки pydantic в одну строку для строкового detail."""
    parts: list[str] = []
    for err in exc.errors():
        loc = ".".join(str(p) for p in err.get("loc", ()))
        msg = str(err.get("msg", "invalid value"))
        parts.append(f"{loc}: {msg}" if loc else msg)
    return "; ".join(parts) or "invalid backup document"


@router.get("/export")
async def api_export_backup():
    """Скачать полный бэкап всех данных проекта (JSON-вложение)."""
    db = await database.get_db()
    doc = await crud.export_backup(db)
    stamp = datetime.datetime.now(datetime.UTC).strftime("%Y%m%d-%H%M%S")
    filename = f"wti-backup-{stamp}.json"
    return JSONResponse(
        content=doc,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/import", response_model=BackupImportResult)
async def api_import_backup(payload: Any = Body(...)):
    """Полное восстановление из бэкапа: replace-all в одной транзакции."""
    try:
        doc = BackupDocument.model_validate(payload)
    except ValidationError as exc:
        raise HTTPException(
            status_code=422,
            detail=f"invalid backup: {_validation_detail(exc)}",
        ) from exc

    db = await database.get_db()
    try:
        result = await crud.import_backup(db, doc)
    except crud.BackupInvalidError as exc:
        raise HTTPException(
            status_code=422, detail=f"invalid backup: {exc}") from exc

    logger.info(
        "backup imported: sections=%d scenario_sections=%d targets=%d "
        "scenarios=%d scenario_rules=%d messages=%d",
        result["sections"],
        result["scenario_sections"],
        result["targets"],
        result["scenarios"],
        result["scenario_rules"],
        result["messages"],
    )
    return result
