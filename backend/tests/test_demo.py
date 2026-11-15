"""Тесты демо-режима первого запуска (TASK-009).

Покрытие:
* идемпотентность сида (запуск дважды — одна цель, один базовый сценарий
  и одно правило в нём);
* АПИ-тест структуры демо-цели/сценария/правила (критерий приёмки);
* доступность демо-эндпоинта и его соответствие демо-правилу;
* доказательство «вау»-момента: демо-правило действительно модифицирует
  демо-ответ (движок применения правил, как в аддоне).
"""

import pathlib
import sys

import pytest
import pytest_asyncio

from app import database
from app.demo import (
    DEMO_PAYLOAD,
    DEMO_RULE,
    DEMO_SOCKET,
    DEMO_URL_MATCH,
    ensure_demo_seed,
)

pytestmark = pytest.mark.asyncio

# Добавляем mitmproxy/ в sys.path для импорта движка (приём из test_engine.py).
_mitm_dir = str(pathlib.Path(
    __file__).resolve().parent.parent.parent / "mitmproxy")
if _mitm_dir not in sys.path:
    sys.path.insert(0, _mitm_dir)


# --------------------------------------------------------------------------
# Сид: идемпотентность и структура
# --------------------------------------------------------------------------
class TestDemoSeed:
    async def test_seed_creates_target_and_rule(self):
        """Первый запуск сида создаёт демо-цель и базовый сценарий с правилом."""
        pool = await database.get_db()
        result = await ensure_demo_seed(pool)

        assert result["created"] is True
        setting = result["setting"]
        assert setting["socket"] == DEMO_SOCKET
        assert setting["url_match"] == DEMO_URL_MATCH
        assert setting["kind"] == "http"
        assert setting["enabled"] is True
        assert setting["method"] is None

        assert len(result["rules"]) == 1
        rule = result["rules"][0]
        assert rule["rule_type"] == "replace_value"
        assert rule["match_value"] == DEMO_RULE["match_value"]
        assert rule["new_value"] == DEMO_RULE["new_value"]
        assert rule["direction"] == "response"
        assert rule["enabled"] is True

        # Правило живёт в базовом сценарии цели (is_base, active).
        scenario = await pool.fetchrow("SELECT * FROM scenarios WHERE socket = $1", DEMO_SOCKET)
        assert scenario is not None
        assert scenario["is_base"] is True
        assert scenario["status"] == "active"
        assert scenario["name"] == f"Базовые правила · {DEMO_SOCKET}"
        assert rule["scenario_id"] == scenario["id"]

    async def test_seed_idempotent(self):
        """Повторный запуск сида не дублирует объекты (критерий приёмки)."""
        pool = await database.get_db()
        first = await ensure_demo_seed(pool)
        second = await ensure_demo_seed(pool)

        assert first["created"] is True
        assert second["created"] is False

        settings = await pool.fetch("SELECT * FROM settings")
        scenarios = await pool.fetch("SELECT * FROM scenarios")
        rules = await pool.fetch("SELECT * FROM scenario_rules")
        assert len(settings) == 1
        assert len(scenarios) == 1
        assert len(rules) == 1
        # Цель не пересоздаётся — тот же socket и то же правило.
        assert second["setting"]["socket"] == first["setting"]["socket"]
        assert second["rules"][0]["id"] == first["rules"][0]["id"]

    async def test_seed_restores_missing_rule(self):
        """Сид восстанавливает правило, если его удалили, не дублируя цель."""
        pool = await database.get_db()
        await ensure_demo_seed(pool)
        await pool.execute("DELETE FROM scenario_rules")

        result = await ensure_demo_seed(pool)

        assert result["created"] is False
        assert len(result["rules"]) == 1
        settings_count = await pool.fetchval(
            "SELECT COUNT(*) FROM settings WHERE socket = $1", DEMO_SOCKET
        )
        assert settings_count == 1

    async def test_seed_restores_missing_base_scenario(self):
        """Сид восстанавливает базовый сценарий вместе с правилом."""
        pool = await database.get_db()
        await ensure_demo_seed(pool)
        await pool.execute("DELETE FROM scenarios")

        result = await ensure_demo_seed(pool)

        assert result["created"] is False
        assert len(result["rules"]) == 1
        scenarios_count = await pool.fetchval("SELECT COUNT(*) FROM scenarios")
        assert scenarios_count == 1


# --------------------------------------------------------------------------
# АПИ: структура демо-цели и идемпотентность эндпоинта
# --------------------------------------------------------------------------
class TestDemoApi:
    async def test_create_demo_target_structure(self, client):
        """POST /api/demo/target создаёт демо-цель ожидаемой структуры."""
        resp = await client.post("/api/demo/target")
        assert resp.status_code == 200, resp.text
        body = resp.json()

        assert body["created"] is True
        assert body["setting"]["socket"] == DEMO_SOCKET
        assert body["setting"]["socket"].startswith("[DEMO]")
        assert body["setting"]["url_match"] == "/api/demo/payload"
        assert body["setting"]["kind"] == "http"
        assert body["setting"]["enabled"] is True

        assert len(body["rules"]) == 1
        rule = body["rules"][0]
        assert rule["rule_type"] == "replace_value"
        assert rule["match_value"] == "original"
        assert rule["new_value"] == DEMO_RULE["new_value"]
        assert rule["value_type"] == "string"
        assert rule["direction"] == "response"
        assert rule["enabled"] is True

        # Демо-объекты видны в общих списках АПИ.
        settings = (await client.get("/api/settings")).json()
        assert any(s["socket"] == DEMO_SOCKET for s in settings)
        scenarios = (await client.get("/api/scenarios")).json()
        base = [s for s in scenarios if s["socket"]
                == DEMO_SOCKET and s["is_base"]]
        assert len(base) == 1
        assert base[0]["status"] == "active"
        assert base[0]["rules_count"] == 1

    async def test_create_demo_target_idempotent(self, client):
        """Повторный POST не дублирует цель и сообщает created: false."""
        first = await client.post("/api/demo/target")
        second = await client.post("/api/demo/target")
        assert first.status_code == 200
        assert second.status_code == 200
        assert first.json()["created"] is True
        assert second.json()["created"] is False

        settings = (await client.get("/api/settings")).json()
        assert sum(1 for s in settings if s["socket"] == DEMO_SOCKET) == 1

    async def test_internal_rules_deliver_demo_rule(self, client):
        """Внутренний АПИ отдаёт демо-правило аддону (только в response)."""
        await client.post("/api/demo/target")
        grouped = (await client.get("/api/internal/rules")).json()

        assert DEMO_SOCKET in grouped
        bucket = grouped[DEMO_SOCKET]
        assert bucket["kind"] == "http"
        assert bucket["url_match"] == DEMO_URL_MATCH
        assert bucket["response"]["replace_values"] == {
            DEMO_RULE["match_value"]: DEMO_RULE["new_value"]
        }
        # Направление response — в запросе подмены нет.
        assert bucket["request"]["replace_values"] == {}

    async def test_demo_payload_matches_rule(self, client):
        """Демо-эндпоинт отдаёт статический JSON, который матчится правилом."""
        resp = await client.get("/api/demo/payload")
        assert resp.status_code == 200
        payload = resp.json()
        assert payload == DEMO_PAYLOAD
        assert payload["status"] == DEMO_RULE["match_value"]


# --------------------------------------------------------------------------
# Auth: демо-эндпоинт без токена, создание цели — по токену
# --------------------------------------------------------------------------
class TestDemoAuth:
    @pytest_asyncio.fixture
    async def auth_client(self):
        """Клиент с включённой аутентификацией (паттерн из test_phase0)."""
        import app.main as main_mod

        original = main_mod.API_TOKEN
        main_mod.API_TOKEN = "test-secret-token"
        try:
            import httpx

            transport = httpx.ASGITransport(app=main_mod.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
                yield c
        finally:
            main_mod.API_TOKEN = original

    async def test_demo_payload_exempt_from_auth(self, auth_client):
        """Демо-эндпоинт доступен без токена (запрос идёт через прокси)."""
        resp = await auth_client.get("/api/demo/payload")
        assert resp.status_code == 200
        assert resp.json() == DEMO_PAYLOAD

    async def test_demo_target_requires_auth(self, auth_client):
        """Создание демо-цели подчиняется общей аутентификации."""
        resp = await auth_client.post("/api/demo/target")
        assert resp.status_code == 401
        resp = await auth_client.post(
            "/api/demo/target",
            headers={"Authorization": "Bearer test-secret-token"},
        )
        assert resp.status_code == 200


# --------------------------------------------------------------------------
# «Вау»-момент: демо-правило модифицирует демо-ответ (движок аддона)
# --------------------------------------------------------------------------
class TestDemoWowMoment:
    async def test_demo_rule_modifies_demo_payload(self, client):
        """Сводка внутреннего АПИ + движок дают изменённый демо-ответ."""
        from engine.rules import apply_direction

        await client.post("/api/demo/target")
        grouped = (await client.get("/api/internal/rules")).json()
        bucket = grouped[DEMO_SOCKET]

        payload = dict(DEMO_PAYLOAD)
        changed, modified, _ = apply_direction(payload, bucket["response"])

        assert changed is True
        assert modified["status"] == DEMO_RULE["new_value"]
        # Остальные поля не затронуты.
        assert modified["app"] == DEMO_PAYLOAD["app"]
        assert modified["message"] == DEMO_PAYLOAD["message"]
