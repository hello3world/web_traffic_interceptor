# Задачи разработки MVP «Сценарии»

Формат: каждая задача самодостаточна — Developer выполняет её за один подход,
не принимая продуктовых/архитектурных решений. Все ссылки «арх. §…» — на
`docs/architecture/QA_SIMULATOR_ARCHITECTURE.md`, «UX §…» — на
`docs/product/QA_SIMULATOR_UX_SPEC.md`, «бриф §…» — на
`docs/product/QA_SIMULATOR_PRODUCT_BRIEF.md`.

**Обязательный DoD для каждой задачи (явный пункт «прогнать тесты и ruff»):**

Команды выполняются из корня репозитория, кроме pytest (уточнение PR-02; эквивалентно `make test && make lint` из `Makefile`):

```text
(cd backend && python -m pytest tests/ -v)        # из каталога backend/: 162 существующих + новые, все зелёные
ruff check backend/app/ backend/tests/ mitmproxy/ # из корня репо: 0 замечаний
ruff format <изменённые файлы>                     # форматирование применено
mypy backend/app/                                  # из корня репо: 0 ошибок (для задач, меняющих backend/app)
```

---

## TASK-01. Версионированные миграции БД и схема сценариев

- **Эпик:** EPIC-01 (AWP-01)
- **Тип:** TECHNICAL / INFRA
- **Требования:** FR-M1 (полностью) — бриф §5.2
- **Архитектура:** арх. §4 (модель данных), §5 (механизм миграций), §14.2 (conftest), ADR-005
- **Зависимости:** нет
- **Блокирует:** TASK-04 (и весь EPIC-03)

**Цель:** добавить таблицы `scenarios`, `scenario_rules`, `schema_migrations` через
новый минимальный версионированный runner миграций, вызываемый внутри `init_db()`;
подготовить тестовую очистку новых таблиц.

**Файлы (ориентировочно):**
- `backend/app/database.py` — MODIFY: список `MIGRATIONS: list[tuple[int, str, str]]`
  с версией `(1, "scenarios", <DDL>)`; функция `_run_versioned_migrations(conn)`
  (создание `schema_migrations`, применение неприменённых версий по возрастанию,
  каждая в транзакции); вызов runner'а в `init_db()` после `SCHEMA`/`_migrate()`.
  **`SCHEMA` и `_migrate()` не редактировать.**
- `backend/tests/conftest.py` — MODIFY: добавить `"scenario_rules", "scenarios"`
  в список очистки `fresh_db` в FK-корректном порядке:
  `scenario_rules → scenarios → rules → logs → settings → messages` (арх. §14.2).
- `backend/tests/test_migrations.py` — NEW: тесты миграций.

**DDL (арх. §4.1, без отклонений):** `scenarios` (id, name UNIQUE, description,
socket FK → settings(socket) ON DELETE RESTRICT, status CHECK inactive|active
DEFAULT 'inactive', project_id INTEGER nullable — зарезервировано, created_at,
updated_at; индекс `idx_scenarios_status`), `scenario_rules` (id, scenario_id FK
→ scenarios(id) ON DELETE CASCADE, rule_type CHECK 4 типа, match_key, match_value,
new_value NOT NULL, value_type CHECK DEFAULT 'string', direction CHECK DEFAULT
'both', enabled DEFAULT TRUE, order_index DEFAULT 0; индекс
`idx_scenario_rules_scenario(scenario_id, order_index)`), `schema_migrations`
(version PK, name, applied_at).

**Acceptance criteria:**
1. Повторный вызов `init_db()` (дважды подряд) не падает и не дублирует записи в `schema_migrations` — тест на идемпотентность.
2. После `init_db()` таблицы `scenarios`, `scenario_rules`, `schema_migrations` существуют; в реестре версия 1.
3. Данные легаси-таблиц (`settings/rules/logs/messages`) не затрагиваются: тест «заполнить легаси-таблицы → init_db → данные на месте».
4. Каскад: удаление строки из `scenarios` удаляет её `scenario_rules` (FK ON DELETE CASCADE) — тест.
5. UNIQUE имени: второй INSERT с тем же `name` отклоняется БД — тест.
6. FK RESTRICT: удаление `settings.socket`, на который ссылается сценарий, отклоняется БД — тест (второй барьер ADR-004).
7. Все 162 существующих теста зелёные с обновлённым `fresh_db` (проверка порядка очистки).
8. В `database.py` не изменены `SCHEMA` и `_migrate()` (только добавления).

**Out of scope:** Alembic и любые миграционные фреймворки (ADR-005); миграции 002+;
изменения легаси-таблиц.

---

## TASK-02. Вынос rule engine в `mitmproxy/engine/` (код + реэкспорты)

- **Эпик:** EPIC-02 (AWP-02)
- **Тип:** REFACTOR
- **Требования:** FR-M2 — бриф §5.2
- **Архитектура:** арх. §7 (структура движка), §7.2 (обратная совместимость), ADR-003
- **Зависимости:** нет (технически независим от TASK-01; в авторитетном порядке идёт после него)
- **Блокирует:** TASK-03; рекомендуется завершить до интеграционного прогона TASK-06 (арх. §18, ARCH-012)

**Цель:** перенести функции матчинга и применения правил из `addon.py` в пакет
`mitmproxy/engine/` **1-в-1**, оставив `addon.py` тонким (хуки + TTL-кэш + I/O),
с обязательными реэкспортами для совместимости 162 тестов.

**Файлы (ориентировочно):**
- `mitmproxy/engine/__init__.py` — NEW: реэкспорты публичных функций.
- `mitmproxy/engine/transformations.py` — NEW: `parse_path`, `set_by_path`,
  `apply_rules`, `apply_paths` (перенос из addon.py без изменения логики, включая
  регэксп `_PATH_PART` как внутренний).
- `mitmproxy/engine/rules.py` — NEW: `apply_direction` (перенос 1-в-1; приоритет
  `set_body` → `set_keys/replace_values` → `set_paths`, BR-006).
- `mitmproxy/engine/matcher.py` — NEW: `detect_socket(url, grouped, kind, method)`
  (тело `Interceptor._detect_socket` без изменений).
- `mitmproxy/engine/conditions.py`, `network.py`, `scenarios.py` — NEW: заглушки
  с docstring «зарезервировано для Phase N» (арх. §7.1), без кода.
- `mitmproxy/addon.py` — MODIFY: удалить определения перенесённых функций;
  добавить реэкспорты: `from engine.transformations import parse_path as _parse_path,
  set_by_path as _set_by_path, apply_rules, apply_paths`,
  `from engine.rules import apply_direction`; метод `Interceptor._detect_socket`
  делегирует в `engine.matcher.detect_socket`. I/O-слой (`_http_get_json`,
  `_http_post_json`, `_auth_headers`), TTL-кэш `_get_rules`, `_push_log` и все хуки
  **не менять**.

**Acceptance criteria:**
1. Все 162 существующих теста проходят **без правок** (тесты используют `addon._parse_path`, `addon._set_by_path`, `addon.apply_rules`, `addon.apply_paths`, `Interceptor._detect_socket`).
2. В `addon.py` не осталось определений (`def`) функций применения правил — только реэкспорты и делегирование.
3. Поведение идентично: приоритеты применения сохранены (покрыто существующими тестами).
4. `engine/` импортирует только стандартную библиотеку (никаких сторонних пакетов).
5. Поведение `_get_rules`/`_push_log`/хуков не изменилось (покрыто существующими тестами аддона).

**Out of scope:** unit-тесты движка (TASK-03), Dockerfile (TASK-03), любые
изменения семантики («попутные улучшения» запрещены).

---

## TASK-03. Unit-тесты движка, Docker-образ с engine, приёмка контейнера

- **Эпик:** EPIC-02 (AWP-02)
- **Тип:** TEST / INFRA
- **Требования:** FR-M2 (unit-тесты движка) — бриф §5.2; NFR Docker — бриф §5.3
- **Архитектура:** арх. §7.2 п.3–4, §14.4–14.5, ADR-003, риск R5
- **Зависимости:** TASK-02
- **Блокирует:** (рекомендация) интеграционный прогон TASK-06

**Цель:** покрыть чистые функции движка unit-тестами, добавить `engine/` в
Docker-образ mitmproxy и подтвердить, что контейнер стартует и применяет правила.

**Файлы (ориентировочно):**
- `backend/tests/test_engine.py` — NEW: импорт `engine.*` через существующий
  sys.path-приём (добавить каталог `mitmproxy/` в `sys.path`, как в `test_addon.py`).
- `mitmproxy/Dockerfile` — MODIFY: добавить `COPY engine/ /app/engine/`
  (рядом с существующим `COPY addon.py /app/addon.py`).

**Содержание тестов (минимальный набор):** `parse_path` (ключи, индексы, смешанные
пути), `set_by_path` (успех/неуспех/без изменений), `apply_rules` (set_keys,
replace_values, рекурсия, списки), `apply_paths` (changed_paths), `apply_direction`
(приоритет `set_body` над остальными — BR-006; пустой букет), `detect_socket`
(выбор по длине url_match, фильтр kind, метод для http, disabled-цели пропускаются).

**Acceptance criteria:**
1. `test_engine.py` зелёный; покрыты все 6 публичных функций движка.
2. `docker compose build mitmproxy` (или полный build) проходит.
3. Приёмка контейнера (арх. §7.2 п.4): контейнер mitmproxy стартует с
   `mitmdump -s /app/addon.py`; импорт `engine` внутри образа работает; правило
   применяется — проверяется на поднятом docker compose: создать цель + standalone-правило
   через API, пропустить запрос через прокси (порт 8887), убедиться в подмене и
   записи `changed=true` в логах. (Минимально допустимо: проверка старта контейнера
   и `python3 -c "import engine"` внутри него + существующая интеграционная проверка правил.)
4. Все 162+N теста зелёные.

**Out of scope:** изменение CI (mypy на `mitmproxy/` не добавляется — арх. §14.5);
изменения docker-compose.yml (порты/сервисы/переменные).

---

## TASK-04. Pydantic-модели сценариев, CRUD-слой и защита целей (ADR-004)

- **Эпик:** EPIC-03 (AWP-03)
- **Тип:** FEATURE
- **Требования:** FR-M3 (слой данных), FR-M1 (уникальность имени, каскад — реализация на уровне запросов), ADR-004
- **Архитектура:** арх. §4 (семантика полей, жизненный цикл), §8.2 (форматы запросов/ответов), §8.3 (валидация, маппинг исключений), ADR-002/006
- **Зависимости:** TASK-01 (таблицы должны существовать)
- **Блокирует:** TASK-05, TASK-06

**Цель:** реализовать слой данных сценариев: Pydantic-схемы (whole-document,
ADR-006), CRUD-функции в `crud.py` с транзакционностью и маппингом исключений
(арх. §8.3), изменение `crud.delete_setting` для защиты целей со сценариями (ADR-004).

**Файлы (ориентировочно):**
- `backend/app/models.py` — MODIFY: типы `ScenarioRuleIn` (поля правила без socket:
  rule_type, match_key, match_value, new_value, value_type, direction, enabled —
  переиспользовать Literal-типы `RuleType/ValueType/Direction`), модель запроса
  `ScenarioIn` (`name: str = Field(min_length=1)`, `description: str = ""`,
  `socket: str`, `rules: list[ScenarioRuleIn]`), модели ответа `ScenarioRuleOut`
  (с `id`, `order_index`), `ScenarioDetail` (с `rules`), `ScenarioListItem`
  (с `rules_count`, без правил).
- `backend/app/crud.py` — MODIFY, раздел SCENARIOS:
  - `create_scenario` — одна транзакция (`pool.acquire()` + `conn.transaction()`):
    INSERT сценария (status='inactive') + INSERT правил с `order_index` = индекс
    в массиве (0-based);
  - `list_scenarios` — ORDER BY id, `rules_count` агрегатом (COUNT);
  - `get_scenario` (метаданные + правила ORDER BY order_index) / `None`;
  - `update_scenario` — одна транзакция: UPDATE метаданных (`updated_at = NOW()`) +
    DELETE всех правил + INSERT новых; **status не менять**;
  - `delete_scenario`;
  - `set_scenario_status` — UPDATE status + `updated_at = NOW()` без предусловий
    (идемпотентно), возвращает обновлённую запись или `None`;
  - `list_active_scenarios_with_rules` — активные сценарии (ORDER BY id) + их
    включённые и выключенные правила (фильтр enabled — в мёрже, паритет с rules;
    см. арх. §6.2) для delivery;
  - маппинг исключений (арх. §8.3): `asyncpg.UniqueViolationError` → признак для
    409; `asyncpg.ForeignKeyViolationError` при INSERT/PUT сценария → признак для
    422 (гонка: цель удалена между проверкой и записью);
  - предварительная проверка существования `settings.socket` при create/update
    (несуществующий target → признак для 422);
  - `delete_setting` — MODIFY: перед удалением проверять наличие сценариев на
    socket; если есть — вернуть признак «заблокировано» (409); FK RESTRICT — второй
    барьер (`ForeignKeyViolationError` → 409).
- `backend/app/routers/settings.py` — MODIFY: `DELETE /api/settings/{socket}`
  возвращает 409 `{"detail": "target has scenarios"}` при наличии любого сценария
  (активного или неактивного — политика ARCH-001); без сценариев поведение прежнее
  (404/200).
- `backend/tests/test_scenarios.py` — NEW: слой данных и защита целей.

**Acceptance criteria:**
1. Создание сценария с правилами атомарно: негативный тест (PR-03) — вызов `create_scenario` (минуя Pydantic-валидацию) с правилом, нарушающим CHECK БД (например `rule_type='bad'`), падает, и строка сценария в таблице отсутствует (assert после отката транзакции); плюс тест успешного пути.
2. `order_index` присваивается по позиции в массиве (0-based) — тест.
3. PUT заменяет правила целиком, `status` не меняется — тест.
4. Удаление сценария каскадно удаляет правила — тест.
5. Дубль имени → перехват `UniqueViolationError` (признак 409) — тест.
6. Несуществующий target → признак 422 — тест; гонка (FK violation) → тоже 422 — тест.
7. `DELETE /api/settings/{socket}` при наличии сценария (любого статуса) → **409** `{"detail": "target has scenarios"}`, цель и правила целы — API-тест.
8. `DELETE /api/settings/{socket}` без сценариев → поведение как сегодня (200, standalone-правила удалены) — регрессионный API-тест.
9. Все 162+N теста зелёные; ruff/mypy чистые.

**Out of scope:** REST-роутер сценариев (TASK-05); мёрж в internal payload
(TASK-06); per-rule CRUD эндпоинты (вне MVP, ADR-006); использование `project_id`.

---

## TASK-05. REST API сценариев (`/api/scenarios`) + API-тесты

- **Эпик:** EPIC-03 (AWP-03)
- **Тип:** FEATURE / TEST
- **Требования:** FR-M3 (полностью) — бриф §5.2
- **Архитектура:** арх. §8 (эндпоинты, форматы, валидация, идемпотентность), §11 (auth), §12 (логирование операций)
- **UX:** контракты для UI — UX §10.1–10.3
- **Зависимости:** TASK-04
- **Блокирует:** TASK-06 (использует CRUD), TASK-07/TASK-08 (контракты)

**Цель:** тонкий REST-роутер сценариев над готовым CRUD (арх. §8) + полное
API-покрытие тестами.

**Файлы (ориентировочно):**
- `backend/app/routers/scenarios.py` — NEW: 7 эндпоинтов по арх. §8.1:
  `GET /api/scenarios` (массив `ScenarioListItem`, ORDER BY id),
  `POST /api/scenarios` (201 или 200 — принять **200** для единообразия с
  существующими роутерами проекта; формат ответа `ScenarioDetail`),
  `GET /api/scenarios/{id}` (404 при отсутствии),
  `PUT /api/scenarios/{id}` (whole-document; 404/409/422),
  `DELETE /api/scenarios/{id}` (`{"ok": true}`; 404),
  `POST /api/scenarios/{id}/activate`, `POST /api/scenarios/{id}/deactivate`
  (идемпотентно, 200 + `ScenarioDetail`, 404).
  Ошибки — `HTTPException` с `detail` по маппингу TASK-04; прочие ошибки БД не
  перехватывать (уходят в `error_handling_middleware`, 500).
  Логирование операций: `logger.info("scenario %s: id=%d name=%s", ...)` без
  токенов и тел правил (арх. §12).
- `backend/app/main.py` — MODIFY: `app.include_router(scenarios.router)` +
  импорт (одна строка подключения, middleware не трогать).
- `backend/tests/test_scenarios.py` — MODIFY: расширить API-тестами.

**Acceptance criteria:**
1. `GET /api/scenarios` возвращает список с `rules_count` (aggregate), без массивов правил — тест.
2. `POST` с валидным документом создаёт сценарий (status=inactive) + правила; ответ `ScenarioDetail` с правилами и `order_index` — тест.
3. Пустое имя → **422**; несуществующий target → **422**; дубль имени → **409**; некорректные rule_type/value_type/direction → **422** — тесты.
4. `GET/PUT/DELETE /{id}` при отсутствии id → **404** — тесты.
5. `PUT` заменяет правила целиком и не меняет status — тест.
6. `activate`/`deactivate` идемпотентны: повторный вызов → 200 с тем же статусом — тесты.
7. Сценарий без правил создаётся и сохраняется (200) — тест.
8. При включённом API_TOKEN (паттерн monkeypatch из `test_phase0.py`) запрос к `/api/scenarios` без/с неверным токеном → **401** `{"detail": "unauthorized"}`, с верным → 200 — тесты.
9. Эндпоинты видны в автогенерируемом OpenAPI (`/docs`) — достаточная документация (FR-M3).
10. Все 162+N теста зелёные; ruff/mypy чистые.

**Out of scope:** per-rule эндпоинты (вне MVP); изменение auth-middleware;
мёрж в internal (TASK-06).

---

## TASK-06. Delivery активных сценариев аддону: мёрж в `/api/internal/rules`

- **Эпик:** EPIC-03 (AWP-03)
- **Тип:** FEATURE / TEST
- **Требования:** FR-M4 (полностью) — бриф §5.2; ADR-001
- **Архитектура:** арх. §6 (механизм, алгоритм мёржа, инвариант ARCH-010, поведение смежных случаев), Приложение A; рабочее допущение §6.4 (сценарий перезаписывает standalone в том же слоте)
- **Зависимости:** TASK-04, TASK-05; **рекомендация архитектуры:** выполнять после завершения EPIC-02 (TASK-03), чтобы правила применялись уже вынесенным движком (ARCH-012)
- **Блокирует:** TASK-07/TASK-08 (рабочий core-loop), TASK-09

**Цель:** чистая функция `apply_scenario_overrides()` в `services.py` + подключение
мёржа в `routers/internal.py` + unit- и integration-тесты.

**Файлы (ориентировочно):**
- `backend/app/services.py` — MODIFY: добавить чистую функцию
  `apply_scenario_overrides(grouped, scenarios, scenario_rules) -> dict`
  (сигнатура арх. §6.2). Алгоритм строго по арх. §6.2:
  сценарии по id **по убыванию** (меньший id записывается последним → выигрывает),
  правила внутри сценария по `order_index` **по возрастанию**; только
  `enabled=TRUE`; кастинг `_cast_value`; раскладка по направлениям
  request/response/both идентично `build_internal_rules`; пропуск правил с пустыми
  обязательными полями по тем же правилам, что в `build_internal_rules`
  (`set_key/set_path` требуют `match_key`, `replace_value` требует `match_value`);
  **без** защитного `setdefault` — сокет активного сценария всегда присутствует в
  `grouped` (инвариант ARCH-010; отсутствие бакета — программная ошибка).
  **`build_internal_rules()` не изменять.**
- `backend/app/routers/internal.py` — MODIFY: после `build_internal_rules(...)`
  запрашивать активные сценарии; если их нет — вернуть payload как сегодня
  (второй запрос к БД не выполняется, арх. §10); если есть — примёржить
  `apply_scenario_overrides` и вернуть. Форма ответа не меняется.
- `backend/tests/test_scenarios.py` — MODIFY: unit-тесты мёржа (чистая функция,
  без БД) и integration-тесты `/api/internal/rules`.

**Acceptance criteria:**

*Unit (мёрж):*
1. Правило активного сценария перезаписывает standalone-правило в том же слоте (рабочее допущение арх. §6.4) — тест.
2. Конфликт двух активных сценариев в одном слоте: выигрывает сценарий с **меньшим** id — тест.
3. Внутри сценария выигрывает правило с большим `order_index` — тест.
4. Правила с `enabled=FALSE` не учитываются — тест.
5. Сценарий без включённых правил не влияет на payload — тест.
6. Кастинг `value_type` выполняется при мёрже (паритет со standalone) — тест.
7. `direction` раскладывается в request/response/both идентично `build_internal_rules` — тест.

*Integration (`/api/internal/rules`):*
8. Сценариев нет → payload **побайтово идентичен** результату `build_internal_rules` (регрессия контракта, риск R2) — тест.
9. Активный сценарий → его правила присутствуют в payload той же цели в той же схлопнутой структуре — тест.
10. После `deactivate` правила сценария исчезают из payload — тест.
11. Неактивный сценарий в payload не попадает — тест.
12. Все 162+N теста зелёные; ruff/mypy чистые.
13. Ручная проверка VS-3 (`implementation-plan.md` §8) на docker compose: activate → правила в payload и применяются аддоном в течение ~2–3 с (TTL).

**Out of scope:** push-инвалидация кэша, изменение TTL, изменения парсинга в
аддоне (ADR-001: аддон в MVP не меняется по сценариям); per-scenario диагностика
в логах (арх. §17).

---

## TASK-07. UI: вкладка «Сценарии», список, toggle activate/deactivate

- **Эпик:** EPIC-04 (AWP-04)
- **Тип:** FEATURE (user-facing)
- **Требования:** FR-M5 (список, статусы, действия) — бриф §5.2
- **UX:** UX §1 (паттерны), §2 (навигация), §4 (экран S1), §6 (экран S3, Switch §6.3), §9.1 (i18n), §12.1/§12.2
- **Архитектура:** контракты арх. §8.1/8.2 (GET списка, activate/deactivate, DELETE)
- **Зависимости:** TASK-05 (контракты API), TASK-06 (активация имеет наблюдаемый эффект)
- **Блокирует:** TASK-08, TASK-09

**Цель:** подключить вкладку «Сценарии» (вторая после «Трафик») и реализовать
экран S1 — список сценариев со всеми состояниями и механикой toggle.

**Файлы (ориентировочно):**
- `backend/static/index.html` — MODIFY: кнопка таба `data-tab="scenarios"`
  (вторая после «Трафик», UX §2), `<section id="tab-scenarios" class="hidden">`
  с тулбаром и контейнером списка; скрипт модуля.
- `backend/static/modules/scenarios.js` — NEW: загрузка/рендер списка
  (`loadScenariosView`), ScenarioRow (UX §4.4: статус-бейджи, `nameBadge` цели +
  KIND_BADGE, счётчик правил, ✎, ✕, активная строка с рамкой `border-emerald-500/40`,
  клик по телу строки → редактор — откроется в TASK-08, до того допустима заглушка
  клика без нарушения UX: строка рендерится полностью), состояния списка
  (loading/empty/error/data — UX §4.5), banner ≥2 активных (`scen.activeBanner`,
  янтарный паттерн rules.js), удаление через `confirmDialog` → `DELETE` → тост
  `scen.deleted` → перезагрузка списка.
- Компонент **Switch** (UX §6.3) — фабрика в `scenarios.js`: нативный checkbox +
  Tailwind `peer`; состояния off/on/pending/disabled; `stopPropagation`;
  `aria-label`/`title`.
- Механика toggle (UX §6.1): оптимистичный pending → `POST /activate|/deactivate`
  → успех: локальное обновление строки, тост `scen.activated` (с подсказкой 2–3 с)
  / `scen.deactivated`, переходный бейдж `scen.applying` ~3 с (setTimeout);
  ошибка: откат тумблера + тост err; 404 → перезагрузка списка; banner
  пересчитывается после каждого toggle.
- `backend/static/modules/state.js` — MODIFY: переключение `#tab-scenarios` в `setTab()`.
- `backend/static/app.js` — MODIFY: `registerTabCallbacks({ scenarios: ... })`,
  перерисовка при смене языка (`window.__onLangChange`), если вкладка активна.
- `backend/static/modules/i18n.js` — MODIFY: все ключи UX §9.1 (навигация/список)
  в оба словаря RU/EN; существующие ключи не дублировать.

**Acceptance criteria:**
1. Вкладка «Сценарии» — вторая после «Трафик»; переключение и callback рендера работают по существующим механизмам; состояние сохраняется в `localStorage.wti_tab`.
2. Список показывает: имя, описание (truncate; при отсутствии — без второй строки), бейдж цели + WS/HTTP, счётчик правил, статус-бейдж, Switch, ✎, ✕; порядок = порядок API (по id), без пересортировки при активации.
3. Состояния: skeleton при загрузке; empty с CTA-кнопкой; error с «Повторить»; data.
4. Toggle: pending → успех (статус обновлён локально, тост с подсказкой 2–3 с, переходный бейдж ~3 с) / ошибка (откат тумблера, тост err, статус не изменён).
5. Активная строка выделена рамкой `border-emerald-500/40` + бейдж `● активен`.
6. Banner появляется при ≥2 активных и исчезает при уменьшении числа.
7. Удаление только через `confirmDialog` (`scen.deleteConfirm`), после успеха список перезагружается.
8. Все новые строки — через i18n-ключи; RU и EN полны и симметричны (включая ключ `scen.targetMissing` — он добавляется в оба словаря ради симметрии UX §9.1, хотя код бейджа — только заготовка, PR-05); переключение языка перерисовывает активную вкладку.
9. Пользовательский текст (имя/описание) рендерится безопасно (`textContent`/экранирование — арх. §11).
10. Существующие вкладки не изменены; все 162+N теста зелёные; ruff чистый.

**Out of scope:** редактор (TASK-08); бейдж `scen.targetMissing` — только
код-заготовка без QA-покрытия (состояние недостижимо из-за ADR-004/ARCH-001).

---

## TASK-08. UI: модал-редактор сценария (создание/правка/сохранение)

- **Эпик:** EPIC-04 (AWP-04)
- **Тип:** FEATURE (user-facing)
- **Требования:** FR-M5 (редактор, создание) — бриф §5.2; core-loop J2 (бриф §7)
- **UX:** UX §3 (flows F1/F3), §5 (экран S2), §5.5 (переиспользование ruleForm), §5.7 (ответы API), §5.8 (dirty-guard), §8 (доступность и фокус), §9.2 (i18n), §11.1 (prefill-задел), §12.1/§12.2
- **Архитектура:** контракты арх. §8.1/8.2 (POST/PUT whole-document, GET деталей), §8.3 (409/422)
- **Зависимости:** TASK-07 (вкладка, список, Switch)
- **Блокирует:** TASK-09

**Цель:** модал-редактор (один на режимы new/edit) с черновиком правил, whole-document
сохранением, dirty-guard и валидацией; после задачи доступен полный ручной цикл
dogfood «Miner Offline».

**Файлы (ориентировочно):**
- `backend/static/modules/rules.js` — MODIFY (аддитивно, закрытие PR-01): `ruleForm`
  сейчас приватная и её submit жёстко зашит на `POST/PUT /api/rules` + `loadRules()`,
  поэтому переиспользование без правки невозможно. Механизм: экспортировать `ruleForm`
  и добавить опциональный параметр (напр. `onDraftSubmit(payload)`): без параметра
  поведение формы 1-в-1 прежнее (submit в API + loadRules), с параметром — submit
  только вызывает callback, запросы к `/api/rules` не выполняются. Никаких других
  правок rules.js не допускается.
- `backend/static/modules/scenarios.js` — MODIFY: конструктор модала (паттерн
  `#confirmOverlay`, геометрия UX §5.2) принимает опциональный объект предзаполнения
  `{ name?, socket?, draftRules? }` — задел UX §11.1, в MVP не использовать.
  Секции: Общие (имя* + описание, UX §5.3), Цель (select целей с подсказкой
  url_match; ветка «целей нет» → ссылка на вкладку «Цели», UX §5.4), Правила
  преобразования (UX §5.5): список черновика (номер, тег типа, направление,
  описатель, чекбокс вкл, ↑/↓, ✎, ✕ без confirm), подпись `scen.orderTitle`,
  пустое состояние `scen.noRulesYet`+`scen.emptyRulesHint` (сохранение без правил
  допустимо), banner конфликта set_body→set_path (переиспользование rules.js).
  Форма правила — **переиспользовать `ruleForm` из rules.js**, submit только в
  локальный черновик (без API): «+ Добавить» не закрывает форму; режим правки —
  «Сохранить»/«Отмена»; валидация — существующие тосты `rule.fillFields`/`rule.badJson`.
  Сохранение (UX §5.7): клиентская предвалидация (имя — инлайн `scen.nameRequired`;
  цель — инлайн `scen.targetRequired`); POST (new) / PUT (edit) whole-document
  (порядок массива = порядок правил); 200 → тост `scen.saved`, закрыть, обновить
  список; 409 → инлайн `scen.nameDuplicate` под полем имени (красный бордер),
  модал открыт; 422/401/500/сеть → тост err, черновик сохранён; кнопка disabled +
  `scen.saving` на время запроса. Dirty-guard (UX §5.8): индикатор `scen.dirty`,
  confirm `scen.unsavedConfirm` при ✕/Отмена/Esc/клике по оверлею; тумблер в шапке
  edit-режима disabled при dirty (`scen.saveToActivate`). Тумблер в шапке — тот же
  компонент Switch (TASK-07); в режиме new тумблер скрыт. Горячие клавиши: Esc —
  закрыть (с guard), Ctrl+Enter — сохранить. Фокус: в режиме new — на поле имени;
  в режиме edit — на кнопке закрытия + простая фокус-ловушка внутри модала (UX §8, PR-04).
- `backend/static/index.html` — MODIFY (при необходимости): разметка оверлея модала
  (допустимо строить оверлей динамически в JS — по паттерну существующих модулей;
  выбрать способ, согласованный с текущей разметкой `#confirmOverlay`).
- `backend/static/modules/i18n.js` — MODIFY: все ключи UX §9.2 в RU/EN.

**Acceptance criteria:**
1. «+ Новый сценарий» (тулбар и empty state) открывает пустой модал (заголовок `scen.editorNew`, тумблер скрыт); сохранение создаёт сценарий, список обновляется.
2. Клик по строке/✎ открывает редактор после `GET /api/scenarios/{id}` (заголовок `scen.editorEdit`, тумблер в шапке); ошибка GET → тост err, модал не открывается.
3. Правила добавляются/правятся/удаляются/перемещаются (↑↓)/включаются-выключаются **без обращения к API**; одно сохранение отправляет весь документ.
4. Дубль имени → инлайн-ошибка 409 под полем; черновик не теряется ни при одной ошибке.
5. Dirty-guard работает для всех способов закрытия; «Подтвердить» закрывает без сохранения.
6. Ctrl+Enter сохраняет; Esc закрывает с guard.
7. Тумблер в шапке при dirty заблокирован; после сохранения работает как в списке.
8. Чек-лист UX §12.2 п.1–7 (core-loop «Miner Offline», состояния списка и редактора, toggle, локализация) проходит вручную.
9. Регрессия вкладки «Правила» (закрытие PR-01): форма правил на вкладке «Правила» работает идентично (создание/правка/удаление/валидация — diff rules.js только аддитивный); ручная проверка по UX §12.2 п.8.
10. Существующие вкладки не изменены; все 162+N теста зелёные; ruff чистый.

**Out of scope:** «Create scenario from event» (Phase 3 — только prefill-задел
конструктора); network-секция (Phase 4); tree-редактор.

---

## TASK-09. Сквозной gate поставки: регрессия, README, dogfood

- **Эпик:** EPIC-GATE
- **Тип:** TEST / REFACTOR-DOC (документация + финальная верификация)
- **Требования:** FR-M6 (полностью) — бриф §5.2; fit-критерий — бриф §3
- **Архитектура:** арх. §18 «Сквозной gate поставки», §6.4/ARCH-011 (README), §14 (регрессия)
- **Зависимости:** TASK-01…TASK-08 (все)
- **Блокирует:** поставку MVP

**Цель:** финальная верификация всей поставки и обновление документации
пользователя. Код в этой задаче не меняется (кроме README); любые найденные
дефекты оформляются как правки в рамках соответствующих эпииков и повторно
прогоняются.

**Файлы (ориентировочно):**
- `README.md` — MODIFY: новый раздел **Scenarios** (создание/редактирование/
  активация/деактивация; API-примеры curl для `/api/scenarios*`; задержка
  применения 2–3 с — TTL); явно задокументировать поведение из арх. §6.4/ARCH-011:
  «`set_body` активного сценария вытесняет standalone-правила той же цели/направления
  (правило любого активного сценария перезаписывает standalone-правило в том же
  слоте); при deactivate standalone-поведение возвращается»; правило детерминизма
  при нескольких активных сценариях (меньший id выигрывает на уровне слота).

**Чек-лист gate (критерий поставки):**
1. Полный прогон: `(cd backend && python -m pytest tests/ -v)` — 162 существующих + все новые тесты зелёные.
2. Из корня репо: `ruff check backend/app/ backend/tests/ mitmproxy/` — 0 замечаний; `ruff format --check` — без diff; `mypy backend/app/` — 0 ошибок. Конфигурация CI не менялась (проверить, что файлы CI/pyproject не правились в части команд).
3. `docker compose up -d --build` — сборка и старт всех контейнеров; healthcheck'и проходят; миграции применились на volume с данными; данные `targets/rules/logs/messages` целы.
4. Dogfood «Miner Offline» по чек-листу UX §12.2 п.1 через UI: создать → активировать (тост с подсказкой 2–3 с) → приложение показывает ожидаемое состояние ≤ 3 с, в логах `changed=true` → деактивировать → исходное поведение.
5. Ручная регрессия §26 spec: вкладки Трафик/Цели/Правила/Шаблоны/Помощь, live-стрим, 4 типа standalone-правил, auth, retention, порты 8888/8887 — без изменений.
6. README содержит раздел Scenarios с поведением ARCH-011.
7. UX-чек-лист §12.2 пройден полностью (включая п.6: удаление цели со сценарием → 409; п.7: локализация EN).

**Acceptance criteria:** все 7 пунктов чек-листа выполнены; отчёт о прохождении
gate приложен к задаче (краткое резюме в комментарии/коммите не требуется — коммиты
вне scope планирования).

**Out of scope:** любые изменения кода «заодно»; изменения CI; функциональность
вне MVP (conditions/network/sequences/CLI/export).

---

## Приложение: правки по итогам plan review (PLAN_REVIEW.md)

- **PR-01 (MAJOR, закрыто):** TASK-08 дополнен файлом `rules.js` (аддитивная параметризация `ruleForm`), AC9 на регрессию вкладки «Правила».
- **PR-02 (MINOR, закрыто):** DoD уточнил cwd команд (pytest из `backend/`, ruff/mypy из корня; эквивалент `make test && make lint`).
- **PR-03 (MINOR, закрыто):** TASK-04 AC1 — негативный тест атомарности (CHECK-нарушение в правиле → сценарий не записан).
- **PR-04 (MINOR, закрыто):** TASK-08 — фокус edit-режима по UX §8.
- **PR-05 (MINOR, закрыто):** TASK-07 AC8 — ключ `scen.targetMissing` добавляется в оба словаря, код бейджа — заготовка без QA-покрытия.
