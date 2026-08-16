"""Сервисный слой: группировка правил для аддона, приведение значений."""

import json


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


def _empty_dir() -> dict:
    return {"set_keys": {}, "replace_values": {}, "set_paths": {}, "body": None}


def _new_bucket(url_match: str = "", enabled: bool = True, kind: str = "ws", method=None) -> dict:
    return {
        "url_match": url_match,
        "enabled": enabled,
        "kind": kind,
        "method": method,
        "request": _empty_dir(),
        "response": _empty_dir(),
    }


def build_internal_rules(rules: list[dict], settings: list[dict]) -> dict:
    """
    Сводка для аддона mitmproxy: по каждой цели — тип (ws/http),
    URL-подстрока, метод (для http) и правила, разложенные по
    направлениям request/response (set_keys / replace_values / set_paths).
    """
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


def _assign_to_slot(slot: dict, r: dict, casted) -> None:
    """Записать одно правило в слот направления (set_keys/replace_values/…).

    Пропуск правил с пустыми обязательными полями — по тем же правилам, что в
    build_internal_rules: set_key/set_path требуют match_key, replace_value
    требует match_value.
    """
    if r["rule_type"] == "set_key" and r["match_key"]:
        slot["set_keys"][r["match_key"]] = casted
    elif r["rule_type"] == "replace_value" and r["match_value"] is not None:
        slot["replace_values"][r["match_value"]] = casted
    elif r["rule_type"] == "set_path" and r["match_key"]:
        slot["set_paths"][r["match_key"]] = casted
    elif r["rule_type"] == "set_body":
        slot["body"] = casted


def apply_scenario_overrides(
    grouped: dict,
    scenarios: list[dict],
    scenario_rules: list[dict],
) -> dict:
    """Примёржить правила активных сценариев к сводке build_internal_rules.

    Детерминизм (арх. §6.2, FR-M4): сценарии обходятся по id ПО УБЫВАНИЮ,
    правила внутри сценария — по order_index ПО ВОЗРАСТАНИЮ. Следствие:
    меньший id сценария записывается последним и ВЫИГРЫВАЕТ конфликт на
    уровне слота (решение BA); внутри сценария выигрывает правило с большим
    order_index; правило любого активного сценария перезаписывает
    standalone-правило в том же слоте (§6.4, рабочее допущение). Учитываются
    только enabled=TRUE правила (выключенные игнорируются — паритет с rules);
    сценарий без включённых правил не влияет на payload. Кастинг значений
    (_cast_value) и раскладка по направлениям request/response/both идентичны
    build_internal_rules.

    Инвариант ARCH-010: сокет активного сценария всегда присутствует в
    grouped (FK RESTRICT + build_internal_rules создаёт бакет для каждой цели
    из settings). Отсутствие бакета — программная ошибка (KeyError); защитный
    setdefault не добавляется.
    """
    # Правила по сценариям; внутри сценария — по order_index по возрастанию.
    rules_by_scenario: dict[int, list[dict]] = {}
    for r in scenario_rules:
        rules_by_scenario.setdefault(r["scenario_id"], []).append(r)
    for rules in rules_by_scenario.values():
        rules.sort(key=lambda r: r["order_index"])

    # Сценарии по id по убыванию: меньший id записывается последним → выигрывает.
    for scenario in sorted(scenarios, key=lambda s: s["id"], reverse=True):
        bucket = grouped[scenario["socket"]]  # ARCH-010: бакет всегда есть
        for r in rules_by_scenario.get(scenario["id"], []):
            if not r["enabled"]:
                continue
            casted = _cast_value(r["new_value"], r["value_type"])
            direction = r.get("direction") or "both"
            if direction in ("request", "both"):
                _assign_to_slot(bucket["request"], r, casted)
            if direction in ("response", "both"):
                _assign_to_slot(bucket["response"], r, casted)

    return grouped
