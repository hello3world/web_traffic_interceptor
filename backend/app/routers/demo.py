"""Маршруты демо-режима первого запуска (TASK-009).

* ``GET /api/demo/payload`` — статический демо-эндпоинт: цель для запроса
  через прокси «из коробки» (без интернета, /etc/hosts и сертификата).
* ``POST /api/demo/target`` — идемпотентное создание демо-цели + базового
  сценария с демо-правилом; используется баннером пустого состояния в
  интерфейсе («Создать демо-цель»).
"""

from fastapi import APIRouter

from .. import database
from ..demo import DEMO_PAYLOAD, ensure_demo_seed

router = APIRouter(prefix="/api/demo", tags=["demo"])


@router.get("/payload")
async def demo_payload():
    """Статический демо-payload для проверки перехвата без настройки.

    Отдаётся без аутентификации (путь в _AUTH_EXEMPT_PREFIXES, main.py):
    демо-запрос идёт через прокси без токена. Эндпоинт статический и
    только на чтение — конфиденциальных данных не содержит и состояние
    не изменяет.
    """
    return DEMO_PAYLOAD


@router.post("/target")
async def api_create_demo_target():
    """Создать демо-цель + базовый сценарий с правилом (идемпотентно).

    Повторный вызов не дублирует объекты и возвращает существующие
    (``created: false``). При заданном API_TOKEN маршрут защищён общей
    auth-middleware, как остальные /api/*-эндпоинты.
    """
    db = await database.get_db()
    return await ensure_demo_seed(db)
