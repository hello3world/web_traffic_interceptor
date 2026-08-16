"""Чистые JSON-преобразования rule engine (арх. §7.1).

Функции перенесены 1-в-1 из addon.py (TASK-02) под каноническими именами
(арх. §7.2): parse_path, set_by_path, apply_rules, apply_paths. Семантика
не изменялась.
"""

import re


def apply_rules(data, set_keys: dict, replace_values: dict) -> bool:
    """
    Рекурсивно применить правила «на месте». Возвращает True, если что-то
    изменилось.
    """
    changed = False

    if isinstance(data, dict):
        for key, value in list(data.items()):
            if key in set_keys and value != set_keys[key]:
                data[key] = set_keys[key]
                changed = True
            elif not isinstance(value, (dict, list)) and value in replace_values:
                new_value = replace_values[value]
                if value != new_value:
                    data[key] = new_value
                    changed = True
            elif isinstance(value, (dict, list)):
                if apply_rules(value, set_keys, replace_values):
                    changed = True

    elif isinstance(data, list):
        for i, item in enumerate(data):
            if isinstance(item, (dict, list)):
                if apply_rules(item, set_keys, replace_values):
                    changed = True
            elif item in replace_values and item != replace_values[item]:
                data[i] = replace_values[item]
                changed = True

    return changed


_PATH_PART = re.compile(r"([^.\[\]]+)|\[(\d+)\]")


def parse_path(path: str) -> list:
    """
    Разобрать JSON-путь в список токенов: строка для ключа, int для
    индекса. Пример: "chains[0].tempChip" -> ["chains", 0, "tempChip"].
    """
    tokens: list = []
    for m in _PATH_PART.finditer(path):
        key, idx = m.group(1), m.group(2)
        if idx is not None:
            tokens.append(int(idx))
        else:
            tokens.append(key)
    return tokens


def set_by_path(data, tokens: list, value) -> bool:
    """Выставить значение по точному пути. Создаёт True, если изменил."""
    if not tokens:
        return False
    cur = data
    for t in tokens[:-1]:
        if isinstance(t, int):
            if isinstance(cur, list) and 0 <= t < len(cur):
                cur = cur[t]
            else:
                return False
        else:
            if isinstance(cur, dict) and t in cur:
                cur = cur[t]
            else:
                return False
    last = tokens[-1]
    if isinstance(last, int):
        if isinstance(cur, list) and 0 <= last < len(cur) and cur[last] != value:
            cur[last] = value
            return True
    else:
        if isinstance(cur, dict) and last in cur and cur[last] != value:
            cur[last] = value
            return True
    return False


def apply_paths(data, set_paths: dict):
    """Применить точечные подмены по пути. Возвращает (changed, changed_paths)."""
    changed = False
    changed_paths = []
    for path, value in set_paths.items():
        if set_by_path(data, parse_path(path), value):
            changed = True
            changed_paths.append(path)
    return changed, changed_paths
