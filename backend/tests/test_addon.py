"""Unit-тесты для mitmproxy/addon.py: чистые функции применения правил,
обнаружение сокета, кэширование правил.

Source: REFACTORING_ROADMAP.md — Phase 2.5 (Тесты аддона).
"""

import pathlib
import sys
import time
from unittest.mock import patch

import pytest

# Добавляем mitmproxy/ в sys.path для импорта аддона.
_mitm_dir = str(pathlib.Path(
    __file__).resolve().parent.parent.parent / "mitmproxy")
if _mitm_dir not in sys.path:
    sys.path.insert(0, _mitm_dir)

import addon  # noqa: E402


# ===========================================================================
# _parse_path
# ===========================================================================
class TestParsePath:
    """Разбор JSON-путей в список токенов."""

    def test_simple_key(self):
        assert addon._parse_path("name") == ["name"]

    def test_dotted_path(self):
        assert addon._parse_path("user.name") == ["user", "name"]

    def test_array_index(self):
        assert addon._parse_path("items[0]") == ["items", 0]

    def test_nested_array(self):
        assert addon._parse_path("chains[0].tempChip") == [
            "chains", 0, "tempChip"]

    def test_multiple_indices(self):
        assert addon._parse_path("data[1].items[3].value") == [
            "data", 1, "items", 3, "value"]

    def test_deep_nested(self):
        assert addon._parse_path("a.b.c.d") == ["a", "b", "c", "d"]

    def test_array_only(self):
        assert addon._parse_path("[2]") == [2]

    def test_complex_path(self):
        result = addon._parse_path("response.data[0].items[2].name")
        assert result == ["response", "data", 0, "items", 2, "name"]


# ===========================================================================
# _set_by_path
# ===========================================================================
class TestSetByPath:
    """Установка значения по токенам пути."""

    def test_set_simple_key(self):
        data = {"name": "old"}
        assert addon._set_by_path(data, ["name"], "new") is True
        assert data["name"] == "new"

    def test_no_change_same_value(self):
        data = {"name": "same"}
        assert addon._set_by_path(data, ["name"], "same") is False

    def test_set_nested_key(self):
        data = {"user": {"name": "old"}}
        assert addon._set_by_path(data, ["user", "name"], "new") is True
        assert data["user"]["name"] == "new"

    def test_set_array_element(self):
        data = {"items": [1, 2, 3]}
        assert addon._set_by_path(data, ["items", 1], 99) is True
        assert data["items"][1] == 99

    def test_set_deep_nested(self):
        data = {"chains": [{"tempChip": 36.5}]}
        assert addon._set_by_path(
            data, ["chains", 0, "tempChip"], 42.0) is True
        assert data["chains"][0]["tempChip"] == 42.0

    def test_missing_key_returns_false(self):
        data = {"name": "old"}
        assert addon._set_by_path(data, ["missing"], "new") is False

    def test_out_of_range_index(self):
        data = {"items": [1, 2]}
        assert addon._set_by_path(data, ["items", 5], 99) is False

    def test_empty_tokens(self):
        assert addon._set_by_path({"a": 1}, [], 5) is False

    def test_intermediate_not_dict(self):
        data = {"name": "string_value"}
        assert addon._set_by_path(data, ["name", "sub"], "x") is False

    def test_intermediate_array_missing(self):
        data = {"arr": [1]}
        assert addon._set_by_path(data, ["arr", 3, "key"], "x") is False


# ===========================================================================
# apply_rules
# ===========================================================================
class TestApplyRules:
    """Рекурсивное применение set_keys и replace_values."""

    def test_set_keys_simple(self):
        data = {"temp": 36.5, "name": "sensor"}
        changed = addon.apply_rules(data, {"temp": 42}, {})
        assert changed is True
        assert data["temp"] == 42
        assert data["name"] == "sensor"

    def test_set_keys_no_match(self):
        data = {"a": 1}
        changed = addon.apply_rules(data, {"b": 99}, {})
        assert changed is False
        assert data == {"a": 1}

    def test_set_keys_same_value_no_change(self):
        data = {"temp": 42}
        changed = addon.apply_rules(data, {"temp": 42}, {})
        assert changed is False

    def test_replace_values_simple(self):
        data = {"status": "active"}
        changed = addon.apply_rules(data, {}, {"active": "inactive"})
        assert changed is True
        assert data["status"] == "inactive"

    def test_replace_values_same_value(self):
        data = {"status": "active"}
        changed = addon.apply_rules(data, {}, {"active": "active"})
        assert changed is False

    def test_replace_values_in_list(self):
        data = {"tags": ["a", "b", "c"]}
        changed = addon.apply_rules(data, {}, {"b": "B"})
        assert changed is True
        assert data["tags"] == ["a", "B", "c"]

    def test_recursive_dict(self):
        data = {"outer": {"inner": {"value": 10}}}
        changed = addon.apply_rules(data, {"value": 20}, {})
        assert changed is True
        assert data["outer"]["inner"]["value"] == 20

    def test_recursive_list_of_dicts(self):
        data = {"items": [{"name": "a"}, {"name": "b"}]}
        changed = addon.apply_rules(data, {"name": "x"}, {})
        assert changed is True
        assert data["items"][0]["name"] == "x"
        assert data["items"][1]["name"] == "x"

    def test_no_changes_empty_rules(self):
        data = {"a": 1, "b": 2}
        changed = addon.apply_rules(data, {}, {})
        assert changed is False

    def test_non_dict_non_list(self):
        # apply_rules on a scalar should return False.
        assert addon.apply_rules(42, {"x": 1}, {}) is False
        assert addon.apply_rules("hello", {}, {"hello": "world"}) is False

    def test_list_with_scalars_and_dicts(self):
        data = [1, {"key": "val"}, "text"]
        changed = addon.apply_rules(data, {"key": "NEW"}, {"text": "replaced"})
        assert changed is True
        assert data == [1, {"key": "NEW"}, "replaced"]


# ===========================================================================
# apply_paths
# ===========================================================================
class TestApplyPaths:
    """Точечные подмены по JSON-путям."""

    def test_single_path(self):
        data = {"temp": 36.5}
        changed, paths = addon.apply_paths(data, {"temp": 42})
        assert changed is True
        assert paths == ["temp"]
        assert data["temp"] == 42

    def test_nested_path(self):
        data = {"chains": [{"tempChip": 36.5}]}
        changed, paths = addon.apply_paths(data, {"chains[0].tempChip": 42})
        assert changed is True
        assert paths == ["chains[0].tempChip"]
        assert data["chains"][0]["tempChip"] == 42

    def test_multiple_paths(self):
        data = {"a": 1, "b": {"c": 2}}
        changed, paths = addon.apply_paths(data, {"a": 10, "b.c": 20})
        assert changed is True
        assert len(paths) == 2
        assert data == {"a": 10, "b": {"c": 20}}

    def test_no_changes(self):
        data = {"a": 1}
        changed, paths = addon.apply_paths(data, {})
        assert changed is False
        assert paths == []

    def test_missing_path_skipped(self):
        data = {"a": 1}
        changed, paths = addon.apply_paths(data, {"missing.path": 99})
        assert changed is False
        assert paths == []

    def test_mixed_valid_invalid_paths(self):
        data = {"a": 1, "b": 2}
        changed, paths = addon.apply_paths(data, {"a": 10, "x.y": 99})
        assert changed is True
        assert paths == ["a"]


# ===========================================================================
# apply_direction
# ===========================================================================
class TestApplyDirection:
    """Применение всех видов правил из букета направления."""

    def test_empty_dir_cfg(self):
        changed, data, paths = addon.apply_direction({"a": 1}, {})
        assert changed is False
        assert paths == []

    def test_none_dir_cfg(self):
        changed, data, paths = addon.apply_direction({"a": 1}, None)
        assert changed is False

    def test_set_keys_only(self):
        dir_cfg = {
            "set_keys": {"temp": 42},
            "replace_values": {},
            "set_paths": {},
            "body": None,
        }
        data = {"temp": 36.5}
        changed, result, paths = addon.apply_direction(data, dir_cfg)
        assert changed is True
        assert result["temp"] == 42
        assert paths == []  # set_keys doesn't track paths

    def test_replace_values_only(self):
        dir_cfg = {
            "set_keys": {},
            "replace_values": {"active": "inactive"},
            "set_paths": {},
            "body": None,
        }
        data = {"status": "active"}
        changed, result, paths = addon.apply_direction(data, dir_cfg)
        assert changed is True
        assert result["status"] == "inactive"

    def test_set_paths_with_tracking(self):
        dir_cfg = {
            "set_keys": {},
            "replace_values": {},
            "set_paths": {"chains[0].tempChip": 42},
            "body": None,
        }
        data = {"chains": [{"tempChip": 36.5}]}
        changed, result, paths = addon.apply_direction(data, dir_cfg)
        assert changed is True
        assert paths == ["chains[0].tempChip"]
        assert result["chains"][0]["tempChip"] == 42

    def test_body_replacement(self):
        new_body = {"replaced": True}
        dir_cfg = {
            "set_keys": {"ignored": True},
            "replace_values": {"ignored": True},
            "set_paths": {"ignored": True},
            "body": new_body,
        }
        data = {"original": True}
        changed, result, paths = addon.apply_direction(data, dir_cfg)
        assert changed is True
        assert result == {"replaced": True}
        assert paths == ["__body__"]

    def test_body_same_as_data(self):
        data = {"same": True}
        dir_cfg = {"body": {"same": True}, "set_keys": {},
                   "replace_values": {}, "set_paths": {}}
        changed, result, paths = addon.apply_direction(data, dir_cfg)
        assert changed is False
        assert paths == []

    def test_combined_set_keys_and_paths(self):
        dir_cfg = {
            "set_keys": {"a": 100},
            "replace_values": {},
            "set_paths": {"b.c": 200},
            "body": None,
        }
        data = {"a": 1, "b": {"c": 2}}
        changed, result, paths = addon.apply_direction(data, dir_cfg)
        assert changed is True
        assert result["a"] == 100
        assert result["b"]["c"] == 200
        assert "b.c" in paths

    def test_no_changes_when_values_match(self):
        dir_cfg = {
            "set_keys": {"a": 1},
            "replace_values": {},
            "set_paths": {},
            "body": None,
        }
        data = {"a": 1}
        changed, result, paths = addon.apply_direction(data, dir_cfg)
        assert changed is False


# ===========================================================================
# Interceptor._detect_socket
# ===========================================================================
class TestDetectSocket:
    """Обнаружение цели по URL среди правил."""

    def setup_method(self):
        self.interceptor = addon.Interceptor()

    def test_exact_match(self):
        rules = {
            "mySocket": {"url_match": "ws://example.com/ws", "enabled": True, "kind": "ws"},
        }
        result = self.interceptor._detect_socket(
            "ws://example.com/ws", rules, kind="ws")
        assert result == "mySocket"

    def test_partial_match(self):
        rules = {
            "mySocket": {"url_match": "example.com/ws", "enabled": True, "kind": "ws"},
        }
        result = self.interceptor._detect_socket(
            "ws://example.com/ws?token=abc", rules, kind="ws")
        assert result == "mySocket"

    def test_no_match(self):
        rules = {
            "mySocket": {"url_match": "example.com/ws", "enabled": True, "kind": "ws"},
        }
        result = self.interceptor._detect_socket(
            "ws://other.com/ws", rules, kind="ws")
        assert result is None

    def test_disabled_target_skipped(self):
        rules = {
            "mySocket": {"url_match": "example.com", "enabled": False, "kind": "ws"},
        }
        result = self.interceptor._detect_socket(
            "ws://example.com/ws", rules, kind="ws")
        assert result is None

    def test_more_specific_wins(self):
        """Более длинная подстрока должна матчиться первой."""
        rules = {
            "generic": {"url_match": "example.com", "enabled": True, "kind": "ws"},
            "specific": {"url_match": "example.com/ws/v2", "enabled": True, "kind": "ws"},
        }
        result = self.interceptor._detect_socket(
            "ws://example.com/ws/v2/data", rules, kind="ws")
        assert result == "specific"

    def test_kind_filter_ws_only(self):
        rules = {
            "httpTarget": {"url_match": "example.com/api", "enabled": True, "kind": "http"},
            "wsTarget": {"url_match": "example.com/ws", "enabled": True, "kind": "ws"},
        }
        result = self.interceptor._detect_socket(
            "ws://example.com/ws/data", rules, kind="ws")
        assert result == "wsTarget"

    def test_kind_filter_http_only(self):
        rules = {
            "httpTarget": {"url_match": "example.com/api", "enabled": True, "kind": "http"},
            "wsTarget": {"url_match": "example.com/ws", "enabled": True, "kind": "ws"},
        }
        result = self.interceptor._detect_socket(
            "http://example.com/api/data", rules, kind="http")
        assert result == "httpTarget"

    def test_http_method_filter(self):
        rules = {
            "postOnly": {
                "url_match": "example.com/api",
                "enabled": True,
                "kind": "http",
                "method": "POST",
            },
        }
        # POST matches.
        result = self.interceptor._detect_socket(
            "http://example.com/api", rules, kind="http", method="POST"
        )
        assert result == "postOnly"
        # GET doesn't match.
        result = self.interceptor._detect_socket(
            "http://example.com/api", rules, kind="http", method="GET"
        )
        assert result is None

    def test_http_method_case_insensitive(self):
        rules = {
            "target": {
                "url_match": "example.com",
                "enabled": True,
                "kind": "http",
                "method": "post",
            },
        }
        result = self.interceptor._detect_socket(
            "http://example.com", rules, kind="http", method="POST"
        )
        assert result == "target"

    def test_empty_rules(self):
        result = self.interceptor._detect_socket(
            "ws://example.com/ws", {}, kind="ws")
        assert result is None

    def test_no_url_match_field(self):
        rules = {
            "target": {"enabled": True, "kind": "ws"},
        }
        result = self.interceptor._detect_socket(
            "ws://example.com/ws", rules, kind="ws")
        assert result is None


# ===========================================================================
# _cast_value (из services.py — используется при построении internal rules)
# ===========================================================================
class TestCastValue:
    """Приведение текстовых значений к нужным типам."""

    def test_number_integer(self):
        from app.services import _cast_value

        assert _cast_value("42", "number") == 42
        assert isinstance(_cast_value("42", "number"), int)

    def test_number_float(self):
        from app.services import _cast_value

        result = _cast_value("3.14", "number")
        assert result == 3.14
        assert isinstance(result, float)

    def test_boolean_true(self):
        from app.services import _cast_value

        for v in ("true", "True", "1", "yes", "on"):
            assert _cast_value(v, "boolean") is True

    def test_boolean_false(self):
        from app.services import _cast_value

        for v in ("false", "False", "0", "no", "off", ""):
            assert _cast_value(v, "boolean") is False

    def test_json_value(self):
        from app.services import _cast_value

        assert _cast_value('{"a": 1}', "json") == {"a": 1}
        assert _cast_value("[1, 2]", "json") == [1, 2]

    def test_string_passthrough(self):
        from app.services import _cast_value

        assert _cast_value("hello", "string") == "hello"

    def test_invalid_number(self):
        from app.services import _cast_value

        assert _cast_value("not_a_number", "number") == "not_a_number"

    def test_invalid_json(self):
        from app.services import _cast_value

        assert _cast_value("{bad json}", "json") == "{bad json}"


# ===========================================================================
# Interceptor._get_rules — кэширование с TTL
# ===========================================================================
class TestGetRulesCache:
    """TTL-кэширование правил в Interceptor._get_rules."""

    @pytest.fixture
    def interceptor(self):
        ic = addon.Interceptor()
        return ic

    @pytest.mark.asyncio
    async def test_cache_hit_within_ttl(self, interceptor):
        """Второй вызов в пределах TTL должен вернуть кэш без HTTP-запроса."""
        fake_rules = {"socket1": {"url_match": "example.com"}}
        call_count = 0

        def fake_http_get(url, timeout=3.0):
            nonlocal call_count
            call_count += 1
            return fake_rules

        with patch.object(addon, "_http_get_json", side_effect=fake_http_get):
            result1 = await interceptor._get_rules()
            result2 = await interceptor._get_rules()

        assert result1 == fake_rules
        assert result2 == fake_rules
        assert call_count == 1  # Только один HTTP-запрос.

    @pytest.mark.asyncio
    async def test_cache_miss_after_ttl(self, interceptor):
        """После истечения TTL кэш обновляется."""
        fake_rules_1 = {"socket1": {}}
        fake_rules_2 = {"socket2": {}}
        call_count = 0

        def fake_http_get(url, timeout=3.0):
            nonlocal call_count
            call_count += 1
            if call_count == 1:
                return fake_rules_1
            return fake_rules_2

        with patch.object(addon, "_http_get_json", side_effect=fake_http_get):
            result1 = await interceptor._get_rules()
            assert result1 == fake_rules_1
            assert call_count == 1

            # Искусственно сдвинуть timestamp, чтобы TTL истёк.
            interceptor._rules_ts = time.monotonic() - addon.RULES_TTL - 1

            result2 = await interceptor._get_rules()
            assert result2 == fake_rules_2
            assert call_count == 2

    @pytest.mark.asyncio
    async def test_backend_unavailable_returns_empty_cache(self, interceptor):
        """Если backend недоступен, возвращается пустой кэш (без crash)."""

        def fake_http_get(url, timeout=3.0):
            raise ConnectionError("backend down")

        with patch.object(addon, "_http_get_json", side_effect=fake_http_get):
            result = await interceptor._get_rules()

        assert result == {}

    @pytest.mark.asyncio
    async def test_backend_unavailable_keeps_old_cache(self, interceptor):
        """Если backend упал после удачного запроса — вернётся старый кэш."""
        fake_rules = {"socket1": {"url_match": "example.com"}}
        call_count = 0

        def fake_http_get(url, timeout=3.0):
            nonlocal call_count
            call_count += 1
            if call_count == 1:
                return fake_rules
            raise ConnectionError("backend down")

        with patch.object(addon, "_http_get_json", side_effect=fake_http_get):
            result1 = await interceptor._get_rules()
            assert result1 == fake_rules

            # Истёк TTL, backend упал.
            interceptor._rules_ts = time.monotonic() - addon.RULES_TTL - 1
            result2 = await interceptor._get_rules()
            assert result2 == fake_rules  # Старый кэш сохранён.


# ===========================================================================
# build_internal_rules + apply_scenario_overrides (services.py) — интеграция
# с форматом аддона. После консолидации (миграция 003) сценарии — единственный
# источник подмены; легаси-правила в тестах оборачиваются в базовый сценарий.
# ===========================================================================
def _merged(settings, rules=(), extra_scenarios=(), extra_rules=()):
    """Сводка через новый конвейер: бакеты целей + правила сценариев.

    Легаси-правила группируются в базовые сценарии по сокету с сохранением
    порядка (паритет с миграцией 003: id → order_index).
    """
    from app.services import apply_scenario_overrides, build_internal_rules

    grouped = build_internal_rules(settings)
    scenarios = list(extra_scenarios)
    scenario_rules = list(extra_rules)
    by_socket: dict = {}
    for r in rules:
        by_socket.setdefault(r["socket"], []).append(r)
    for i, (socket, rs) in enumerate(sorted(by_socket.items()), start=1):
        sid = 1000 + i
        scenarios.append({"id": sid, "socket": socket, "is_base": True})
        for order_index, r in enumerate(rs):
            scenario_rules.append(
                {**r, "scenario_id": sid, "order_index": order_index})
    return apply_scenario_overrides(grouped, scenarios, scenario_rules)


class TestBuildInternalRules:
    """Построение сводки правил для аддона."""

    def test_empty_rules_and_settings(self):
        assert _merged([], []) == {}

    def test_setting_without_rules(self):
        settings = [
            {
                "socket": "ws1",
                "url_match": "example.com/ws",
                "enabled": True,
                "kind": "ws",
                "method": None,
            },
        ]
        result = _merged(settings)
        assert "ws1" in result
        assert result["ws1"]["url_match"] == "example.com/ws"
        assert result["ws1"]["kind"] == "ws"
        assert result["ws1"]["response"]["set_keys"] == {}

    def test_set_key_rule_in_response(self):
        settings = [
            {
                "socket": "ws1",
                "url_match": "example.com",
                "enabled": True,
                "kind": "ws",
                "method": None,
            },
        ]
        rules = [
            {
                "socket": "ws1",
                "rule_type": "set_key",
                "match_key": "temp",
                "match_value": None,
                "new_value": "42",
                "value_type": "number",
                "direction": "response",
                "enabled": True,
            },
        ]
        result = _merged(settings, rules)
        assert result["ws1"]["response"]["set_keys"]["temp"] == 42

    def test_set_path_rule_in_request(self):
        settings = [
            {
                "socket": "api1",
                "url_match": "/api/data",
                "enabled": True,
                "kind": "http",
                "method": "POST",
            },
        ]
        rules = [
            {
                "socket": "api1",
                "rule_type": "set_path",
                "match_key": "data[0].value",
                "match_value": None,
                "new_value": "100",
                "value_type": "number",
                "direction": "request",
                "enabled": True,
            },
        ]
        result = _merged(settings, rules)
        assert result["api1"]["request"]["set_paths"]["data[0].value"] == 100

    def test_disabled_rule_excluded(self):
        settings = [
            {
                "socket": "ws1",
                "url_match": "example.com",
                "enabled": True,
                "kind": "ws",
                "method": None,
            },
        ]
        rules = [
            {
                "socket": "ws1",
                "rule_type": "set_key",
                "match_key": "temp",
                "match_value": None,
                "new_value": "42",
                "value_type": "number",
                "direction": "response",
                "enabled": False,
            },
        ]
        result = _merged(settings, rules)
        assert result["ws1"]["response"]["set_keys"] == {}

    def test_both_direction(self):
        settings = [
            {
                "socket": "api1",
                "url_match": "/api",
                "enabled": True,
                "kind": "http",
                "method": None,
            },
        ]
        rules = [
            {
                "socket": "api1",
                "rule_type": "set_key",
                "match_key": "flag",
                "match_value": None,
                "new_value": "true",
                "value_type": "boolean",
                "direction": "both",
                "enabled": True,
            },
        ]
        result = _merged(settings, rules)
        assert result["api1"]["request"]["set_keys"]["flag"] is True
        assert result["api1"]["response"]["set_keys"]["flag"] is True

    def test_set_body_rule(self):
        settings = [
            {
                "socket": "ws1",
                "url_match": "example.com",
                "enabled": True,
                "kind": "ws",
                "method": None,
            },
        ]
        rules = [
            {
                "socket": "ws1",
                "rule_type": "set_body",
                "match_key": None,
                "match_value": None,
                "new_value": '{"replaced": true}',
                "value_type": "json",
                "direction": "response",
                "enabled": True,
            },
        ]
        result = _merged(settings, rules)
        assert result["ws1"]["response"]["body"] == {"replaced": True}

    def test_replace_value_rule(self):
        settings = [
            {
                "socket": "ws1",
                "url_match": "example.com",
                "enabled": True,
                "kind": "ws",
                "method": None,
            },
        ]
        rules = [
            {
                "socket": "ws1",
                "rule_type": "replace_value",
                "match_key": None,
                "match_value": "active",
                "new_value": "inactive",
                "value_type": "string",
                "direction": "response",
                "enabled": True,
            },
        ]
        result = _merged(settings, rules)
        assert result["ws1"]["response"]["replace_values"]["active"] == "inactive"

    def test_scenario_without_setting_is_programming_error(self):
        """ARCH-010: бакет цели всегда есть (FK + миграция 003 архивирует
        сиротские правила). Сценарий без цели — программная ошибка (KeyError),
        защитный setdefault не добавляется."""
        import pytest

        from app.services import apply_scenario_overrides, build_internal_rules

        grouped = build_internal_rules([])
        with pytest.raises(KeyError):
            apply_scenario_overrides(
                grouped,
                [{"id": 1, "socket": "orphan", "is_base": True}],
                [
                    {
                        "scenario_id": 1,
                        "rule_type": "set_key",
                        "match_key": "key",
                        "match_value": None,
                        "new_value": "val",
                        "value_type": "string",
                        "direction": "response",
                        "enabled": True,
                        "order_index": 0,
                    }
                ],
            )

    def test_http_method_preserved(self):
        settings = [
            {
                "socket": "api1",
                "url_match": "/api",
                "enabled": True,
                "kind": "http",
                "method": "POST",
            },
        ]
        result = _merged(settings)
        assert result["api1"]["method"] == "POST"
