"""Unit-тесты rule engine (mitmproxy/engine/).

TASK-03 (EPIC-02, AWP-02): покрыть чистые функции движка минимальным
набором — все 6 публичных функций (арх. §7.2, §14.4):
  - parse_path, set_by_path, apply_rules, apply_paths  (transformations.py)
  - apply_direction                                     (rules.py, BR-006)
  - detect_socket                                       (matcher.py)

Импорт engine.* через существующий sys.path-приём (каталог mitmproxy/
добавляется в sys.path, как в test_addon.py). Движок stdlib-only, поэтому
тесты не требуют mitmproxy и backend.
"""

import pathlib
import sys

# Добавляем mitmproxy/ в sys.path для импорта пакета engine.
_mitm_dir = str(pathlib.Path(
    __file__).resolve().parent.parent.parent / "mitmproxy")
if _mitm_dir not in sys.path:
    sys.path.insert(0, _mitm_dir)

import engine  # noqa: E402
from engine.matcher import detect_socket  # noqa: E402
from engine.rules import apply_direction  # noqa: E402
from engine.transformations import (  # noqa: E402
    apply_paths,
    apply_rules,
    parse_path,
    set_by_path,
)


# ===========================================================================
# Реэкспорты пакета (арх. §7.2: публичный API engine)
# ===========================================================================
class TestEngineExports:
    """Все 6 публичных функций доступны через пакет engine."""

    def test_all_six_public_functions_exported(self):
        assert set(engine.__all__) == {
            "apply_direction",
            "apply_paths",
            "apply_rules",
            "detect_socket",
            "parse_path",
            "set_by_path",
        }

    def test_exports_are_callable(self):
        for name in engine.__all__:
            assert callable(getattr(engine, name))

    def test_reexports_point_to_same_objects(self):
        assert engine.parse_path is parse_path
        assert engine.set_by_path is set_by_path
        assert engine.apply_rules is apply_rules
        assert engine.apply_paths is apply_paths
        assert engine.apply_direction is apply_direction
        assert engine.detect_socket is detect_socket


# ===========================================================================
# parse_path
# ===========================================================================
class TestParsePath:
    """Разбор JSON-пути в список токенов: ключи, индексы, смешанные пути."""

    def test_single_key(self):
        assert parse_path("name") == ["name"]

    def test_dotted_keys(self):
        assert parse_path("user.name") == ["user", "name"]

    def test_array_index(self):
        assert parse_path("items[0]") == ["items", 0]

    def test_index_token_is_int(self):
        tokens = parse_path("items[3]")
        assert tokens[1] == 3
        assert isinstance(tokens[1], int)

    def test_mixed_path(self):
        assert parse_path("chains[0].tempChip") == ["chains", 0, "tempChip"]

    def test_multiple_indices(self):
        assert parse_path("data[1].items[3].value") == [
            "data", 1, "items", 3, "value"]

    def test_index_only(self):
        assert parse_path("[2]") == [2]

    def test_empty_path(self):
        assert parse_path("") == []


# ===========================================================================
# set_by_path
# ===========================================================================
class TestSetByPath:
    """Установка значения по токенам пути: успех/неуспех/без изменений."""

    def test_success_simple_key(self):
        data = {"name": "old"}
        assert set_by_path(data, ["name"], "new") is True
        assert data["name"] == "new"

    def test_success_nested_key(self):
        data = {"user": {"name": "old"}}
        assert set_by_path(data, ["user", "name"], "new") is True
        assert data["user"]["name"] == "new"

    def test_success_array_element(self):
        data = {"items": [1, 2, 3]}
        assert set_by_path(data, ["items", 1], 99) is True
        assert data["items"][1] == 99

    def test_success_deep_mixed(self):
        data = {"chains": [{"tempChip": 36.5}]}
        assert set_by_path(data, ["chains", 0, "tempChip"], 42.0) is True
        assert data["chains"][0]["tempChip"] == 42.0

    def test_no_change_same_value(self):
        data = {"name": "same"}
        assert set_by_path(data, ["name"], "same") is False
        assert data["name"] == "same"

    def test_failure_missing_key(self):
        data = {"name": "old"}
        assert set_by_path(data, ["missing"], "new") is False

    def test_failure_out_of_range_index(self):
        data = {"items": [1, 2]}
        assert set_by_path(data, ["items", 5], 99) is False

    def test_failure_intermediate_not_container(self):
        data = {"name": "scalar"}
        assert set_by_path(data, ["name", "sub"], "x") is False

    def test_failure_empty_tokens(self):
        assert set_by_path({"a": 1}, [], 5) is False


# ===========================================================================
# apply_rules
# ===========================================================================
class TestApplyRules:
    """Рекурсивное применение set_keys и replace_values «на месте»."""

    def test_set_keys_simple(self):
        data = {"temp": 36.5, "name": "sensor"}
        changed = apply_rules(data, {"temp": 42}, {})
        assert changed is True
        assert data["temp"] == 42
        assert data["name"] == "sensor"

    def test_set_keys_same_value_no_change(self):
        data = {"temp": 42}
        assert apply_rules(data, {"temp": 42}, {}) is False

    def test_replace_values_simple(self):
        data = {"status": "active"}
        changed = apply_rules(data, {}, {"active": "inactive"})
        assert changed is True
        assert data["status"] == "inactive"

    def test_replace_values_in_list(self):
        data = {"tags": ["a", "b", "c"]}
        changed = apply_rules(data, {}, {"b": "B"})
        assert changed is True
        assert data["tags"] == ["a", "B", "c"]

    def test_recursion_nested_dict(self):
        data = {"outer": {"inner": {"value": 10}}}
        changed = apply_rules(data, {"value": 20}, {})
        assert changed is True
        assert data["outer"]["inner"]["value"] == 20

    def test_recursion_list_of_dicts(self):
        data = {"items": [{"name": "a"}, {"name": "b"}]}
        changed = apply_rules(data, {"name": "x"}, {})
        assert changed is True
        assert data["items"][0]["name"] == "x"
        assert data["items"][1]["name"] == "x"

    def test_no_changes_empty_rules(self):
        data = {"a": 1, "b": 2}
        assert apply_rules(data, {}, {}) is False

    def test_scalar_input_returns_false(self):
        assert apply_rules(42, {"x": 1}, {}) is False
        assert apply_rules("hello", {}, {"hello": "world"}) is False


# ===========================================================================
# apply_paths
# ===========================================================================
class TestApplyPaths:
    """Точечные подмены по пути: changed и changed_paths."""

    def test_single_path(self):
        data = {"temp": 36.5}
        changed, paths = apply_paths(data, {"temp": 42})
        assert changed is True
        assert paths == ["temp"]
        assert data["temp"] == 42

    def test_nested_path_tracked(self):
        data = {"chains": [{"tempChip": 36.5}]}
        changed, paths = apply_paths(data, {"chains[0].tempChip": 42})
        assert changed is True
        assert paths == ["chains[0].tempChip"]
        assert data["chains"][0]["tempChip"] == 42

    def test_missing_path_not_in_changed_paths(self):
        data = {"a": 1}
        changed, paths = apply_paths(data, {"missing.path": 99})
        assert changed is False
        assert paths == []

    def test_mixed_valid_invalid_paths(self):
        data = {"a": 1, "b": 2}
        changed, paths = apply_paths(data, {"a": 10, "x.y": 99})
        assert changed is True
        assert paths == ["a"]

    def test_empty_set_paths(self):
        changed, paths = apply_paths({"a": 1}, {})
        assert changed is False
        assert paths == []


# ===========================================================================
# apply_direction
# ===========================================================================
class TestApplyDirection:
    """Оркестрация букета направления: приоритет set_body (BR-006), пустой букет."""

    def test_empty_bouquet(self):
        changed, data, paths = apply_direction({"a": 1}, {})
        assert changed is False
        assert data == {"a": 1}
        assert paths == []

    def test_none_bouquet(self):
        changed, data, paths = apply_direction({"a": 1}, None)
        assert changed is False
        assert paths == []

    def test_set_body_priority_over_others(self):
        """BR-006: set_body вытесняет set_keys/replace_values/set_paths."""
        new_body = {"replaced": True, "extra": [1, 2]}
        dir_cfg = {
            "set_keys": {"ignored": True},
            "replace_values": {"ignored": True},
            "set_paths": {"ignored": True},
            "body": new_body,
        }
        data = {"original": True}
        changed, result, paths = apply_direction(data, dir_cfg)
        assert changed is True
        assert result == new_body
        assert paths == ["__body__"]
        # Другие правила НЕ применились к телу.
        assert "ignored" not in result

    def test_set_body_same_value_no_change(self):
        data = {"same": True}
        dir_cfg = {"body": {"same": True}}
        changed, result, paths = apply_direction(data, dir_cfg)
        assert changed is False
        assert paths == []

    def test_set_keys_only(self):
        dir_cfg = {"set_keys": {"temp": 42}, "body": None}
        changed, result, paths = apply_direction({"temp": 36.5}, dir_cfg)
        assert changed is True
        assert result["temp"] == 42
        assert paths == []  # set_keys не отслеживает пути

    def test_replace_values_only(self):
        dir_cfg = {"replace_values": {"active": "inactive"}, "body": None}
        changed, result, paths = apply_direction({"status": "active"}, dir_cfg)
        assert changed is True
        assert result["status"] == "inactive"

    def test_set_paths_tracked(self):
        dir_cfg = {"set_paths": {"chains[0].tempChip": 42}, "body": None}
        data = {"chains": [{"tempChip": 36.5}]}
        changed, result, paths = apply_direction(data, dir_cfg)
        assert changed is True
        assert paths == ["chains[0].tempChip"]
        assert result["chains"][0]["tempChip"] == 42

    def test_combined_set_keys_and_paths(self):
        dir_cfg = {"set_keys": {"a": 100},
                   "set_paths": {"b.c": 200}, "body": None}
        data = {"a": 1, "b": {"c": 2}}
        changed, result, paths = apply_direction(data, dir_cfg)
        assert changed is True
        assert result["a"] == 100
        assert result["b"]["c"] == 200
        assert "b.c" in paths


# ===========================================================================
# detect_socket
# ===========================================================================
class TestDetectSocket:
    """Определение цели по URL: длина url_match, kind-фильтр, метод, disabled."""

    def test_selection_by_url_match_length(self):
        """Более длинная (специфичная) подстрока выигрывает."""
        grouped = {
            "generic": {"url_match": "example.com", "enabled": True, "kind": "ws"},
            "specific": {"url_match": "example.com/ws/v2", "enabled": True, "kind": "ws"},
        }
        result = detect_socket(
            "ws://example.com/ws/v2/data", grouped, kind="ws")
        assert result == "specific"

    def test_kind_filter_ws(self):
        grouped = {
            "httpTarget": {"url_match": "example.com/api", "enabled": True, "kind": "http"},
            "wsTarget": {"url_match": "example.com/ws", "enabled": True, "kind": "ws"},
        }
        result = detect_socket("ws://example.com/ws/data", grouped, kind="ws")
        assert result == "wsTarget"

    def test_kind_filter_http(self):
        grouped = {
            "httpTarget": {"url_match": "example.com/api", "enabled": True, "kind": "http"},
            "wsTarget": {"url_match": "example.com/ws", "enabled": True, "kind": "ws"},
        }
        result = detect_socket(
            "http://example.com/api/data", grouped, kind="http")
        assert result == "httpTarget"

    def test_kind_defaults_to_ws(self):
        """Отсутствие kind трактуется как ws."""
        grouped = {
            "target": {"url_match": "example.com/ws", "enabled": True},
        }
        assert detect_socket("ws://example.com/ws",
                             grouped, kind="ws") == "target"
        assert detect_socket("http://example.com/ws",
                             grouped, kind="http") is None

    def test_http_method_match(self):
        grouped = {
            "postOnly": {
                "url_match": "example.com/api",
                "enabled": True,
                "kind": "http",
                "method": "POST",
            },
        }
        result = detect_socket("http://example.com/api",
                               grouped, kind="http", method="POST")
        assert result == "postOnly"

    def test_http_method_mismatch_skipped(self):
        grouped = {
            "postOnly": {
                "url_match": "example.com/api",
                "enabled": True,
                "kind": "http",
                "method": "POST",
            },
        }
        result = detect_socket("http://example.com/api",
                               grouped, kind="http", method="GET")
        assert result is None

    def test_http_method_case_insensitive(self):
        grouped = {
            "target": {
                "url_match": "example.com",
                "enabled": True,
                "kind": "http",
                "method": "post",
            },
        }
        result = detect_socket("http://example.com",
                               grouped, kind="http", method="POST")
        assert result == "target"

    def test_http_null_method_matches_any(self):
        grouped = {
            "any": {"url_match": "example.com", "enabled": True, "kind": "http", "method": None},
        }
        assert detect_socket("http://example.com", grouped,
                             kind="http", method="DELETE") == "any"

    def test_disabled_target_skipped(self):
        grouped = {
            "disabled": {"url_match": "example.com", "enabled": False, "kind": "ws"},
        }
        assert detect_socket("ws://example.com/ws", grouped, kind="ws") is None

    def test_no_match_returns_none(self):
        grouped = {
            "target": {"url_match": "example.com", "enabled": True, "kind": "ws"},
        }
        assert detect_socket("ws://other.com/ws", grouped, kind="ws") is None

    def test_empty_grouped_returns_none(self):
        assert detect_socket("ws://example.com/ws", {}, kind="ws") is None

    def test_missing_url_match_skipped(self):
        grouped = {
            "target": {"enabled": True, "kind": "ws"},
        }
        assert detect_socket("ws://example.com/ws", grouped, kind="ws") is None
