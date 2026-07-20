"""
FastAPI-приложение: REST API правил/логов/настроек, WebSocket live-стрим логов,
внутренние эндпоинты для аддона mitmproxy и отдача статического UI.
"""

import json
import asyncio
import pathlib
from contextlib import asynccontextmanager

from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Query
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import crud, database
from .models import RuleCreate, RuleUpdate, SettingUpdate, LogIn

STATIC_DIR = pathlib.Path(__file__).resolve().parent.parent / "static"


# --------------------------------------------------------------------------
# Менеджер WebSocket-подключений браузеров
# --------------------------------------------------------------------------
class ConnectionManager:
    def __init__(self) -> None:
        self.active: set[WebSocket] = set()
        self._lock = asyncio.Lock()

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        async with self._lock:
            self.active.add(ws)

    async def disconnect(self, ws: WebSocket) -> None:
        async with self._lock:
            self.active.discard(ws)

    async def broadcast(self, message: dict) -> None:
        """Разослать сообщение всем клиентам, снимая отвалившихся."""
        payload = json.dumps(message, ensure_ascii=False)
        async with self._lock:
            targets = list(self.active)
        dead = []
        for ws in targets:
            try:
                await ws.send_text(payload)
            except Exception:
                dead.append(ws)
        if dead:
            async with self._lock:
                for ws in dead:
                    self.active.discard(ws)


manager = ConnectionManager()


@asynccontextmanager
async def lifespan(app: FastAPI):
    await database.init_db()
    yield


app = FastAPI(title="WebSocket Interceptor", lifespan=lifespan)


# --------------------------------------------------------------------------
# RULES API
# --------------------------------------------------------------------------
@app.get("/api/rules")
async def api_list_rules():
    db = await database.get_db()
    try:
        return await crud.list_rules(db)
    finally:
        await db.close()


@app.post("/api/rules")
async def api_create_rule(rule: RuleCreate):
    db = await database.get_db()
    try:
        return await crud.create_rule(db, rule)
    finally:
        await db.close()


@app.put("/api/rules/{rule_id}")
async def api_update_rule(rule_id: int, patch: RuleUpdate):
    db = await database.get_db()
    try:
        updated = await crud.update_rule(db, rule_id, patch)
        if updated is None:
            raise HTTPException(status_code=404, detail="rule not found")
        return updated
    finally:
        await db.close()


@app.delete("/api/rules/{rule_id}")
async def api_delete_rule(rule_id: int):
    db = await database.get_db()
    try:
        ok = await crud.delete_rule(db, rule_id)
        if not ok:
            raise HTTPException(status_code=404, detail="rule not found")
        return {"ok": True}
    finally:
        await db.close()


# --------------------------------------------------------------------------
# SETTINGS API
# --------------------------------------------------------------------------
@app.get("/api/settings")
async def api_list_settings():
    db = await database.get_db()
    try:
        return await crud.list_settings(db)
    finally:
        await db.close()


@app.put("/api/settings/{socket}")
async def api_update_setting(socket: str, patch: SettingUpdate):
    db = await database.get_db()
    try:
        updated = await crud.update_setting(db, socket, patch)
        if updated is None:
            raise HTTPException(status_code=404, detail="socket not found")
        return updated
    finally:
        await db.close()


# --------------------------------------------------------------------------
# LOGS API
# --------------------------------------------------------------------------
@app.get("/api/logs")
async def api_list_logs(
    limit: int = Query(100, ge=1, le=1000),
    socket: str | None = None,
    changed_only: bool = False,
):
    db = await database.get_db()
    try:
        return await crud.list_logs(db, limit, socket, changed_only)
    finally:
        await db.close()


@app.delete("/api/logs")
async def api_clear_logs():
    db = await database.get_db()
    try:
        removed = await crud.clear_logs(db)
        return {"removed": removed}
    finally:
        await db.close()


# --------------------------------------------------------------------------
# INTERNAL API (для аддона mitmproxy)
# --------------------------------------------------------------------------
@app.get("/api/internal/rules")
async def internal_rules():
    """
    Компактная сводка для аддона: активные правила, сгруппированные по сокету
    (set_keys / replace_values), плюс URL-подстроки из settings.
    """
    db = await database.get_db()
    try:
        rules = await crud.list_rules(db)
        settings = await crud.list_settings(db)
    finally:
        await db.close()

    grouped: dict[str, dict] = {}
    for s in settings:
        grouped[s["socket"]] = {
            "url_match": s["url_match"],
            "enabled": bool(s["enabled"]),
            "set_keys": {},
            "replace_values": {},
        }

    for r in rules:
        if not r["enabled"]:
            continue
        socket = r["socket"]
        bucket = grouped.setdefault(
            socket,
            {"url_match": "", "enabled": True, "set_keys": {}, "replace_values": {}},
        )
        casted = _cast_value(r["new_value"], r["value_type"])
        if r["rule_type"] == "set_key" and r["match_key"]:
            bucket["set_keys"][r["match_key"]] = casted
        elif r["rule_type"] == "replace_value" and r["match_value"] is not None:
            bucket["replace_values"][r["match_value"]] = casted

    return grouped


@app.post("/api/internal/logs")
async def internal_add_log(log: LogIn):
    db = await database.get_db()
    try:
        row = await crud.insert_log(db, log)
    finally:
        await db.close()
    row["changed"] = bool(row["changed"])
    await manager.broadcast({"type": "log", "data": row})
    return {"ok": True, "id": row["id"]}


def _cast_value(raw: str, value_type: str):
    """Преобразовать текстовое значение правила к нужному типу."""
    try:
        if value_type == "number":
            f = float(raw)
            return int(f) if f.is_integer() else f
        if value_type == "boolean":
            return str(raw).strip().lower() in ("1", "true", "yes", "on")
        if value_type == "json":
            return json.loads(raw)
    except (ValueError, json.JSONDecodeError):
        return raw
    return raw


# --------------------------------------------------------------------------
# WEBSOCKET live-стрим
# --------------------------------------------------------------------------
@app.websocket("/ws/logs")
async def ws_logs(ws: WebSocket):
    await manager.connect(ws)
    try:
        while True:
            # Клиент ничего не шлёт; ждём, чтобы держать соединение открытым.
            await ws.receive_text()
    except WebSocketDisconnect:
        await manager.disconnect(ws)
    except Exception:
        await manager.disconnect(ws)


# --------------------------------------------------------------------------
# STATIC UI
# --------------------------------------------------------------------------
@app.get("/")
async def index():
    return FileResponse(STATIC_DIR / "index.html")


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
