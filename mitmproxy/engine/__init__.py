"""Rule engine: чистые функции матчинга и применения правил (арх. §7).

Пакет вынесен из addon.py (TASK-02). Правила разбиения (арх. §7.1):
  - только чистые функции: без I/O и без mitmproxy-объектов — принимают
    данные и конфигурацию, возвращают результат (unit-тестируемы без
    mitmproxy и backend);
  - stdlib-only: движок не импортирует ничего вне стандартной библиотеки
    (ограничение бинарной сборки mitmproxy, бриф §9.3).

I/O-слой (TTL-кэш правил, HTTP-вызовы к backend, хуки) остаётся в addon.py.
"""

from .matcher import detect_socket
from .rules import apply_direction
from .transformations import apply_paths, apply_rules, parse_path, set_by_path

__all__ = [
    "apply_direction",
    "apply_paths",
    "apply_rules",
    "detect_socket",
    "parse_path",
    "set_by_path",
]
