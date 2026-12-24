"""Полный экспорт/импорт (бэкап/восстановление) всех данных: /api/backup.

Покрытие: экспорт пустой БД и заголовок скачивания; roundtrip всех сущностей
(секции целей/сценариев, цели ws/http, сценарии с правилами, базовый сценарий,
шаблоны) с replace-all; невалидные документы → 422 со строковым detail и
неизменной БД; импорт пустого бэкапа (логи трафика не затрагиваются); повторный
экспорт после импорта (ссылочная целостность и нормализация порядка секций).
"""

import copy
import datetime
import re

import pytest

from app import crud, database
from app.models import LogIn

API = "/api/backup"
FORMAT = "web-traffic-interceptor-backup"
RULE_KEYS = {
    "rule_type",
    "match_key",
    "match_value",
    "new_value",
    "value_type",
    "direction",
    "enabled",
}


def _rule(**overrides):
    rule = {
        "rule_type": "set_path",
        "match_key": "data.value",
        "match_value": None,
        "new_value": "demo",
        "value_type": "string",
        "direction": "both",
        "enabled": True,
    }
    rule.update(overrides)
    return rule


async def _create_section(client, name):
    resp = await client.post("/api/sections", json={"name": name})
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _create_scenario_section(client, name):
    resp = await client.post("/api/scenario-sections", json={"name": name})
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _create_target(client, **payload):
    resp = await client.post("/api/settings", json=payload)
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _create_scenario(client, **payload):
    resp = await client.post("/api/scenarios", json=payload)
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _create_message(client, **payload):
    resp = await client.post("/api/messages", json=payload)
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _export(client) -> dict:
    resp = await client.get(f"{API}/export")
    assert resp.status_code == 200, resp.text
    return resp.json()


def _doc_without_exported_at(doc: dict) -> dict:
    result = copy.deepcopy(doc)
    result.pop("exported_at", None)
    return result


async def _seed_full_dataset(client) -> dict:
    """Создать через API полный набор сущностей для roundtrip-теста."""
    sec_auth = await _create_section(client, "Auth")
    sec_core = await _create_section(client, "Core")
    ss_a = await _create_scenario_section(client, "Group A")
    ss_b = await _create_scenario_section(client, "Group B")

    await _create_target(
        client,
        socket="ws-main",
        url_match="/ws/main",
        enabled=True,
        kind="ws",
        section_id=sec_auth["id"],
    )
    await _create_target(
        client,
        socket="api-users",
        url_match="/api/users",
        enabled=False,
        kind="http",
        method="POST",
        section_id=sec_core["id"],
    )
    await _create_target(
        client,
        socket="misc",
        url_match="/ws/misc",
        enabled=True,
        kind="ws",
    )

    scen_one = await _create_scenario(
        client,
        name="Scenario One",
        description="First scenario",
        socket="ws-main",
        section_id=ss_a["id"],
        rules=[
            _rule(
                rule_type="set_key",
                match_key="token",
                new_value="abc",
                direction="request",
            ),
            _rule(
                rule_type="replace_value",
                match_key=None,
                match_value="old",
                new_value="42",
                value_type="number",
                direction="response",
                enabled=False,
            ),
            _rule(
                rule_type="set_path",
                match_key="data.value",
                new_value="demo",
                direction="both",
            ),
        ],
    )
    activated = await client.post(f"/api/scenarios/{scen_one['id']}/activate")
    assert activated.status_code == 200, activated.text
    assert activated.json()["status"] == "active"

    scen_two = await _create_scenario(
        client,
        name="Scenario Two",
        description="HTTP scenario",
        socket="api-users",
        rules=[
            _rule(
                rule_type="set_body",
                match_key=None,
                new_value='{"ok":true}',
                value_type="json",
                direction="request",
            )
        ],
    )
    assert scen_two["section_id"] is None

    pool = await database.get_db()
    base_id = await crud.ensure_base_scenario(pool, "ws-main")
    base_detail = await crud.get_scenario(pool, base_id)
    assert base_detail is not None
    put_base = await client.put(
        f"/api/scenarios/{base_id}",
        json={
            "name": base_detail["name"],
            "description": "base container",
            "socket": "ws-main",
            "section_id": ss_b["id"],
            "rules": [
                _rule(
                    rule_type="set_path",
                    match_key="x.y",
                    new_value="true",
                    value_type="boolean",
                    direction="response",
                )
            ],
        },
    )
    assert put_base.status_code == 200, put_base.text
    base = put_base.json()
    assert base["is_base"] is True
    assert base["status"] == "active"

    msg_ws = await _create_message(
        client,
        name="Tpl WS",
        socket="ws-main",
        raw_json='{"a":1}',
        edited_json='{"a":2}',
        kind="websocket",
        direction="response",
    )
    await _create_message(
        client,
        name="Tpl HTTP",
        socket="api-users",
        raw_json='{"q":1}',
        edited_json='{"q":2}',
        kind="http",
        direction="request",
    )
    await _create_message(
        client,
        name="Tpl Any",
        socket=None,
        raw_json="[]",
        edited_json="[1]",
        kind="websocket",
        direction="both",
    )

    # Диагностика матчей существует в БД, но не должна попасть в экспорт.
    await pool.execute(
        """UPDATE scenario_rules SET match_count = 7, last_match_at = NOW()
           WHERE scenario_id = $1""",
        scen_one["id"],
    )

    return {
        "sec_auth": sec_auth,
        "sec_core": sec_core,
        "ss_a": ss_a,
        "ss_b": ss_b,
        "scen_one_id": scen_one["id"],
        "scen_two_id": scen_two["id"],
        "base_name": base["name"],
        "msg_ws": msg_ws,
    }


async def _seed_existing(client) -> None:
    """Небольшой набор «текущих данных», который должен пережить отказ импорта."""
    section = await _create_section(client, "Existing")
    ss = await _create_scenario_section(client, "Existing SS")
    await _create_target(
        client,
        socket="existing-target",
        url_match="/existing",
        enabled=True,
        kind="ws",
        section_id=section["id"],
    )
    await _create_scenario(
        client,
        name="Existing Scenario",
        description="keep me",
        socket="existing-target",
        section_id=ss["id"],
        rules=[_rule(rule_type="set_key", match_key="k", new_value="v")],
    )
    await _create_message(
        client,
        name="Existing Tpl",
        socket="existing-target",
        raw_json="{}",
        edited_json="{}",
        kind="websocket",
        direction="both",
    )


def _valid_doc() -> dict:
    return {
        "format": FORMAT,
        "version": 1,
        "exported_at": "2026-12-23T12:00:00+00:00",
        "sections": [{"id": 1, "name": "Sec", "order_index": 0}],
        "scenario_sections": [{"id": 10, "name": "SSec", "order_index": 0}],
        "targets": [
            {
                "socket": "t1",
                "url_match": "/t1",
                "enabled": True,
                "kind": "ws",
                "method": None,
                "section_id": 1,
            }
        ],
        "scenarios": [
            {
                "id": 100,
                "name": "S1",
                "description": "",
                "socket": "t1",
                "status": "inactive",
                "is_base": False,
                "section_id": 10,
                "rules": [_rule()],
            }
        ],
        "messages": [
            {
                "name": "m1",
                "socket": None,
                "raw_json": "{}",
                "edited_json": "{}",
                "kind": "websocket",
                "direction": "both",
            }
        ],
    }


# --------------------------------------------------------------------------
# 1. Экспорт пустой БД
# --------------------------------------------------------------------------
async def test_export_empty_database(client):
    resp = await client.get(f"{API}/export")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("application/json")
    disposition = resp.headers["content-disposition"]
    assert re.fullmatch(
        r'attachment; filename="wti-backup-\d{8}-\d{6}\.json"', disposition)

    doc = resp.json()
    assert set(doc) == {
        "format",
        "version",
        "exported_at",
        "sections",
        "scenario_sections",
        "targets",
        "scenarios",
        "messages",
    }
    assert doc["format"] == FORMAT
    assert doc["version"] == 1
    exported_at = datetime.datetime.fromisoformat(doc["exported_at"])
    assert exported_at.tzinfo is not None
    assert exported_at.utcoffset() == datetime.timedelta(0)
    for key in ("sections", "scenario_sections", "targets", "scenarios", "messages"):
        assert doc[key] == []


# --------------------------------------------------------------------------
# 2. Roundtrip: полный экспорт → разрушение/мутации → импорт (replace-all)
# --------------------------------------------------------------------------
async def test_backup_roundtrip_replace_all(client):
    seeded = await _seed_full_dataset(client)
    export_resp = await client.get(f"{API}/export")
    assert export_resp.status_code == 200, export_resp.text
    doc = export_resp.json()

    # --- Проверки экспортированного документа (структура и детерминизм) ---
    assert doc["format"] == FORMAT
    assert doc["version"] == 1
    assert datetime.datetime.fromisoformat(doc["exported_at"]).utcoffset() == (
        datetime.timedelta(0)
    )

    assert [s["name"] for s in doc["sections"]] == ["Auth", "Core"]
    assert [s["order_index"] for s in doc["sections"]] == [0, 1]
    assert doc["sections"][0]["id"] == seeded["sec_auth"]["id"]
    for section in doc["sections"] + doc["scenario_sections"]:
        assert set(section) == {"id", "name", "order_index", "parent_id"}

    assert [s["name"]
            for s in doc["scenario_sections"]] == ["Group A", "Group B"]
    assert [s["order_index"] for s in doc["scenario_sections"]] == [0, 1]

    assert [t["socket"] for t in doc["targets"]] == [
        "api-users", "misc", "ws-main"]
    for target in doc["targets"]:
        assert set(target) == {
            "socket",
            "url_match",
            "enabled",
            "kind",
            "method",
            "section_id",
        }
    targets_by_socket = {t["socket"]: t for t in doc["targets"]}
    assert targets_by_socket["ws-main"] == {
        "socket": "ws-main",
        "url_match": "/ws/main",
        "enabled": True,
        "kind": "ws",
        "method": None,
        "section_id": seeded["sec_auth"]["id"],
    }
    assert targets_by_socket["api-users"] == {
        "socket": "api-users",
        "url_match": "/api/users",
        "enabled": False,
        "kind": "http",
        "method": "POST",
        "section_id": seeded["sec_core"]["id"],
    }
    assert targets_by_socket["misc"]["method"] is None
    assert targets_by_socket["misc"]["section_id"] is None

    assert [s["name"] for s in doc["scenarios"]] == [
        "Scenario One",
        "Scenario Two",
        seeded["base_name"],
    ]
    for scenario in doc["scenarios"]:
        assert set(scenario) == {
            "id",
            "name",
            "description",
            "socket",
            "status",
            "is_base",
            "section_id",
            "rules",
        }
    scenarios_by_name = {s["name"]: s for s in doc["scenarios"]}

    one = scenarios_by_name["Scenario One"]
    assert one["description"] == "First scenario"
    assert one["socket"] == "ws-main"
    assert one["status"] == "active"
    assert one["is_base"] is False
    assert one["section_id"] == seeded["ss_a"]["id"]
    assert [r["rule_type"] for r in one["rules"]] == [
        "set_key",
        "replace_value",
        "set_path",
    ]
    for rule in one["rules"]:
        assert set(rule) == RULE_KEYS
    assert one["rules"][0]["match_key"] == "token"
    assert one["rules"][0]["direction"] == "request"
    assert one["rules"][1]["match_value"] == "old"
    assert one["rules"][1]["new_value"] == "42"
    assert one["rules"][1]["value_type"] == "number"
    assert one["rules"][1]["direction"] == "response"
    assert one["rules"][1]["enabled"] is False
    assert one["rules"][2]["match_key"] == "data.value"
    assert one["rules"][2]["direction"] == "both"

    two = scenarios_by_name["Scenario Two"]
    assert two["socket"] == "api-users"
    assert two["status"] == "inactive"
    assert two["is_base"] is False
    assert two["section_id"] is None
    assert [r["rule_type"] for r in two["rules"]] == ["set_body"]
    assert two["rules"][0]["new_value"] == '{"ok":true}'
    assert two["rules"][0]["value_type"] == "json"

    base = scenarios_by_name[seeded["base_name"]]
    assert base["description"] == "base container"
    assert base["socket"] == "ws-main"
    assert base["status"] == "active"
    assert base["is_base"] is True
    assert base["section_id"] == seeded["ss_b"]["id"]
    assert [r["match_key"] for r in base["rules"]] == ["x.y"]
    assert base["rules"][0]["value_type"] == "boolean"
    assert base["rules"][0]["direction"] == "response"

    assert [m["name"] for m in doc["messages"]] == [
        "Tpl WS", "Tpl HTTP", "Tpl Any"]
    for message in doc["messages"]:
        assert set(message) == {
            "name",
            "socket",
            "raw_json",
            "edited_json",
            "kind",
            "direction",
        }
    messages_by_name = {m["name"]: m for m in doc["messages"]}
    assert messages_by_name["Tpl WS"] == {
        "name": "Tpl WS",
        "socket": "ws-main",
        "raw_json": '{"a":1}',
        "edited_json": '{"a":2}',
        "kind": "websocket",
        "direction": "response",
    }
    assert messages_by_name["Tpl HTTP"]["kind"] == "http"
    assert messages_by_name["Tpl HTTP"]["direction"] == "request"
    assert messages_by_name["Tpl Any"]["socket"] is None
    assert messages_by_name["Tpl Any"]["direction"] == "both"

    # --- Разрушаем данные и добавляем посторонние сущности ---
    assert (await client.delete("/api/settings/ws-main")).status_code == 200
    assert (await client.delete(f"/api/sections/{seeded['sec_auth']['id']}")).status_code == 200
    assert (
        await client.delete(f"/api/scenario-sections/{seeded['ss_a']['id']}")
    ).status_code == 200
    assert (await client.delete(f"/api/scenarios/{seeded['scen_two_id']}")).status_code == 200
    change = await client.put(
        "/api/settings/api-users",
        json={"url_match": "/changed", "enabled": True, "method": "GET"},
    )
    assert change.status_code == 200, change.text
    assert (await client.delete(f"/api/messages/{seeded['msg_ws']['id']}")).status_code == 200

    foreign_section = await _create_section(client, "Foreign Section")
    foreign_ss = await _create_scenario_section(client, "Foreign SS")
    await _create_target(
        client,
        socket="foreign-target",
        url_match="/foreign",
        enabled=True,
        kind="ws",
        section_id=foreign_section["id"],
    )
    await _create_scenario(
        client,
        name="Foreign Scenario",
        socket="foreign-target",
        section_id=foreign_ss["id"],
        rules=[_rule()],
    )
    await _create_message(
        client,
        name="Foreign Tpl",
        socket="foreign-target",
        raw_json="{}",
        edited_json="{}",
        kind="websocket",
        direction="both",
    )
    pool = await database.get_db()
    await crud.insert_log(pool, LogIn(socket="ws-main", url="/ws/main"))

    # --- Импорт: полное восстановление одной операцией ---
    imported = await client.post(f"{API}/import", json=doc)
    assert imported.status_code == 200, imported.text
    assert imported.json() == {
        "ok": True,
        "sections": 2,
        "scenario_sections": 2,
        "targets": 3,
        "scenarios": 3,
        "scenario_rules": 5,
        "messages": 3,
    }

    # --- Проверки восстановленного состояния через API ---
    sections = (await client.get("/api/sections")).json()
    assert [s["name"] for s in sections] == ["Auth", "Core"]
    assert [s["order_index"] for s in sections] == [0, 1]
    section_names = {s["id"]: s["name"] for s in sections}

    scenario_sections = (await client.get("/api/scenario-sections")).json()
    assert [s["name"] for s in scenario_sections] == ["Group A", "Group B"]
    assert [s["order_index"] for s in scenario_sections] == [0, 1]
    ss_names = {s["id"]: s["name"] for s in scenario_sections}

    targets = (await client.get("/api/settings")).json()
    assert sorted(t["socket"] for t in targets) == [
        "api-users", "misc", "ws-main"]
    restored_targets = {t["socket"]: t for t in targets}
    ws_main = restored_targets["ws-main"]
    assert ws_main["url_match"] == "/ws/main"
    assert ws_main["enabled"] is True
    assert ws_main["kind"] == "ws"
    assert ws_main["method"] is None
    assert section_names[ws_main["section_id"]] == "Auth"
    api_users = restored_targets["api-users"]
    assert api_users["url_match"] == "/api/users"
    assert api_users["enabled"] is False
    assert api_users["kind"] == "http"
    assert api_users["method"] == "POST"
    assert section_names[api_users["section_id"]] == "Core"
    assert restored_targets["misc"]["method"] is None
    assert restored_targets["misc"]["section_id"] is None

    listed = (await client.get("/api/scenarios")).json()
    assert sorted(s["name"] for s in listed) == sorted(
        ["Scenario One", "Scenario Two", seeded["base_name"]]
    )
    details = {}
    for item in listed:
        detail = (await client.get(f"/api/scenarios/{item['id']}")).json()
        details[detail["name"]] = detail

    one = details["Scenario One"]
    assert one["description"] == "First scenario"
    assert one["socket"] == "ws-main"
    assert one["status"] == "active"
    assert one["is_base"] is False
    assert ss_names[one["section_id"]] == "Group A"
    assert [r["rule_type"] for r in one["rules"]] == [
        "set_key",
        "replace_value",
        "set_path",
    ]
    assert [r["order_index"] for r in one["rules"]] == [0, 1, 2]
    assert one["rules"][0]["match_key"] == "token"
    assert one["rules"][0]["new_value"] == "abc"
    assert one["rules"][0]["direction"] == "request"
    assert one["rules"][0]["enabled"] is True
    assert one["rules"][1]["match_value"] == "old"
    assert one["rules"][1]["new_value"] == "42"
    assert one["rules"][1]["value_type"] == "number"
    assert one["rules"][1]["direction"] == "response"
    assert one["rules"][1]["enabled"] is False
    assert one["rules"][2]["match_key"] == "data.value"
    assert one["rules"][2]["value_type"] == "string"
    assert one["rules"][2]["direction"] == "both"
    for rule in one["rules"]:
        assert rule["match_count"] == 0
        assert rule["last_match_at"] is None

    two = details["Scenario Two"]
    assert two["socket"] == "api-users"
    assert two["status"] == "inactive"
    assert two["is_base"] is False
    assert two["section_id"] is None
    assert [r["rule_type"] for r in two["rules"]] == ["set_body"]
    assert two["rules"][0]["new_value"] == '{"ok":true}'
    assert two["rules"][0]["value_type"] == "json"
    assert two["rules"][0]["direction"] == "request"

    base = details[seeded["base_name"]]
    assert base["description"] == "base container"
    assert base["socket"] == "ws-main"
    assert base["status"] == "active"
    assert base["is_base"] is True
    assert ss_names[base["section_id"]] == "Group B"
    assert [r["match_key"] for r in base["rules"]] == ["x.y"]
    assert base["rules"][0]["value_type"] == "boolean"
    assert base["rules"][0]["direction"] == "response"

    messages = (await client.get("/api/messages")).json()
    assert sorted(m["name"] for m in messages) == [
        "Tpl Any", "Tpl HTTP", "Tpl WS"]
    restored_messages = {m["name"]: m for m in messages}
    assert restored_messages["Tpl WS"]["socket"] == "ws-main"
    assert restored_messages["Tpl WS"]["raw_json"] == '{"a":1}'
    assert restored_messages["Tpl WS"]["edited_json"] == '{"a":2}'
    assert restored_messages["Tpl WS"]["kind"] == "websocket"
    assert restored_messages["Tpl WS"]["direction"] == "response"
    assert restored_messages["Tpl HTTP"]["socket"] == "api-users"
    assert restored_messages["Tpl HTTP"]["kind"] == "http"
    assert restored_messages["Tpl HTTP"]["direction"] == "request"
    assert restored_messages["Tpl Any"]["socket"] is None
    assert restored_messages["Tpl Any"]["direction"] == "both"

    # Посторонние сущности исчезли (replace-all); логи трафика — нет.
    logs = (await client.get("/api/logs")).json()
    assert len(logs) == 1
    assert logs[0]["socket"] == "ws-main"


# --------------------------------------------------------------------------
# 3. Невалидные бэкапы → 422 (строковый detail), БД не изменена
# --------------------------------------------------------------------------
def _mut_wrong_format(doc):
    doc["format"] = "other-tool-backup"


def _mut_wrong_version(doc):
    doc["version"] = 2


def _mut_duplicate_scenario_name(doc):
    duplicate = copy.deepcopy(doc["scenarios"][0])
    duplicate["id"] = 101
    doc["scenarios"].append(duplicate)


def _mut_duplicate_target_socket(doc):
    duplicate = copy.deepcopy(doc["targets"][0])
    duplicate["url_match"] = "/other"
    doc["targets"].append(duplicate)


def _mut_duplicate_section_name_case_trim(doc):
    doc["sections"].append({"id": 2, "name": "  sEC  ", "order_index": 1})


def _mut_duplicate_scenario_section_name_case_trim(doc):
    doc["scenario_sections"].append(
        {"id": 11, "name": " SSEC ", "order_index": 1})


def _mut_scenario_unknown_target(doc):
    doc["scenarios"][0]["socket"] = "ghost"


def _mut_target_unknown_section(doc):
    doc["targets"][0]["section_id"] = 999


def _mut_scenario_unknown_section(doc):
    doc["scenarios"][0]["section_id"] = 999


def _mut_duplicate_section_id(doc):
    doc["sections"].append({"id": 1, "name": "Other", "order_index": 1})


def _mut_duplicate_scenario_section_id(doc):
    doc["scenario_sections"].append(
        {"id": 10, "name": "Other SS", "order_index": 1})


def _mut_invalid_rule_type(doc):
    doc["scenarios"][0]["rules"][0]["rule_type"] = "bogus"


def _mut_invalid_target_kind(doc):
    doc["targets"][0]["kind"] = "ftp"


def _mut_invalid_message_kind(doc):
    doc["messages"][0]["kind"] = "udp"


def _mut_empty_scenario_name(doc):
    doc["scenarios"][0]["name"] = "   "


def _mut_empty_section_name(doc):
    doc["sections"][0]["name"] = "   "


def _mut_section_unknown_parent(doc):
    doc["sections"][0]["parent_id"] = 999


def _mut_section_parent_cycle(doc):
    doc["sections"] = [
        {"id": 1, "name": "A", "order_index": 0, "parent_id": 2},
        {"id": 2, "name": "B", "order_index": 1, "parent_id": 1},
    ]


def _mut_scenario_section_unknown_parent(doc):
    doc["scenario_sections"][0]["parent_id"] = 999


def _mut_scenario_section_parent_cycle(doc):
    doc["scenario_sections"] = [
        {"id": 10, "name": "A", "order_index": 0, "parent_id": 11},
        {"id": 11, "name": "B", "order_index": 1, "parent_id": 10},
    ]


def _mut_missing_targets_field(doc):
    del doc["targets"]


INVALID_MUTATIONS = [
    pytest.param(_mut_wrong_format, id="wrong_format"),
    pytest.param(_mut_wrong_version, id="wrong_version"),
    pytest.param(_mut_duplicate_scenario_name, id="duplicate_scenario_name"),
    pytest.param(_mut_duplicate_target_socket, id="duplicate_target_socket"),
    pytest.param(_mut_duplicate_section_name_case_trim,
                 id="duplicate_section_name_case_trim"),
    pytest.param(
        _mut_duplicate_scenario_section_name_case_trim,
        id="duplicate_scenario_section_name_case_trim",
    ),
    pytest.param(_mut_scenario_unknown_target, id="scenario_unknown_target"),
    pytest.param(_mut_target_unknown_section, id="target_unknown_section"),
    pytest.param(_mut_scenario_unknown_section, id="scenario_unknown_section"),
    pytest.param(_mut_duplicate_section_id, id="duplicate_section_id"),
    pytest.param(_mut_duplicate_scenario_section_id,
                 id="duplicate_scenario_section_id"),
    pytest.param(_mut_invalid_rule_type, id="invalid_rule_type"),
    pytest.param(_mut_invalid_target_kind, id="invalid_target_kind"),
    pytest.param(_mut_invalid_message_kind, id="invalid_message_kind"),
    pytest.param(_mut_empty_scenario_name, id="empty_scenario_name"),
    pytest.param(_mut_empty_section_name, id="empty_section_name"),
    pytest.param(_mut_section_unknown_parent, id="section_unknown_parent"),
    pytest.param(_mut_section_parent_cycle, id="section_parent_cycle"),
    pytest.param(_mut_scenario_section_unknown_parent,
                 id="scenario_section_unknown_parent"),
    pytest.param(_mut_scenario_section_parent_cycle,
                 id="scenario_section_parent_cycle"),
    pytest.param(_mut_missing_targets_field, id="missing_targets_field"),
]


@pytest.mark.parametrize("mutate", INVALID_MUTATIONS)
async def test_import_invalid_backup_rejected_and_db_unchanged(client, mutate):
    await _seed_existing(client)
    before = await _export(client)
    doc = _valid_doc()
    mutate(doc)

    resp = await client.post(f"{API}/import", json=doc)
    assert resp.status_code == 422, resp.text
    detail = resp.json()["detail"]
    assert isinstance(detail, str)
    assert detail.startswith("invalid backup:")

    after = await _export(client)
    assert _doc_without_exported_at(after) == _doc_without_exported_at(before)


async def test_import_non_object_payload_rejected(client):
    await _seed_existing(client)
    before = await _export(client)

    resp = await client.post(f"{API}/import", json=[])
    assert resp.status_code == 422, resp.text
    detail = resp.json()["detail"]
    assert isinstance(detail, str)
    assert detail.startswith("invalid backup:")

    after = await _export(client)
    assert _doc_without_exported_at(after) == _doc_without_exported_at(before)


# --------------------------------------------------------------------------
# 4. Импорт пустого бэкапа очищает все сущности (логи не входят в бэкап)
# --------------------------------------------------------------------------
async def test_import_empty_backup_clears_all_data_but_keeps_logs(client):
    await _seed_existing(client)
    pool = await database.get_db()
    await crud.insert_log(pool, LogIn(socket="existing-target", url="/existing"))

    empty = {
        "format": FORMAT,
        "version": 1,
        "exported_at": "2026-12-23T12:00:00+00:00",
        "sections": [],
        "scenario_sections": [],
        "targets": [],
        "scenarios": [],
        "messages": [],
    }
    resp = await client.post(f"{API}/import", json=empty)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "ok": True,
        "sections": 0,
        "scenario_sections": 0,
        "targets": 0,
        "scenarios": 0,
        "scenario_rules": 0,
        "messages": 0,
    }

    for path in (
        "/api/sections",
        "/api/scenario-sections",
        "/api/settings",
        "/api/scenarios",
        "/api/messages",
    ):
        listing = await client.get(path)
        assert listing.status_code == 200, path
        assert listing.json() == [], path

    logs = (await client.get("/api/logs")).json()
    assert len(logs) == 1
    assert logs[0]["socket"] == "existing-target"


# --------------------------------------------------------------------------
# 5. Повторный экспорт после импорта: нормализация секций и целостность ссылок
# --------------------------------------------------------------------------
async def test_reexport_after_import_normalizes_sections_and_keeps_integrity(client):
    doc = {
        "format": FORMAT,
        "version": 1,
        "exported_at": "2026-12-23T12:00:00+00:00",
        "sections": [
            {"id": 30, "name": "Third", "order_index": 5},
            {"id": 20, "name": "Second", "order_index": 1},
            {"id": 10, "name": "First", "order_index": 1},
        ],
        "scenario_sections": [
            {"id": 300, "name": "SS Low", "order_index": 2},
            {"id": 100, "name": "SS High", "order_index": 0},
        ],
        "targets": [
            {
                "socket": "t2",
                "url_match": "/t2",
                "enabled": True,
                "kind": "ws",
                "method": None,
                "section_id": 30,
            },
            {
                "socket": "t0",
                "url_match": "/t0",
                "enabled": False,
                "kind": "http",
                "method": "GET",
                "section_id": None,
            },
            {
                "socket": "t1",
                "url_match": "/t1",
                "enabled": True,
                "kind": "ws",
                "method": None,
                "section_id": 20,
            },
        ],
        "scenarios": [
            {
                "id": 999,
                "name": "Scen B",
                "description": "B",
                "socket": "t2",
                "status": "active",
                "is_base": True,
                "section_id": 300,
                "rules": [
                    _rule(rule_type="set_key", match_key="k1", new_value="v1"),
                    _rule(
                        rule_type="set_body",
                        match_key=None,
                        new_value="{}",
                        value_type="json",
                        direction="request",
                    ),
                ],
            },
            {
                "id": 5,
                "name": "Scen A",
                "description": "",
                "socket": "t1",
                "status": "inactive",
                "is_base": False,
                "section_id": 100,
                "rules": [],
            },
        ],
        "messages": [
            {
                "name": "m1",
                "socket": "t0",
                "raw_json": "{}",
                "edited_json": "{}",
                "kind": "http",
                "direction": "request",
            }
        ],
    }
    resp = await client.post(f"{API}/import", json=doc)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "ok": True,
        "sections": 3,
        "scenario_sections": 2,
        "targets": 3,
        "scenarios": 2,
        "scenario_rules": 2,
        "messages": 1,
    }

    exported = await _export(client)

    sections = exported["sections"]
    assert [s["name"] for s in sections] == ["First", "Second", "Third"]
    assert [s["order_index"] for s in sections] == [0, 1, 2]
    section_names = {s["id"]: s["name"] for s in sections}

    scenario_sections = exported["scenario_sections"]
    assert [s["name"] for s in scenario_sections] == ["SS High", "SS Low"]
    assert [s["order_index"] for s in scenario_sections] == [0, 1]
    ss_names = {s["id"]: s["name"] for s in scenario_sections}

    targets = exported["targets"]
    assert [t["socket"] for t in targets] == ["t0", "t1", "t2"]
    targets_by_socket = {t["socket"]: t for t in targets}
    assert targets_by_socket["t0"]["section_id"] is None
    assert targets_by_socket["t0"]["enabled"] is False
    assert targets_by_socket["t0"]["kind"] == "http"
    assert targets_by_socket["t0"]["method"] == "GET"
    assert section_names[targets_by_socket["t1"]["section_id"]] == "Second"
    assert section_names[targets_by_socket["t2"]["section_id"]] == "Third"

    scenarios = exported["scenarios"]
    assert [s["name"] for s in scenarios] == ["Scen B", "Scen A"]
    assert [s["id"] for s in scenarios] == sorted(s["id"] for s in scenarios)
    scen_b, scen_a = scenarios
    assert scen_b["status"] == "active"
    assert scen_b["is_base"] is True
    assert ss_names[scen_b["section_id"]] == "SS Low"
    assert [r["rule_type"] for r in scen_b["rules"]] == ["set_key", "set_body"]
    assert [r["match_key"] for r in scen_b["rules"]] == ["k1", None]
    assert scen_a["status"] == "inactive"
    assert scen_a["is_base"] is False
    assert ss_names[scen_a["section_id"]] == "SS High"
    assert scen_a["rules"] == []
    for scenario in scenarios:
        for rule in scenario["rules"]:
            assert set(rule) == RULE_KEYS

    assert exported["messages"] == [
        {
            "name": "m1",
            "socket": "t0",
            "raw_json": "{}",
            "edited_json": "{}",
            "kind": "http",
            "direction": "request",
        }
    ]


# --------------------------------------------------------------------------
# 12. Вложенные секции (2.4.0): parent_id в экспорте/импорте
# --------------------------------------------------------------------------
async def test_backup_nested_sections_roundtrip(client):
    """Вложенность секций целей и сценариев сохраняется при экспорт→импорт."""
    sec_parent = await _create_section(client, "QA Env")
    child_resp = await client.post(
        "/api/sections", json={"name": "Checkout", "parent_id": sec_parent["id"]}
    )
    assert child_resp.status_code == 200, child_resp.text
    sec_child = child_resp.json()
    ss_parent = await _create_scenario_section(client, "Scen Root")
    ss_child_resp = await client.post(
        "/api/scenario-sections",
        json={"name": "Scen Child", "parent_id": ss_parent["id"]},
    )
    assert ss_child_resp.status_code == 200, ss_child_resp.text
    ss_child = ss_child_resp.json()

    await _create_target(client, socket="t1", url_match="/t1", section_id=sec_child["id"])
    await _create_scenario(client, name="S1", socket="t1", section_id=ss_child["id"])

    doc = await _export(client)
    sec_by_name = {s["name"]: s for s in doc["sections"]}
    assert sec_by_name["QA Env"]["parent_id"] is None
    assert sec_by_name["Checkout"]["parent_id"] == sec_parent["id"]
    ss_by_name = {s["name"]: s for s in doc["scenario_sections"]}
    assert ss_by_name["Scen Root"]["parent_id"] is None
    assert ss_by_name["Scen Child"]["parent_id"] == ss_parent["id"]

    # Replace-all импорт того же документа: id переназначены, вложенность жива.
    resp = await client.post(f"{API}/import", json=doc)
    assert resp.status_code == 200, resp.text

    exported = await _export(client)
    sec_by_name = {s["name"]: s for s in exported["sections"]}
    assert sec_by_name["QA Env"]["parent_id"] is None
    assert sec_by_name["Checkout"]["parent_id"] == sec_by_name["QA Env"]["id"]
    ss_by_name = {s["name"]: s for s in exported["scenario_sections"]}
    assert ss_by_name["Scen Root"]["parent_id"] is None
    assert ss_by_name["Scen Child"]["parent_id"] == ss_by_name["Scen Root"]["id"]
    targets = {t["socket"]: t for t in exported["targets"]}
    assert targets["t1"]["section_id"] == sec_by_name["Checkout"]["id"]
    scenarios = {s["name"]: s for s in exported["scenarios"]}
    assert scenarios["S1"]["section_id"] == ss_by_name["Scen Child"]["id"]


async def test_import_old_backup_without_parent_id_is_flat(client):
    """Старый бэкап (до 2.4.0) без parent_id импортируется как плоский."""
    doc = _valid_doc()
    for section in doc["sections"] + doc["scenario_sections"]:
        assert "parent_id" not in section

    resp = await client.post(f"{API}/import", json=doc)
    assert resp.status_code == 200, resp.text

    exported = await _export(client)
    assert exported["sections"][0]["parent_id"] is None
    assert exported["scenario_sections"][0]["parent_id"] is None
