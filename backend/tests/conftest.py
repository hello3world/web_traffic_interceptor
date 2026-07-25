"""Общее окружение для тестов: временная БД + HTTP-клиент к FastAPI."""

import os
import sys
import tempfile
import pathlib

import pytest_asyncio

# Указываем временную БД ДО импорта модулей приложения.
_tmp_dir = tempfile.mkdtemp(prefix="wti_test_")
os.environ["DB_PATH"] = str(pathlib.Path(_tmp_dir) / "test.db")

# Добавляем backend/ в sys.path, чтобы был доступен пакет app.
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

from app import database  # noqa: E402
from app.main import app  # noqa: E402

import httpx  # noqa: E402


@pytest_asyncio.fixture(autouse=True)
async def fresh_db():
    """Чистая БД для каждого теста."""
    await database.init_db()
    yield
    # Очищаем таблицы между тестами.
    conn = await database.get_db()
    try:
        for table in ("rules", "logs", "settings", "messages"):
            await conn.execute(f"DELETE FROM {table}")
        await conn.commit()
    finally:
        await conn.close()


@pytest_asyncio.fixture
async def client():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c
