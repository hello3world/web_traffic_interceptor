"""Секции сценариев: HTTP-контракт /api/scenario-sections и привязка сценариев.

Зеркало ``test_sections.py`` для фичи группировки сценариев (миграция 005):
CRUD секций (создание/уникальность 409/reorder/удаление → SET NULL), привязка
через whole-document ``PUT /api/scenarios/{id}`` (три состояния exclude_unset),
auth существующим middleware и инвариант payload ``/api/internal/rules``
(секции НЕ влияют на перехват — как BR-1 для целей).

Кейсы схемы миграции 005 живут в ``test_migration_005.py``; обновления
канареек реестра и очистки — в ``test_migrations.py`` / ``test_db_guard.py``.

Примечание: pytest.ini задаёт asyncio_mode=auto, поэтому явный маркер
pytest.mark.asyncio на модуль не требуется (образец стиля — test_sections.py).
"""

import datetime
import inspect
import json

import httpx
import pytest_asyncio

from app import database, main, services

# --------------------------------------------------------------------------
# Вспомогательные
# --------------------------------------------------------------------------
API = "/api/scenario-sections"


async def _create_target(socket: str, url_match: str = "/ws/test") -> None:
    conn = await database.get_db()
    await conn.execute(
        "INSERT INTO settings (socket, url_match) VALUES ($1, $2)", socket, url_match
    )


async def _create_section(name: str, order_index: int = 0) -> int:
    """Секция сценариев напрямую в ``scenario_sections``."""
    conn = await database.get_db()
    return await conn.fetchval(
        "INSERT INTO scenario_sections (name, order_index) VALUES ($1, $2) RETURNING id",
        name,
        order_index,
    )


async def _create_scenario(client, socket: str, name: str = "Scenario", **extra) -> dict:
    """Сценарий через ``POST /api/scenarios`` (образец — test_sections.py)."""
    resp = await client.post(
        "/api/scenarios",
        json={
            "name": name,
            "description": "",
            "socket": socket,
            "rules": [
                {
                    "rule_type": "set_key",
                    "match_key": "status",
                    "match_value": None,
                    "new_value": "offline",
                    "value_type": "string",
                    "direction": "both",
                    "enabled": True,
                }
            ],
            **extra,
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _scenario_section_id(scenario_id: int) -> int | None:
    conn = await database.get_db()
    return await conn.fetchval("SELECT section_id FROM scenarios WHERE id = $1", scenario_id)


def _doc(scenario: dict, **overrides) -> dict:
    """Whole-document тело PUT из ответа GET (rules — полная замена)."""
    body = {
        "name": scenario["name"],
        "description": scenario["description"],
        "socket": scenario["socket"],
        "rules": [
            {
                "rule_type": r["rule_type"],
                "match_key": r["match_key"],
                "match_value": r["match_value"],
                "new_value": r["new_value"],
                "value_type": r["value_type"],
                "direction": r["direction"],
                "enabled": r["enabled"],
            }
            for r in scenario["rules"]
        ],
    }
    body.update(overrides)
    return body


# --------------------------------------------------------------------------
# CRUD секций сценариев: зеркало TestSectionsHttpContract
# --------------------------------------------------------------------------
class TestScenarioSectionsHttpContract:
    """Все доменные ошибки — строковый detail (как FR-S-7 у секций целей)."""

    async def test_list_shape_and_order(self, client):
        empty = await client.get(API)
        assert empty.status_code == 200, empty.text
        assert empty.json() == []

        third = await _create_section("Third", order_index=2)
        first = await _create_section("First", order_index=0)
        second = await _create_section("Second", order_index=1)

        resp = await client.get(API)
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert [s["id"] for s in body] == [first, second, third]
        assert [s["order_index"] for s in body] == [0, 1, 2]
        for section in body:
            assert set(section) == {"id", "name",
                                    "order_index", "parent_id", "created_at"}
            assert isinstance(section["id"], int)
            assert isinstance(section["order_index"], int)
            datetime.datetime.fromisoformat(section["created_at"])

    async def test_create_appends_to_end(self, client):
        created_ids = []
        for expected_index, name in enumerate(("One", "Two", "Three")):
            resp = await client.post(API, json={"name": name})
            assert resp.status_code == 200, resp.text
            body = resp.json()
            assert body["name"] == name
            assert body["order_index"] == expected_index
            created_ids.append(body["id"])

        listed = (await client.get(API)).json()
        assert [s["id"] for s in listed] == created_ids

    async def test_duplicate_name_case_insensitive_409(self, client):
        created = await client.post(API, json={"name": "Auth"})
        assert created.status_code == 200, created.text

        for duplicate in ("auth", "AUTH", " AUTH "):
            resp = await client.post(API, json={"name": duplicate})
            assert resp.status_code == 409, f"{duplicate!r}: {resp.text}"
            detail = resp.json()["detail"]
            assert isinstance(detail, str), resp.json()
            assert detail == "section name already exists"

        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_sections") == 1

    async def test_name_invalid_422(self, client):
        too_long = "ы" * 61
        for invalid in ("", "   ", "\t\n", too_long, "a\x00b", "a\x1fb"):
            resp = await client.post(API, json={"name": invalid})
            assert resp.status_code == 422, f"{invalid!r}: {resp.text}"
            detail = resp.json()["detail"]
            assert isinstance(detail, str), resp.json()
            assert detail == "section name is invalid"

        ok_60 = await client.post(API, json={"name": "ы" * 60})
        assert ok_60.status_code == 200, ok_60.text

        trimmed = await client.post(API, json={"name": " Auth "})
        assert trimmed.status_code == 200, trimmed.text
        assert trimmed.json()["name"] == "Auth"

    async def test_section_not_found_404(self, client):
        renamed = await client.put(f"{API}/999999", json={"name": "X"})
        assert renamed.status_code == 404, renamed.text
        assert renamed.json()["detail"] == "section not found"

        deleted = await client.delete(f"{API}/999999")
        assert deleted.status_code == 404, deleted.text
        assert deleted.json()["detail"] == "section not found"

    async def test_reorder_route_is_not_shadowed(self, client):
        """Статический PUT /reorder объявлен РАНЬШЕ PUT /{section_id}."""
        first = await _create_section("First", order_index=0)
        second = await _create_section("Second", order_index=1)

        ok = await client.put(f"{API}/reorder", json={"order": [second, first]})
        assert ok.status_code == 200, ok.text
        body = ok.json()
        assert [s["id"] for s in body] == [second, first]
        assert [s["order_index"] for s in body] == [0, 1]

        # Невалидное тело → массивный detail Pydantic: запрос не ушёл в {section_id}.
        for invalid_body in ({"nope": 1}, {}, {"order": ["x"]}):
            bad = await client.put(f"{API}/reorder", json=invalid_body)
            assert bad.status_code == 422, f"{invalid_body}: {bad.text}"
            assert isinstance(bad.json()["detail"], list), bad.json()

    async def test_reorder_invalid_permutation_422(self, client):
        first = await _create_section("First", order_index=0)
        second = await _create_section("Second", order_index=1)

        for invalid in (
            [first],  # неполное покрытие
            [first, first],  # дубли
            [first, 999999],  # чужой id
            [],  # пустой список при N > 0
        ):
            resp = await client.put(f"{API}/reorder", json={"order": invalid})
            assert resp.status_code == 422, f"{invalid}: {resp.text}"
            detail = resp.json()["detail"]
            assert isinstance(detail, str), resp.json()
            assert detail == "invalid section order"

        # Порядок не изменился после отклонённых попыток.
        listed = (await client.get(API)).json()
        assert [s["id"] for s in listed] == [first, second]

    async def test_reorder_empty_with_zero_sections_200(self, client):
        resp = await client.put(f"{API}/reorder", json={"order": []})
        assert resp.status_code == 200, resp.text
        assert resp.json() == []

    async def test_rename_preserves_scenario_links(self, client):
        section_id = await _create_section("Old", order_index=0)
        other = await _create_section("Other", order_index=1)
        await _create_target("WS1")
        scenario = await _create_scenario(client, "WS1")
        bound = await client.put(
            f"/api/scenarios/{scenario['id']}",
            json=_doc(scenario, section_id=section_id),
        )
        assert bound.status_code == 200, bound.text

        resp = await client.put(f"{API}/{section_id}", json={"name": "New"})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["id"] == section_id
        assert body["name"] == "New"
        assert body["order_index"] == 0

        assert await _scenario_section_id(scenario["id"]) == section_id
        listed = (await client.get(API)).json()
        assert [s["id"] for s in listed] == [section_id, other]

    async def test_rename_conflict_409_and_self_noop(self, client):
        own = await _create_section("Auth", order_index=0)
        other = await _create_section("Payments", order_index=1)

        for conflicting in ("Auth", "auth", " AUTH "):
            resp = await client.put(f"{API}/{other}", json={"name": conflicting})
            assert resp.status_code == 409, f"{conflicting!r}: {resp.text}"
            assert resp.json()["detail"] == "section name already exists"

        same = await client.put(f"{API}/{own}", json={"name": "Auth"})
        assert same.status_code == 200, same.text
        assert same.json()["name"] == "Auth"

    async def test_rename_invalid_name_422(self, client):
        section_id = await _create_section("Auth", order_index=0)
        resp = await client.put(f"{API}/{section_id}", json={"name": "   "})
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"] == "section name is invalid"

    async def test_delete_releases_scenarios_and_compacts_order(self, client):
        """FK ON DELETE SET NULL: сценарии и правила целы, порядок уплотняется."""
        first = await _create_section("First", order_index=0)
        second = await _create_section("Second", order_index=1)
        third = await _create_section("Third", order_index=2)
        await _create_target("WS1")
        scen_a = await _create_scenario(client, "WS1", name="A")
        scen_b = await _create_scenario(client, "WS1", name="B")
        for scenario in (scen_a, scen_b):
            bound = await client.put(
                f"/api/scenarios/{scenario['id']}",
                json=_doc(scenario, section_id=second),
            )
            assert bound.status_code == 200, bound.text

        resp = await client.delete(f"{API}/{second}")
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"ok": True, "released": 2}

        # Сценарии существуют, привязка снята, правила целы.
        for scenario in (scen_a, scen_b):
            assert await _scenario_section_id(scenario["id"]) is None
            detail = (await client.get(f"/api/scenarios/{scenario['id']}")).json()
            assert len(detail["rules"]) == 1
            assert detail["rules"][0]["new_value"] == "offline"

        # Перенумерация 0..N-1 после удаления средней секции.
        listed = (await client.get(API)).json()
        assert [(s["id"], s["order_index"])
                for s in listed] == [(first, 0), (third, 1)]

    async def test_delete_empty_section_released_zero(self, client):
        section_id = await _create_section("Empty", order_index=0)
        resp = await client.delete(f"{API}/{section_id}")
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"ok": True, "released": 0}


# --------------------------------------------------------------------------
# Привязка сценария: три состояния section_id через whole-document PUT
# --------------------------------------------------------------------------
class TestScenarioBindingThreeStates:
    async def test_list_and_detail_expose_section_id(self, client):
        await _create_target("WS1")
        section_id = await _create_section("Auth")
        scenario = await _create_scenario(client, "WS1")

        # POST без section_id → NULL; список и детали отдают поле.
        assert scenario["section_id"] is None
        listed = (await client.get("/api/scenarios")).json()
        assert listed[0]["section_id"] is None

        bound = await client.put(
            f"/api/scenarios/{scenario['id']}", json=_doc(scenario, section_id=section_id)
        )
        assert bound.status_code == 200, bound.text
        assert bound.json()["section_id"] == section_id

        listed = (await client.get("/api/scenarios")).json()
        assert listed[0]["section_id"] == section_id
        detail = (await client.get(f"/api/scenarios/{scenario['id']}")).json()
        assert detail["section_id"] == section_id

    async def test_absent_field_keeps_binding(self, client):
        """Поля нет в payload → привязка не меняется; rules — полная замена."""
        await _create_target("WS1")
        section_id = await _create_section("Auth")
        scenario = await _create_scenario(client, "WS1", section_id=section_id)
        assert scenario["section_id"] == section_id

        # Whole-document PUT БЕЗ section_id: привязка сохраняется, правила заменены.
        body = _doc(scenario)
        body["rules"] = []
        resp = await client.put(f"/api/scenarios/{scenario['id']}", json=body)
        assert resp.status_code == 200, resp.text
        assert resp.json()["section_id"] == section_id
        assert resp.json()["rules"] == []
        assert await _scenario_section_id(scenario["id"]) == section_id

    async def test_null_unbinds(self, client):
        await _create_target("WS1")
        section_id = await _create_section("Auth")
        scenario = await _create_scenario(client, "WS1", section_id=section_id)

        resp = await client.put(
            f"/api/scenarios/{scenario['id']}", json=_doc(scenario, section_id=None)
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["section_id"] is None
        assert await _scenario_section_id(scenario["id"]) is None

    async def test_int_binds_and_rebinds(self, client):
        await _create_target("WS1")
        first = await _create_section("First")
        second = await _create_section("Second", order_index=1)
        scenario = await _create_scenario(client, "WS1")

        for section_id in (first, second):
            resp = await client.put(
                f"/api/scenarios/{scenario['id']}",
                json=_doc(scenario, section_id=section_id),
            )
            assert resp.status_code == 200, resp.text
            assert resp.json()["section_id"] == section_id
            assert await _scenario_section_id(scenario["id"]) == section_id

    async def test_unknown_section_422_and_rollback(self, client):
        """Несуществующая секция → 422; ни привязка, ни правила не изменились."""
        await _create_target("WS1")
        section_id = await _create_section("Auth")
        scenario = await _create_scenario(client, "WS1", section_id=section_id)

        body = _doc(scenario, section_id=999999)
        body["rules"] = []  # попытка заодно стереть правила
        resp = await client.put(f"/api/scenarios/{scenario['id']}", json=body)
        assert resp.status_code == 422, resp.text
        detail = resp.json()["detail"]
        assert isinstance(detail, str), resp.json()
        assert detail == "section not found"

        # Транзакция откатилась целиком: привязка и правила на месте.
        assert await _scenario_section_id(scenario["id"]) == section_id
        current = (await client.get(f"/api/scenarios/{scenario['id']}")).json()
        assert len(current["rules"]) == 1

    async def test_create_with_unknown_section_422_no_partial_row(self, client):
        await _create_target("WS1")
        resp = await client.post(
            "/api/scenarios",
            json={
                "name": "Ghost",
                "description": "",
                "socket": "WS1",
                "rules": [],
                "section_id": 999999,
            },
        )
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"] == "section not found"

        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM scenarios") == 0

    async def test_activate_deactivate_preserve_section_id(self, client):
        await _create_target("WS1")
        section_id = await _create_section("Auth")
        scenario = await _create_scenario(client, "WS1", section_id=section_id)

        for action in ("activate", "deactivate"):
            resp = await client.post(f"/api/scenarios/{scenario['id']}/{action}")
            assert resp.status_code == 200, resp.text
            assert resp.json()["section_id"] == section_id

    async def test_base_scenario_groups_equally(self, client):
        """Базовый сценарий (is_base) привязывается к секции наравне с обычным."""
        await _create_target("WS1")
        conn = await database.get_db()
        base_id = await conn.fetchval(
            "INSERT INTO scenarios (name, socket, status, is_base) "
            "VALUES ('Базовые правила · WS1', 'WS1', 'active', TRUE) RETURNING id"
        )
        section_id = await _create_section("Auth")
        detail = (await client.get(f"/api/scenarios/{base_id}")).json()
        assert detail["is_base"] is True

        resp = await client.put(
            f"/api/scenarios/{base_id}", json=_doc(detail, section_id=section_id)
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["section_id"] == section_id
        assert resp.json()["is_base"] is True


# --------------------------------------------------------------------------
# Auth: существующий /api middleware, exempt-список не расширен
# --------------------------------------------------------------------------
_SCENARIO_SECTIONS_API_TOKEN = "test-secret-token"


class TestScenarioSectionsAuth:
    @pytest_asyncio.fixture
    async def auth_client(self):
        original_api_token = main.API_TOKEN
        main.API_TOKEN = _SCENARIO_SECTIONS_API_TOKEN
        try:
            transport = httpx.ASGITransport(app=main.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
                yield c
        finally:
            main.API_TOKEN = original_api_token

    async def test_scenario_sections_require_auth(self, auth_client):
        section_id = await _create_section("Auth", order_index=0)
        wrong_headers = {"Authorization": "Bearer wrong-token"}

        calls = (
            ("get", API, None),
            ("post", API, {"name": "Payments"}),
            ("put", f"{API}/reorder", {"order": [section_id]}),
            ("put", f"{API}/{section_id}", {"name": "Renamed"}),
            ("delete", f"{API}/{section_id}", None),
        )
        for method, path, payload in calls:
            request = getattr(auth_client, method)
            kwargs = {"json": payload} if payload is not None else {}
            label = f"{method.upper()} {path}"

            anonymous = await request(path, **kwargs)
            assert anonymous.status_code == 401, f"{label}: {anonymous.text}"
            assert anonymous.json() == {"detail": "unauthorized"}

            bad_token = await request(path, headers=wrong_headers, **kwargs)
            assert bad_token.status_code == 401, f"{label}: {bad_token.text}"

        headers = {"Authorization": f"Bearer {_SCENARIO_SECTIONS_API_TOKEN}"}
        listed = await auth_client.get(API, headers=headers)
        assert listed.status_code == 200, listed.text
        assert [s["id"] for s in listed.json()] == [section_id]

    async def test_auth_exempt_prefixes_not_extended(self):
        """Ни один exempt-префикс не про секции сценариев; состав — 8 записей."""
        assert not any("section" in p for p in main._AUTH_EXEMPT_PREFIXES)
        assert len(main._AUTH_EXEMPT_PREFIXES) == 8


# --------------------------------------------------------------------------
# Инвариант перехвата: секции сценариев НЕ влияют на /api/internal/rules
# --------------------------------------------------------------------------
class TestInternalRulesUnaffected:
    async def test_internal_rules_payload_unchanged_by_scenario_sections(self, client):
        await _create_target("WS1", url_match="/ws/one")
        scenario = await _create_scenario(client, "WS1")
        activated = await client.post(f"/api/scenarios/{scenario['id']}/activate")
        assert activated.status_code == 200, activated.text

        snapshot = (await client.get("/api/internal/rules")).json()
        # Не-вакуумность: правило сценария доехало до payload.
        assert snapshot["WS1"]["response"]["set_keys"] == {"status": "offline"}
        assert "section" not in json.dumps(snapshot).lower()

        # Создание секции и привязка активного сценария не меняют payload.
        created = await client.post(API, json={"name": "Auth"})
        assert created.status_code == 200, created.text
        section_id = created.json()["id"]
        bound = await client.put(
            f"/api/scenarios/{scenario['id']}",
            json=_doc(scenario, section_id=section_id),
        )
        assert bound.status_code == 200, bound.text
        assert (await client.get("/api/internal/rules")).json() == snapshot

        # Удаление секции (SET NULL) тоже не меняет payload.
        deleted = await client.delete(f"{API}/{section_id}")
        assert deleted.status_code == 200, deleted.text
        assert deleted.json() == {"ok": True, "released": 1}
        assert (await client.get("/api/internal/rules")).json() == snapshot

        # Доказательство механизма: services.py не знает о секциях.
        source = inspect.getsource(services)
        assert "section" not in source.lower()


# --------------------------------------------------------------------------
# Вложенные секции сценариев (2.4.0, миграция 006): parent_id
# --------------------------------------------------------------------------
class TestNestedScenarioSections:
    async def test_nested_reparent_cycle_and_delete_promotes(self, client):
        qa = await client.post(API, json={"name": "QA"})
        assert qa.status_code == 200, qa.text
        qa_id = qa.json()["id"]
        page = await client.post(API, json={"name": "Page", "parent_id": qa_id})
        assert page.status_code == 200, page.text
        page_id = page.json()["id"]
        assert page.json()["parent_id"] == qa_id

        # Неизвестный родитель → 422 со строковым detail.
        unknown = await client.post(API, json={"name": "Orphan", "parent_id": 999999})
        assert unknown.status_code == 422, unknown.text
        assert unknown.json()["detail"] == "parent section not found"

        # Переименование без parent_id сохраняет родителя.
        renamed = await client.put(f"{API}/{page_id}", json={"name": "Page v2"})
        assert renamed.status_code == 200, renamed.text
        assert renamed.json()["parent_id"] == qa_id

        # Цикл (родитель = потомок / сама секция) → 422.
        for bad_parent in (qa_id, page_id):
            cycle = await client.put(f"{API}/{qa_id}", json={"name": "QA", "parent_id": bad_parent})
            assert cycle.status_code == 422, f"parent={bad_parent}: {cycle.text}"
            assert isinstance(cycle.json()["detail"], str)

        # Сценарий в дочерней секции переживает удаление родителя: секция
        # поднимается наверх, привязка сценария не меняется.
        await _create_target("WS1")
        scenario = await _create_scenario(client, "WS1")
        bound = await client.put(
            f"/api/scenarios/{scenario['id']}",
            json=_doc(scenario, section_id=page_id),
        )
        assert bound.status_code == 200, bound.text

        deleted = await client.delete(f"{API}/{qa_id}")
        assert deleted.status_code == 200, deleted.text
        assert deleted.json() == {"ok": True, "released": 0}

        listed = (await client.get(API)).json()
        assert [s["id"] for s in listed] == [page_id]
        assert listed[0]["parent_id"] is None
        assert await _scenario_section_id(scenario["id"]) == page_id

        # Перевод секции на верхний уровень (parent_id: null).
        promoted = await client.put(f"{API}/{page_id}", json={"name": "Page v2", "parent_id": None})
        assert promoted.status_code == 200, promoted.text
        assert promoted.json()["parent_id"] is None
