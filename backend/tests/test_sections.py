"""
Секции целей: объекты схемы и идемпотентность миграции 002 (TASK-002, AWP-01).

Кейсы уровня схемы из ``03 §13.1``: PY-п.1, п.2, п.3, п.5, п.6, п.7.
Обновления двух существующих тестов (PY-п.29, PY-п.30) живут в
``test_migrations.py`` и ``test_db_guard.py`` — см. К-3.

PY-п.28 (паритет i18n-словаря фичи) добавлен в TASK-003 / AWP-05. РЕШЕНИЕ
ПЛАНА: ``03 §14.1`` относит п.28 к критерию AWP-04, но физически он пишется
вместе со словарём (пробел G-7), поэтому живёт здесь.

Кейсы контракта целей с ``section_id`` (PY-п.19, п.20, п.21, п.23) добавлены
в TASK-004 / AWP-02: ``section_id`` в ``Setting``/``SettingCreate``/
``SettingUpdate`` и семантика ``exclude_unset`` (§5.2, §5.3, AR-04).
PY-п.22 и ``except crud.SectionNotFoundError`` в роутере целей уезжают в
TASK-009 вместе с ``crud.SectionNotFoundError`` — РЕШЕНИЕ ПЛАНА.

HTTP-кейсы роутера секций (PY-п.4, п.8, п.9, п.10, п.11, п.14, п.15, п.17,
п.18, п.22, п.27) добавлены в TASK-009 / AWP-03 — см. классы ниже.
Кейсы порядка ``order_index`` (PY-п.12, п.13, п.16) добавлены в TASK-011
(AWP-03, часть c — проверки TSM-010), инвариантные и регрессионные
(PY-п.24, п.25, п.26) — в TASK-012 / AWP-04.

Итого в файле 29 тест-функций: они закрывают 28 нормативных пунктов
``03 §13.1`` — все, кроме п.29 и п.30, которые являются ОБНОВЛЕНИЯМИ
существующих тестов в ``test_migrations.py`` и ``test_db_guard.py`` (К-3).
Функций на одну больше, чем пунктов, потому что п.27 объявляет две функции
в одной строке (Р-31).

И-4: ``SCHEMA`` и ``_migrate()`` заморожены — новые объекты секций обязаны
жить только в append-only списке ``MIGRATIONS`` (PY-п.1, PY-п.2).

Примечание: pytest.ini задаёт asyncio_mode=auto, поэтому явный маркер
pytest.mark.asyncio на модуль не требуется (образец стиля — test_scenarios.py).
"""

import asyncio
import datetime
import inspect
import json
import pathlib
import re

import asyncpg
import httpx
import pytest_asyncio

from app import database, main, services
from app.routers import settings as settings_router


# --------------------------------------------------------------------------
# Вспомогательные
# --------------------------------------------------------------------------
def _migration_sql(version: int) -> str:
    """SQL версионированной миграции из append-only списка ``MIGRATIONS``."""
    for migration_version, _name, sql in database.MIGRATIONS:
        if migration_version == version:
            return sql
    raise AssertionError(f"миграция версии {version} отсутствует в MIGRATIONS")


async def _create_target(socket: str, url_match: str = "/ws/test") -> None:
    """Цель напрямую в ``settings`` (без ``section_id``)."""
    conn = await database.get_db()
    await conn.execute(
        "INSERT INTO settings (socket, url_match) VALUES ($1, $2)",
        socket,
        url_match,
    )


async def _create_rule(socket: str, new_value: str = "offline") -> int:
    """Правило цели в активном сценарии — сохранность ``scenario_rules``.

    Миграция 003 удалила таблицу rules: подмена живёт только в сценариях.
    Сценарий создаётся напрямую в БД и сразу активен, чтобы правило
    доезжало до payload ``/api/internal/rules`` (direction по умолчанию both).
    """
    conn = await database.get_db()
    scenario_id = await conn.fetchval(
        "INSERT INTO scenarios (name, socket, status) VALUES ($1, $2, 'active') RETURNING id",
        f"Правила {socket}",
        socket,
    )
    return await conn.fetchval(
        "INSERT INTO scenario_rules (scenario_id, order_index, rule_type, match_key, new_value) "
        "VALUES ($1, 0, 'set_key', 'status', $2) RETURNING id",
        scenario_id,
        new_value,
    )


async def _create_section(name: str, order_index: int = 0) -> int:
    """Секция напрямую в ``sections`` (CRUD-слой появляется в AWP-03)."""
    conn = await database.get_db()
    return await conn.fetchval(
        "INSERT INTO sections (name, order_index) VALUES ($1, $2) RETURNING id",
        name,
        order_index,
    )


async def _section_id_of(socket: str) -> int | None:
    """Текущее значение ``settings.section_id`` цели."""
    conn = await database.get_db()
    return await conn.fetchval("SELECT section_id FROM settings WHERE socket = $1", socket)


async def _bind_section(socket: str, section_id: int | None) -> None:
    """Привязка цели к секции напрямую (CRUD-слой секций появляется в AWP-03)."""
    conn = await database.get_db()
    await conn.execute(
        "UPDATE settings SET section_id = $1 WHERE socket = $2",
        section_id,
        socket,
    )


async def _target_row(socket: str) -> dict:
    """Строка цели из БД: сверка HTTP-ответа с фактическим состоянием (§5.3)."""
    conn = await database.get_db()
    row = await conn.fetchrow("SELECT * FROM settings WHERE socket = $1", socket)
    assert row is not None, f"цель «{socket}» исчезла из БД"
    return dict(row)


async def _put_setting(client, socket: str, body: dict) -> dict:
    """``PUT /api/settings/{socket}`` с ожидаемым 200 и телом-ответом."""
    resp = await client.put(f"/api/settings/{socket}", json=body)
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _sections_in_order() -> list[dict]:
    """Строки ``sections`` в серверном порядке ``ORDER BY order_index, id``.

    Прямой ``SELECT`` нужен там, где проверяется состояние БД, а не форма
    HTTP-ответа: транзакционность reorder (PY-п.16 е) и компакция после
    удаления (PY-п.13).
    """
    conn = await database.get_db()
    rows = await conn.fetch("SELECT id, name, order_index FROM sections ORDER BY order_index, id")
    return [dict(row) for row in rows]


async def _create_scenario(client, socket: str, name: str = "Scenario") -> dict:
    """Сценарий через ``POST /api/scenarios`` (образец — ``test_scenarios.py``).

    После миграции 003 (R-Q3) наличие сценария больше не блокирует удаление
    цели: ``DELETE /api/settings/{socket}`` каскадно удаляет её сценарии.
    """
    resp = await client.post(
        "/api/scenarios",
        json={
            "name": name,
            "description": "",
            "socket": socket,
            "rules": [
                {
                    "rule_type": "set_key",
                    "match_key": "status",
                    "match_value": None,
                    "new_value": "offline",
                    "value_type": "string",
                    "direction": "both",
                    "enabled": True,
                }
            ],
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _internal_rules(client) -> dict:
    """``GET /api/internal/rules`` с ожидаемым 200 (контракт аддона, И-3).

    Без явного заголовка токена — как в ``test_integration.py`` и ``test_api.py``:
    в тестах ``API_TOKEN`` не задан, аутентификация выключена.
    """
    resp = await client.get("/api/internal/rules")
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    assert isinstance(payload, dict), payload
    return payload


# --------------------------------------------------------------------------
# PY-п.1, PY-п.2: легаси-код схемы заморожен (И-4, BR-13)
# --------------------------------------------------------------------------
class TestLegacySchemaCodeFrozenForSections:
    async def test_schema_constant_has_no_section_objects(self):
        """PY-п.1: ``SCHEMA`` описывает только легаси-таблицы — объектов
        секций там нет (аналог существующего теста для сценариев)."""
        assert "section" not in database.SCHEMA.lower()

    async def test_migrate_function_has_no_section_objects(self):
        """PY-п.2: ``_migrate()`` не упоминает объекты секций — все новые
        объекты вводятся только версионированной миграцией 002."""
        source = inspect.getsource(database._migrate)
        assert "section" not in source.lower()


# --------------------------------------------------------------------------
# PY-п.3: DDL миграции 002 применился полностью (FR-S-1, BR-3, BR-10, BR-22)
# --------------------------------------------------------------------------
class TestMigration002Objects:
    async def test_objects_exist(self):
        """PY-п.3: после ``init_db()`` существуют таблица ``sections``, оба
        уникальных индекса, колонка ``settings.section_id`` (nullable,
        integer), FK с ``confdeltype = 'n'`` и индекс ``idx_settings_section``.
        """
        # fresh_db уже вызвал init_db().
        conn = await database.get_db()

        # Таблица sections.
        assert await conn.fetchval("SELECT to_regclass($1) IS NOT NULL", "sections")

        # Уникальные индексы sections — через pg_indexes (BR-10, BR-22, К-4).
        for index in ("uq_sections_name_lower", "uq_sections_order"):
            indexdef = await conn.fetchval(
                "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1",
                index,
            )
            assert indexdef is not None, f"индекс {index} не создан"
            assert "UNIQUE" in indexdef.upper(
            ), f"индекс {index} не уникальный"

        # Колонка settings.section_id: существует, nullable, тип integer.
        column = await conn.fetchrow(
            "SELECT is_nullable, data_type FROM information_schema.columns "
            "WHERE table_name = 'settings' AND column_name = 'section_id'"
        )
        assert column is not None, "колонка settings.section_id не создана"
        assert column["is_nullable"] == "YES", "section_id должна быть nullable (FR-S-2)"
        assert column["data_type"] == "integer"

        # FK settings_section_id_fkey: ON DELETE SET NULL, родитель — sections.
        # Каскадное удаление целей запрещено (BR-3, PD-03, AC-10).
        # confdeltype имеет внутренний тип "char", который asyncpg отдаёт как
        # bytes, — приводим к text, чтобы сравнение было с нормативным 'n'.
        fk = await conn.fetchrow(
            "SELECT confdeltype::text AS confdeltype, confrelid::regclass::text AS parent "
            "FROM pg_constraint "
            "WHERE conrelid = 'settings'::regclass AND contype = 'f' AND conname = $1",
            "settings_section_id_fkey",
        )
        assert fk is not None, "FK settings_section_id_fkey не создан"
        assert fk["confdeltype"] == "n", "ожидался ON DELETE SET NULL ('n')"
        assert fk["parent"] == "sections"

        # Индекс idx_settings_section.
        assert await conn.fetchval("SELECT to_regclass($1) IS NOT NULL", "idx_settings_section")


# --------------------------------------------------------------------------
# PY-п.5: реестр версий (BR-13, AC-26)
# --------------------------------------------------------------------------
class TestMigration002Registry:
    async def test_migration_002_registered_once(self):
        """PY-п.5: в ``schema_migrations`` ровно одна строка ``version = 2``,
        ``name = "sections"``; повторный ``init_db()`` не добавляет вторую."""
        conn = await database.get_db()
        rows = await conn.fetch("SELECT version, name FROM schema_migrations WHERE version = 2")
        assert len(rows) == 1
        assert rows[0]["name"] == "sections"

        await database.init_db()

        conn = await database.get_db()
        rows = await conn.fetch("SELECT version, name FROM schema_migrations WHERE version = 2")
        assert len(
            rows) == 1, "повторный init_db() продублировал запись о миграции 002"
        assert rows[0]["name"] == "sections"

        # MIGRATIONS append-only: прежние версии при этом не пострадали (И-14).
        # Список растёт с новыми миграциями: 004 — target_rename_cascade,
        # 005 — scenario_sections (секции сценариев), 006 — nested_sections.
        all_rows = await conn.fetch("SELECT version FROM schema_migrations")
        assert sorted(row["version"] for row in all_rows) == [1, 2, 3, 4, 5, 6]


# --------------------------------------------------------------------------
# PY-п.6: идемпотентность на заполненной БД (BR-13, PD-12, AC-25, AC-26)
# --------------------------------------------------------------------------
class TestMigration002Idempotency:
    async def test_migration_002_idempotent_on_populated_db(self):
        """PY-п.6: создать цель и секцию → выполнить SQL миграции 002 вручную
        второй раз → не падает, данные на месте, ``section_id`` сохранён;
        затем ``init_db()`` ещё раз → то же (AC-25, AC-26)."""
        conn = await database.get_db()
        await _create_target("WS1")
        section_id = await _create_section("Auth", order_index=0)
        await conn.execute(
            "UPDATE settings SET section_id = $1 WHERE socket = $2",
            section_id,
            "WS1",
        )

        # Второй прогон DDL вручную — в обход реестра версий. Именно его
        # гарантирует IF NOT EXISTS во всём DDL (BR-13).
        await conn.execute(_migration_sql(2))

        assert await conn.fetchval("SELECT COUNT(*) FROM sections") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM settings") == 1
        assert await _section_id_of("WS1") == section_id

        # Третий прогон — штатным механизмом (реестр версий + IF NOT EXISTS).
        await database.init_db()

        # Пул пересоздан в init_db(): берём заново (прежний закрыт).
        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM sections") == 1
        assert await conn.fetchval("SELECT COUNT(*) FROM settings") == 1
        assert await _section_id_of("WS1") == section_id
        assert await conn.fetchval("SELECT COUNT(*) FROM schema_migrations WHERE version = 2") == 1


# --------------------------------------------------------------------------
# PY-п.7: backfill отсутствует (PD-12, BR-14, AC-3)
# --------------------------------------------------------------------------
class TestNoBackfill:
    async def test_no_backfill_existing_targets_null(self):
        """PY-п.7: цель, вставленная напрямую в ``settings`` без
        ``section_id``, после миграции имеет ``section_id IS NULL`` (попадает
        в виртуальную группу «Без секции»), а её правила не тронуты."""
        conn = await database.get_db()
        await _create_target("Legacy WS")
        rule_id = await _create_rule("Legacy WS")
        # Секция существует — даже в этом случае backfill не выполняется.
        await _create_section("Auth", order_index=0)

        before = await conn.fetchrow(
            "SELECT rule_type, match_key, new_value, enabled, direction "
            "FROM scenario_rules WHERE id = $1",
            rule_id,
        )
        assert before is not None

        await conn.execute(_migration_sql(2))

        # section_id остался NULL — цель не «приписали» к существующей секции.
        assert await _section_id_of("Legacy WS") is None

        # Правило цели не изменено и не удалено.
        after = await conn.fetchrow(
            "SELECT rule_type, match_key, new_value, enabled, direction "
            "FROM scenario_rules WHERE id = $1",
            rule_id,
        )
        assert after is not None
        assert dict(after) == dict(before)
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_rules") == 1


# --------------------------------------------------------------------------
# PY-п.19, п.20, п.21, п.23: контракт целей с section_id (TASK-004, AWP-02)
# --------------------------------------------------------------------------
class TestSettingsContractWithSectionId:
    """``section_id`` в существующем контракте ``/api/settings`` (§4.7).

    И-1: PK цели — ``socket TEXT``, имя может содержать слэши; конвертер
    ``{socket:path}`` обязан остаться рабочим (PY-п.23).
    """

    async def test_settings_response_contains_section_id(self, client):
        """PY-п.19 (FR-S-20, AC-31): ``GET /api/settings`` отдаёт ключ
        ``section_id`` у каждой цели — ``null`` либо ``int``.

        Обязательное утверждение о механизме (AR-04): маршрут не объявляет
        модель ответа, поэтому поле приходит из сырого dict (``SELECT *`` в
        ``crud.list_settings``). Проверка «модель ``Setting`` сериализует
        поле» была бы вакуумной: модель в HTTP-контракте GET не участвует.
        """
        await _create_target("WS1")
        await _create_target("WS2")
        section_a = await _create_section("Auth", order_index=0)
        await _bind_section("WS2", section_a)

        resp = await client.get("/api/settings")
        assert resp.status_code == 200, resp.text
        rows = resp.json()
        assert len(rows) == 2

        by_socket = {row["socket"]: row for row in rows}
        for row in rows:
            assert "section_id" in row, f"у цели {row['socket']!r} нет ключа section_id"
            assert row["section_id"] is None or isinstance(
                row["section_id"], int)
        assert by_socket["WS1"]["section_id"] is None, "непривязанная цель отдаёт null"
        assert by_socket["WS2"]["section_id"] == section_a, "привязанная цель отдаёт id секции"

        # AR-04: механизм, а не вакуумная сериализация модели.
        assert "response_model" not in inspect.getsource(settings_router)

    async def test_update_setting_unset_vs_null(self, client):
        """PY-п.20 (AC-28, BR-12, PD-12, §5.3): четыре случая — «поле не
        прислано» отличается от «поле прислано как ``null``».

        Замена ``exclude_unset`` на ``exclude_none`` сломала бы случай (3):
        снятие привязки (основа DnD в «Без секции», FR-D-3) стало бы
        невыразимым через API. Каждый случай сверяется и по HTTP-ответу, и
        прямым ``SELECT``.
        """
        await _create_target("WS1")
        section_a = await _create_section("Auth", order_index=0)
        section_b = await _create_section("Billing", order_index=1)
        await _bind_section("WS1", section_a)

        # (1) Пустое тело: UPDATE пропускается, section_id не тронут.
        body = await _put_setting(client, "WS1", {})
        assert body["section_id"] == section_a
        row = await _target_row("WS1")
        assert row["section_id"] == section_a
        assert row["enabled"] is True
        assert row["url_match"] == "/ws/test"

        # (2) Патч другого поля: section_id не тронут (массовые ▶/⏸, §4.8).
        body = await _put_setting(client, "WS1", {"enabled": False})
        assert body["section_id"] == section_a
        row = await _target_row("WS1")
        assert row["section_id"] == section_a, "патч enabled не должен снимать привязку"
        assert row["enabled"] is False

        # (3) Явный null: привязка снята, прочие поля не изменились.
        body = await _put_setting(client, "WS1", {"section_id": None})
        assert body["section_id"] is None
        row = await _target_row("WS1")
        assert row["section_id"] is None, "явный null обязан снимать привязку (BR-12)"
        assert row["enabled"] is False
        assert row["url_match"] == "/ws/test"

        # (4) Явный int: привязка установлена, прочие поля не изменились.
        body = await _put_setting(client, "WS1", {"section_id": section_b})
        assert body["section_id"] == section_b
        row = await _target_row("WS1")
        assert row["section_id"] == section_b
        assert row["enabled"] is False
        assert row["url_match"] == "/ws/test"

    async def test_update_setting_ignores_unknown_fields(self, client, monkeypatch):
        """PY-п.21 (§5.3, §10.3): ``PUT {"unknown_field": 1, "enabled": true}``
        → 200, ``enabled`` изменён, SQL не содержит ``unknown_field``.

        Имена колонок попадают в f-string динамического UPDATE
        (``f"{k} = ${i}"``, §5.3), поэтому их источник обязан быть закрытым
        белым списком — полями ``SettingUpdate``. Pydantic отбрасывает лишние
        ключи JSON, значит инъекция через имя поля невозможна.
        """
        await _create_target("WS1")
        # Выключаем цель, чтобы изменение enabled в проверяемом PUT было видимым.
        await _put_setting(client, "WS1", {"enabled": False})

        recorded: list[str] = []
        pool_execute = asyncpg.Pool.execute

        async def _recording_execute(self, query, *args, **kwargs):
            recorded.append(query)
            return await pool_execute(self, query, *args, **kwargs)

        monkeypatch.setattr(asyncpg.Pool, "execute", _recording_execute)
        body = await _put_setting(client, "WS1", {"unknown_field": 1, "enabled": True})
        assert body["enabled"] is True

        updates = [q for q in recorded if q.lstrip(
        ).upper().startswith("UPDATE SETTINGS")]
        assert updates, "динамический UPDATE settings не выполнялся"
        for query in updates:
            assert "unknown_field" not in query, f"имя неизвестного поля попало в SQL: {query}"
            assert "section_id" not in query, "не присланное поле не должно попадать в UPDATE"

        row = await _target_row("WS1")
        assert row["enabled"] is True
        assert row["section_id"] is None

    async def test_settings_put_socket_with_slashes_still_works(self, client):
        """PY-п.23 (И-1, BR-1): цель ``socket = "ws/chat/v2"`` обновляется
        через ``PUT /api/settings/ws/chat/v2`` — конвертер ``{socket:path}``
        не сломан появлением ``section_id`` (и новым роутером ``{section_id}``).
        """
        await _create_target("ws/chat/v2")
        section_a = await _create_section("Auth", order_index=0)

        body = await _put_setting(client, "ws/chat/v2", {"section_id": section_a})
        assert body["socket"] == "ws/chat/v2"
        assert body["section_id"] == section_a
        assert await _section_id_of("ws/chat/v2") == section_a


# --------------------------------------------------------------------------
# PY-п.28: паритет i18n-словаря фичи (TASK-003, AWP-05, BR-21, PD-34, PR-09)
# --------------------------------------------------------------------------
# Единственный живой источник словаря — backend/static/modules/i18n.js.
# Мёртвый дубль backend/static/i18n.js не проверяется и не правится (долг Д-3):
# добавление ключей туда создало бы третий источник истины.
I18N_JS = pathlib.Path(__file__).resolve().parent.parent / \
    "static" / "modules" / "i18n.js"

# 74 нормативных ключа фичи: 65 из 01 §11 (33 section + 26 mass + 6 sort)
# плюс K1…K9 из 02 §13.2. Список ниже — спецификация: тест падает и при
# нехватке, и при появлении лишних ключей (AC-2 «не меньше, не больше»).
#
# Консолидация подмены (миграция 003, R-Q3): удаление цели каскадно, поэтому
# три ключа блокировки 409 (deleteConfirmBlocked / deleteAllBlocked /
# deletedBlocked) удалены из словаря и из этого списка — 29 mass → 26.
#
# Счётчик вынесен в константу: в прежней редакции число 75 было продублировано
# литералом в шести местах, и при добавлении K8/K9 (Р-46) они разъехались бы
# молча. Нормативным остаётся само число — оно сверяется и со списком ключей,
# и с фактическим словарём i18n.js.
FEATURE_I18N_KEY_COUNT = 74

FEATURE_SECTION_KEYS = (
    # 01 §11.1 — 33 ключа
    "targets.section.add",
    "targets.section.nameLabel",
    "targets.section.namePlaceholder",
    "targets.section.create",
    "targets.section.errEmptyName",
    "targets.section.errTooLong",
    "targets.section.errDuplicate",
    "targets.section.created",
    "targets.section.renameTitle",
    "targets.section.saveTitle",
    "targets.section.cancelTitle",
    "targets.section.renamed",
    "targets.section.deleteTitle",
    "targets.section.deleteConfirm",
    "targets.section.deleteConfirmEmpty",
    "targets.section.deletedReleased",
    "targets.section.deletedEmpty",
    "targets.section.moveUpTitle",
    "targets.section.moveDownTitle",
    "targets.section.addTargetTitle",
    "targets.section.count",
    "targets.section.none",
    "targets.section.noneOption",
    "targets.section.colName",
    "targets.section.selectTitle",
    "targets.section.selectAllAria",
    "targets.section.dragHandleTitle",
    "targets.section.dropHint",
    "targets.section.dropHintNone",
    "targets.section.moved",
    "targets.section.unmoved",
    "targets.section.empty",
    "targets.section.noneEmpty",
    # 02 §13.2 — K2, K5, K6, K7
    "targets.section.dragKbdHint",
    "targets.section.addTitle",
    "targets.section.nameCounterTitle",
    "targets.section.formTitle",
    # 02 §13.2 — K8, K9 (Р-46, TASK-017 AC-4): классификация отказа
    # перемещения цели. Без них toast показывал бы сырой серверный `detail`,
    # поскольку api() бросает `new Error(detail)`.
    "targets.section.moveErrGone",
    "targets.section.moveErrNoSection",
)

FEATURE_MASS_KEYS = (
    # 01 §11.2 — 26 ключей (включая 3 ключа составления {names}, PD-34)
    "targets.mass.selectedCount",
    "targets.mass.inProgress",
    "targets.mass.enable",
    "targets.mass.disable",
    "targets.mass.delete",
    "targets.mass.clear",
    "targets.mass.enableTitle",
    "targets.mass.disableTitle",
    "targets.mass.deleteTitle",
    "targets.mass.selectRowAria",
    "targets.mass.selectAllAria",
    "targets.mass.enableConfirm",
    "targets.mass.disableConfirm",
    "targets.mass.deleteConfirm",
    "targets.mass.enabled",
    "targets.mass.enabledWithConflicts",
    "targets.mass.disabled",
    "targets.mass.enableFailed",
    "targets.mass.disableFailed",
    "targets.mass.deletedAll",
    "targets.mass.deletedFailed",
    "targets.mass.moreNames",
    "targets.mass.nameQuoted",
    "targets.mass.namesTwo",
    "targets.mass.namesMore",
    "targets.mass.noSelection",
    # 02 §13.2 — K4
    "targets.mass.panelAria",
)

FEATURE_SORT_KEYS = (
    # 01 §11.3 — 6 ключей
    "targets.sort.ascMark",
    "targets.sort.descMark",
    "targets.sort.byKind",
    "targets.sort.byName",
    "targets.sort.byUrl",
    "targets.sort.byStatus",
    # 02 §13.2 — K1
    "targets.sort.a11yName",
)

# 02 §13.2 — K3 (единственный ключ фичи вне префиксов section/mass/sort).
FEATURE_OTHER_KEYS = ("targets.draftHint",)

FEATURE_I18N_KEYS = (
    *FEATURE_SECTION_KEYS,
    *FEATURE_MASS_KEYS,
    *FEATURE_SORT_KEYS,
    *FEATURE_OTHER_KEYS,
)

# Запись словаря: ``"ключ": "значение"``, обе части — JS-строки в двойных
# кавычках с возможным экранированием (\" и \\). Парсим текстом, БЕЗ Node.
_I18N_ENTRY_RE = re.compile(
    r'^[ \t]*"((?:[^"\\]|\\.)*)"[ \t]*:[ \t]*"((?:[^"\\]|\\.)*)"',
    re.MULTILINE,
)
# Корректный плейсхолдер {идентификатор} и отдельно — его имя.
_PLACEHOLDER_RE = re.compile(r"\{([A-Za-z_][A-Za-z0-9_]*)\}")
_PLACEHOLDER_NAME_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
# Экранирующие последовательности JS-строки.
_JS_ESCAPES = {"n": "\n", "t": "\t", "r": "\r", "b": "\b", "f": "\f"}
_ANY_ESCAPE_RE = re.compile(r"\\(.)")


def _unescape_js(raw: str) -> str:
    """Значение JS-строки в двойных кавычках: ``\\\"`` → ``\"``, ``\\\\`` → ``\\``."""
    return _ANY_ESCAPE_RE.sub(lambda m: _JS_ESCAPES.get(m.group(1), m.group(1)), raw)


def _lang_dict(source: str, lang: str) -> dict[str, str]:
    """Словарь языка из ``const I18N = { ru: {...}, en: {...} }``.

    Границы блока — строка ``  <lang>: {`` и закрывающая ``  },`` с отступом
    в два пробела: записи словаря и комментарии имеют отступ в четыре пробела,
    поэтому такое завершение встречается только на границе объекта языка.
    """
    start = source.find(f"\n  {lang}: {{")
    assert start >= 0, f"в i18n.js не найден объект языка «{lang}»"
    end = source.find("\n  },", start)
    assert end > start, f"в i18n.js не найдено завершение объекта языка «{lang}»"

    entries = _I18N_ENTRY_RE.findall(source[start:end])
    keys = [key for key, _ in entries]
    duplicates = sorted({key for key in keys if keys.count(key) > 1})
    assert not duplicates, f"в словаре «{lang}» есть дубликаты ключей: {duplicates}"
    assert keys, f"словарь «{lang}» распарсен пустым — регулярка не подошла к формату"
    return {key: _unescape_js(value) for key, value in entries}


def _placeholders(value: str) -> set[str]:
    """Набор имён плейсхолдеров ``{…}`` в значении."""
    return set(_PLACEHOLDER_RE.findall(value))


def _malformed_placeholders(value: str) -> list[str]:
    """Фрагменты с незакрытой «{», искажённым именем или одинокой «}».

    Проверка AC-4: переключение языка не должно показывать «сырой» текст
    вроде ``{name`` — такие скобки ``t()`` не подставит.
    """
    problems: list[str] = []
    rest = value
    while (opened := rest.find("{")) >= 0:
        closed = rest.find("}", opened)
        if closed < 0:
            problems.append(rest[opened:])
            return problems
        if not _PLACEHOLDER_NAME_RE.fullmatch(rest[opened + 1: closed]):
            problems.append(rest[opened: closed + 1])
        rest = rest[closed + 1:]
    if (stray := rest.find("}")) >= 0:
        problems.append(rest[stray:])
    return problems


class TestI18nKeyParity:
    async def test_i18n_key_parity(self):
        """PY-п.28: множества ключей ``ru`` и ``en`` равны, все нормативные ключи
        фичи (``FEATURE_I18N_KEY_COUNT``) присутствуют в обоих языках, значения
        непустые, наборы ``{…}``-плейсхолдеров идентичны.

        Парсинг текстовый (регуляркой), БЕЗ Node: проверка словаря не должна
        зависеть от окружения фронтенда (И-7).
        """
        source = I18N_JS.read_text(encoding="utf-8")
        ru = _lang_dict(source, "ru")
        en = _lang_dict(source, "en")
        dicts = (("ru", ru), ("en", en))

        # (а) Множества ключей языков равны: ни одного «только RU»/«только EN».
        only_ru = sorted(set(ru) - set(en))
        only_en = sorted(set(en) - set(ru))
        assert not only_ru and not only_en, f"только в ru: {only_ru}; только в en: {only_en}"

        # (б) Ровно FEATURE_I18N_KEY_COUNT ключей фичи — не меньше и не больше (AC-2).
        assert len(FEATURE_I18N_KEYS) == FEATURE_I18N_KEY_COUNT, (
            f"нормативный список ключей фичи != {FEATURE_I18N_KEY_COUNT}"
        )
        assert len(set(FEATURE_I18N_KEYS)) == FEATURE_I18N_KEY_COUNT, (
            "в нормативном списке ключей есть дубликаты"
        )
        for lang, dictionary in dicts:
            missing = [
                key for key in FEATURE_I18N_KEYS if key not in dictionary]
            assert not missing, f"в «{lang}» отсутствуют ключи фичи: {missing}"

        # (в) Значения всех нормативных ключей — непустые строки в обоих языках.
        for lang, dictionary in dicts:
            empty = [
                key for key in FEATURE_I18N_KEYS if not dictionary[key].strip()]
            assert not empty, f"в «{lang}» пустые значения у ключей: {empty}"

        # (г) Наборы плейсхолдеров идентичны в ru и en — для ВСЕХ ключей
        # словаря, а не только новых: t(key, params) подставляет один и тот же
        # набор параметров независимо от языка (PY-п.28, BR-21).
        mismatched = [
            (key, sorted(_placeholders(ru[key])),
             sorted(_placeholders(en[key])))
            for key in sorted(set(ru) & set(en))
            if _placeholders(ru[key]) != _placeholders(en[key])
        ]
        assert not mismatched, f"плейсхолдеры ru/en расходятся (ключ, ru, en): {mismatched}"

        # AC-4: нет незакрытых или искажённых плейсхолдеров. Проверка ограничена
        # ключами фичи: среди существующих есть значения, где фигурные скобки —
        # часть текста, а не плейсхолдер (form.bodyPh — пример JSON).
        malformed = [
            (lang, key, problems)
            for lang, dictionary in dicts
            for key in FEATURE_I18N_KEYS
            if (problems := _malformed_placeholders(dictionary[key]))
        ]
        assert not malformed, f"незакрытые плейсхолдеры (язык, ключ, фрагменты): {malformed}"

        # (д) PR-09 / PD-34: targets.mass.namesMore и targets.mass.moreNames —
        # ДВА разных ключа. Глиф «+» приходит только из словаря: {more} в
        # namesMore — готовая строка moreNames, а не число. Это единственный
        # допустимый способ сборки {names} без конкатенации на клиенте (BR-21).
        assert "targets.mass.namesMore" in FEATURE_I18N_KEYS
        assert "targets.mass.moreNames" in FEATURE_I18N_KEYS
        for lang, dictionary in dicts:
            assert dictionary["targets.mass.moreNames"] == "+{k}", f"{lang}: moreNames"
            assert dictionary["targets.mass.namesMore"] == "{two} {more}", f"{lang}: namesMore"
            assert dictionary["targets.mass.namesTwo"] == "{a}, {b}", f"{lang}: namesTwo"
            assert _placeholders(
                dictionary["targets.mass.nameQuoted"]) == {"name"}
        # Стиль речи (01 §11, 02 §13.4): «ёлочки» в RU, прямые кавычки в EN.
        assert ru["targets.mass.nameQuoted"] == "«{name}»"
        assert en["targets.mass.nameQuoted"] == '"{name}"'


# --------------------------------------------------------------------------
# PY-п.4, п.8, п.9, п.10, п.11, п.14, п.15, п.17, п.18: HTTP-контракт роутера
# секций (TASK-009 / AWP-03; арх. §4.1—§4.6, §6.1, §13.1)
# --------------------------------------------------------------------------
class TestSectionsHttpContract:
    """Кейсы идут через фикстуру ``client``: API_TOKEN не задан, auth выключен.

    Общее для всех доменных ошибок (FR-S-7): ``detail`` — СТРОКА, а не массив
    Pydantic-валидации. Именно поэтому валидация имени живёт в
    ``crud.validate_section_name``, а не в ``Field(min_length=...)`` (К-1,
    TSM-009).
    """

    async def test_list_sections_shape_and_order(self, client):
        """PY-п.4 (FR-S-22, AC-22): форма и порядок ``GET /api/sections``."""
        # Пустая БД — всегда МАССИВ, а не null: AC-3/BR-20 опираются на [].
        empty = await client.get("/api/sections")
        assert empty.status_code == 200, empty.text
        assert empty.json() == []

        # Создаём «вразнобой», чтобы порядок задавал ORDER BY, а не порядок INSERT.
        third = await _create_section("Third", order_index=2)
        first = await _create_section("First", order_index=0)
        second = await _create_section("Second", order_index=1)

        resp = await client.get("/api/sections")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert isinstance(body, list)
        # Порядок строго ORDER BY order_index, id. Вторая часть (id) при уникальном
        # uq_sections_order недостижима: order_index не может дублироваться.
        assert [s["id"] for s in body] == [first, second, third]
        assert [s["order_index"] for s in body] == [0, 1, 2]
        for section in body:
            # Ключи РОВНО {id, name, order_index, parent_id, created_at} — без «лишних» колонок.
            assert set(section) == {"id", "name",
                                    "order_index", "parent_id", "created_at"}
            assert isinstance(section["id"], int)
            assert isinstance(section["name"], str)
            assert isinstance(section["order_index"], int)
            # created_at — ISO-строка: row_to_dict приводит datetime к isoformat().
            assert isinstance(section["created_at"], str)
            datetime.datetime.fromisoformat(section["created_at"])

    async def test_create_appends_to_end(self, client):
        """PY-п.11 (BR-15, FR-S-8, AC-7): новая секция всегда попадает в конец."""
        created_ids = []
        for expected_index, name in enumerate(("One", "Two", "Three")):
            resp = await client.post("/api/sections", json={"name": name})
            assert resp.status_code == 200, resp.text
            body = resp.json()
            assert body["name"] == name
            assert body["order_index"] == expected_index
            created_ids.append(body["id"])

        listed = await client.get("/api/sections")
        assert listed.status_code == 200, listed.text
        sections = listed.json()
        assert [s["id"] for s in sections] == created_ids
        assert [s["order_index"] for s in sections] == [0, 1, 2]

    async def test_duplicate_name_case_insensitive_409(self, client):
        """PY-п.9 (BR-10, FR-S-6.3, FR-S-7, AC-6): уникальность lower(btrim(name))."""
        created = await client.post("/api/sections", json={"name": "Auth"})
        assert created.status_code == 200, created.text

        # «Auth», «auth», «AUTH» и « AUTH » — ОДНО имя (AC-6).
        for duplicate in ("auth", "AUTH", " AUTH "):
            resp = await client.post("/api/sections", json={"name": duplicate})
            assert resp.status_code == 409, f"{duplicate!r}: {resp.text}"
            detail = resp.json()["detail"]
            assert isinstance(detail, str), resp.json()
            assert detail == "section name already exists"

        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM sections") == 1

    async def test_name_invalid_422(self, client):
        """PY-п.10 (FR-S-6.1, FR-S-6.2, FR-S-7, К-5): валидация имени секции."""
        too_long = "ы" * 61  # 61 кодовая точка: граница «строго больше 60»
        for invalid in ("", "   ", "\t\n", too_long, "a\x00b", "a\x1fb"):
            resp = await client.post("/api/sections", json={"name": invalid})
            assert resp.status_code == 422, f"{invalid!r}: {resp.text}"
            detail = resp.json()["detail"]
            assert isinstance(detail, str), resp.json()
            assert detail == "section name is invalid"

        # 60 кодовых точек — граница включительно.
        ok_60 = await client.post("/api/sections", json={"name": "ы" * 60})
        assert ok_60.status_code == 200, ok_60.text
        assert ok_60.json()["name"] == "ы" * 60

        # trim выполняется на сервере (арх. §4.3): в ответе уже нормализованное имя.
        trimmed = await client.post("/api/sections", json={"name": " Auth "})
        assert trimmed.status_code == 200, trimmed.text
        assert trimmed.json()["name"] == "Auth"

        # Отдельный кейс: 60 emoji (по 2 UTF-16-единицы) принимаются, потому что
        # лимит задан в КОДОВЫХ ТОЧКАХ. Клиентский s.length дал бы 120 — поэтому
        # зеркальная предпроверка validateSectionName обязана считать [...s].length.
        emoji = "\U0001f642" * 60
        assert len(emoji) == 60  # кодовые точки
        assert len(emoji.encode("utf-16-le")) // 2 == 120  # UTF-16-единицы
        emoji_resp = await client.post("/api/sections", json={"name": emoji})
        assert emoji_resp.status_code == 200, emoji_resp.text
        assert emoji_resp.json()["name"] == emoji

    async def test_section_not_found_404(self, client):
        """PY-п.14 (FR-S-23, AC-23): несуществующий id → 404 со строковым detail."""
        renamed = await client.put("/api/sections/999999", json={"name": "X"})
        assert renamed.status_code == 404, renamed.text
        assert renamed.json()["detail"] == "section not found"

        deleted = await client.delete("/api/sections/999999")
        assert deleted.status_code == 404, deleted.text
        assert deleted.json()["detail"] == "section not found"

    async def test_reorder_route_is_not_shadowed(self, client):
        """PY-п.15 (BR-17, арх. §4.1): PUT /reorder объявлен РАНЬШЕ /{section_id}."""
        first = await _create_section("First", order_index=0)
        second = await _create_section("Second", order_index=1)

        ok = await client.put("/api/sections/reorder", json={"order": [second, first]})
        # НЕ 422 «reorder is not a valid integer» — статический маршрут достигнут.
        assert ok.status_code == 200, ok.text
        body = ok.json()
        assert isinstance(body, list)
        assert [s["id"] for s in body] == [second, first]
        assert [s["order_index"] for s in body] == [0, 1]

        # Невалидное тело → 422 с МАССИВНЫМ detail Pydantic, а не 404 и не
        # строковая доменная ошибка: доказывает, что запрос не ушёл в {section_id}.
        for invalid_body in ({"nope": 1}, {}, {"order": ["x"]}):
            bad = await client.put("/api/sections/reorder", json=invalid_body)
            assert bad.status_code == 422, f"{invalid_body}: {bad.text}"
            assert isinstance(bad.json()["detail"], list), bad.json()

    async def test_rename_section_preserves_target_links(self, client):
        """PY-п.17 (FR-S-10, AC-8): переименование не трогает привязки и порядок."""
        section_id = await _create_section("Old", order_index=0)
        other = await _create_section("Other", order_index=1)
        await _create_target("WS1")
        await _create_target("WS2")
        await _bind_section("WS1", section_id)
        await _bind_section("WS2", section_id)

        resp = await client.put(f"/api/sections/{section_id}", json={"name": "New"})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["id"] == section_id  # тот же ресурс, id не меняется
        assert body["name"] == "New"
        assert body["order_index"] == 0  # порядок не изменился

        # Обе цели по-прежнему привязаны к той же секции.
        assert await _section_id_of("WS1") == section_id
        assert await _section_id_of("WS2") == section_id

        listed = (await client.get("/api/sections")).json()
        assert [s["id"] for s in listed] == [section_id, other]

    async def test_rename_section_conflict_409(self, client):
        """PY-п.18 (BR-10): чужое имя → 409; своё собственное → 200 (no-op)."""
        own = await _create_section("Auth", order_index=0)
        other = await _create_section("Payments", order_index=1)

        for conflicting in ("Auth", "auth", " AUTH "):
            resp = await client.put(f"/api/sections/{other}", json={"name": conflicting})
            assert resp.status_code == 409, f"{conflicting!r}: {resp.text}"
            detail = resp.json()["detail"]
            assert isinstance(detail, str), resp.json()
            assert detail == "section name already exists"

        # Переименование в своё собственное имя — не конфликт: PostgreSQL не
        # считает обновляемую строку конфликтующей сама с собой (no-op → 200).
        same = await client.put(f"/api/sections/{own}", json={"name": "Auth"})
        assert same.status_code == 200, same.text
        assert same.json()["id"] == own
        assert same.json()["name"] == "Auth"

    async def test_delete_section_releases_targets(self, client):
        """PY-п.8 (BR-3, PD-03, FR-S-11, AC-10): FK ON DELETE SET NULL."""
        section_id = await _create_section("Miners", order_index=0)
        await _create_target("WS1")
        await _create_target("WS2")
        rule_first = await _create_rule("WS1")
        rule_second = await _create_rule("WS2", new_value="blocked")
        await _bind_section("WS1", section_id)
        await _bind_section("WS2", section_id)

        resp = await client.delete(f"/api/sections/{section_id}")
        assert resp.status_code == 200, resp.text
        # Форма ответа — PD-03: released нужен клиенту для выбора текста toast
        # (deletedReleased vs deletedEmpty).
        assert resp.json() == {"ok": True, "released": 2}

        # Обе цели существуют и освобождены.
        for socket in ("WS1", "WS2"):
            row = await _target_row(socket)
            assert row["section_id"] is None
            assert row["url_match"] == "/ws/test"

        # Их правила целы: удаление секции не касается ни целей, ни правил (BR-3).
        conn = await database.get_db()
        rows = await conn.fetch("SELECT id FROM scenario_rules ORDER BY id")
        assert [r["id"] for r in rows] == sorted([rule_first, rule_second])

        # Удалённой секции в списке нет.
        listed = (await client.get("/api/sections")).json()
        assert section_id not in [s["id"] for s in listed]


# --------------------------------------------------------------------------
# PY-п.22: неизвестная секция в теле settings → 422 (TASK-009, Р-24, арх. §4.7)
# --------------------------------------------------------------------------
class TestSettingsUnknownSectionReference:
    async def test_create_setting_with_unknown_section_422(self, client):
        """PY-п.22 (BR-12, PD-23, арх. §4.7).

        422, а не 404: ресурс пути — цель (settings), а отсутствующая секция —
        ошибка валидации ТЕЛА. Признак даёт crud: ForeignKeyViolationError →
        SectionNotFoundError; маппинг в роутере целей добавлен в TASK-009.
        """
        created = await client.post(
            "/api/settings",
            json={"socket": "s1", "url_match": "/ws/s1", "section_id": 999999},
        )
        assert created.status_code == 422, created.text
        detail = created.json()["detail"]
        assert isinstance(detail, str), created.json()
        assert detail == "section not found"

        # «Полусозданной» строки нет: INSERT отклонён целиком (FK), а не частично.
        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM settings WHERE socket = 's1'") == 0

        # PUT с неизвестной секцией → 422, цель не изменилась (PD-23).
        await _create_target("s1", url_match="/ws/s1")
        section_id = await _create_section("Real", order_index=0)
        await _bind_section("s1", section_id)

        updated = await client.put("/api/settings/s1", json={"section_id": 999999})
        assert updated.status_code == 422, updated.text
        assert updated.json()["detail"] == "section not found"

        row = await _target_row("s1")
        assert row["section_id"] == section_id  # привязка НЕ сброшена
        assert row["url_match"] == "/ws/s1"


# --------------------------------------------------------------------------
# PY-п.27: auth и неизменность _AUTH_EXEMPT_PREFIXES (И-8, BR-18, PD-24, AC-29)
# --------------------------------------------------------------------------
_SECTIONS_API_TOKEN = "test-secret-token"

# Canary-литерал из арх. §10.1 (перепроверен чтением backend/app/main.py:53-62).
# РОВНО 8 записей; /api/version и /api/changelog добавлены параллельной фичей
# владельца «журнал изменений» (AR-02 — не трогать).
_AUTH_EXEMPT_PREFIXES_CANARY = (
    "/api/health",
    "/api/help",
    "/api/version",
    "/api/changelog",
    "/api/demo/payload",
    "/static",
    "/ws",
    "/favicon.ico",
)


class TestSectionsAuth:
    """PY-п.27. Паттерн monkeypatch'а токена — test_scenarios.py::TestScenarioAuth."""

    @pytest_asyncio.fixture
    async def auth_client(self):
        """Клиент с включённой аутентификацией (временно заданный API_TOKEN)."""
        original_api_token = main.API_TOKEN
        main.API_TOKEN = _SECTIONS_API_TOKEN
        try:
            transport = httpx.ASGITransport(app=main.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
                yield c
        finally:
            main.API_TOKEN = original_api_token

    async def test_sections_require_auth(self, auth_client):
        """Все 5 эндпоинтов ``/api/sections*`` защищены общим ``auth_middleware``.

        ``/api/sections`` НЕ добавлен в ``_AUTH_EXEMPT_PREFIXES`` и попадает под
        правило ``path.startswith("/api")`` автоматически (BR-18, PD-24, AC-29).
        """
        section_id = await _create_section("Auth", order_index=0)
        wrong_headers = {"Authorization": "Bearer wrong-token"}

        # 401 проверяется ДО успешных вызовов: middleware отклоняет запрос до
        # хендлера, поэтому состояние БД не меняется и порядок вызовов не важен.
        calls = (
            ("get", "/api/sections", None),
            ("post", "/api/sections", {"name": "Payments"}),
            ("put", "/api/sections/reorder", {"order": [section_id]}),
            ("put", f"/api/sections/{section_id}", {"name": "Renamed"}),
            ("delete", f"/api/sections/{section_id}", None),
        )
        for method, path, payload in calls:
            request = getattr(auth_client, method)
            kwargs = {"json": payload} if payload is not None else {}
            label = f"{method.upper()} {path}"

            anonymous = await request(path, **kwargs)
            assert anonymous.status_code == 401, f"{label}: {anonymous.text}"
            assert anonymous.json() == {"detail": "unauthorized"}

            bad_token = await request(path, headers=wrong_headers, **kwargs)
            assert bad_token.status_code == 401, f"{label} (неверный токен): {bad_token.text}"
            assert bad_token.json() == {"detail": "unauthorized"}

        # С верным токеном — 200 (согласно §4.3 и AR-11: 200 и для reorder, и для
        # DELETE; вариант «200/201» из ранней редакции устранён). Порядок вызовов
        # подобран так, чтобы каждый следующий оставался валидным по состоянию БД.
        headers = {"Authorization": f"Bearer {_SECTIONS_API_TOKEN}"}

        listed = await auth_client.get("/api/sections", headers=headers)
        assert listed.status_code == 200, listed.text
        assert [s["id"] for s in listed.json()] == [section_id]

        created = await auth_client.post(
            "/api/sections", json={"name": "Payments"}, headers=headers
        )
        assert created.status_code == 200, created.text
        payments_id = created.json()["id"]

        reordered = await auth_client.put(
            "/api/sections/reorder",
            json={"order": [payments_id, section_id]},  # полный список всех id
            headers=headers,
        )
        assert reordered.status_code == 200, reordered.text
        assert [s["id"] for s in reordered.json()] == [payments_id, section_id]

        renamed = await auth_client.put(
            f"/api/sections/{section_id}", json={"name": "Renamed"}, headers=headers
        )
        assert renamed.status_code == 200, renamed.text
        assert renamed.json()["name"] == "Renamed"

        deleted = await auth_client.delete(f"/api/sections/{section_id}", headers=headers)
        assert deleted.status_code == 200, deleted.text
        assert deleted.json() == {"ok": True, "released": 0}

    async def test_auth_exempt_prefixes_unchanged(self):
        """Вторая часть PY-п.27 (AR-10): exempt-список не расширен секциями."""
        # ОСНОВНОЕ утверждение (AR-10): ни один exempt-префикс не про «секции».
        # Именно оно носит требование BR-18/PD-24/AC-29 по существу и не ломается
        # при легитимном добавлении нового exempt-маршрута другой фичей.
        assert not any("section" in p for p in main._AUTH_EXEMPT_PREFIXES)

        # CANARY: точный состав кортежа (8 записей, литерал — арх. §10.1).
        # ⚠ Падение этого сравнения при легитимном добавлении нового
        # exempt-маршрута ОЖИДАЕМО и требует осознанного обновления списка
        # _AUTH_EXEMPT_PREFIXES_CANARY выше. Носителем требования BR-18 canary
        # НЕ является — он лишь ловит незаметное расширение списка.
        assert len(main._AUTH_EXEMPT_PREFIXES) == 8
        assert main._AUTH_EXEMPT_PREFIXES == _AUTH_EXEMPT_PREFIXES_CANARY


# --------------------------------------------------------------------------
# PY-п.12, п.13, п.16: порядок order_index — конкурентное создание, компакция,
# транзакционность reorder (TASK-011 / AWP-03 часть c; TSM-010, К-4, AR-05)
# --------------------------------------------------------------------------
# РОВНО 5 одновременных запросов, не больше (TASK-011, «Ограничения и запреты»):
# пул asyncpg ограничен max_size=10 (03 §4.8 арг. 4), поэтому при большем числе
# тест начал бы ловить исчерпание пула, а не ретрай на uq_sections_order.
_CONCURRENT_CREATE_COUNT = 5


class TestSectionOrderIndex:
    """Самое хрупкое место слоя данных — уникальность ``order_index`` (BR-22).

    Цена индекса ``uq_sections_order`` (К-4) — два механизма из ``03 §6.4``,
    каждый со своей проверкой: ограниченный ретрай INSERT'а при гонке
    (``crud._SECTION_INSERT_ATTEMPTS``, PY-п.12) и двухфазная перенумерация
    через заведомо свободную отрицательную область (``_compact_order_index``,
    PY-п.13; ``reorder_sections``, PY-п.16).
    """

    async def test_order_unique_after_concurrent_create(self, client):
        """PY-п.12 (BR-22, TSM-010, И-13): ``asyncio.gather`` из 5 одновременных
        ``POST`` с разными именами → все 200, ``order_index`` — перестановка
        ``0..4`` без дублей.

        Проверяется ограниченный ретрай при ``asyncpg.UniqueViolationError`` на
        ``uq_sections_order``: параллельные ``create_section`` вычисляют один и
        тот же ``MAX(order_index) + 1``, поэтому конфликт уникальности порядка
        здесь не исключение, а штатная ситуация. Имена намеренно разные — иначе
        сработал бы ``uq_sections_name_lower`` (409), и гонка порядка не
        состоялась бы вовсе.
        """
        names = [f"Concurrent {i}" for i in range(_CONCURRENT_CREATE_COUNT)]
        responses = await asyncio.gather(
            *(client.post("/api/sections", json={"name": name}) for name in names)
        )
        for name, resp in zip(names, responses, strict=True):
            assert resp.status_code == 200, f"{name}: {resp.text}"

        rows = await _sections_in_order()
        indexes = [row["order_index"] for row in rows]
        # Перестановка 0..4: ни пропуска, ни дубля. Дубль означал бы, что индекс
        # не сработал, пропуск — что часть INSERT'ов потеряна, а 500 вместо 200
        # — что ретрай исчерпан (дефект crud.create_section, а не теста).
        assert len(rows) == _CONCURRENT_CREATE_COUNT, rows
        assert sorted(indexes) == list(
            range(_CONCURRENT_CREATE_COUNT)), indexes
        assert len(
            set(indexes)) == _CONCURRENT_CREATE_COUNT, f"дубли order_index: {indexes}"
        # Все 5 секций созданы (по именам), а не «4 созданы, одна потеряна».
        assert sorted(row["name"] for row in rows) == sorted(names)

        # HTTP-список согласован с БД: порядок и непрерывность видны клиенту
        # (FR-S-12, AC-22) без дополнительных запросов.
        listed = (await client.get("/api/sections")).json()
        assert [s["order_index"]
                for s in listed] == list(range(_CONCURRENT_CREATE_COUNT))
        assert len({s["id"] for s in listed}) == _CONCURRENT_CREATE_COUNT

    async def test_delete_section_compacts_order(self, client):
        """PY-п.13 (FR-S-24, AC-12, И-13): 3 секции с ``order_index 0,1,2`` →
        удалить среднюю → оставшиеся имеют ``0,1`` (а не ``0,2``), относительный
        порядок сохранён."""
        first = await _create_section("First", order_index=0)
        middle = await _create_section("Middle", order_index=1)
        third = await _create_section("Third", order_index=2)

        resp = await client.delete(f"/api/sections/{middle}")
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"ok": True, "released": 0}

        rows = await _sections_in_order()
        assert [row["id"] for row in rows] == [
            first, third], "относительный порядок нарушен"
        # Компакция обязательна: «0, 2» означало бы, что _compact_order_index не
        # вызван, и порядок перестал бы быть перестановкой 0..N-1 (BR-22, К-4).
        assert [row["order_index"] for row in rows] == [0, 1]

        # HTTP-список отражает то же состояние (FR-S-12, PD-22).
        listed = (await client.get("/api/sections")).json()
        assert [s["id"] for s in listed] == [first, third]
        assert [s["order_index"] for s in listed] == [0, 1]

        # Новая секция снова занимает конец списка: «дыра» от удалённой не
        # ломает правило BR-15 (PY-п.11) и не приводит к дублю order_index.
        created = await client.post("/api/sections", json={"name": "Fourth"})
        assert created.status_code == 200, created.text
        assert created.json()["order_index"] == 2

    async def test_reorder_cases(self, client):
        """PY-п.16 (BR-15, BR-16, FR-S-13, PD-04, AC-12, AC-24): все 7 случаев
        (а)–(ж) в одном тесте.

        Критичны случаи (д) и (ж) ВМЕСТЕ (AR-05): валидируется не пустота
        массива, а его соответствие множеству существующих ``id`` — формула
        ``len(order) != len(ids) or set(order) != ids`` из ``03 §6.4``. Guard
        «``if not order``» сделал бы (д) непроходимым, а реализацию без него —
        неотличимой от корректной по одному лишь случаю (ж).
        """
        # (д) Пустой список при 0 секций → 200 ``[]``: точная перестановка
        # пустого множества. Проверяется ДО создания секций — дальше тот же
        # запрос попадает в случай (ж).
        empty_db = await client.put("/api/sections/reorder", json={"order": []})
        assert empty_db.status_code == 200, empty_db.text
        assert empty_db.json() == []

        a = await _create_section("A", order_index=0)
        b = await _create_section("B", order_index=1)
        c = await _create_section("C", order_index=2)

        # (а) Валидная перестановка [2,0,1] → 200. Ответ — ПОЛНЫЙ список секций
        # в новом порядке с перенумерованными ``order_index`` 0,1,2: клиент
        # перерисовывается из ответа, отдельный GET не нужен (PD-22, AR-11).
        ok = await client.put("/api/sections/reorder", json={"order": [c, a, b]})
        assert ok.status_code == 200, ok.text
        body = ok.json()
        assert [s["id"] for s in body] == [c, a, b]
        assert [s["order_index"] for s in body] == [0, 1, 2]
        for section in body:
            assert set(section) == {"id", "name",
                                    "order_index", "parent_id", "created_at"}
        expected = [(c, 0), (a, 1), (b, 2)]
        assert [(row["id"], row["order_index"]) for row in await _sections_in_order()] == expected

        # (б) Не-перестановка [0,0,1] — дубль id: 3 элемента при 3 секциях, но
        #     множество не совпадает. (в) Неполный список [0,1] при 3 секциях.
        # (г) Неизвестный id → 422, а не 404: ресурс пути здесь — не секция, а
        #     чужой id в теле является ошибкой валидации (PD-23, 03 §4.4).
        # (ж) Пустой список при N > 0 → 422 (AR-05).
        invalid_orders = (
            ("б: дубль id", [a, a, b]),
            ("в: неполный список", [c, a]),
            ("г: неизвестный id", [c, a, 999999]),
            ("ж: пустой при N > 0", []),
        )
        for label, order in invalid_orders:
            resp = await client.put("/api/sections/reorder", json={"order": order})
            assert resp.status_code == 422, f"{label}: {resp.text}"
            detail = resp.json()["detail"]
            # Строковый detail доменной ошибки, а не массив Pydantic (FR-S-7, К-1).
            assert isinstance(detail, str), resp.json()
            assert detail == "invalid section order", f"{label}: {detail}"

            # (е) Транзакционность: после провала порядок в БД не изменился.
            # Валидация выполняется внутри транзакции ДО любых UPDATE, поэтому
            # «полуновый» порядок невозможен; даже если бы UPDATE успел
            # выполниться (включая фазу 1 с отрицательными order_index),
            # транзакция откатила бы его целиком.
            after = [(row["id"], row["order_index"]) for row in await _sections_in_order()]
            assert after == expected, f"{label}: порядок в БД изменился после 422"
            assert all(index >= 0 for _,
                       index in after), f"{label}: order_index отрицательный"
            listed = (await client.get("/api/sections")).json()
            assert [s["id"] for s in listed] == [
                c, a, b], f"{label}: список изменился"
            assert [s["order_index"] for s in listed] == [
                0, 1, 2], f"{label}: порядок в ответе"


# --------------------------------------------------------------------------
# PY-п.24, PY-п.25: серверная сторона массового удаления (PD-05, AC-59, И-2)
# --------------------------------------------------------------------------
async def _rule_rows(socket: str) -> list[dict]:
    """Правила цели из БД: сохранность ``scenario_rules`` сверяется построчно.

    Сравнения «по количеству» недостаточно: регрессия могла бы изменить
    строку правила (например ``enabled`` или ``match_count``), сохранив их
    число. После миграции 003 правила принадлежат сценариям цели.
    """
    conn = await database.get_db()
    rows = await conn.fetch(
        "SELECT sr.* FROM scenario_rules sr "
        "JOIN scenarios s ON s.id = sr.scenario_id "
        "WHERE s.socket = $1 ORDER BY sr.id",
        socket,
    )
    return [dict(row) for row in rows]


class TestMassDeleteServerSide:
    """Серверная сторона массового удаления целей (PD-05, AC-59, TSM-002).

    Клиент выполняет массовое удаление через ``allSettledLimited`` (``03 §8.4``):
    запросы отправляются независимо, отказ одного не отменяет остальные и не
    прерывает пачку. После миграции 003 (R-Q3) удаление цели каскадно удаляет
    её сценарии и правила — 409 «target has scenarios» больше не существует.
    """

    async def test_mass_delete_cascades_scenarios(self, client):
        """3 цели с правилами, у средней ещё сценарий → ``[200, 200, 200]``;
        в БД не осталось ни целей, ни сценариев, ни правил."""
        sockets = ("WS1", "WS2", "WS3")
        for number, socket in enumerate(sockets, start=1):
            await _create_target(socket, url_match=f"/ws/{number}")
            await _create_rule(socket, new_value=f"value-{number}")
        # Дополнительный сценарий средней цели тоже удаляется каскадно.
        scenario = await _create_scenario(client, "WS2", name="Guard")

        # Эмуляция ``allSettledLimited``: ПОСЛЕДОВАТЕЛЬНЫЙ цикл, в котором отказ
        # не прерывает пачку, а результаты собираются в порядке запросов —
        # именно этот порядок разбирает ``bucketMassResults`` (ND-п.14…п.16).
        codes = []
        for socket in sockets:
            resp = await client.delete(f"/api/settings/{socket}")
            codes.append(resp.status_code)
            assert resp.status_code == 200, f"{socket}: {resp.text}"
            assert resp.json() == {"ok": True}
        assert codes == [200, 200, 200], codes

        # Целей, сценариев и правил не осталось.
        assert (await client.get("/api/settings")).json() == []
        assert (await client.get("/api/scenarios")).json() == []
        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM scenario_rules") == 0
        # Сценарий средней цели удалён вместе с ней.
        gone = await client.get(f"/api/scenarios/{scenario['id']}")
        assert gone.status_code == 404, gone.text

        # Отказ одного запроса не влияет на остальных: повторное удаление
        # уже удалённой цели — 404, пачка не прерывается.
        again = await client.delete("/api/settings/WS2")
        assert again.status_code == 404

    async def test_delete_target_with_scenario_cascade(self, client):
        """Удаление цели со сценарием и привязкой к секции → 200, каскад.

        Цель намеренно привязана к секции: миграция 002 добавила
        ``settings.section_id``. Тест подтверждает, что каскадное удаление
        цели (миграция 003) не затрагивает саму секцию (FR-S-11, BR-3).
        """
        await _create_target("WS1", url_match="/ws/guarded")
        await _create_rule("WS1")
        section_id = await _create_section("Miners")
        await _bind_section("WS1", section_id)
        scenario = await _create_scenario(client, "WS1", name="Guard")

        resp = await client.delete("/api/settings/WS1")
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"ok": True}

        # Цель, её правила и сценарий удалены каскадно.
        assert await _rule_rows("WS1") == []
        alive = await client.get(f"/api/scenarios/{scenario['id']}")
        assert alive.status_code == 404, alive.text
        # Повторное удаление — 404: цели больше нет (а не 409 и не 200).
        again = await client.delete("/api/settings/WS1")
        assert again.status_code == 404, again.text
        # Секция удалением цели не затронута (FR-S-11, BR-3).
        sections = (await client.get("/api/sections")).json()
        assert [section["id"] for section in sections] == [section_id]


# --------------------------------------------------------------------------
# PY-п.26: инвариант И-3 — контракт mitmproxy-аддона не знает о секциях
# --------------------------------------------------------------------------
# Форма бакета задаётся ``services._new_bucket`` и ``services._empty_dir``.
# Файл ``services.py`` заморожен (И-3, NO CHANGE), поэтому состав ключей —
# часть контракта аддона (``mitmproxy/addon.py``), а не деталь реализации.
_BUCKET_KEYS = {"url_match", "enabled",
                "kind", "method", "request", "response"}
_DIRECTION_KEYS = {"set_keys", "replace_values", "set_paths", "body"}


def _assert_no_section_trace(payload: dict) -> None:
    """В payload ``/api/internal/rules`` нет ни ``section_id``, ни новых полей.

    Проверка на двух уровнях (И-3, BR-2, AC-27): сериализованный JSON целиком
    (ловит вложенное добавление в любом месте структуры) и точный состав ключей
    каждого бакета и направления (ловит переименование и подмену структуры).
    """
    dumped = json.dumps(payload, sort_keys=True)
    assert "section_id" not in dumped, "в контракте аддона появился section_id"
    assert "section" not in dumped.lower(), "в payload аддона упомянуты секции"
    for socket, bucket in payload.items():
        assert set(bucket) == _BUCKET_KEYS, f"{socket}: {sorted(bucket)}"
        for direction in ("request", "response"):
            assert set(bucket[direction]
                       ) == _DIRECTION_KEYS, f"{socket}.{direction}"


class TestInternalRulesPayloadInvariant:
    """И-3: ``GET /api/internal/rules`` не знает о секциях.

    Единственный потребитель эндпоинта — mitmproxy-аддон, читающий фиксированную
    форму бакета. Новое поле (в частности ``section_id``, который автоматически
    попадает в ``SELECT *`` целей) изменило бы контракт аддона молча, поэтому
    инвариант проверяется ДО и ПОСЛЕ **каждой** мутации секций, а не один раз в
    конце (явное требование ``03 §14.1`` AWP-04).
    """

    async def test_internal_rules_payload_unchanged_by_sections(self, client):
        """PY-п.26 (И-3, BR-2, AC-27): deep-equal слепка после каждого шага."""
        await _create_target("WS1", url_match="/ws/one")
        await _create_target("WS2", url_match="/ws/two")
        await _create_rule("WS1", new_value="alpha")
        await _create_rule("WS2", new_value="beta")

        snapshot = await _internal_rules(client)
        # Не-вакуумность: правила действительно доехали до payload, иначе
        # сравнение пустых бакетов прошло бы и без всякого инварианта.
        assert set(snapshot) == {"WS1", "WS2"}, snapshot
        assert snapshot["WS1"]["response"]["set_keys"] == {"status": "alpha"}
        assert snapshot["WS2"]["request"]["set_keys"] == {"status": "beta"}
        assert snapshot["WS1"]["url_match"] == "/ws/one"
        _assert_no_section_trace(snapshot)

        async def assert_unchanged(step: str) -> None:
            """Повторный ``GET`` → deep-equal слепку + отсутствие следов секций."""
            payload = await _internal_rules(client)
            assert payload == snapshot, f"после шага «{step}» payload изменился"
            _assert_no_section_trace(payload)

        # Deep-equal ДО мутаций: фиксирует детерминированность самого эндпоинта
        # (два одинаковых запроса подряд дают идентичный JSON).
        await assert_unchanged("до мутаций")

        # Шаг 1. Создать секцию.
        created = await client.post("/api/sections", json={"name": "Miners"})
        assert created.status_code == 200, created.text
        section_id = created.json()["id"]
        await assert_unchanged("создание секции")

        # Шаг 2. Привязать обе цели.
        for socket in ("WS1", "WS2"):
            bound = await client.put(f"/api/settings/{socket}", json={"section_id": section_id})
            assert bound.status_code == 200, bound.text
            assert bound.json()["section_id"] == section_id
            assert await _section_id_of(socket) == section_id
        await assert_unchanged("привязка обеих целей")

        # Шаг 3. Переименовать секцию.
        renamed = await client.put(f"/api/sections/{section_id}", json={"name": "Renamed"})
        assert renamed.status_code == 200, renamed.text
        assert renamed.json()["name"] == "Renamed"
        await assert_unchanged("переименование секции")

        # Шаг 4. Изменить ``order_index``. Через API порядок единственной секции
        # неизменен (reorder из одного id всегда даёт 0), поэтому значение
        # сдвигается прямым UPDATE и тут же возвращается reorder'ом: шаг
        # проверяет обе операции и восстанавливает И-13 (перестановка 0..N-1).
        conn = await database.get_db()
        await conn.execute("UPDATE sections SET order_index = 5 WHERE id = $1", section_id)
        reordered = await client.put("/api/sections/reorder", json={"order": [section_id]})
        assert reordered.status_code == 200, reordered.text
        assert [section["order_index"] for section in reordered.json()] == [0]
        rows = await _sections_in_order()
        assert [(row["id"], row["order_index"])
                for row in rows] == [(section_id, 0)]
        await assert_unchanged("изменение order_index")

        # Шаг 5. Отвязать одну цель (``section_id: null`` — BR-12, PD-12).
        unbound = await client.put("/api/settings/WS2", json={"section_id": None})
        assert unbound.status_code == 200, unbound.text
        assert unbound.json()["section_id"] is None
        assert await _section_id_of("WS2") is None
        assert await _section_id_of("WS1") == section_id, "чужая привязка снята"
        await assert_unchanged("отвязка одной цели")

        # Шаг 6. Удалить секцию: оставшаяся привязка снимается FK SET NULL
        # (BR-3, PD-03), ``released`` считает цели ДО удаления.
        deleted = await client.delete(f"/api/sections/{section_id}")
        assert deleted.status_code == 200, deleted.text
        assert deleted.json() == {"ok": True, "released": 1}
        assert await _section_id_of("WS1") is None
        await assert_unchanged("удаление секции")

        # Финальный deep-equal — явным утверждением, а не только внутри хелпера.
        assert await _internal_rules(client) == snapshot

        # Доказательство механизма (NO CHANGE, И-3): ``services.py`` не изменён.
        # Подстрока «section» в исходнике означала бы, что сводка аддона начала
        # учитывать секции, то есть контракт изменён в обход ADR.
        source = inspect.getsource(services)
        assert "section" not in source.lower(), "в services.py появились упоминания секций"
        assert "build_internal_rules" in source, "сводка аддона исчезла из services.py"
        # Форма бакета и направления — та же, что и до фичи (И-3).
        assert set(services._new_bucket()) == _BUCKET_KEYS
        assert set(services._empty_dir()) == _DIRECTION_KEYS


# --------------------------------------------------------------------------
# Вложенные секции целей (2.4.0, миграция 006): parent_id
# --------------------------------------------------------------------------
class TestNestedSectionsHttpContract:
    """Вложенность секций целей: создание с родителем, перепривязка, циклы."""

    async def test_create_nested_and_list_exposes_parent_id(self, client):
        qa = await client.post("/api/sections", json={"name": "QA"})
        assert qa.status_code == 200, qa.text
        qa_id = qa.json()["id"]
        page = await client.post("/api/sections", json={"name": "Checkout", "parent_id": qa_id})
        assert page.status_code == 200, page.text
        page_id = page.json()["id"]
        block = await client.post(
            "/api/sections", json={"name": "Cart Block", "parent_id": page_id}
        )
        assert block.status_code == 200, block.text

        assert qa.json()["parent_id"] is None
        assert page.json()["parent_id"] == qa_id
        assert block.json()["parent_id"] == page_id

        listed = (await client.get("/api/sections")).json()
        by_name = {s["name"]: s for s in listed}
        assert by_name["QA"]["parent_id"] is None
        assert by_name["Checkout"]["parent_id"] == qa_id
        assert by_name["Cart Block"]["parent_id"] == page_id
        assert [s["order_index"] for s in listed] == [0, 1, 2]

    async def test_create_with_unknown_parent_422(self, client):
        resp = await client.post("/api/sections", json={"name": "Orphan", "parent_id": 999999})
        assert resp.status_code == 422, resp.text
        detail = resp.json()["detail"]
        assert isinstance(detail, str)
        assert detail == "parent section not found"
        conn = await database.get_db()
        assert await conn.fetchval("SELECT COUNT(*) FROM sections") == 0

    async def test_rename_keeps_parent_and_reparent_moves(self, client):
        qa = (await client.post("/api/sections", json={"name": "QA"})).json()
        page = (
            await client.post("/api/sections", json={"name": "Checkout", "parent_id": qa["id"]})
        ).json()
        other = (await client.post("/api/sections", json={"name": "Other"})).json()

        # PUT без parent_id — родитель не меняется (три состояния exclude_unset).
        renamed = await client.put(f"/api/sections/{page['id']}", json={"name": "Checkout v2"})
        assert renamed.status_code == 200, renamed.text
        assert renamed.json()["name"] == "Checkout v2"
        assert renamed.json()["parent_id"] == qa["id"]

        # PUT с parent_id → перепривязка под другого родителя.
        moved = await client.put(
            f"/api/sections/{page['id']}",
            json={"name": "Checkout v2", "parent_id": other["id"]},
        )
        assert moved.status_code == 200, moved.text
        assert moved.json()["parent_id"] == other["id"]

        # PUT с parent_id: null → верхний уровень.
        promoted = await client.put(
            f"/api/sections/{page['id']}",
            json={"name": "Checkout v2", "parent_id": None},
        )
        assert promoted.status_code == 200, promoted.text
        assert promoted.json()["parent_id"] is None

    async def test_reparent_cycle_rejected_422(self, client):
        qa = (await client.post("/api/sections", json={"name": "QA"})).json()
        page = (
            await client.post("/api/sections", json={"name": "Page", "parent_id": qa["id"]})
        ).json()
        block = (
            await client.post("/api/sections", json={"name": "Block", "parent_id": page["id"]})
        ).json()

        # Родитель = сама секция.
        self_resp = await client.put(
            f"/api/sections/{qa['id']}", json={"name": "QA", "parent_id": qa["id"]}
        )
        assert self_resp.status_code == 422, self_resp.text
        assert isinstance(self_resp.json()["detail"], str)

        # Родитель = прямой и более глубокий потомок.
        for descendant in (page["id"], block["id"]):
            resp = await client.put(
                f"/api/sections/{qa['id']}",
                json={"name": "QA", "parent_id": descendant},
            )
            assert resp.status_code == 422, f"descendant={descendant}: {resp.text}"
            assert isinstance(resp.json()["detail"], str)

        # Состояние не изменилось после отклонённых попыток.
        listed = (await client.get("/api/sections")).json()
        by_name = {s["name"]: s for s in listed}
        assert by_name["QA"]["parent_id"] is None
        assert by_name["Page"]["parent_id"] == qa["id"]
        assert by_name["Block"]["parent_id"] == page["id"]

    async def test_reparent_unknown_parent_422_and_404_precedence(self, client):
        section = (await client.post("/api/sections", json={"name": "QA"})).json()

        unknown = await client.put(
            f"/api/sections/{section['id']}",
            json={"name": "QA", "parent_id": 999999},
        )
        assert unknown.status_code == 422, unknown.text
        assert unknown.json()["detail"] == "parent section not found"

        # 404 ресурса пути проверяется ДО валидации имени и родителя.
        missing = await client.put("/api/sections/999999", json={"name": "", "parent_id": 999999})
        assert missing.status_code == 404, missing.text
        assert missing.json()["detail"] == "section not found"

    async def test_delete_parent_promotes_children_and_keeps_targets(self, client):
        qa = (await client.post("/api/sections", json={"name": "QA"})).json()
        page = (
            await client.post("/api/sections", json={"name": "Page", "parent_id": qa["id"]})
        ).json()
        await _create_target("WS1")
        await _create_target("WS2")
        await _bind_section("WS1", page["id"])
        await _bind_section("WS2", qa["id"])

        deleted = await client.delete(f"/api/sections/{qa['id']}")
        assert deleted.status_code == 200, deleted.text
        # released считает только цели, привязанные напрямую к удаляемой секции.
        assert deleted.json() == {"ok": True, "released": 1}

        # Дочерняя секция жива и поднята на верхний уровень; цель в ней цела.
        listed = (await client.get("/api/sections")).json()
        assert [s["id"] for s in listed] == [page["id"]]
        assert listed[0]["parent_id"] is None
        assert listed[0]["order_index"] == 0
        assert await _section_id_of("WS1") == page["id"]
        assert await _section_id_of("WS2") is None

    async def test_reorder_flat_permutation_preserves_parents(self, client):
        qa = (await client.post("/api/sections", json={"name": "QA"})).json()
        page = (
            await client.post("/api/sections", json={"name": "Page", "parent_id": qa["id"]})
        ).json()
        other = (await client.post("/api/sections", json={"name": "Other"})).json()

        resp = await client.put(
            "/api/sections/reorder",
            json={"order": [other["id"], qa["id"], page["id"]]},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert [s["id"] for s in body] == [other["id"], qa["id"], page["id"]]
        by_id = {s["id"]: s for s in body}
        assert by_id[qa["id"]]["parent_id"] is None
        assert by_id[page["id"]]["parent_id"] == qa["id"]
