"""
FastAPI-приложение: REST API правил/логов/настроек, WebSocket live-стрим логов,
внутренние эндпоинты для аддона mitmproxy и отдача статического UI.
"""

import json
import asyncio
import pathlib
from contextlib import asynccontextmanager

from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Query
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from . import crud, database
from .models import (
    RuleCreate,
    RuleUpdate,
    SettingCreate,
    SettingUpdate,
    LogIn,
    MessageCreate,
    MessageUpdate,
)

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


app = FastAPI(title="WebTraffic Interceptor", lifespan=lifespan)


@app.middleware("http")
async def no_cache_static(request, call_next):
    """Отключаем кэш для UI и статики, чтобы после пересборки
    браузер всегда подтягивал свежие index.html / app.js / i18n.js."""
    response = await call_next(request)
    path = request.url.path
    if path == "/" or path.startswith("/static"):
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response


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


@app.post("/api/settings")
async def api_create_setting(s: SettingCreate):
    db = await database.get_db()
    try:
        existing = await crud.list_settings(db)
        if any(x["socket"] == s.socket for x in existing):
            raise HTTPException(
                status_code=409, detail="target already exists")
        return await crud.create_setting(db, s)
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


@app.delete("/api/settings/{socket}")
async def api_delete_setting(socket: str):
    db = await database.get_db()
    try:
        ok = await crud.delete_setting(db, socket)
        if not ok:
            raise HTTPException(status_code=404, detail="socket not found")
        return {"ok": True}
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
    kind: str | None = None,
):
    db = await database.get_db()
    try:
        return await crud.list_logs(db, limit, socket, changed_only, kind)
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
# MESSAGES API (сохранённые сокет-сообщения + генерация правил)
# --------------------------------------------------------------------------
@app.get("/api/messages")
async def api_list_messages():
    db = await database.get_db()
    try:
        return await crud.list_messages(db)
    finally:
        await db.close()


@app.post("/api/messages")
async def api_create_message(msg: MessageCreate):
    db = await database.get_db()
    try:
        return await crud.create_message(db, msg)
    finally:
        await db.close()


@app.get("/api/messages/{message_id}")
async def api_get_message(message_id: int):
    db = await database.get_db()
    try:
        row = await crud.get_message(db, message_id)
        if row is None:
            raise HTTPException(status_code=404, detail="message not found")
        return row
    finally:
        await db.close()


@app.put("/api/messages/{message_id}")
async def api_update_message(message_id: int, patch: MessageUpdate):
    db = await database.get_db()
    try:
        updated = await crud.update_message(db, message_id, patch)
        if updated is None:
            raise HTTPException(status_code=404, detail="message not found")
        return updated
    finally:
        await db.close()


@app.delete("/api/messages/{message_id}")
async def api_delete_message(message_id: int):
    db = await database.get_db()
    try:
        ok = await crud.delete_message(db, message_id)
        if not ok:
            raise HTTPException(status_code=404, detail="message not found")
        return {"ok": True}
    finally:
        await db.close()


@app.post("/api/messages/{message_id}/generate-rules")
async def api_generate_rules(message_id: int, all: bool = False):
    """Создать правила set_path по шаблону.

    all=false — только изменённые поля (raw ≠ edited);
    all=true — все листья шаблона (шаблон целиком становится подменой).
    """
    db = await database.get_db()
    try:
        msg = await crud.get_message(db, message_id)
        if msg is None:
            raise HTTPException(status_code=404, detail="message not found")
        try:
            created = await crud.generate_path_rules(db, msg, all_fields=all)
        except json.JSONDecodeError:
            raise HTTPException(
                status_code=400, detail="некорректный JSON в сообщении")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        return {"created": len(created), "rules": created}
    finally:
        await db.close()


# --------------------------------------------------------------------------
# INTERNAL API (для аддона mitmproxy)
# --------------------------------------------------------------------------
@app.get("/api/internal/rules")
async def internal_rules():
    """
    Сводка для аддона mitmproxy: по каждой цели — тип (ws/http),
    URL-подстрока, метод (для http) и правила, разложенные по
    направлениям request/response (set_keys / replace_values / set_paths).
    WS-обработчик читает букет response (сервер→клиент).
    """
    db = await database.get_db()
    try:
        rules = await crud.list_rules(db)
        settings = await crud.list_settings(db)
    finally:
        await db.close()

    def _empty_dir():
        return {"set_keys": {}, "replace_values": {}, "set_paths": {}, "body": None}

    def _new_bucket(url_match="", enabled=True, kind="ws", method=None):
        return {
            "url_match": url_match,
            "enabled": enabled,
            "kind": kind,
            "method": method,
            "request": _empty_dir(),
            "response": _empty_dir(),
        }

    grouped: dict[str, dict] = {}
    for s in settings:
        grouped[s["socket"]] = _new_bucket(
            url_match=s["url_match"],
            enabled=bool(s["enabled"]),
            kind=s.get("kind") or "ws",
            method=s.get("method"),
        )

    for r in rules:
        if not r["enabled"]:
            continue
        socket = r["socket"]
        bucket = grouped.setdefault(socket, _new_bucket())
        casted = _cast_value(r["new_value"], r["value_type"])
        direction = r.get("direction") or "both"
        dirs = []
        if direction in ("request", "both"):
            dirs.append("request")
        if direction in ("response", "both"):
            dirs.append("response")
        for d in dirs:
            slot = bucket[d]
            if r["rule_type"] == "set_key" and r["match_key"]:
                slot["set_keys"][r["match_key"]] = casted
            elif r["rule_type"] == "replace_value" and r["match_value"] is not None:
                slot["replace_values"][r["match_value"]] = casted
            elif r["rule_type"] == "set_path" and r["match_key"]:
                slot["set_paths"][r["match_key"]] = casted
            elif r["rule_type"] == "set_body":
                # Полная подмена тела направления: последнее правило побеждает.
                slot["body"] = casted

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


@app.get("/api/help/interface")
async def help_interface():
    """Отдаёт INTERFACE.md — документация интерфейса для вкладки «Помощь»."""
    md_path = pathlib.Path(__file__).resolve().parent.parent / "INTERFACE.md"
    if not md_path.exists():
        raise HTTPException(404, "INTERFACE.md not found")
    return Response(md_path.read_text(encoding="utf-8"), media_type="text/markdown; charset=utf-8")


@app.get("/favicon.ico")
async def favicon():
    return FileResponse(STATIC_DIR / "favicon.png")


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
