# QA Traffic Simulator — Техническая архитектура MVP (Phase 1 + срез Phase 2)

**Статус документа:** READY FOR PLANNER
**Дата:** 2026-08-16
**Автор роли:** Architect
**Scope:** MVP первой поставки — FR-M1…FR-M6 продуктового брифа (`docs/product/QA_SIMULATOR_PRODUCT_BRIEF.md`)
**Входы:** `spec_v2.md` (§4–6, 24–26, 31, 36, 37), продуктовый бриф (§5, §9), UX-спека (`docs/product/QA_SIMULATOR_UX_SPEC.md`, §10, U1–U3), верифицированный код репозитория

---

## MODE / SCOPE / DECISION

```text
MODE:             EXISTING SYSTEM (MODE B) — инкрементальная трансформация поверх
                  работающего продукта; фундамент (interception, rules, targets,
                  auth, Docker, 162 теста) сохранён и покрыт тестами.
ARCHITECTURE SCOPE: MVP = доменная модель Scenario/ScenarioRule + versioned-миграции
                  + вынос rule engine в mitmproxy/engine/ + delivery активных
                  сценариев аддону через мёрж в /api/internal/rules + REST API
                  сценариев + UI-модуль (контракт для frontend).
CURRENT STATE:    FastAPI + PostgreSQL 16 (asyncpg pool) + mitmproxy-аддон
                  (вся логика правил в addon.py, ~400 строк) + vanilla-JS UI.
                  Правила доставляются аддону через GET /api/internal/rules
                  с TTL-кэшем (RULES_TTL=2.0). Auth: API_TOKEN / INTERNAL_TOKEN.
INPUTS:           Бриф (APPROVED), UX-спека (READY FOR HANDOFF), spec_v2 (утверждён
                  владельцем), код: database.py, crud.py, services.py, models.py,
                  routers/{rules,settings,internal}.py, mitmproxy/addon.py,
                  tests/conftest.py, docker-compose.yml.
UNKNOWN/CONFLICTS: приоритет «сценарий vs standalone-правило» при конфликте на одном
                  target не определён брифом — принято архитектурное допущение
                  (ADR-001, §6.4) с эскалацией к BA/владельцу после dogfood.
ARCHITECTURAL DECISION: доставка сценариев — мёрж в существующий payload
                  /api/internal/rules на стороне backend (нулевые изменения
                  парсинга в аддоне); хранение правил — отдельная таблица
                  scenario_rules; движок — mitmproxy/engine/ (stdlib-only);
                  миграции — лёгкий версионированный runner внутри database.py.
NEXT STEP:        Planner — декомпозиция AWP-01…AWP-04 (§18) на задачи.
```

---

## 1. Architecture Gate

| Вход | Статус | Основание |
|---|---|---|
| Продуктовое направление (QA Traffic Simulator) | CONFIRMED | Бриф §14, spec_v2 утверждён владельцем |
| MVP-scope (FR-M1…FR-M6) | CONFIRMED | Бриф §5; out-of-scope §5.4 |
| Функциональные требования | CONFIRMED | Бриф §5.2 с acceptance criteria |
| Нефункциональные требования | CONFIRMED | Бриф §5.3, spec_v2 §31–35 |
| Текущая система (код, БД, auth, Docker, тесты) | CONFIRMED | Верифицировано чтением кода (см. факты ниже) |
| U1: формат payload сценариев | ASSUMPTION → решено здесь | §8, ADR-006: whole-document |
| U2: удаление target со сценариями | ASSUMPTION → решено здесь | ADR-004: 409 (RESTRICT FK) |
| U3: поле `path` vs `match_key` | ASSUMPTION → решено здесь | ADR-002: `match_key` (симметрия с `rules`) |
| Приоритет сценарий vs standalone-правило | UNKNOWN → рабочее допущение | §6.4, эскалация после dogfood |

### Проверенные факты о текущей системе (влияют на решения)

1. `settings.socket` — **TEXT PRIMARY KEY**; цели идентифицируются именем сокета, не числовым id. `rules.socket` — TEXT без FK.
2. `services.build_internal_rules()` **схлопывает** правила в словарную структуру по socket/направлению: `set_keys[match_key]=value`, `replace_values[match_value]=value`, `set_paths[match_key]=value`, `body=value` (last-write-wins в порядке `ORDER BY socket, id`). Кастинг значений (`_cast_value`) выполняется **на стороне backend при сборке payload**.
3. Аддон потребляет именно эту схлопнутую структуру: `_detect_socket()` (матчинг цели) + `apply_direction()` (применение: `set_body` → `set_keys/replace_values` → `set_paths`). Формат payload = контракт «backend ↔ аддон».
4. `_get_rules()` — TTL-кэш 2 с с asyncio-lock; при недоступности backend аддон продолжает работать с последним кэшем (BR-017).
5. `crud.delete_setting()` вручную удаляет правила сокета, затем саму цель.
6. Тесты работают с **реальным PostgreSQL** через `DATABASE_URL`; `conftest.fresh_db` вызывает `init_db()` на каждый тест и чистит таблицы списком `("rules", "logs", "settings", "messages")`. `DB_PATH` в conftest — рудимент SQLite-эры, не используется.
7. `test_addon.py` обращается к `addon._parse_path`, `addon._set_by_path`, `addon.apply_rules`, `addon.apply_paths` напрямую; `test_addon.py`/`test_integration.py` вызывают `build_internal_rules` и `GET /api/internal/rules`.
8. Auth middleware (`main.py`) защищает **все** `/api/*`, кроме exempt-списка; `/api/internal/*` требует INTERNAL_TOKEN, остальные — API_TOKEN. Новые маршруты получают защиту автоматически.
9. `mitmproxy/Dockerfile` копирует в образ только `addon.py`; образ `mitmproxy/mitmproxy:11`, зависимости не ставятся (stdlib-only — жёсткое ограничение, бриф §9.3).
10. CI: ruff check + ruff format + mypy + pytest (3.12/3.13). mypy проверяет только `backend/app/`.

---

## 2. Границы системы

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ ВНУТРИ СИСТЕМЫ (владеет продукт)                                        │
│                                                                         │
│  Browser (vanilla-JS UI)                                                │
│     │  REST /api/scenarios/* (API_TOKEN)                                │
│     ▼                                                                   │
│  FastAPI backend ──────────────► PostgreSQL 16                          │
│     │  GET /api/internal/rules        (targets, rules, logs, messages,  │
│     │  (INTERNAL_TOKEN, TTL 2 с)       scenarios, scenario_rules — НОВОЕ)│
│     ▼                                                                   │
│  mitmproxy + addon.py (тонкий) → engine/ (чистые функции применения)    │
│     │                                                                   │
│     ▼                                                                   │
│  Трафик тестируемого приложения (HTTP/WS JSON)                          │
└─────────────────────────────────────────────────────────────────────────┘
ВНЕ СИСТЕМЫ: тестируемое приложение и его backend (не изменяются),
Chrome launcher, Docker-инфраструктура (сохраняются как есть).
```

| Граница | Направление | Механизм | Auth | Поведение при сбое |
|---|---|---|---|---|
| UI → backend | запрос | REST JSON | API_TOKEN | toast/ошибка, состояние UI не ломается (UX-спека) |
| backend → PostgreSQL | запрос | asyncpg pool | креды из env | 500 клиенту; lifespan падает при старте — fail fast |
| Аддон → backend | запрос | GET /api/internal/rules, POST /api/internal/logs | INTERNAL_TOKEN | TTL-кэш: работа на последнем кэше; лог-потеря допустима (warning) |
| Аддон → трафик | in-process | хуки mitmproxy | — | ошибка применения ≠ ошибка проксирования (не JSON — пропуск) |

Новых внешних зависимостей **нет**. Порты (8888/8887), контейнеры, env-переопределения не меняются (spec §35).

---

## 3. Стиль архитектуры и компоненты

**Стиль:** модульный монолит (backend) + отдельный тонкий аддон-процесс, связанный internal REST API с TTL-кэшем. Микросервисы/брокеры/кэши не вводятся — локальный однопользовательский инструмент (бриф §2.3).

| Компонент | Статус | Назначение |
|---|---|---|
| `backend/app/database.py` | MODIFY | схема + `_migrate()` (заморожен) + новый версионированный runner миграций (§5) |
| `backend/app/models.py` | MODIFY | Pydantic-схемы Scenario/ScenarioRule (конвенция: единый models.py) |
| `backend/app/crud.py` | MODIFY | CRUD сценариев + правил сценариев; изменение `delete_setting` (ADR-004) |
| `backend/app/services.py` | MODIFY | `build_internal_rules` **без изменений** + новая `apply_scenario_overrides` (§6) |
| `backend/app/routers/scenarios.py` | NEW | публичный REST сценариев (§8) |
| `backend/app/routers/internal.py` | MODIFY | мёрж активных сценариев в ответ `/api/internal/rules` |
| `backend/app/routers/settings.py` | MODIFY | 409 при удалении цели со сценариями (ADR-004) |
| `backend/app/main.py` | KEEP | новый роутер подключается одной строкой; middleware не меняется |
| `mitmproxy/engine/` | NEW | чистые функции матчинга и применения правил (§7) |
| `mitmproxy/addon.py` | MODIFY | тонкий: хуки + TTL-кэш + делегирование движку; реэкспорт имён для совместимости тестов |
| `mitmproxy/Dockerfile` | MODIFY | `COPY engine/` в образ |
| `backend/static/modules/scenarios.js` и правки index.html/state.js/app.js/i18n.js | NEW/MODIFY | UI по UX-спеке; архитектура задаёт только API-контракт (§8) |
| `backend/tests/conftest.py` | MODIFY | добавить новые таблицы в очистку fresh_db (§14) |

**Владение данными:** PostgreSQL — единственный источник правды для сценариев. Аддон хранит только TTL-кэш (производные данные, время жизни ≤ TTL). UI не хранит состояние сценариев между сессиями.

**Отклонение от spec §36 (осознанное):** §36 предлагает `backend/app/{services,repositories,models}/` как пакеты. Текущий код — плоские модули (`crud.py`, `services.py`, `models.py`). Ключевое требование §36 — «не превращать addon.py в монолит» — выполняется полностью. Backend остаётся на плоской конвенции (reuse-first, минимум изменений, 162 теста); разбиение на пакеты допустимо позже без смены контрактов.

---

## 4. Модель данных

### 4.1 Новые таблицы (DDL-набросок; точные формулировки — в миграции §5)

```sql
-- Миграция 001: сценарии
CREATE TABLE IF NOT EXISTS scenarios (
    id          SERIAL PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,              -- уникальность имени (FR-M1, 409)
    description TEXT NOT NULL DEFAULT '',
    socket      TEXT NOT NULL
                REFERENCES settings(socket) ON DELETE RESTRICT,  -- ADR-004
    status      TEXT NOT NULL DEFAULT 'inactive'
                CHECK (status IN ('inactive', 'active')),
    project_id  INTEGER,                           -- зарезервировано (решение C1):
                                                   -- в MVP не используется, CRUD проектов нет
    created_at  TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_scenarios_status ON scenarios(status);

-- Миграция 001: правила сценариев
CREATE TABLE IF NOT EXISTS scenario_rules (
    id          SERIAL PRIMARY KEY,
    scenario_id INTEGER NOT NULL
                REFERENCES scenarios(id) ON DELETE CASCADE,      -- FR-M1: каскад
    rule_type   TEXT NOT NULL
                CHECK (rule_type IN ('set_key','replace_value','set_path','set_body')),
    match_key   TEXT,          -- ключ для set_key; ПУТЬ для set_path (ADR-002/U3)
    match_value TEXT,          -- искомое значение для replace_value
    new_value   TEXT NOT NULL,
    value_type  TEXT NOT NULL DEFAULT 'string'
                CHECK (value_type IN ('string','number','boolean','json')),
    direction   TEXT NOT NULL DEFAULT 'both'
                CHECK (direction IN ('request','response','both')),
    enabled     BOOLEAN NOT NULL DEFAULT TRUE,
    order_index INTEGER NOT NULL DEFAULT 0        -- порядок в редакторе; детерминизм мёржа (§6)
);
CREATE INDEX IF NOT EXISTS idx_scenario_rules_scenario
    ON scenario_rules(scenario_id, order_index);

-- Миграция 001: реестр версий схемы (§5)
CREATE TABLE IF NOT EXISTS schema_migrations (
    version    INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at TIMESTAMP NOT NULL DEFAULT NOW()
);
```

### 4.2 Семантика полей и связь с существующей моделью

- **Связь с target:** `scenarios.socket → settings.socket` (TEXT FK). Target обязателен (FR-M3: ссылка на несуществующий target → 422). FK RESTRICT гарантирует, что цель нельзя удалить под сценарием (ADR-004).
- **Статусы:** одно поле `status` (`inactive|active`). Отдельное `enabled` у сценария в MVP не вводится (бриф §9.1). Активация идемпотентна.
- **Правила сценария** структурно идентичны строкам `rules` (те же 4 типа, direction, value_type, кастинг `_cast_value`) + `scenario_id`, `order_index`, `enabled`. Поле `match_count`/`last_match_at` у правил сценариев **нет** — диагностика match_count в MVP только для standalone-правил (архитектурный долг §17).
- **`order_index`** = позиция правила в списке редактора (UX: «правила применяются в порядке списка»). При whole-document сохранении присваивается как индекс в массиве payload (0-based).

### 4.3 Жизненный цикл

| Операция | Поведение |
|---|---|
| Создание сценария | INSERT scenarios + INSERT правил одной транзакцией; status='inactive' |
| PUT (whole-document) | UPDATE метаданных + DELETE всех scenario_rules + INSERT новых — одна транзакция; status **не меняется** (активация — отдельный endpoint) |
| DELETE сценария | FK ON DELETE CASCADE удаляет правила |
| activate/deactivate | UPDATE status + `updated_at = NOW()` |
| Удаление target | 409, если есть сценарии, ссылающиеся на socket (ADR-004); standalone-правила цели удаляются как сегодня |
| Retention | MAX_LOGS не затрагивается; сценарии не чистятся retention'ом |

### 4.4 Существующие таблицы

`targets(settings)`, `rules`, `logs`, `messages` **не изменяются** (FR-M6/§26). Единственное добавление к поведению — проверка сценариев при удалении цели (ADR-004), контракт ответа дополняется новым кодом 409 в частном случае.

---

## 5. Миграции БД

**Решение (ADR-005):** оставить существующий `SCHEMA` + `_migrate()` **замороженными** (они описывают легаси-таблицы и гарантируют backward compatibility), и добавить рядом минимальный **версионированный runner** в том же `database.py`. Alembic отклонён как избыточный для локального инструмента с одним разработчиком (бриф §9.4: «без тяжёлых фреймворков»).

Механизм:

```text
MIGRATIONS: list[tuple[int, str, str]] = [
    (1, "scenarios", "<DDL из §4.1>"),
    # будущие фазы добавляют (2, ...), (3, ...) — только append, никогда правка применённых
]

_run_versioned_migrations(conn):
    CREATE TABLE IF NOT EXISTS schema_migrations (...)
    applied = SELECT version FROM schema_migrations
    for version, name, sql in MIGRATIONS where version not in applied (по возрастанию):
        BEGIN; execute(sql); INSERT INTO schema_migrations; COMMIT
```

Свойства:
- **Идемпотентность:** `IF NOT EXISTS` + реестр версий; повторный старт безопасен.
- **Последовательность:** версии применяются по возрастанию, в транзакции.
- **Тест-совместимость:** runner вызывается внутри `init_db()` → тесты получают схему автоматически, отдельного шага миграций в CI/pytest не нужно (§14).
- **Старые базы:** существующие таблицы уже созданы `SCHEMA`/`_migrate()`; миграция 001 только добавляет новые объекты — данные `targets/rules/logs/messages` не затрагиваются (acceptance FR-M1).
- **Будущее:** network actions / recordings добавляются миграциями 002+ без нового механизма.

---

## 6. Доставка активных сценариев аддону

### 6.1 Механизм (ADR-001): мёрж в `/api/internal/rules` на стороне backend

Backend расширяет сборку внутреннего payload: к результату `build_internal_rules(rules, settings)` примёрживаются правила **активных** сценариев в **ту же схлопнутую структуру**. Аддон получает единый payload прежней формы — изменения в парсинге/применении аддона **не требуются**, активные сценарии применяются тем же пайплайном движка, что standalone-правила (FR-M4).

```python
# backend/app/routers/internal.py (псевдокод целевого поведения)
rules     = await crud.list_rules(db)
settings  = await crud.list_settings(db)
grouped   = build_internal_rules(rules, settings)          # БЕЗ ИЗМЕНЕНИЙ
scenarios = await crud.list_scenarios(db, status="active")
if scenarios:
    scen_rules = await crud.list_scenario_rules_for(scenario_ids)
    grouped = apply_scenario_overrides(grouped, scenarios, scen_rules)
return grouped
```

`build_internal_rules()` остаётся байт-в-байт как сегодня (на неё написаны тесты) — вся новая логика в отдельной чистой функции `apply_scenario_overrides()` в `services.py`.

### 6.2 Алгоритм мёржа (детерминизм FR-M4)

Схлопнутые словари (`set_keys`/`replace_values`/`set_paths`/`body`) семантически «last-write-wins». Детерминированный результат задаётся **порядком записи**:

```text
1. standalone-правила           — как сегодня (ORDER BY socket, id)
2. правила активных сценариев   — сценарии по id ПО УБЫВАНИЮ,
                                   правила внутри сценария по order_index ПО ВОЗРАСТАНИЮ
Следствие:
   - меньший id сценария записывается последним → ВЫИГРЫВАЕТ (решение BA);
   - внутри сценария выигрывает правило с большим order_index (позднее в списке);
   - правило любого активного сценария перезаписывает standalone-правило
     в том же слоте (§6.4 — допущение с эскалацией);
   - включённые (enabled=TRUE) правила учитываются, выключенные — нет (паритет с rules).
```

Кастинг значений — тем же `_cast_value` при сборке payload (паритет со standalone: аддон получает уже приведённые значения). Правила сценария раскладываются по направлениям `request/response/both` идентично `build_internal_rules`. Сценарий без включённых правил не влияет на payload.

Уточнения семантики (по итогам architecture review ARCH-008/009):
- «меньший id выигрывает» действует на уровне **слота** (ключ словаря), а не сценария целиком: если сценарий с меньшим id задаёт `set_body`, а другой — `set_path` того же направления, после мёржа в payload присутствуют оба, но `apply_direction` игнорирует `set_paths` при наличии `body` (BR-006). Детерминизм не нарушен; UI-баннер активных сценариев информирует о совместном применении.
- Внутри применения одного направления приоритет типов правил — существующая семантика `apply_rules`/`apply_direction`: `body` вытесняет всё, затем `set_keys` над `replace_values` (порядок if/elif), затем `set_paths`. UI-баннер конфликтов в редакторе покрывает только пару `body`+`set_path`, как сегодня.

Целевая сигнатура (чистая функция, unit-тестируемая):

```python
def apply_scenario_overrides(
    grouped: dict,
    scenarios: list[dict],        # активные, с полем socket
    scenario_rules: list[dict],   # правила со scenario_id, order_index и полями правила
) -> dict: ...
```

Инвариант (ARCH-010): сокет активного сценария **всегда** присутствует в `grouped` (FK RESTRICT + `build_internal_rules` создаёт бакет для каждой цели из `settings`). Отсутствие бакета — программная ошибка (допустим KeyError), защитный `setdefault` не добавляется.

### 6.3 Инвалидация кэша и задержка применения

- Механизм — существующий TTL-поллинг (`RULES_TTL=2.0`): аддон перечитывает payload не реже чем раз в TTL. Push-инвалидация в MVP **не вводится** (бриф §9.2: «инвалидация достигается TTL»).
- Латентность activate/deactivate ≤ `RULES_TTL + время запроса` ≈ 2–3 с — acceptance FR-M4 выполняется; UX-тост «изменения применятся в течение 2–3 секунд» (UX-спека `scen.activated`) **подтверждён архитектурой**. Улучшать (уменьшать TTL, вводить push) не требуется и не рекомендуется: частый поллинг не нужен (один потребитель), push-канал усложняет graceful degradation.
- При недоступности backend во время activate аддон остаётся на последнем кэше — поведение unchanged (BR-017).

### 6.4 Открытое продуктовое допущение (эскалация)

```text
UNKNOWN: кто выигрывает при конфликте standalone-правила и правила активного
         сценария в одном слоте (бриф FR-M4 определяет конфликт только между
         сценариями).
IMPACT:  поведение подмены в смешанном режиме (standalone + сценарии одновременно).
WORKING ASSUMPTION: активный сценарий перезаписывает standalone-правило
         (сценарий мёржится после standalone).
RATIONALE: активация — явное временное намерение «симулировать состояние»;
           residual standalone-правило не должно молча ломать симуляцию;
           deactivate возвращает standalone-поведение целиком.
WHAT WOULD CHANGE THE DECISION: dogfood покажет, что пользователи держат
           standalone-правила как «базовый слой», который должен переживать
           активации. Тогда — изменить порядок мёржа (одна строка), формат
           payload не меняется.
```

Следствие для документации (ARCH-011, отразить в README): при активном сценарии с `set_body` standalone-правила той же цели/направления фактически отключаются (body вытесняет всё); при deactivate возвращаются. Наблюдаемое поведение, в MVP без изменений.

### 6.5 Поведение смежных случаев

- **Цель сценария disabled** (`settings.enabled=false`): `_detect_socket` аддона пропускает выключенные цели → правила сценария не применяются, status в БД остаётся `active`. Семантика: сценарий активен, но его цель выключена. В MVP достаточно; UI может показать это позже (долг §17).
- **Несколько активных сценариев на один target:** применяются вместе, конфликт детерминирован (§6.2). UI показывает информационный banner (UX §4.3).
- **Сценарий на target, отсутствующий в payload:** невозможен благодаря FK (target проверяется при создании/обновлении, удаление target блокируется).

---

## 7. Rule Engine: вынос из addon.py

### 7.1 Целевая структура (spec §36, бриф FR-M2)

```text
mitmproxy/
    addon.py            # тонкий: константы, urllib-хелперы, TTL-кэш, хуки mitmproxy
    engine/
        __init__.py     # реэкспорты публичных функций
        matcher.py      # detect_socket(url, grouped, kind, method) — из Interceptor._detect_socket
        rules.py        # apply_direction(dir_cfg) — оркестрация применения букета направления
        transformations.py  # parse_path, set_by_path, apply_rules, apply_paths — чистые JSON-преобразования
        conditions.py   # заглушка (docstring «зарезервировано для Phase 3»)
        network.py      # заглушка (Phase 4; WS-симуляция Phase 4/5 также разместится здесь — ARCH-007)
        scenarios.py    # заглушка (задел: клиентская сторона сценариев при изменении delivery)
```

Правила разбиения:
- **Чистые функции** (без I/O, без mitmproxy-объектов): принимают данные + конфигурацию, возвращают результат. Это делает движок unit-тестируемым без mitmproxy и backend (NFR тестируемости, §33 spec).
- **I/O остаётся в addon.py:** `_http_get_json/_http_post_json`, TTL-кэш `_get_rules`, `_push_log` — инфраструктурный слой.
- **stdlib-only:** движок не импортирует ничего вне стандартной библиотеки (ограничение бинарного mitmproxy, бриф §9.3).

### 7.2 Обратная совместимость (обязательное условие)

`test_addon.py` использует `addon._parse_path`, `addon._set_by_path`, `addon.apply_rules`, `addon.apply_paths` (и экземпляр `Interceptor` с `_detect_socket`). Поэтому:

1. Функции **переезжают** в `engine/` под каноническими именами (`parse_path`, `set_by_path`, `apply_rules`, `apply_paths`, `apply_direction`, `detect_socket`).
2. `addon.py` сохраняет **реэкспорты**: `from engine.transformations import parse_path as _parse_path, ...`, `from engine.rules import apply_direction`, метод `Interceptor._detect_socket` делегирует в `engine.matcher.detect_socket`. Требование FR-M2 «addon.py не содержит функций применения» выполняется: определения живут в движке; 162 теста проходят **без правок**.
3. Новые unit-тесты движка добавляются отдельно (`backend/tests/test_engine.py` — импорт через существующий sys.path-приём), покрытие функций применения расширяется на сценарные мёржи (тестируется `apply_scenario_overrides` в backend-тестах, т.к. живёт в `services.py`).
4. `mitmproxy/Dockerfile`: добавить `COPY engine/ /app/engine/`. Загрузка `mitmdump -s /app/addon.py` делает каталог скрипта импортируемым; приёмка — контейнер стартует и правила применяются (интеграционная проверка AWP-02).

Порядок применения приоритетов сохраняется 1-в-1 (`set_body` → `set_keys/replace_values` → `set_paths`, BR-006): функция `apply_direction` переносится без изменения логики.

---

## 8. REST API сценариев

Конвенции существующего API сохранены: префикс `/api/*`, ошибки `{"detail": "..."}`, коды 401/404/409/422, роутер = тонкий слой над crud, OpenAPI-документация автогенерацией FastAPI (FR-M3). Auth: все маршруты защищены существующим middleware (API_TOKEN), отдельных Depends не требуется.

### 8.1 Эндпоинты

| Метод | Путь | Назначение | Успех | Ошибки |
|---|---|---|---|---|
| GET | `/api/scenarios` | список сценариев (ORDER BY id) | 200: массив `ScenarioListItem` | — |
| POST | `/api/scenarios` | создать (whole-document) | 200: `ScenarioDetail` | 409 дубль имени; 422 валидация |
| GET | `/api/scenarios/{id}` | детали + правила | 200: `ScenarioDetail` | 404 |
| PUT | `/api/scenarios/{id}` | обновить метаданные + полная замена правил | 200: `ScenarioDetail` | 404; 409 дубль имени; 422 |
| DELETE | `/api/scenarios/{id}` | удалить (правила каскадом) | 200: `{"ok": true}` | 404 |
| POST | `/api/scenarios/{id}/activate` | активировать (идемпотентно) | 200: `ScenarioDetail` (status=active) | 404 |
| POST | `/api/scenarios/{id}/deactivate` | деактивировать (идемпотентно) | 200: `ScenarioDetail` (status=inactive) | 404 |

Изменение `DELETE /api/settings/{socket}`: **409** `{"detail": "target has scenarios"}`, если на цель есть сценарии (ADR-004). **Политика (решение оркестратора по ARCH-001):** блокируется удаление цели при наличии **любого** сценария — активного или неактивного (FK RESTRICT физически не допускает орфанов). Это строже рекомендации UX-спеки §10.4 (только активные); UX-бейдж `scen.targetMissing` и QA-пункт «цель удалена → ⚠» в MVP недостижимы и помечены в UX-спеке как зарезервированные. Без сценариев поведение прежние.

### 8.2 Форматы (U1 закрыт: whole-document, ADR-006)

Запрос POST/PUT — единый документ (UX-спека §10.1):

```json
{
  "name": "Miner Offline",
  "description": "Майнеры в offline",
  "socket": "Miner WS",
  "rules": [
    {
      "rule_type": "set_path",
      "match_key": "miners[0].status",
      "match_value": null,
      "new_value": "offline",
      "value_type": "string",
      "direction": "response",
      "enabled": true
    },
    {
      "rule_type": "set_key",
      "match_key": "hashrate",
      "match_value": null,
      "new_value": "0",
      "value_type": "number",
      "direction": "response",
      "enabled": true
    }
  ]
}
```

- `rules` — полный набор: PUT **заменяет** правила целиком (порядок в массиве = `order_index`). Per-rule CRUD-эндпоинты не создаются (вне MVP).
- Поля правила повторяют контракт `RuleCreate` без `socket` (сокет берётся из сценария). `match_key` хранит путь для `set_path` (U3, ADR-002).
- `new_value` — строка (как в standalone-правилах); кастинг по `value_type` выполняет backend при сборке internal payload.

Ответы:

```json
// ScenarioListItem (GET /api/scenarios — массив)
{
  "id": 1, "name": "Miner Offline", "description": "Майнеры в offline",
  "socket": "Miner WS", "status": "active",
  "rules_count": 2, "created_at": "...", "updated_at": "..."
}

// ScenarioDetail (POST/GET/{id}/PUT/activate/deactivate)
{
  "id": 1, "name": "...", "description": "...", "socket": "Miner WS",
  "status": "active", "created_at": "...", "updated_at": "...",
  "rules": [
    { "id": 7, "order_index": 0, "rule_type": "set_path", "match_key": "miners[0].status",
      "match_value": null, "new_value": "offline", "value_type": "string",
      "direction": "response", "enabled": true }
  ]
}
```

`rules_count` в списке — aggregate-запросом (COUNT), правила в список не включаются (UX-строке достаточно счётчика; FR-M3).

### 8.3 Валидация и идемпотентность

| Проверка | Реализация | Ответ |
|---|---|---|
| Пустое имя | Pydantic `Field(min_length=1)` | 422 |
| Несуществующий target | проверка `settings.socket` до INSERT/UPDATE | 422 |
| Дубль имени | UNIQUE-констрейнт; перехват `asyncpg.UniqueViolationError` | 409 |
| Несуществующий id | fetchrow → None | 404 |
| Некорректные rule_type/value_type/direction | Pydantic Literal (переиспользуются типы `models.py`) | 422 |
| Повторный activate/deactivate | UPDATE без предусловий | 200 (идемпотентно, FR-M3/UX §6.1) |
| Сценарий без правил | допускается (UX §5.5: сохранить можно) | 200 |

Маппинг исключений БД (ARCH-002, закрывает гонки между предварительной проверкой и конкурентной записью):

| Исключение (asyncpg) | Контекст | Ответ |
|---|---|---|
| `UniqueViolationError` | дубль имени сценария (INSERT/PUT) | 409 |
| `ForeignKeyViolationError` | INSERT/PUT сценария с несуществующим target (гонка: цель удалили между проверкой и записью) | 422 |
| `ForeignKeyViolationError` | DELETE цели, на которую ссылаются сценарии (второй барьер ADR-004) | 409 |

Любые другие ошибки БД не перехватываются роутером и уходят в `error_handling_middleware` (500).

Транзакционность: создание и PUT выполняются в одной транзакции (`pool.acquire()` + `conn.transaction()`): либо сценарий+правила записаны целиком, либо ничего. `updated_at` устанавливается `NOW()` в SQL каждого UPDATE (PUT, activate, deactivate); триггер автообновления не вводится (ARCH-005).

### 8.4 Internal API

`GET /api/internal/rules` — контракт **по форме не меняется** (мёрж сценариев внутри той же структуры, §6). `POST /api/internal/logs` не меняется. Auth — INTERNAL_TOKEN, как сегодня.

---

## 9. ADR

### ADR-001: Доставка активных сценариев аддону

**Status:** Accepted
**Context:** аддон получает правила через `/api/internal/rules` с TTL-кэшем 2 с; формат — схлопнутые словари по socket/направлению; hot path не должен делать DB-вызовов (spec §31).
**Options:**
- A. Мёрж правил активных сценариев в существующий payload на стороне backend.
- B. Отдельный endpoint `/api/internal/scenarios` + отдельный кэш и отдельный пайплайн применения в аддоне.
- C. Push-инвалидация (WS-канал backend→аддон).
**Decision:** A (рекомендация BA подтверждена).
**Why:** нулевые изменения парсинга и применения в аддоне → минимальный риск для 162 тестов и поведения; один поллинг вместо двух; graceful degradation сохраняется автоматически.
**Rejected:** B — дублирует кэш/пайплайн, удваивает поллинг, ломает принцип «один формат — один движок»; нужен только при несовместимом формате (conditions/network в Phase 4+ — тогда и решать). C — новый канал, ломает BR-017-модель «аддон автономен при недоступном backend»; TTL-задержка приемлема (UX уже обещает 2–3 с).
**Consequences:** (+) аддон не меняется по сценариям в MVP; (−) формат схлопывания теряет информацию о происхождении правила (нет per-scenario диагностики в логах) — приемлемо для MVP, см. долг §17.

### ADR-002: Хранение правил сценария — таблица vs JSON-поле (+ U3)

**Status:** Accepted
**Options:**
- A. Отдельная таблица `scenario_rules` (FK CASCADE, order_index, индексы).
- B. JSONB-поле `rules` в `scenarios`.
**Decision:** A.
**Why:** симметрия 1-в-1 с таблицей `rules` (один ментальный и кодовый путь сборки payload, общий `_cast_value`, общие Pydantic-типы); реляционная целостность (FK, CHECK-констрейнты типов/направлений); читаемость и отладка данных в psql; future network actions/sequences тоже пойдут таблицами (spec §25).
**Rejected:** B — дешевле на старте, но: валидация только в приложении, эволюция схемы правил (новые фазы) сложнее, нет FK CASCADE на уровне БД. Выигрыш минимален при одном пользователе.
**U3 (поле path vs match_key):** принято `match_key` хранит путь для `set_path` — ровно как в `rules` и `build_internal_rules` (`slot["set_paths"][r["match_key"]]`). Отдельная колонка `path` не создаётся: это сломало бы симметрию и потребовало бы второго маппинга. FR-M1 упоминает «path (для set_path)» — требование удовлетворяется семантикой `match_key` (фиксируется в словаре данных и комментариях к схеме).

### ADR-003: Где живёт rule engine и как переиспользуется

**Status:** Accepted
**Options:**
- A. `mitmproxy/engine/` — stdlib-only пакет, единственный потребитель применения правил — аддон; backend только собирает payload.
- B. Общий пакет (напр. `common/`), импортируемый и backend, и аддоном.
- C. Дублирование логики применения в backend (валидация «что получится»).
**Decision:** A (структура §36/брифа FR-M2).
**Why:** backend правила не применяет — он их группирует и кастит (`build_internal_rules`); применение происходит исключительно в hot path аддона. Единая точка применения = один движок, одна семантика для standalone-правил и сценариев (сценарии попадают в тот же схлопнутый формат и применяются тем же `apply_direction`). Backend-функция `_cast_value` остаётся контрактной парой движка: значения кастятся при сборке payload, аддон получает готовые значений — это существующее разделение труда сохраняется.
**Rejected:** B — общая кодовая база между backend-окружением и бинарным mitmproxy-образом создаёт зависимость сборки/путей без выигрыша (backend применять правила не должен). C — дублирование семантики, источник расхождений.
**Consequences:** контракт «backend↔аддон» = форма payload (§6); любые будущие возможности (conditions/network) требуют расширения контракта — решается при подходе к Phase 3/4.

### ADR-004: Удаление target, на который ссылаются сценарии (U2)

**Status:** Accepted
**Options:**
- A. Запрет: `DELETE /api/settings/{socket}` → 409, пока есть сценарии (FK `ON DELETE RESTRICT` как страховка).
- B. Каскадное удаление сценариев вместе с целью.
- C. Осиротевшие сценарии (сценарий остаётся без цели).
**Decision:** A (рекомендация UX-спеки §10.4).
**Why:** самый простой и безопасный вариант: пользователь явным действием разбирает связь; нет необратимой потери сценариев (B) и нет невалидного состояния в БД (C). UX покрывает оба исхода, но выбранный — самый дешёвый в реализации и поддержке.
**Rejected:** B — деструктивно без явного согласия (сценарий — именованный артефакт ценности). C — требует ветки «target отсутствует» в payload/аддоне (сценарий без цели не матчится `_detect_socket` — мёртвые данные; UX-бейдж `scen.targetMissing` остаётся незадействованным в MVP, но спека его описывает на будущее).
**Consequences:** контракт `DELETE /api/settings/{socket}` дополняется кодом 409 (ранее только 404/200). Существующие тесты удаления целей без сценариев не затрагиваются. `crud.delete_setting` предварительно проверяет сценарии и возвращает признак для 409; FK RESTRICT — второй барьер.

### ADR-005: Механизм миграций БД

**Status:** Accepted
**Options:**
- A. Продолжать ad-hoc `_migrate()` (проверки information_schema).
- B. Лёгкий версионированный runner в `database.py` (`schema_migrations` + упорядоченный список SQL).
- C. Alembic.
**Decision:** B. `schema_migrations` — аналог `schema_version` из acceptance FR-M1 (семантически эквивалентный реестр версий схемы; ARCH-004).
**Why:** схема будет расти фазами (network actions, recordings); ad-hoc проверки колонок не масштабируются на новые таблицы и не дают порядка/идемпотентности по версиям. Runner на ~40 строк без новых зависимостей, вызывается в `init_db()` → совместим с тестами и Docker-стартом.
**Rejected:** A — не выполняет acceptance FR-M1. C — зависимость, отдельный CLI-шаг, конфликт с «миграции применяются при `docker compose up`»-моделью и тест-моделью без лишних шагов; несоразмерно для локального инструмента.
**Consequences:** легаси-путь (`SCHEMA`+`_migrate`) заморожен, но сохраняется (backward compatibility); все новые изменения схемы — только версиями 001+. Применённые миграции не редактируются.

### ADR-006: Формат API сценариев — whole-document vs per-rule CRUD (U1)

**Status:** Accepted
**Options:**
- A. Whole-document: POST/PUT принимают сценарий с полным массивом правил.
- B. Per-rule CRUD: отдельные эндпоинты на правила сценария.
**Decision:** A (рекомендация UX-спеки §10.1).
**Why:** редактор работает с локальным черновиком и сохраняет одним действием (UX-принцип «черновик вместо микро-сохранений»); одна транзакция = нет частичных состояний; меньше эндпоинтов/тестов/кода; порядок правил задаётся массивом тривиально.
**Rejected:** B — нужен только для конкурентного редактирования (нет: один пользователь) и больших сценариев (нет: десятки правил). Дороже в реализации при нулевом выигрыше в MVP.
**Consequences:** PUT всегда переписывает набор правил — клиент обязан присылать полный массив (UX это обеспечивает). Если будущий import (`.wsi.json`) потребует patch-операций — добавятся отдельные эндпоинты, whole-document сохранится.

### ADR-007: Секции целей — архитектура вынесена в отдельный набор ADR фичи

**Status:** Accepted (2026-11-13)
**Context:** Фича «Секции целей, drag-and-drop, массовые действия и сортировка
колонок» добавляет новую таблицу `sections`, колонку `settings.section_id`, пять
эндпоинтов `/api/sections*` и шесть новых клиентских ES-модулей. Этот документ
описывает архитектуру **MVP сценариев** (Phase 1 + срез Phase 2); фича секций к
сценариям ортогональна.

**Options:**
- A. Описать архитектуру секций здесь, добавив разделы в §4, §5, §8 и несколько
  новых ADR в §9.
- B. Держать архитектуру фичи в её собственном наборе документов, а здесь
  зафиксировать только точку входа и инварианты, общие с MVP сценариев.

**Decision:** **B.** Единственный источник архитектурных решений по секциям —
**`docs/features/target-sections-mass-actions/04-adr.md`** (ADR **TSM-001…TSM-013**)
вместе с **`docs/features/target-sections-mass-actions/03-architecture.md`**.
Нумерация ADR в этом документе на них **не распространяется**: согласно правилу
нумерации **TSM-011** (`04-adr.md`), легаси-ADR из этого файла цитируются **с
именем файла** (`QA_SIMULATOR_ARCHITECTURE.md: ADR-004`), а фичевые — с префиксом
`TSM-`.

**Why:** дублирование одного и того же решения в двух файлах создаёт второй
источник истины, который неизбежно расходится при правках. Фича уже имеет полный
архитектурный цикл (требования → UX-спек → архитектура → 13 ADR →
трассируемость → architecture review) в `docs/features/target-sections-mass-actions/`.

**Rejected:** A — потребовал бы переписать §4 «Модель данных» и §8 «REST API»,
которые нормативно описывают именно сценарии, и привело бы к двум
конкурирующим описаниям одной схемы.

**Consequences и точки сопряжения с этим документом.** Фича секций обязана
соблюдать и соблюдает следующие решения MVP сценариев:

| Решение этого документа | Как учтено в фиче секций |
|---|---|
| **ADR-004** (§9): цель со сценариями не удаляется, `409 target has scenarios`, FK `ON DELETE RESTRICT` | Массовое удаление целей проверяет защиту **поштучно**: защищённые цели не получают `DELETE`, серверный `409` трактуется как ожидаемый bucket `blocked`, а не как сбой; обход защиты запрещён. См. `04-adr.md` TSM-002, `01-requirements.md` BR-4/BR-6, `BUSINESS_RULES.md` BR-029 |
| **ADR-005** (§9) и §5: версионированный runner `schema_migrations`, легаси-`SCHEMA`/`_migrate()` заморожены, применённые миграции не редактируются | Таблица `sections` и колонка `settings.section_id` добавлены **миграцией 002** (`MIGRATIONS`, имя `"sections"`) — append-only, идемпотентно, без backfill. См. `04-adr.md` TSM-001/TSM-010 |
| **ARCH-002** (§8.3): маппинг исключений БД в HTTP-коды | `UniqueViolationError` → `409` (дубль имени секции), `ForeignKeyViolationError` → `422` для ссылки на секцию в теле цели. См. `04-adr.md` TSM-009 |
| §6.1 **ADR-001**: мёрж в `/api/internal/rules` на стороне backend | Состав payload аддона **не изменился**: `services.build_internal_rules()` не читает `section_id`, файл не редактировался. Инвариант закреплён тестом `backend/tests/test_sections.py::TestInternalRulesPayloadInvariant` |
| §11 Безопасность: `auth_middleware`, `_AUTH_EXEMPT_PREFIXES` | `/api/sections*` попадает под существующую Bearer-аутентификацию автоматически и в исключения **не** добавлен |
| §14 Совместимость с существующими тестами | `pytest` — 373 passed, `make test-js` — 53 passed, `make lint` чисто; новых зависимостей нет (ни Python, ни npm) |

**Где читать дальше:** модель данных и ограничения целостности —
`docs/product/DOMAIN_MODEL.md` (раздел «Section»); бизнес-инварианты —
`docs/product/BUSINESS_RULES.md` BR-021…BR-037; функциональные требования —
`docs/product/CURRENT_FUNCTIONAL_REQUIREMENTS.md` FR-031…FR-039; контракты API и
UI — корневой `INTERFACE.md`; трассировка —
`docs/product/REQUIREMENTS_TRACEABILITY.md`.

---

## 10. Производительность (spec §31, NFR брифа)

| Требование | Механизм |
|---|---|
| Hot path аддона без DB/блокировок | TTL-кэш `_get_rules` сохранён; сценарии приходят в том же payload — новых обращений к backend в аддоне нет |
| Lookup O(1)/кэш | структура payload не меняется: словари по socket и по ключам; `_detect_socket` — линейный по числу целей (единицы), как сегодня |
| Стоимость сборки payload | +2 запроса к `/api/internal/rules` (активные сценарии + их правила) раз в TTL (2 с) от одного потребителя — пренебрежимо; при отсутствии активных сценариев второй запрос не выполняется |
| DB при CRUD сценариев | транзакции на pool; индексы `idx_scenarios_status`, `idx_scenario_rules_scenario` |
| UI | без real-time поллинга сценариев: обновление списка по входу на вкладку и после действий (UX §10.6) |

---

## 11. Безопасность

- **Auth:** новые маршруты `/api/scenarios/*` защищены существующим middleware автоматически (API_TOKEN); `/api/internal/*` — INTERNAL_TOKEN. Без/с неверным токеном — 401 `{"detail": "unauthorized"}` (acceptance FR-M3). Токены пустые = auth отключён — существующая backward-compatible модель, не меняется.
- **Секреты:** токены не логируются и не сохраняются в БД; internal payload содержит только правила/цели; логирование аддона (`logger.info("[%s] изменено")`) секретов не содержит. `_auth_headers()` не попадает в логи.
- **Инъекции:** все DB-операции параметризованы ($n); конструирование SQL в crud следует существующему документированному паттерну (ruff S608 ignore).
- **XSS UI:** имя/описание сценария — пользовательский текст; рендер в `modules/scenarios.js` обязан следовать существующему паттерну (экранирование/`textContent`, как в rules.js) — ограничение для Developer (UX-спека §12.1).
- **CORS/security headers/localhost proxy binding:** не изменяются (spec §32).
- **Целостность данных:** FK RESTRICT/CASCADE + UNIQUE имени + CHECK-констрейнты типов.

---

## 12. Observability и логирование

Минимально необходимый набор (продукт локальный):

| Событие | Где | Формат |
|---|---|---|
| create/update/delete/activate/deactivate сценария | backend, `logger.info` в router/service | `scenario %s: id=%d name=%s` (без токенов и тел правил) |
| Применение подмен к трафику | аддон (существующий) | `[%socket%] изменено / без изменений` — без изменений; сценарные правила видны через `changed=true` + `changed_paths` в логах (acceptance FR-M4) |
| Ошибка поллинга правил | аддон (существующий warning) | не меняется |
| Ошибка internal endpoint | error_handling_middleware | 500 `{"detail": "internal server error"}` + лог исключения |

Метрика успеха MVP «активации используются» (бриф §10) закрывается подсчётом по `scenarios.updated_at`/логам приложения; отдельная таблица аудита активаций в MVP не создаётся (долг §17).

---

## 13. Отказы и устойчивость

| Отказ | Обнаружение | Поведение системы | UX |
|---|---|---|---|
| Backend недоступен при поллинге правил | exception в `_http_get_json` | аддон на последнем кэше (BR-017); warning | трафик идёт без изменений/с последними правилами |
| Backend недоступен при activate/deactivate | ошибка запроса UI | состояние в БД не меняется | откат тумблера + toast err (UX §6.1) |
| PG недоступен при старте backend | exception в `init_db` | fail fast (lifespan), контейнер рестартует | UI недоступен |
| Конфликт имени при гонке двух сохранений | UniqueViolationError | 409 второму | инлайн-ошибка под полем имени (UX §5.7) |
| Удаление target под активным сценарием | проверка + FK RESTRICT | 409, данные целы | toast err (цели создаются раньше сценариев; случай редкий) |
| Битый JSON в трафике | JSONDecodeError | пропуск без изменений (как сегодня) | — |

Повторные запросы (retry UI) безопасны: activate/deactivate идемпотентны; PUT идемпотентен по содержанию (полная замена).

---

## 14. Совместимость с существующими тестами

1. **162 теста — регрессионный барьер.** Реэкспорты в `addon.py` (§7.2) сохраняют `addon.apply_rules/_parse_path/...`; `build_internal_rules` не изменяется; контракт `/api/internal/rules` по форме не меняется (проверяется `test_integration.py`); поведение `DELETE /api/settings/{socket}` без сценариев не меняется.
2. **Модель тестовой БД сохраняется:** тесты используют реальный PostgreSQL через `DATABASE_URL`; `fresh_db` вызывает `init_db()` (теперь и с versioned-миграциями) и чистит таблицы. **Обязательное изменение conftest:** добавить `"scenario_rules", "scenarios"` в список очистки fresh_db, **после** существующих (дети раньше родителей: `scenario_rules` до `scenarios`; `settings` чистится после `scenarios` из-за FK RESTRICT — порядок: `scenario_rules → scenarios → rules → logs → settings → messages`).
3. **PostgreSQL-специфика:** DDL использует только стандартные возможности PG (SERIAL, TEXT, CHECK, FK), уже применяемые в `SCHEMA`; новых драйверов/расширений нет. Runner миграций — чистый asyncpg.
4. **Новые тесты:** unit — движок (`test_engine.py`), `apply_scenario_overrides` (мёрж-порядок, конфликты, disabled-правила); API — CRUD/activate/409/422/404; integration — активный сценарий виден в `/api/internal/rules`, deactivate убирает; миграции — идемпотентный повторный `init_db`.
5. CI-пайплайн не меняется (ruff/mypy/pytest). **Уточнение покрытия (ARCH-003):** mypy в CI запускается только для `backend/app/` — новые backend-файлы покрываются автоматически; для `mitmproxy/engine/` в MVP действуют ruff + unit-тесты (статус-кво CI: mypy на `mitmproxy/` не запускается, расширение CI-команды — осознанно отложено, чтобы не шуметь по легаси-`addon.py`). Новые backend-тесты покрываются `backend/tests/`.

---

## 15. Трассируемость требований

| Требование | Тип | Архитектурный компонент | Технический механизм | Риск | Статус |
|---|---|---|---|---|---|
| FR-M1: таблицы scenarios/scenario_rules | FUNC | database.py, миграция 001 | DDL §4 + runner §5 | потеря данных — исключена аддитивностью | Covered |
| FR-M1: schema_version, последовательность, идемпотентность | FUNC | `schema_migrations` + MIGRATIONS | §5, ADR-005 | — | Covered |
| FR-M1: каскад правил сценария | FUNC | FK ON DELETE CASCADE | §4.1 | — | Covered |
| FR-M1: уникальность имени, 409 | FUNC | UNIQUE + перехват UniqueViolation | §8.3 | — | Covered |
| FR-M1: существующие таблицы не изменяются | FUNC | SCHEMA/_migrate заморожены | §5 | — | Covered |
| FR-M2: функции применения вне addon.py | FUNC | mitmproxy/engine/ | §7 | регрессия поведения — митигирована реэкспортами и переносом без правки логики | Covered |
| FR-M2: 162 теста без изменения поведения | NFR | реэкспорты addon.py, неизменность build_internal_rules | §7.2, §14 | — | Covered |
| FR-M2: unit-тесты движка | NFR | test_engine.py | §14.4 | — | Covered |
| FR-M2: приоритеты set_body→set_key/replace→set_path | FUNC | apply_direction без изменений | §7.2 | — | Covered |
| FR-M3: CRUD + activate/deactivate | FUNC | routers/scenarios.py + crud | §8 | — | Covered |
| FR-M3: auth, 401/404/409/422 | SEC | существующий middleware + валидация | §8.3, §11 | — | Covered |
| FR-M3: 4 типа правил, direction, кастинг как сегодня | FUNC | scenario_rules + `_cast_value` при сборке | §4, §6.2 | — | Covered |
| FR-M3: target обязан существовать (422) | FUNC | FK + проверка в crud | §8.3 | — | Covered |
| FR-M3: идемпотентная активация | FUNC | UPDATE без предусловий | §8.3 | — | Covered |
| FR-M4: применение ≤ TTL+1 с | PERF | мёрж в /api/internal/rules + TTL-поллинг | §6.3 | — | Covered |
| FR-M4: детерминизм конфликтов (меньший id) | FUNC | порядок мёржа §6.2 | ADR-001 | конфликт vs standalone — допущение §6.4 | Covered (с эскалацией) |
| FR-M4: graceful degradation | RELIABILITY | TTL-кэш на последнем успешном payload | §13 | — | Covered |
| FR-M4: internal под INTERNAL_TOKEN | SEC | middleware | §11 | — | Covered |
| FR-M4: логи changed/changed_paths | FUNC | аддон без изменений | §12 | — | Covered |
| FR-M5: UI список/редактор/toggle | FUNC | API-контракт §8 (реализация — UX-спека) | — | — | Covered (контракт) |
| FR-M6: backward compatibility §26 | NFR | весь дизайн аддитивный; заморозка легаси-пути | §3, §5, §7.2, §14 | — | Covered |
| NFR perf (§31) | NFR | §10 | — | — | Covered |
| NFR security (§32) | NFR | §11 | — | — | Covered |
| NFR Docker/env (§35) | NFR | compose без изменений; Dockerfile +COPY engine | §7.2 | — | Covered |
| UX U1 (формат payload) | FUNC | whole-document | ADR-006 | — | Closed |
| UX U2 (удаление target) | FUNC | 409 RESTRICT | ADR-004 | — | Closed |
| UX U3 (path vs match_key) | FUNC | match_key | ADR-002 | — | Closed |

Вне scope (не проектируется): conditions, network actions, sequences, projects CRUD, record/replay, export/import, duplicate, CLI (бриф §5.4).

---

## 16. Технические риски

| # | Риск | Вероятность | Влияние | Доказательство | Митигация | Contingency | Owner |
|---|---|---|---|---|---|---|---|
| R1 | Рефакторинг addon.py сломает поведение/тесты | LOW | HIGH | тесты ссылаются на имена в addon.py напрямую | реэкспорты (§7.2), перенос без правки логики, прогон 162 тестов до/после | откат рефакторинга — движок изолирован | Planner/Developer |
| R2 | Мёрж сценариев изменит payload для существующих standalone-конфигов | LOW | HIGH | контракт проверяется test_integration | `build_internal_rules` не трогается; мёрж только при наличии активных сценариев; интеграционные тесты на «сценариев нет → payload идентичен» | feature-flag в internal endpoint (env) | Developer |
| R3 | Конфликт сценарий vs standalone воспринят как баг | MEDIUM | MEDIUM | семантика не определена брифом | допущение §6.4 задокументировано в UI-banner'е (UX §4.3 покрывает активные сценарии) | смена порядка мёржа (1 строка) | BA (dogfood) |
| R4 | Миграция 001 на «живой» базе с данными | LOW | HIGH | данные есть у владельца | аддитивный DDL, IF NOT EXISTS, транзакция; приёмка на копии | ручное восстановление из pg_dump | Developer |
| R5 | Импорт `engine/` в контейнере mitmproxy | LOW | MEDIUM | Dockerfile копирует сейчас только addon.py | COPY engine/; приёмочный запуск контейнера в AWP-02 | встроить engine как модуль рядом с addon.py (sys.path bootstrap) | Developer |
| R6 | Тесты сценариев конфликтуют с общими таблицами (fresh_db) | LOW | LOW | общий список очистки в conftest | порядок очистки с учётом FK (§14.2) | TRUNCATE CASCADE в fresh_db | Developer |
| R7 | TTL-задержка воспринята как «не работает» | LOW | LOW | риск R7 брифа | UX-тост и переходный бейдж уже спроектированы | уменьшить RULES_TTL (env, без кода) | — |

---

## 17. Архитектурный долг (осознанно отложено)

| Отложено | Почему | Риск | Триггер пересмотра |
|---|---|---|---|
| `match_count`/диагностика для правил сценариев | logs-механизм считает только standalone (`insert_log`); для сценариев нужен источник «какое правило сработало» в payload | LOW | Phase 3+ / запрос dogfood |
| Аудит-лог активаций (таблица) | MVP достаточно app-логов + updated_at | LOW | Phase 7 (автоматизация, CI-использование) |
| Push-инвалидация кэша | TTL достаточен; BR-017 | LOW | рост RULES_TTL или требования Playwright к латентности |
| `project_id` не используется | решение C1: один неявный проект | LOW | Phase 8 (Projects) |
| Поведение «цель сценария disabled» в UI | статус БД не меняется, трафик не матчится | LOW | жалоба dogfood |
| Приоритет сценарий vs standalone | допущение §6.4 | MEDIUM | итоги dogfood до Phase 3 |
| Формат payload для conditions/network | появится в Phase 3/4 | MEDIUM | при старте фаз — отдельный ADR о расширении контракта |
| Легаси-путь SCHEMA/_migrate не версионирован | заморожен ради совместимости | LOW | не трогать; новые изменения только версиями |
| `targets.js` впритык к лимиту 1500 строк (факт — **1496**) | фича секций исчерпала бюджет: массовый код уже вынесен в `targetsMass.js` (ADR **TSM-013** в `docs/features/target-sections-mass-actions/04-adr.md`), DnD — в `targetsDnd.js` | MEDIUM | следующее изменение вкладки «Цели» → извлечь CRUD секций в `targetsSectionsUi.js` по новому ADR |
| Дубль словаря `backend/static/i18n.js` (не используется) | живой словарь — `backend/static/modules/i18n.js`; дубль исторический и никем не импортируется | LOW | удаление отдельной задачей: требует проверки, что ни один HTML-тег не ссылается на старый путь |

---

## 18. Архитектурные work packages (для Planner)

> Границы пакетов, не задачи. Порядок: AWP-01 → AWP-03 (зависимость по схеме); AWP-02 технически независим от AWP-01/03 (мёрж сценариев — backend-код в `services.py`) и может идти параллельно; рекомендуется, однако, завершить AWP-02 до интеграционного прогона AWP-03, чтобы правила сценариев проверялись уже вынесенным движком (ARCH-012). AWP-04 зависит от контрактов AWP-03. Нумерация миграций в DDL — `(1, ...)` (§5), в тексте допустима ссылка «001+» как синоним.

### AWP-01 — Схема БД и миграции
- **Цель:** таблицы `scenarios`, `scenario_rules`, `schema_migrations`; versioned-runner в `init_db`.
- **Компоненты:** `backend/app/database.py`, `backend/tests/conftest.py` (очистка).
- **Требования:** FR-M1 (полностью).
- **Зависимости:** нет.
- **Ограничения:** существующие `SCHEMA`/`_migrate` не редактировать; DDL аддитивный, идемпотентный, транзакционный; только возможности PG, уже используемые проектом; никаких новых зависимостей.
- **Приёмка:** повторный `init_db` безопасен; данные легаси-таблиц целы; fresh_db чистит новые таблицы в корректном FK-порядке; тест миграций на идемпотентность.

### AWP-02 — Rule engine (вынос из addon.py)
- **Цель:** `mitmproxy/engine/` (matcher/rules/transformations + заглушки conditions/network/scenarios), тонкий `addon.py`, реэкспорты, Docker-образ с движком.
- **Компоненты:** `mitmproxy/addon.py`, `mitmproxy/engine/*`, `mitmproxy/Dockerfile`, новые unit-тесты движка.
- **Требования:** FR-M2 (полностью).
- **Зависимости:** нет (независим от AWP-01/03); рекомендуется делать **до** AWP-03, чтобы сценарии сразу применялись движком.
- **Ограничения:** stdlib-only; логика функций переносится 1-в-1 (никаких «попутных улучшений» семантики); реэкспорты обязательны; поведение `_get_rules`/`_push_log`/хуков не меняется.
- **Приёмка:** 162 теста зелёные без правок (допустимы только изменения импортов в тестах при желании, но не обязательны); контейнер mitmproxy стартует и применяет правила; новые тесты движка; ruff чистый, unit-тесты зелёные (mypy на `mitmproxy/` в CI не запускается — §14.5, ARCH-003).

### AWP-03 — Backend сценариев (CRUD + delivery)
- **Цель:** Pydantic-модели, CRUD в `crud.py`, `routers/scenarios.py`, `apply_scenario_overrides` в `services.py`, мёрж в `internal.py`, 409 в `routers/settings.py`+`crud.delete_setting`.
- **Компоненты:** `models.py`, `crud.py`, `services.py`, `routers/scenarios.py`, `routers/internal.py`, `routers/settings.py`.
- **Требования:** FR-M3, FR-M4, ADR-001/002/004/006, закрытие U1–U3.
- **Зависимости:** AWP-01.
- **Ограничения:** `build_internal_rules` не изменять; мёрж — чистая функция; порядок мёржа строго §6.2; транзакционность CRUD; формат ошибок `{"detail": ...}`; без изменений middleware.
- **Приёмка:** unit-тесты мёржа (порядок, конфликты сценариев, disabled-правила, сценарий vs standalone); API-тесты всех кодов (200/404/409/422, идемпотентность); integration: активный сценарий присутствует в payload, после deactivate — отсутствует; payload без сценариев побайтово идентичен текущему.

### AWP-04 — UI модуль сценариев
- **Цель:** вкладка «Сценарии» по UX-спеке (`modules/scenarios.js` + правки index.html/state.js/app.js/i18n.js).
- **Компоненты:** `backend/static/*`.
- **Требования:** FR-M5; спецификация взаимодействия — UX-документ (полностью покрывает UI-поведение); архитектура предоставляет контракты §8.
- **Зависимости:** AWP-03 (контракты).
- **Ограничения:** vanilla JS/Tailwind CDN/ES-модули без сборки; i18n RU/EN; экранирование пользовательского текста; существующие вкладки не меняются.
- **Приёмка:** чек-листы UX-спеки §12; core-loop J2 брифа end-to-end («Miner Offline»).

### Сквозной gate поставки (FR-M6)
Каждый AWP завершается прогоном: 162+N тестов, ruff, ruff format, mypy, Docker build; итог поставки — dogfood-сценарий «Miner Offline» (бриф §3 fit-критерий) и обновление README (раздел Scenarios).

---

## Приложение A. Словарь контрактов (краткая справка для Planner/Developer)

- **Payload `/api/internal/rules` (неизменная форма):** `{socket: {url_match, enabled, kind, method, request: {set_keys, replace_values, set_paths, body}, response: {...}}}`; значения уже приведены `_cast_value`; `body` вытесняет остальные правила направления при применении (`apply_direction`).
- **Порядок мёржа сценариев:** standalone (id asc) → сценарии active (id desc) → внутри сценария правила (order_index asc); словари last-write-wins.
- **Статусы сценария:** `inactive` (по умолчанию) / `active`; переключение только через `/activate`/`/deactivate`, идемпотентно.
- **Идентификация target:** `socket` (TEXT), FK RESTRICT; target обязателен и должен существовать.
- **Путь для set_path:** хранится в `match_key` (симметрия с `rules`).
- **Задержка применения:** ≤ RULES_TTL (2 с) + время запроса; UX обещает 2–3 с — подтверждено.
- **Колонка `enabled` у сценариев:** в MVP отсутствует; резерв под будущее = статусная модель `active/inactive` (ARCH-006; в отличие от `project_id`, который получает nullable-колонку по решению C1).
