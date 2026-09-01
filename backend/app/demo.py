"""Демо-режим первого запуска (TASK-009).

Главная ловушка онбординга: новый пользователь видит в логе только нераспознанный
трафик и не понимает, как получить подмену, — и решает, что инструмент сломан.
Демо-режим решает это двумя частями:

1. Сид (``DEMO=1``, вызывается из lifespan в main.py) — идемпотентно создаёт
   демо-цель и одно правило ``replace_value``.
2. Баннер пустого состояния в интерфейсе — объясняет, что подменяется только
   трафик настроенных целей, и создаёт ту же демо-цель одним кликом
   (``POST /api/demo/target``, routers/demo.py).

Демо-объекты явно помечены префиксом ``[DEMO]`` в имени цели (единственное
«именное» поле в settings) — их не спутать с боевыми и легко удалить
обычными средствами вместе с правилами.

Демо-эндпоинт ``GET /api/demo/payload`` отдаёт статический JSON (см.
``DEMO_PAYLOAD``). Запрос через прокси изнутри compose-сети:

    curl -x http://127.0.0.1:8887 http://backend:8000/api/demo/payload

Выбор домена (продуктовое решение): вместо ``demo.local`` (требует правки
/etc/hosts) и внешнего ``httpbin.org`` (требует интернет и доверие к
сертификату для HTTPS) демо-цель указывает на ЛОКАЛЬНЫЙ демо-эндпоинт
бекенда. Хост ``backend`` резолвится DNS compose-сети внутри контейнера
прокси, а при запросе через прокси имя резолвит именно прокси, а не клиент —
поэтому демо работает «из коробки»: без интернета, без /etc/hosts и без
установки сертификата (обычный HTTP).
"""

import asyncpg

from .database import row_to_dict

# Явная пометка демо-объектов: префикс в имени цели.
# Фронтенд показывает такие цели с бейджем «демо» (см. modules/utils.js).
DEMO_PREFIX = "[DEMO]"
DEMO_SOCKET = "[DEMO] Demo endpoint"
DEMO_URL_MATCH = "/api/demo/payload"

# Статический ответ демо-эндпоинта. Значение "original" совпадает с
# match_value демо-правила — проходя через прокси, ответ попадает в лог
# уже изменённым («вау»-момент без настройки).
DEMO_PAYLOAD = {
    "app": "WebTraffic Interceptor",
    "message": "Этот ответ прошёл через прокси",
    "status": "original",
}

# Одно правило replace_value — демонстрирует модификацию проходящего трафика.
# Направление response: демо-запрос — это GET без тела запроса.
DEMO_RULE = {
    "rule_type": "replace_value",
    "match_key": None,
    "match_value": "original",
    "new_value": "modified ✨",
    "value_type": "string",
    "direction": "response",
    "enabled": True,
}


async def ensure_demo_seed(pool: asyncpg.Pool) -> dict:
    """Идемпотентно создать демо-цель и демо-правило.

    Повторный запуск не дублирует объекты: существующая цель не
    пересоздаётся; отсутствующее правило восстанавливается (например, если
    пользователь удалил правило, но оставил цель). Цель и правило
    создаются одной транзакцией — частичного состояния не остаётся.

    Возвращает ``{"created": bool, "setting": {...}, "rules": [...]}``;
    ``created`` отражает создание цели именно этим вызовом (при гонке
    параллельных сидов проигравший получает created=False).
    """
    created = False
    try:
        async with pool.acquire() as conn, conn.transaction():
            exists = await conn.fetchval("SELECT 1 FROM settings WHERE socket = $1", DEMO_SOCKET)
            if exists is None:
                await conn.execute(
                    """INSERT INTO settings (socket, url_match, enabled, kind, method)
                       VALUES ($1, $2, TRUE, 'http', NULL)""",
                    DEMO_SOCKET,
                    DEMO_URL_MATCH,
                )
                created = True
            rule_id = await conn.fetchval(
                """SELECT id FROM rules
                   WHERE socket = $1 AND rule_type = $2 AND match_value = $3""",
                DEMO_SOCKET,
                DEMO_RULE["rule_type"],
                DEMO_RULE["match_value"],
            )
            if rule_id is None:
                await conn.execute(
                    """INSERT INTO rules (socket, rule_type, match_key, match_value,
                                          new_value, value_type, direction, enabled)
                       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)""",
                    DEMO_SOCKET,
                    DEMO_RULE["rule_type"],
                    DEMO_RULE["match_key"],
                    DEMO_RULE["match_value"],
                    DEMO_RULE["new_value"],
                    DEMO_RULE["value_type"],
                    DEMO_RULE["direction"],
                    DEMO_RULE["enabled"],
                )
    except asyncpg.UniqueViolationError:
        # Гонка параллельных сидов: цель уже создана конкурентом.
        pass

    setting_row = await pool.fetchrow("SELECT * FROM settings WHERE socket = $1", DEMO_SOCKET)
    rule_rows = await pool.fetch("SELECT * FROM rules WHERE socket = $1 ORDER BY id", DEMO_SOCKET)
    assert setting_row is not None
    return {
        "created": created,
        "setting": row_to_dict(setting_row),
        "rules": [row_to_dict(r) for r in rule_rows],
    }
