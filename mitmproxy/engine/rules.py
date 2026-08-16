"""Оркестрация применения букета направления (арх. §7.1).

Функция перенесена 1-в-1 из addon.py (TASK-02). Приоритет применения
сохранён (BR-006): set_body -> set_keys/replace_values -> set_paths.
"""

from .transformations import apply_paths, apply_rules


def apply_direction(data, dir_cfg: dict):
    """Применить все виды правил из букета направления.

    Возвращает кортеж (changed, data, changed_paths). Тело может быть заменено
    целиком (правило set_body), поэтому возвращаем актуальную ссылку на данные —
    вызывающая сторона сериализует именно её. changed_paths — список путей,
    которые были изменены (для диагностики S4-1).
    """
    if not dir_cfg:
        return False, data, []
    # Полная подмена тела имеет наивысший приоритет: указанное пользователем
    # тело становится ответом ЦЕЛИКОМ (можно добавить больше элементов
    # массива, новые поля и т.п.). Остальные правила (set_keys/
    # replace_values/set_paths) при этом НЕ применяются — иначе они затрут
    # вставленные данные (напр. вернут исходное число элементов/значений).
    body = dir_cfg.get("body")
    if body is not None:
        return (data != body), body, ["__body__"] if data != body else []
    changed = False
    changed_paths = []
    if apply_rules(data, dir_cfg.get("set_keys", {}), dir_cfg.get("replace_values", {})):
        changed = True
    # точечные подмены по пути — после рекурсивных, чтобы иметь приоритет
    paths_changed, paths = apply_paths(data, dir_cfg.get("set_paths", {}))
    if paths_changed:
        changed = True
        changed_paths.extend(paths)
    return changed, data, changed_paths
