"""
Тесты Phase 0: аутентификация (S-001), security-заголовки (S-010),
retention логов (F-003), CORS (S-003).
"""

import pathlib
import tempfile

import aiosqlite
import pytest
import pytest_asyncio

pytestmark = pytest.mark.asyncio


# --------------------------------------------------------------------------
# Auth middleware tests (S-001)
# --------------------------------------------------------------------------
class TestAuthMiddleware:
    """Тесты middleware аутентификации. По умолчанию API_TOKEN пуст — auth off."""

    async def test_no_auth_passes_when_token_not_set(self, client):
        """Когда API_TOKEN не задан — все запросы проходят без auth."""
        resp = await client.get("/api/rules")
        assert resp.status_code == 200

    async def test_config_endpoint_no_auth(self, client):
        """/api/config доступен без аутентификации."""
        resp = await client.get("/api/config")
        assert resp.status_code == 200
        data = resp.json()
        assert "apiToken" in data

    async def test_help_endpoint_no_auth(self, client):
        """/api/help/* доступен без аутентификации."""
        resp = await client.get("/api/help/interface")
        # 200 если INTERFACE.md существует, 404 если нет — оба без auth
        assert resp.status_code in (200, 404)


class TestAuthMiddlewareWithToken:
    """Тесты middleware при включённом API_TOKEN.

    Использует отдельный экземпляр приложения с заданным токеном.
    """

    @pytest_asyncio.fixture
    async def auth_client(self):
        """Клиент с включённой аутентификацией."""
        # Временно устанавливаем токен.
        import app.main as main_mod

        original_api_token = main_mod.API_TOKEN
        original_internal_token = main_mod.INTERNAL_TOKEN
        main_mod.API_TOKEN = "test-secret-token"
        main_mod.INTERNAL_TOKEN = "test-internal-token"
        try:
            import httpx

            transport = httpx.ASGITransport(app=main_mod.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
                yield c
        finally:
            main_mod.API_TOKEN = original_api_token
            main_mod.INTERNAL_TOKEN = original_internal_token

    async def test_unauthenticated_request_rejected(self, auth_client):
        """Запрос без токена возвращает 401."""
        resp = await auth_client.get("/api/rules")
        assert resp.status_code == 401
        assert resp.json()["detail"] == "unauthorized"

    async def test_wrong_token_rejected(self, auth_client):
        """Неверный токен возвращает 401."""
        resp = await auth_client.get(
            "/api/rules",
            headers={"Authorization": "Bearer wrong-token"},
        )
        assert resp.status_code == 401

    async def test_correct_token_accepted(self, auth_client):
        """Верный токен пропускает запрос."""
        resp = await auth_client.get(
            "/api/rules",
            headers={"Authorization": "Bearer test-secret-token"},
        )
        assert resp.status_code == 200

    async def test_internal_endpoint_uses_internal_token(self, auth_client):
        """/api/internal/* требует INTERNAL_TOKEN, а не API_TOKEN."""
        # API_TOKEN не подходит для internal endpoints.
        resp = await auth_client.post(
            "/api/internal/logs",
            json={"socket": "S", "changed": False},
            headers={"Authorization": "Bearer test-secret-token"},
        )
        assert resp.status_code == 401

        # INTERNAL_TOKEN подходит.
        resp = await auth_client.post(
            "/api/internal/logs",
            json={"socket": "S", "changed": False},
            headers={"Authorization": "Bearer test-internal-token"},
        )
        assert resp.status_code == 200

    async def test_config_exempt_from_auth(self, auth_client):
        """/api/config не требует аутентификации даже при включённом auth."""
        resp = await auth_client.get("/api/config")
        assert resp.status_code == 200

    async def test_static_root_exempt_from_auth(self, auth_client):
        """Корневой путь / не требует аутентификации."""
        resp = await auth_client.get("/")
        assert resp.status_code == 200


# --------------------------------------------------------------------------
# Security headers tests (S-010)
# --------------------------------------------------------------------------
class TestSecurityHeaders:
    async def test_x_content_type_options(self, client):
        """X-Content-Type-Options: nosniff на всех ответах."""
        resp = await client.get("/api/rules")
        assert resp.headers.get("X-Content-Type-Options") == "nosniff"

    async def test_x_frame_options(self, client):
        """X-Frame-Options: DENY на всех ответах."""
        resp = await client.get("/api/rules")
        assert resp.headers.get("X-Frame-Options") == "DENY"

    async def test_referrer_policy(self, client):
        """Referrer-Policy: strict-origin-when-cross-origin на всех ответах."""
        resp = await client.get("/api/rules")
        assert resp.headers.get(
            "Referrer-Policy") == "strict-origin-when-cross-origin"

    async def test_no_cache_on_root(self, client):
        """Корневой путь имеет no-cache заголовки."""
        resp = await client.get("/")
        assert "no-cache" in resp.headers.get("Cache-Control", "")


# --------------------------------------------------------------------------
# CORS tests (S-003)
# --------------------------------------------------------------------------
class TestCORS:
    async def test_cors_preflight(self, client):
        """OPTIONS preflight-запрос возвращает CORS-заголовки."""
        resp = await client.options(
            "/api/rules",
            headers={
                "Origin": "http://localhost:8888",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert resp.status_code == 200
        assert "access-control-allow-origin" in resp.headers


# --------------------------------------------------------------------------
# Log retention tests (F-003)
# --------------------------------------------------------------------------
class TestLogRetention:
    async def test_enforce_log_retention_removes_old_entries(self):
        """_enforce_log_retention удаляет записи сверх лимита."""
        tmp = tempfile.mkdtemp(prefix="wti_retention_")
        db_path = str(pathlib.Path(tmp) / "retention_test.db")

        # Создаём БД с 100 логами.
        conn = await aiosqlite.connect(db_path)
        await conn.execute(
            "CREATE TABLE logs ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT,"
            "ts TEXT DEFAULT (datetime('now')),"
            "socket TEXT, url TEXT, changed INTEGER DEFAULT 0,"
            "before_json TEXT, after_json TEXT,"
            "event TEXT DEFAULT 'message', kind TEXT DEFAULT 'ws')"
        )
        for i in range(100):
            await conn.execute(
                "INSERT INTO logs (socket, url) VALUES (?, ?)",
                (f"sock_{i}", f"/url/{i}"),
            )
        await conn.commit()

        # Импортируем функцию и вызываем с низким лимитом.
        # Временно подменяем MAX_LOGS.
        import app.database as db_mod
        from app.database import _enforce_log_retention

        original_max = db_mod.MAX_LOGS
        db_mod.MAX_LOGS = 50
        try:
            await _enforce_log_retention(conn)
        finally:
            db_mod.MAX_LOGS = original_max

        cur = await conn.execute("SELECT COUNT(*) FROM logs")
        count = (await cur.fetchone())[0]
        assert count == 50

        # Проверяем, что остались самые свежие (последние 50).
        cur = await conn.execute("SELECT MIN(id) FROM logs")
        min_id = (await cur.fetchone())[0]
        assert min_id == 51  # первые 50 удалены

        await conn.close()

    async def test_enforce_log_retention_noop_when_under_limit(self):
        """_enforce_log_retention не удаляет записи, если их меньше лимита."""
        tmp = tempfile.mkdtemp(prefix="wti_retention_")
        db_path = str(pathlib.Path(tmp) / "retention_test2.db")

        conn = await aiosqlite.connect(db_path)
        await conn.execute(
            "CREATE TABLE logs ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT,"
            "ts TEXT DEFAULT (datetime('now')),"
            "socket TEXT, url TEXT, changed INTEGER DEFAULT 0,"
            "before_json TEXT, after_json TEXT,"
            "event TEXT DEFAULT 'message', kind TEXT DEFAULT 'ws')"
        )
        for i in range(10):
            await conn.execute(
                "INSERT INTO logs (socket) VALUES (?)",
                (f"sock_{i}",),
            )
        await conn.commit()

        import app.database as db_mod
        from app.database import _enforce_log_retention

        original_max = db_mod.MAX_LOGS
        db_mod.MAX_LOGS = 50
        try:
            await _enforce_log_retention(conn)
        finally:
            db_mod.MAX_LOGS = original_max

        cur = await conn.execute("SELECT COUNT(*) FROM logs")
        count = (await cur.fetchone())[0]
        assert count == 10  # ничего не удалено

        await conn.close()

    async def test_enforce_log_retention_noop_when_zero(self):
        """MAX_LOGS=0 отключает retention."""
        tmp = tempfile.mkdtemp(prefix="wti_retention_")
        db_path = str(pathlib.Path(tmp) / "retention_test3.db")

        conn = await aiosqlite.connect(db_path)
        await conn.execute(
            "CREATE TABLE logs ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT,"
            "ts TEXT DEFAULT (datetime('now')),"
            "socket TEXT, url TEXT, changed INTEGER DEFAULT 0,"
            "before_json TEXT, after_json TEXT,"
            "event TEXT DEFAULT 'message', kind TEXT DEFAULT 'ws')"
        )
        for i in range(100):
            await conn.execute(
                "INSERT INTO logs (socket) VALUES (?)",
                (f"s_{i}",),
            )
        await conn.commit()

        import app.database as db_mod
        from app.database import _enforce_log_retention

        original_max = db_mod.MAX_LOGS
        db_mod.MAX_LOGS = 0
        try:
            await _enforce_log_retention(conn)
        finally:
            db_mod.MAX_LOGS = original_max

        cur = await conn.execute("SELECT COUNT(*) FROM logs")
        count = (await cur.fetchone())[0]
        assert count == 100  # ничего не удалено

        await conn.close()


# --------------------------------------------------------------------------
# Composite index test (PERF-E)
# --------------------------------------------------------------------------
class TestCompositeIndex:
    async def test_composite_index_created(self):
        """Миграция создаёт составной индекс idx_logs_socket_kind_ts."""
        from app.database import get_db, init_db

        await init_db()
        conn = await get_db()
        cur = await conn.execute(
            "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_logs_socket_kind_ts'"
        )
        row = await cur.fetchone()
        assert row is not None, "Composite index idx_logs_socket_kind_ts should exist"
