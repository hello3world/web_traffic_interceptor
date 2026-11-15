"""Общее окружение для тестов: защита изоляции тестовой БД + HTTP-клиент к FastAPI.

Защита базы данных (TASK-002): во время аудита запуск набора против боевой
базы уничтожил реальные данные. С тех пор действуют три рубежа:

1. Требуется переменная окружения ``TESTING=1`` — без неё сессия прерывается
   до какого-либо подключения к БД (хук ``pytest_configure``).
2. ``DATABASE_URL`` обязан указывать на базу, имя которой заканчивается на
   ``_test`` (по умолчанию — ``app_test``); иначе отказ от запуска.
3. Очистка таблиц выполняется только при наличии маркер-таблицы
   ``_test_marker`` (набор создаёт её сам при старте сессии) либо если база
   только что создана самим набором.
"""

import asyncio
import os
import pathlib
import re
import sys
from collections.abc import Mapping
from urllib.parse import urlparse

import asyncpg
import httpx
import pytest
import pytest_asyncio

# ---------------------------------------------------------------------------
# Константы защиты (TASK-002)
# ---------------------------------------------------------------------------
# Хост-порт PostgreSQL. docker-compose.yml публикует 5432 контейнера на
# ``${PG_PORT:-5555}`` (см. также .env.example), поэтому дефолт берётся из той же
# переменной и совпадает с compose: ``make test`` работает после ``make up`` без
# явного DATABASE_URL. Явный DATABASE_URL всегда имеет приоритет (см. ниже).
DEFAULT_PG_PORT = os.environ.get("PG_PORT") or "5555"
# Дефолтный тестовый DSN: отдельная база app_test, никогда не боевая ``app``.
DEFAULT_TEST_DSN = f"postgresql://app:app_secret@localhost:{DEFAULT_PG_PORT}/app_test"
# Обязательный суффикс имени тестовой базы.
TEST_DB_SUFFIX = "_test"
# Маркер-таблица: её наличие — доказательство, что БД подготовлена набором.
TEST_MARKER_TABLE = "_test_marker"
# Служебная база, к которой подключаемся для CREATE DATABASE.
MAINTENANCE_DB = "postgres"
# Допустимые символы имени базы — защита идентификатора в DDL от инъекций.
_DB_NAME_RE = re.compile(r"^[A-Za-z0-9_-]+$")

# Порядок очистки таблиц с учётом FK: дети раньше родителей (арх. §14.2):
# scenario_rules → scenarios → logs → settings → sections → scenario_sections
# → messages.
# Таблица rules удалена миграцией 003; rules_orphaned_003 здесь нет намеренно:
# архив может отсутствовать (свежая БД) и не должен влиять на очистку.
# ``sections`` стоит ПОСЛЕ ``settings``: settings.section_id ссылается на
# sections.id, значит settings — дочь, а sections — родитель; иначе DELETE
# упадёт на FK (PY-п.30). ``scenario_sections`` стоит ПОСЛЕ ``scenarios``:
# scenarios.section_id ссылается на scenario_sections.id (миграция 005).
CLEANUP_TABLES = (
    "scenario_rules",
    "scenarios",
    "logs",
    "settings",
    "sections",
    "scenario_sections",
    "messages",
)

# Безопасный DSN помещаем в окружение ДО импорта модулей приложения:
# app.database читает DATABASE_URL при импорте. Без этого дефолтом остался бы
# боевой DSN из docker-compose (.../app).
if not os.environ.get("DATABASE_URL"):
    os.environ["DATABASE_URL"] = DEFAULT_TEST_DSN

# Добавляем backend/ в sys.path, чтобы был доступен пакет app.
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

from app import database  # noqa: E402
from app.main import app  # noqa: E402

# Создана ли база самим набором в этой сессии (см. _bootstrap_test_database).
_db_created_by_suite = False


# ---------------------------------------------------------------------------
# Логика защиты (TASK-002): чистые функции, юнит-тестируются без реальной БД
# ---------------------------------------------------------------------------
def testing_enabled(env: Mapping[str, str] | None = None) -> bool:
    """Включён ли режим тестирования (``TESTING=1``; также принимаются
    общепринятые «истинные» значения)."""
    env = os.environ if env is None else env
    return env.get("TESTING", "").strip().lower() in {"1", "true", "yes", "on"}


def resolve_test_dsn(env: Mapping[str, str] | None = None) -> str:
    """Тестовый DSN: значение ``DATABASE_URL`` либо дефолт (``app_test``)."""
    env = os.environ if env is None else env
    return env.get("DATABASE_URL") or DEFAULT_TEST_DSN


def database_name_from_dsn(dsn: str) -> str:
    """Имя базы данных из DSN. ValueError, если имя отсутствует."""
    name = urlparse(dsn).path.lstrip("/").split("/", 1)[0]
    if not name:
        raise ValueError(f"в DSN нет имени базы данных: {dsn!r}")
    return name


def is_test_database_name(name: str) -> bool:
    """Допустимо ли имя базы для тестов (суффикс ``_test``)."""
    return name.endswith(TEST_DB_SUFFIX)


def dsn_with_database(dsn: str, db_name: str) -> str:
    """Копия DSN с подменённым именем базы (для служебного подключения)."""
    parsed = urlparse(dsn)
    return parsed._replace(path=f"/{db_name}").geturl()


# ---------------------------------------------------------------------------
# Подготовка тестовой БД при старте сессии
# ---------------------------------------------------------------------------
async def _bootstrap_test_database(dsn: str) -> None:
    """Создать тестовую БД (если её нет) и маркер-таблицу в ней.

    Вызывается из ``pytest_configure`` ТОЛЬКО после прохождения всех
    проверок защиты (TESTING=1 + суффикс ``_test``).
    """
    global _db_created_by_suite
    db_name = database_name_from_dsn(dsn)

    conn = await asyncpg.connect(dsn_with_database(dsn, MAINTENANCE_DB), timeout=10)
    try:
        exists = await conn.fetchval("SELECT 1 FROM pg_database WHERE datname = $1", db_name)
        if not exists:
            # CREATE DATABASE нельзя выполнять внутри транзакции; asyncpg
            # выполняет операторы в режиме autocommit.
            await conn.execute(f'CREATE DATABASE "{db_name}"')
            _db_created_by_suite = True
    finally:
        await conn.close()

    conn = await asyncpg.connect(dsn, timeout=10)
    try:
        await conn.execute(
            f"CREATE TABLE IF NOT EXISTS {TEST_MARKER_TABLE} ("
            "created_at TIMESTAMP NOT NULL DEFAULT NOW())"
        )
    finally:
        await conn.close()


def pytest_configure(config: pytest.Config) -> None:
    """Заблокировать небезопасную сессию до какого-либо обращения к БД.

    Порядок проверок важен: сначала подтверждение режима (TESTING=1),
    затем имя базы в DSN, и только потом подготовка тестовой БД.
    """
    if not testing_enabled():
        raise pytest.UsageError(
            "Отказ запуска тестов: не задана переменная окружения TESTING=1.\n"
            "Набор создаёт схему и ПОЛНОСТЬЮ очищает таблицы базы из DATABASE_URL,\n"
            "поэтому запуск требует явного подтверждения (инцидент: потеря данных,\n"
            "TASK-002). Готовая команда:\n"
            "    TESTING=1 pytest"
        )

    dsn = resolve_test_dsn()
    try:
        db_name = database_name_from_dsn(dsn)
    except ValueError as exc:
        raise pytest.UsageError(f"Отказ запуска тестов: {exc}") from exc

    if not _DB_NAME_RE.match(db_name) or not is_test_database_name(db_name):
        raise pytest.UsageError(
            f"Отказ запуска тестов: DATABASE_URL указывает на базу «{db_name}».\n"
            f"Имя тестовой базы должно заканчиваться на «{TEST_DB_SUFFIX}».\n"
            "Готовая команда:\n"
            "    TESTING=1 DATABASE_URL="
            f"postgresql://app:app_secret@localhost:{DEFAULT_PG_PORT}/app{TEST_DB_SUFFIX} pytest"
        )

    try:
        asyncio.run(_bootstrap_test_database(dsn))
    except Exception as exc:
        raise pytest.UsageError(
            f"Не удалось подготовить тестовую БД «{db_name}»: {exc}\n"
            "Убедитесь, что PostgreSQL запущен и реквизиты в DATABASE_URL верны."
        ) from exc


# ---------------------------------------------------------------------------
# Защищённая очистка таблиц
# ---------------------------------------------------------------------------
async def _marker_present(conn) -> bool:
    """Присутствует ли маркер-таблица в базе."""
    return bool(
        await conn.fetchval("SELECT to_regclass($1) IS NOT NULL", f"public.{TEST_MARKER_TABLE}")
    )


async def _wipe_tables(conn, *, suite_created_db: bool = False) -> None:
    """DELETE FROM по всем таблицам — только для заведомо тестовой БД.

    База считается тестовой, если в ней есть маркер-таблица либо она только
    что создана самим набором. Иначе — отказ без каких-либо удалений.
    """
    if not suite_created_db and not await _marker_present(conn):
        raise RuntimeError(
            "Отказ очистки БД: отсутствует маркер-таблица "
            f"«{TEST_MARKER_TABLE}» в «{database.DATABASE_URL.split('@')[-1]}».\n"
            "База не похожа на созданную тестовым набором — DELETE не выполнялся."
        )
    for table in CLEANUP_TABLES:
        await conn.execute(f"DELETE FROM {table}")


@pytest_asyncio.fixture(autouse=True)
async def fresh_db():
    """Чистая БД для каждого теста (очистка защищена маркером, TASK-002)."""
    await database.init_db()
    yield
    # Очищаем таблицы между тестами (порядок с учётом FK — CLEANUP_TABLES).
    # Примечание: asyncpg выполняет каждый оператор вне явной транзакции
    # (autocommit), отдельный commit для Pool не нужен (и отсутствует).
    pool = await database.get_db()
    async with pool.acquire() as conn:
        await _wipe_tables(conn, suite_created_db=_db_created_by_suite)


@pytest_asyncio.fixture
async def client():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c
