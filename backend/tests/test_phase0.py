"""
Тесты Phase 0: аутентификация (S-001), security-заголовки (S-010),
retention логов (F-003), CORS (S-003).

Retention и composite index проверяются на реальном PostgreSQL-пуле проекта
(app.database.get_db): БД готовит autouse-фикстура fresh_db (init_db +
очистка таблиц между тестами).
"""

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
        resp = await client.get("/api/scenarios")
        assert resp.status_code == 200

    async def test_config_endpoint_no_auth(self, client):
        """/api/config доступен без аутентификации, когда токен не задан.

        Возвращается пустая строка, а не токен (безопасные дефолты).
        """
        resp = await client.get("/api/config")
        assert resp.status_code == 200
        assert resp.json() == {"apiToken": ""}

    async def test_index_no_token_embedded_when_not_set(self, client):
        """Без API_TOKEN в index.html ничего не встраивается."""
        resp = await client.get("/")
        assert resp.status_code == 200
        assert "__API_TOKEN__" not in resp.text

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
        resp = await auth_client.get("/api/scenarios")
        assert resp.status_code == 401
        assert resp.json()["detail"] == "unauthorized"

    async def test_wrong_token_rejected(self, auth_client):
        """Неверный токен возвращает 401."""
        resp = await auth_client.get(
            "/api/scenarios",
            headers={"Authorization": "Bearer wrong-token"},
        )
        assert resp.status_code == 401

    async def test_correct_token_accepted(self, auth_client):
        """Верный токен пропускает запрос."""
        resp = await auth_client.get(
            "/api/scenarios",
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

    async def test_config_requires_auth_when_token_set(self, auth_client):
        """При включённом auth /api/config без токена → 401, токен не утекает."""
        resp = await auth_client.get("/api/config")
        assert resp.status_code == 401
        # В ответе 401 токена быть не должно.
        assert "apiToken" not in resp.json()

    async def test_config_wrong_token_no_leak(self, auth_client):
        """Неверный токен не даёт доступа к /api/config."""
        resp = await auth_client.get(
            "/api/config",
            headers={"Authorization": "Bearer wrong-token"},
        )
        assert resp.status_code == 401
        assert "apiToken" not in resp.json()

    async def test_config_returns_token_when_authenticated(self, auth_client):
        """Аутентифицированный запрос получает токен (контракт сохранён)."""
        resp = await auth_client.get(
            "/api/config",
            headers={"Authorization": "Bearer test-secret-token"},
        )
        assert resp.status_code == 200
        assert resp.json() == {"apiToken": "test-secret-token"}

    async def test_index_embeds_token_for_ui(self, auth_client):
        """index.html продолжает встраивать токен для фронтенда (тот же origin).

        Это единственный путь получения токена интерфейсом — он должен
        работать и при включённой аутентификации.
        """
        resp = await auth_client.get("/")
        assert resp.status_code == 200
        assert 'window.__API_TOKEN__="test-secret-token"' in resp.text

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
        resp = await client.get("/api/scenarios")
        assert resp.headers.get("X-Content-Type-Options") == "nosniff"

    async def test_x_frame_options(self, client):
        """X-Frame-Options: DENY на всех ответах."""
        resp = await client.get("/api/scenarios")
        assert resp.headers.get("X-Frame-Options") == "DENY"

    async def test_referrer_policy(self, client):
        """Referrer-Policy: strict-origin-when-cross-origin на всех ответах."""
        resp = await client.get("/api/scenarios")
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
            "/api/scenarios",
            headers={
                "Origin": "http://localhost:8888",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert resp.status_code == 200
        assert "access-control-allow-origin" in resp.headers


# --------------------------------------------------------------------------
# Log retention tests (F-003) — PostgreSQL
# --------------------------------------------------------------------------
class TestLogRetention:
    """Retention логов на реальном PostgreSQL-пуле проекта."""

    async def _insert_logs(self, conn, count: int) -> list[int]:
        """Вставить count логов и вернуть их id по возрастанию."""
        rows = await conn.fetch(
            "INSERT INTO logs (socket, url) "
            "SELECT 'sock_' || i, '/url/' || i "
            "FROM generate_series(1, $1) AS i "
            "RETURNING id",
            count,
        )
        return sorted(row["id"] for row in rows)

    async def test_enforce_log_retention_removes_old_entries(self):
        """_enforce_log_retention удаляет записи сверх лимита."""
        import app.database as db_mod
        from app.database import _enforce_log_retention

        pool = await db_mod.get_db()
        async with pool.acquire() as conn:
            ids = await self._insert_logs(conn, 100)

            # Временно подменяем MAX_LOGS.
            original_max = db_mod.MAX_LOGS
            db_mod.MAX_LOGS = 50
            try:
                await _enforce_log_retention(conn)
            finally:
                db_mod.MAX_LOGS = original_max

            count = await conn.fetchval("SELECT COUNT(*) FROM logs")
            assert count == 50

            # Проверяем, что остались самые свежие: первые 50 id удалены.
            min_id = await conn.fetchval("SELECT MIN(id) FROM logs")
            assert min_id == ids[50]

    async def test_enforce_log_retention_noop_when_under_limit(self):
        """_enforce_log_retention не удаляет записи, если их меньше лимита."""
        import app.database as db_mod
        from app.database import _enforce_log_retention

        pool = await db_mod.get_db()
        async with pool.acquire() as conn:
            await self._insert_logs(conn, 10)

            original_max = db_mod.MAX_LOGS
            db_mod.MAX_LOGS = 50
            try:
                await _enforce_log_retention(conn)
            finally:
                db_mod.MAX_LOGS = original_max

            count = await conn.fetchval("SELECT COUNT(*) FROM logs")
            assert count == 10  # ничего не удалено

    async def test_enforce_log_retention_noop_when_zero(self):
        """MAX_LOGS=0 отключает retention."""
        import app.database as db_mod
        from app.database import _enforce_log_retention

        pool = await db_mod.get_db()
        async with pool.acquire() as conn:
            await self._insert_logs(conn, 100)

            original_max = db_mod.MAX_LOGS
            db_mod.MAX_LOGS = 0
            try:
                await _enforce_log_retention(conn)
            finally:
                db_mod.MAX_LOGS = original_max

            count = await conn.fetchval("SELECT COUNT(*) FROM logs")
            assert count == 100  # ничего не удалено


# --------------------------------------------------------------------------
# Composite index test (PERF-E) — PostgreSQL
# --------------------------------------------------------------------------
class TestCompositeIndex:
    async def test_composite_index_created(self):
        """Миграция создаёт составной индекс idx_logs_socket_kind_ts."""
        from app.database import get_db, init_db

        await init_db()
        conn = await get_db()
        row = await conn.fetchrow(
            "SELECT indexdef FROM pg_indexes "
            "WHERE tablename = 'logs' AND indexname = 'idx_logs_socket_kind_ts'"
        )
        assert row is not None, "Composite index idx_logs_socket_kind_ts should exist"
        # Индекс составной: покрывает socket, kind, ts.
        assert "socket" in row["indexdef"]
        assert "kind" in row["indexdef"]
        assert "ts" in row["indexdef"]
