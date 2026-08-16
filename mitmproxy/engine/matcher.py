"""Определение цели по URL среди сгруппированных правил (арх. §7.1).

Функция перенесена 1-в-1 из Interceptor._detect_socket (TASK-02) под
каноническим именем detect_socket (арх. §7.2).
"""


def detect_socket(url: str, grouped: dict, kind: str = "ws", method=None):
    """
    Определить цель по URL среди целей заданного типа (ws/http).
    Более специфичные подстроки проверяются раньше (сортировка по
    убыванию длины). Для http учитывается метод (NULL = любой).
    """
    candidates = [
        (name, cfg.get("url_match", ""), cfg.get("method"))
        for name, cfg in grouped.items()
        if cfg.get("enabled", True) and cfg.get("url_match") and (cfg.get("kind") or "ws") == kind
    ]
    candidates.sort(key=lambda x: len(x[1]), reverse=True)
    for name, match, want_method in candidates:
        if match not in url:
            continue
        if (
            kind == "http"
            and want_method
            and (method is None or method.upper() != want_method.upper())
        ):
            continue
        return name
    return None
