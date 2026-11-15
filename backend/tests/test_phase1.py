"""
Тесты Phase 1: DB connection pool (F-005), health endpoint, Docker healthchecks.
"""

import pytest

pytestmark = pytest.mark.asyncio


# --------------------------------------------------------------------------
# Health endpoint tests
# --------------------------------------------------------------------------
class TestHealthEndpoint:
    async def test_health_returns_ok(self, client):
        """/api/health возвращает {"status": "ok"}."""
        resp = await client.get("/api/health")
        assert resp.status_code == 200
        assert resp.json() == {"status": "ok"}

    async def test_health_no_auth_required(self, client):
        """/api/health не требует аутентификации даже при включённом auth."""
        import app.main as main_mod

        original_api_token = main_mod.API_TOKEN
        main_mod.API_TOKEN = "test-secret-token"
        try:
            import httpx

            transport = httpx.ASGITransport(app=main_mod.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
                resp = await c.get("/api/health")
                assert resp.status_code == 200
                assert resp.json() == {"status": "ok"}
        finally:
            main_mod.API_TOKEN = original_api_token


# --------------------------------------------------------------------------
# DB connection pool tests (F-005)
# --------------------------------------------------------------------------
class TestDBConnectionPool:
    async def test_get_db_returns_same_connection(self):
        """get_db() возвращает одно и то же подключение (persistent pool)."""
        from app.database import get_db

        conn1 = await get_db()
        conn2 = await get_db()
        assert conn1 is conn2

    async def test_pool_survives_multiple_requests(self, client):
        """Пул подключений работает корректно при нескольких запросах."""
        from app.database import get_db

        conn_before = await get_db()

        # Делаем несколько запросов через API.
        await client.get("/api/scenarios")
        await client.get("/api/settings")
        await client.get("/api/logs")

        conn_after = await get_db()
        assert conn_before is conn_after

    async def test_init_db_recreates_pool(self):
        """init_db() пересоздаёт подключение (для тестов)."""
        from app.database import get_db, init_db

        conn_old = await get_db()
        await init_db()
        conn_new = await get_db()
        assert conn_old is not conn_new

    async def test_close_db_sets_pool_to_none(self):
        """close_db() корректно закрывает подключение."""
        import app.database as db_mod
        from app.database import close_db, get_db

        await get_db()  # ensure pool exists
        assert db_mod._pool is not None
        await close_db()
        assert db_mod._pool is None
