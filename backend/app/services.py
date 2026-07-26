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
