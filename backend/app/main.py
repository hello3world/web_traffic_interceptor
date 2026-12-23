"""
FastAPI-приложение WebTraffic Interceptor.

Фабрика приложения, lifespan, middleware (auth, CORS, security headers,
обработка ошибок), отдача статического UI и WebSocket live-стрим.

Бизнес-логика вынесена в подпакет routers/ (Phase 2 — TD-M2).
"""

import json
import logging
import os
import pathlib
import re
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from . import database, demo
from .routers import (
    backup,
    internal,
    logs,
    messages,
    scenario_sections,
    scenarios,
    sections,
    settings,
)
from .routers import demo as demo_router
from .ws import ConnectionManager, manager  # noqa: F401 — backward-compat re-export

logger = logging.getLogger(__name__)

STATIC_DIR = pathlib.Path(__file__).resolve().parent.parent / "static"

# --------------------------------------------------------------------------
# Security configuration (S-001, S-003, S-010)
# --------------------------------------------------------------------------
API_TOKEN = os.environ.get("API_TOKEN", "").strip()
INTERNAL_TOKEN = os.environ.get("INTERNAL_TOKEN", "").strip()
CORS_ORIGINS = [
    o.strip()
    for o in os.environ.get("CORS_ORIGINS", "http://localhost:8888").split(",")
    if o.strip()
]
# Демо-режим первого запуска (TASK-009): DEMO=1 сидит демо-цель + правило.
DEMO_MODE = os.environ.get("DEMO", "").strip().lower() in {
    "1", "true", "yes", "on"}

# Пути, не требующие аутентификации: healthcheck, справка, статика, WS,
# а также публичные метаданные приложения (/api/version, /api/changelog) —
# номер версии и журнал изменений не являются секретом (видны в шапке UI).
# Примечание: /api/config намеренно НЕ входит в список — при заданном
# API_TOKEN он отдаёт токен только аутентифицированным клиентам (безопасные
# дефолты).
# /api/demo/payload — статический демо-эндпоинт (TASK-009): демо-запрос идёт
# через прокси без токена; данных не раскрывает и ничего не изменяет.
# Создание демо-цели (/api/demo/target) подчиняется общей аутентификации.
_AUTH_EXEMPT_PREFIXES = (
    "/api/health",
    "/api/help",
    "/api/version",
    "/api/changelog",
    "/api/demo/payload",
    "/static",
    "/ws",
    "/favicon.ico",
)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await database.init_db()
    if DEMO_MODE:
        # Демо-режим первого запуска (TASK-009): идемпотентный сид.
        result = await demo.ensure_demo_seed(await database.get_db())
        logger.info(
            "DEMO mode: demo target %s",
            "created" if result["created"] else "already exists",
        )
    if API_TOKEN:
        logger.info("API authentication enabled")
    else:
        logger.warning(
            "API_TOKEN is not set — API is open (no authentication)")
    yield
    await database.close_db()


app = FastAPI(title="WebTraffic Interceptor", lifespan=lifespan)

# --------------------------------------------------------------------------
# Middleware: CORS (S-003) — добавить ДО auth, чтобы preflight проходил.
# --------------------------------------------------------------------------
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# --------------------------------------------------------------------------
# Middleware: аутентификация (S-001)
# --------------------------------------------------------------------------
@app.middleware("http")
async def auth_middleware(request, call_next):
    """Bearer-token auth. Пропускаем статику, WS и /api/help.

    API_TOKEN — для UI-клиентов (все /api/* кроме /api/internal/*).
    INTERNAL_TOKEN — для аддона mitmproxy (/api/internal/*).
    Если токены не заданы — аутентификация отключена (backward compatible).
    """
    path = request.url.path

    # Пропускаем пути, не требующие auth.
    if any(path.startswith(p) for p in _AUTH_EXEMPT_PREFIXES):
        return await call_next(request)
    if path == "/" or not path.startswith("/api"):
        return await call_next(request)

    # Определяем требуемый токен по пути.
    if path.startswith("/api/internal/"):
        required_token = INTERNAL_TOKEN
    else:
        required_token = API_TOKEN

    # Если токен не сконфигурирован — пропускаем (backward compatibility).
    if not required_token:
        return await call_next(request)

    # Проверяем Authorization header.
    auth_header = request.headers.get("Authorization", "")
    token = auth_header.removeprefix(
        "Bearer ") if auth_header.startswith("Bearer ") else ""
    if token != required_token:
        return JSONResponse(
            {"detail": "unauthorized"},
            status_code=401,
            headers={"WWW-Authenticate": "Bearer"},
        )

    return await call_next(request)


# --------------------------------------------------------------------------
# Middleware: no-cache для статики + security-заголовки (S-010)
# --------------------------------------------------------------------------
@app.middleware("http")
async def headers_middleware(request, call_next):
    """No-cache для UI/статики + базовые security-заголовки (S-010)."""
    response = await call_next(request)
    path = request.url.path

    # No-cache для UI и статики.
    if path == "/" or path.startswith("/static"):
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"

    # Security headers (S-010).
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"

    return response


# --------------------------------------------------------------------------
# Middleware: обработка исключений — стандартизированный формат ошибок (TD-M7)
# --------------------------------------------------------------------------
@app.middleware("http")
async def error_handling_middleware(request: Request, call_next):
    """Перехватывает необработанные исключения и возвращает единый формат JSON."""
    try:
        return await call_next(request)
    except Exception:
        logger.exception("Unhandled exception on %s %s",
                         request.method, request.url.path)
        return JSONResponse(
            {"detail": "internal server error"},
            status_code=500,
        )


# --------------------------------------------------------------------------
# Routers (Phase 2 — TD-M2: бизнес-логика вынесена в routers/)
# --------------------------------------------------------------------------
app.include_router(settings.router)
app.include_router(logs.router)
app.include_router(messages.router)
app.include_router(scenarios.router)
app.include_router(sections.router)
app.include_router(scenario_sections.router)
app.include_router(internal.router)
app.include_router(demo_router.router)
app.include_router(backup.router)


# --------------------------------------------------------------------------
# Health endpoint — для Docker healthcheck
# --------------------------------------------------------------------------
@app.get("/api/health")
async def health():
    """Healthcheck endpoint. Не требует аутентификации."""
    return {"status": "ok"}


# --------------------------------------------------------------------------
# Config endpoint — конфигурация для frontend
# --------------------------------------------------------------------------
@app.get("/api/config")
async def api_config():
    """Отдаёт конфигурацию для frontend.

    Безопасные дефолты: когда API_TOKEN задан, эндпоинт защищён общим
    auth_middleware — без верного Bearer-токена вернётся 401, реальный
    токен никогда не отдаётся неаутентифицированно. Когда токен не задан —
    возвращается пустая строка.

    Фронтенд токен отсюда не читает: он получает его из инлайнового скрипта
    в index.html на том же origin (см. index() ниже).
    """
    return {"apiToken": API_TOKEN}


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
    """Отдаёт index.html, внедряя токен API для frontend (S-001).

    Токен встраивается в HTML, отдаваемый с того же origin, — допустимый
    путь передачи для однопользовательского инструмента.
    """
    html = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
    if API_TOKEN:
        # Внедряем токен сразу после <head>.
        token_js = f"<script>window.__API_TOKEN__={json.dumps(API_TOKEN)};</script>"
        html = html.replace("<head>", f"<head>\n{token_js}", 1)
    return HTMLResponse(html, headers={"Cache-Control": "no-cache"})


@app.get("/api/help/interface")
async def help_interface():
    """Отдаёт INTERFACE.md — документация интерфейса для вкладки «Помощь»."""
    md_path = pathlib.Path(__file__).resolve().parent.parent / "INTERFACE.md"
    if not md_path.exists():
        raise HTTPException(404, "INTERFACE.md not found")
    return Response(md_path.read_text(encoding="utf-8"), media_type="text/markdown; charset=utf-8")


# --------------------------------------------------------------------------
# Version / Changelog — публичные метаданные приложения
# --------------------------------------------------------------------------
# CHANGELOG.md — единый источник правды о версии: текущая версия = первый
# (самый свежий) заголовок «## [x.y.z]». Файл живёт в корне репозитория; в
# Docker монтируется в /app/CHANGELOG.md (см. docker-compose.yml), как и
# INTERFACE.md. Ищем рядом с пакетом app/ и на уровень выше (корень репо).
# backend/ (локально) или /app (Docker)
_APP_DIR = pathlib.Path(__file__).resolve().parent.parent
_CHANGELOG_RE = re.compile(r"^##\s+\[?v?(\d+\.\d+\.\d+)\]?", re.MULTILINE)
_FALLBACK_VERSION = "0.0.0"


def _changelog_path() -> pathlib.Path | None:
    """Возвращает путь к CHANGELOG.md или None, если файл не найден."""
    for candidate in (_APP_DIR / "CHANGELOG.md", _APP_DIR.parent / "CHANGELOG.md"):
        if candidate.exists():
            return candidate
    return None


@app.get("/api/version")
async def api_version():
    """Текущая версия приложения — парсится из свежего заголовка CHANGELOG.md."""
    path = _changelog_path()
    if path is None:
        return {"version": _FALLBACK_VERSION}
    match = _CHANGELOG_RE.search(path.read_text(encoding="utf-8"))
    return {"version": match.group(1) if match else _FALLBACK_VERSION}


@app.get("/api/changelog")
async def api_changelog():
    """Отдаёт CHANGELOG.md целиком — для модалки журнала изменений в UI."""
    path = _changelog_path()
    if path is None:
        raise HTTPException(404, "CHANGELOG.md not found")
    return Response(path.read_text(encoding="utf-8"), media_type="text/markdown; charset=utf-8")


@app.get("/favicon.ico")
async def favicon():
    return FileResponse(STATIC_DIR / "favicon.png")


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
