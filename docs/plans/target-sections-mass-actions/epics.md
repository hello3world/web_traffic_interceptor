# Эпики — «Секции целей, DnD, массовые действия, сортировка»

Эпики сгруппированы по **AWP-кластерам** (`03-architecture.md §14.1`), а не по слоям «ради слоёв»: каждый эпик — это осмысленная техническая способность, которую можно проверить независимо. Эпик **не** является единицей поставки; единица поставки — задача (`development-tasks.md`).

Границы эпиков проведены так, чтобы внутри одной задачи не смешивались backend- и frontend-контексты (требование атомарности оркестратора).

## Сводка

| Эпик | Work packages | Задачи | Основные требования | Зависимости эпика |
|---|---|---|---|---|
| **EPIC-01** Backend — данные | AWP-01 | TASK-002 | FR-S-1, FR-S-2, BR-13, PD-12, AC-25, AC-26, И-4 | — (стартовый) |
| **EPIC-02** Backend — API и слой данных | AWP-02, AWP-03 | TASK-004, TASK-006, TASK-009, TASK-011 | FR-S-6…FR-S-13, FR-S-22…FR-S-24, BR-3, BR-10, BR-12, BR-15, BR-18, BR-22, PD-02…PD-04, PD-23, PD-24, AC-5…AC-24, AC-27…AC-30 | EPIC-01 |
| **EPIC-03** Тесты и инварианты | AWP-04 | TASK-012 | И-1…И-14, BR-2, AC-27, AC-29, NFR-7 | EPIC-02 |
| **EPIC-04** Frontend — фундамент | AWP-15, AWP-05, AWP-06, AWP-07 | TASK-001, TASK-003, TASK-005, TASK-007, TASK-008, TASK-010, TASK-020 | NFR-4, NFR-5, NFR-6, BR-21, PD-07, PD-10, PD-25, FR-O-1…FR-O-16, AC-74…AC-88, И-9, AR-01, AR-02, AR-03 | TASK-001 → TASK-008 → TASK-010; TASK-003 → TASK-005 → TASK-007 |
| **EPIC-05** Frontend — фича | AWP-08, AWP-09, AWP-10, AWP-11, AWP-12, AWP-13 | TASK-013, TASK-014, TASK-015, TASK-016, TASK-017, TASK-018, TASK-019 | все FR-S/FR-D/FR-M/FR-O, BR-1…BR-22, NFR-1…NFR-8, AC-1…AC-88 | EPIC-02 + EPIC-03 + EPIC-04 |
| **EPIC-06** Документация и приёмка | AWP-14 | TASK-021, TASK-022 | PD-26, `01 §9`, `01 §14.4`, AR-08 | EPIC-01…EPIC-05 |

**Покрытие:** все 15 AWP распределены, ни один не потерян. AWP-06 представлен в двух эпиках (TASK-005/TASK-007 в EPIC-04, финальный bump кэша TASK-020 — тоже EPIC-04, но выполняется после EPIC-05; см. «Состав» EPIC-04).

---

## EPIC-01. Backend — данные (AWP-01)

**Цель.** Создать хранитель секций и связь «цель → секция» на уровне схемы БД, не тронув замороженные `SCHEMA` и `_migrate()`.

**Компоненты.**
- `backend/app/database.py` — MODIFY: `MIGRATIONS` += `(2, "sections", <DDL>)` (append-only, И-4).
- `backend/tests/conftest.py` — MODIFY: `CLEANUP_TABLES` += `"sections"` **после** `"settings"` (FK-порядок очистки).
- `backend/tests/test_migrations.py`, `backend/tests/test_db_guard.py` — MODIFY (К-3): утверждения о множестве версий `{1, 2}` и о составе 7 таблиц.
- `backend/tests/test_sections.py` — CREATE (в этой задаче — только кейсы уровня схемы: п.1, п.2, п.3, п.5, п.6, п.7, п.29, п.30).

**Требования.** FR-S-1, FR-S-2, FR-S-3, BR-13, PD-12, AC-25, AC-26; инвариант И-4; ADR-005 из `docs/architecture/QA_SIMULATOR_ARCHITECTURE.md` (механизм версионированных миграций — REUSE без изменений).

**Ограничения.**
- `SCHEMA` и `_migrate()` **заморожены** — не редактировать (И-4).
- Миграции — только **append-only**: существующую запись `(1, "scenarios", …)` не изменять.
- DDL брать дословно из `03 §3` (включая `uq_sections_name_lower` на `lower(btrim(name))` и `uq_sections_order UNIQUE(order_index)`, FK `settings_section_id_fkey` с `ON DELETE SET NULL` и индекс `idx_settings_section`).
- Правка двух существующих тестов — **необходимое сопровождение миграции, а не регрессия** (К-3, подтверждено оркестратором). Developer обязан отразить её явно, а не «чинить молча».
- `docker-compose.yml`, `backend/Dockerfile` — NO CHANGE (миграция применяется автоматически в `init_db()`).

**Приёмка эпика.** `make test` зелёный; миграция 002 идемпотентна при повторном старте; `confdeltype = 'n'` подтверждён запросом к `pg_constraint`; оба обновлённых теста проходят и их правка задокументирована в отчёте задачи.

**Состав.** TASK-002.

---

## EPIC-02. Backend — API и слой данных (AWP-02, AWP-03)

**Цель.** Дать клиенту контракт секций: валидацию имени, 5 эндпоинтов, строковый `detail`, корректный порядок объявления маршрутов и сохранение порядка секций.

**Компоненты.**
- `backend/app/models.py` — MODIFY: `section_id: int | None = None` в `Setting`/`SettingCreate`/`SettingUpdate`; ADD `Section`, `SectionCreate`, `SectionRename`, `SectionReorder`, `SectionDeleteResult`.
- `backend/app/crud.py` — ADD: 4 доменных исключения, `validate_section_name`, `list_sections`, `create_section`, `rename_section`, `delete_section`, `reorder_sections`, `_compact_order_index`. MODIFY: `create_setting` (+6-я колонка, +FK-маппинг), `update_setting` (+FK-маппинг, +явные аннотации `parts: list[str]` / `values: list` для mypy).
- `backend/app/routers/settings.py` — MODIFY: `except crud.SectionNotFoundError → HTTPException(422, "section not found")` в `api_create_setting` и `api_update_setting`. `response_model` **не добавлять** (AR-04).
- `backend/app/routers/sections.py` — CREATE: 5 эндпоинтов, тонкий слой.
- `backend/app/main.py` — MODIFY: ровно **одна** строка `app.include_router(sections.router)` + импорт. `_AUTH_EXEMPT_PREFIXES` **не изменяется** (И-8, AR-02 п.5).
- `backend/tests/test_sections.py` — CREATE/расширение: п.4, п.8, п.9…п.23, п.27.

**Требования.** FR-S-6…FR-S-13, FR-S-22…FR-S-24, BR-3, BR-10, BR-12, BR-15, BR-18, BR-22, PD-02, PD-03, PD-04, PD-23, PD-24, AC-5…AC-24, AC-27…AC-30, NFR-7; инварианты И-3, И-8; TSM-002 (без батч-эндпоинтов), TSM-009 (валидация в слое данных), TSM-010 (`UNIQUE(order_index)` + двухфазное перенумерование + ограниченный retry).

**Ограничения.**
- `detail` — **всегда строка** (FR-S-7). Валидация имени **не** выносится в Pydantic (К-1 подтверждён оркестратором).
- Порядок объявления маршрутов нормативен: `GET` → `POST` → `PUT /reorder` → `PUT /{section_id}` → `DELETE /{section_id}` (`03 §4.1`). `PUT /reorder` **обязательно раньше** `/{section_id}`.
- `backend/app/services.py` — **NO CHANGE**; payload `GET /api/internal/rules` инвариантен и **не** содержит `section_id` (И-3, BR-2, AC-27).
- `list_settings` и `delete_setting` **не изменяются** (`03 §6.5`).
- Префикс `/api/sections` попадает под `auth_middleware` автоматически; в `_AUTH_EXEMPT_PREFIXES` не добавлять.
- Логи — как в `routers/scenarios.py`: `logger.info` на успешные мутации, **без имени секции при ошибках** (`03 §10.4`).
- **AR-02:** `main.py` содержит незакоммиченные правки владельца (`GET /api/version`, `GET /api/changelog`, их записи в `_AUTH_EXEMPT_PREFIXES`). Перечитать файл с диска, вставить одну строку рядом с существующими `include_router`, ничего не переписывать.

**Приёмка эпика.** 24 pytest-кейса уровня API/crud зелёные (`make test`); `PUT /api/sections/reorder` не перехватывается маршрутом `/{section_id}` (п.15); `detail` строковый во всех доменных ошибках; `/api/sections*` защищён `auth_middleware`, а `_AUTH_EXEMPT_PREFIXES` не расширен (**PY-п.27, И-8**, AC-29 — задача TASK-009, **PR-10**). Побайтовое сравнение `GET /api/internal/rules` (**PY-п.26, И-3**) относится к **EPIC-03**, а не к этому эпику.

**Состав.** TASK-004 (AWP-02) → TASK-006 (AWP-03, слой данных) → TASK-009 (AWP-03, роутер) → TASK-011 (AWP-03, порядок `order_index`).

---

## EPIC-03. Тесты и инварианты (AWP-04)

**Цель.** Зафиксировать тестами архитектурные инварианты, которые легко нарушить незаметно: неизменность контракта аддона, неизменность `_AUTH_EXEMPT_PREFIXES`, неизменность замороженной схемы.

**Компоненты.**
- `backend/tests/test_sections.py` — расширение: п.24, п.25, п.26 (инварианты).

**Требования.** И-1…И-14 (`03 §7`), BR-2, AC-27, AC-29, NFR-7.

**Ограничения.**
- Тесты инвариантов — **только assertions**, никаких изменений продуктового кода ради теста.
- Если тест инварианта падает — это **дефект реализации**, а не «устаревший тест». Править тест запрещено; эскалировать оркестратору.
- Эталоны брать из `03 §7` (таблица «инвариант → чем подтверждён»).

**Приёмка эпика.** п.24, п.25, **п.26** (`test_internal_rules_payload_unchanged_by_sections`: payload `GET /api/internal/rules` побайтово совпадает с эталоном, `"section_id"` отсутствует в сериализованном JSON — **И-3, BR-2, AC-27**, **PR-10**) зелёные; каждый инвариант И-1…И-14 подтверждён **способом из колонки «КАКОЙ тест подтверждает» `03 §7`** — pytest (И-1…И-4, И-6, И-8, И-13, И-14), node (И-11, И-12), code review (И-7), ручная проверка (И-5, И-9, И-10) — а не обязательно pytest (**PR-08**); `make test` зелёный целиком.

**Состав.** TASK-012.

---

## EPIC-04. Frontend — фундамент (AWP-15, AWP-05, AWP-06, AWP-07)

**Цель.** Подготовить всё, без чего фича не может быть ни написана, ни проверена: инструмент прогона JS-тестов, полный набор переводов, правки общих компонентов и разметки, и два чистых (DOM-free) модуля с node-тестами.

**Компоненты.**
- `Makefile` — MODIFY: цель `test-js` (`node --test backend/static/modules/*.test.mjs`) + имя в `.PHONY`.
- `backend/static/modules/i18n.js` — MODIFY: 75 ключей × 2 языка.
- `backend/static/modules/state.js` — MODIFY: +7 полей, очистка `targetSelection` в `setTab()`.
- `backend/static/modules/utils.js` — MODIFY: +`iconBtn()` (перенос), `confirmDialog()` + сохранение/возврат фокуса.
- `backend/static/modules/scenarios.js` — MODIFY: удалить локальное `iconBtn()`, импортировать из `utils.js`.
- `backend/static/index.html` — MODIFY: a11y-атрибуты общих компонентов, `#targetsPanel: grid gap-4 → space-y-4` + `aria-busy`, `#confirmOverlay z-index 100 → 110`, `#confirmBox .msg overflow-wrap`, **7 CSS-блоков** дословно из `02 §15.1.1`, разметка тулбара/форм (в последующих задачах — только точечные добавления).
- `backend/static/app.js` — MODIFY: `setHeaderVar()` + `window.addEventListener("resize", setHeaderVar)`, импорты, аддитивные ключи в `Object.assign(window, …)`, ветви `Esc` ниже `isChangelogOpen()`.
- `backend/static/modules/targetSorting.js` + `targetSorting.test.mjs` — CREATE.
- `backend/static/modules/targetsCore.js` + `targetsCore.test.mjs` — CREATE.

**Требования.** NFR-4, NFR-5, NFR-6, BR-21, PD-07, PD-10, PD-25, PD-34, FR-O-1…FR-O-16, AC-74…AC-88, И-9 (`02 §16.4`), AR-01 (sticky), AR-02 (защита чужой работы), AR-03 (стек слоёв); TSM-004, TSM-005, TSM-006, TSM-007, TSM-008, TSM-012.

**Ограничения.**
- **AR-02 применяется в полном объёме** (8 правил, `implementation-plan.md §5.1`). `index.html`, `app.js`, `state.js`, `i18n.js` содержат незакоммиченную работу владельца.
- **AR-03:** `#changelogOverlay` **остаётся на `z-index: 100`**; поднимается только `#confirmOverlay` (до `110`).
- `targetSorting.js` — **0 импортов**, DOM-free. `targetsCore.js` — импорт **только** `./targetSorting.js`, DOM-free. `t` и `storage` **инжектируются параметрами**, никогда не импортируются (TSM-005, §8.1).
- Никаких новых библиотек, сборщиков, npm-зависимостей (TSM-011).
- `make test-js` **не** агрегируется в `make test`/CI (вне MVP).
- До завершения эпика UI **не должен измениться визуально** (BR-20): CSS-блоки и поля состояния инертны, пока не появится разметка/логика фичи.

**Приёмка эпика.** `make test-js` существует и прогоняет 22 кейса (ND-п.1…п.22) зелёными; 75×2 ключей присутствуют в обеих языковых секциях; правки общих компонентов соответствуют И-9 (6 пунктов); артефакты changelog-фичи не затронуты (ревью diff); вкладка «Цели» выглядит как до фичи; `make lint` зелёный.

**Состав.** TASK-001 (AWP-15) · TASK-003 (AWP-05) · TASK-005 (AWP-06a) · TASK-007 (AWP-06b) · TASK-008 (AWP-07a) · TASK-010 (AWP-07b) · TASK-020 (AWP-06, bump кэша — выполняется **после** EPIC-05, см. `development-order.md`).

---

## EPIC-05. Frontend — фича (AWP-08…AWP-13)

**Цель.** Реализовать пользовательскую ценность: сгруппированный список целей, сортировку колонок, выделение с массовой панелью, назначение секции (сначала через `<select>`, затем drag-and-drop), CRUD секций в UI.

**Компоненты.**
- `backend/static/modules/sections.js` — CREATE: транспорт, без toast и без перерисовки.
- `backend/static/modules/targets.js` — MODIFY (основной объём): `fetchTargets()`/`loadTargets()`, `loadTargetsView()` (16 шагов), `renderTargetsTable()`, `targetRow()` (+2 колонки, +ручка, +чекбокс), сортировка, чекбоксы/mass panel, колонка «Секция», CRUD секций, DnD, `captureDrafts`/`restoreDrafts`.
- `backend/static/index.html` — MODIFY (точечно): `#btnNewSection`, `#newSectionForm`, `#ntSectionWrap`, `#massPanel`, `#wti-drag-kbd-hint`.
- `backend/static/app.js` — MODIFY (точечно, аддитивно): слушатели формы секции, ветви `Esc`, `Cmd+Enter`.

**Требования.** все FR-S/FR-D/FR-M/FR-O, BR-1…BR-22, NFR-1…NFR-8, PD-05…PD-13, PD-20…PD-23, PD-30…PD-34, AC-1…AC-88; инварианты И-9…И-14; TSM-002 (per-target запросы), TSM-003 (клиентская сортировка), TSM-004 (нативный HTML5 DnD + обязательный эквивалент `<select>`), TSM-006 (3 параллельных запроса), TSM-008 (8 колонок + горизонтальный скролл).

**Ограничения.**
- **AWP-06 обязан предшествовать AWP-09** (жёсткое ограничение оркестратора и AR-01): без `space-y-4` на `#targetsPanel`, CSS-блока 6 и `setHeaderVar()` sticky mass panel **физически не работает**.
- **AWP-12 разбит на 12a (`<select>`) и 12b (DnD)** — по идее `02 §15.10`: шаг 11 раньше шага 14, чтобы дефект самописного DnD не блокировал фичу.
- Один `<table>`, один `<thead>`, N+1 `<tbody data-section-id>`; `const COLS = state.sections.length ? 8 : 7`; порядок колонок нормативный; «Без секции» **всегда последняя** (`03 §8.4`).
- Сортировка — строго **внутри групп** (И-11), клиентская (PD-10, TSM-003).
- `Promise.all` в массовых путях **запрещён** (И-12): только `allSettledLimited(tasks, limit = 8)` с фабриками, не промисами.
- `draggable` — **только** на ручке `⠿`, никогда на `<tr>`; правило R6 (никакой перерисовки во время drag → `pendingRerender`); cleanup только в `dragend`; `setDragImage` синхронно в `dragstart` (`03 §8.5`).
- Сервер — источник правды (PD-22/PD-23): полная перерисовка после любой мутации; «локальное эхо» — не optimistic UI (D-5).
- Черновики формы новой цели сохраняются через `captureDrafts()`/`restoreDrafts()` вокруг `panel.innerHTML = ""`; единственный источник — `state.targetDrafts` (D-6, И-9).
- Клиент **не** показывает сырой `detail`; классификация по `err.status`, тексты из i18n (`03 §8.6`).
- Никаких батч-запросов: массовая операция = N отдельных per-target запросов (TSM-002).

**Приёмка эпика.** Все 20 MN-п.1…п.20 (`03 §13.3`) выполнены; `make test-js` и `make test` зелёные; `make lint` зелёный; BR-20 подтверждён (0 секций → вид не изменился); AC-1…AC-88 проверены по `05-traceability.md §6.3`.

**Состав.** TASK-013 (AWP-08) → TASK-014 (AWP-09) → TASK-015 (AWP-10) → TASK-016 (AWP-11) → TASK-017 (AWP-12a) → TASK-018 (AWP-13) → TASK-019 (AWP-12b).

---

## EPIC-06. Документация и приёмка (AWP-14)

**Цель.** Привести проектную документацию в соответствие с реализованной фичей, не создавая новых файлов, и закрыть обязательные проверки готовности.

**Компоненты.**
- `INTERFACE.md` — **в КОРНЕ репозитория** (AR-08; монтируется в контейнер через `docker-compose.yml:41`).
- `docs/product/DOMAIN_MODEL.md`, `docs/product/BUSINESS_RULES.md`, `docs/product/CURRENT_FUNCTIONAL_REQUIREMENTS.md`, `docs/product/REQUIREMENTS_TRACEABILITY.md` — MODIFY.
- `docs/architecture/QA_SIMULATOR_ARCHITECTURE.md` — MODIFY.
- SHOULD-набор (решение плана, `implementation-plan.md §3.4`): `docs/product/NON_FUNCTIONAL_REQUIREMENTS.md`, `docs/product/USER_JOURNEYS.md`, `docs/product/USE_CASES.md` — MODIFY.

**Требования.** PD-26, `01 §9`, `01 §14.4`, AR-08, И-14.

**Ограничения.**
- **НЕ создавать** `backend/INTERFACE.md` и `backend/static/INTERFACE.md` (AR-08: монтирование перезапишет файл → правки теряются молча).
- **НЕ трогать** `docs/product/PRODUCT_OVERVIEW.md` (К-16, DEFER).
- **НЕ править** `backend/static/help.html` (AR-08: вкладка рендерит корневой `INTERFACE.md`, собственных текстов не содержит).
- **НЕ трогать** `CHANGELOG.md` и `pyproject.toml` (обязанность оркестратора, AR-02 п.7).
- Никаких новых файлов — только правка существующих (`01 §9`).
- **AR-02:** корневой `INTERFACE.md` содержит незакоммиченные правки владельца (раздел changelog). Перечитать с диска, вставлять аддитивно.

**Приёмка эпика.** 6 MUST-файлов + 3 SHOULD-файла обновлены; 6 обязательных проверок закрытия из `01 §14.4` выполнены; новых файлов не создано; запрещённые файлы не затронуты.

**Состав.** TASK-021 (MUST) → TASK-022 (SHOULD).

---

## Правила выполнения (общие для всех эпиков)

1. **Одна задача за проход.** Не смешивать backend- и frontend-контекст в рамках одной задачи.
2. **Обязательный DoD каждой задачи** (если задача меняет код):
   ```text
   make test        # pytest (backend)
   make test-js     # node --test (frontend) — после TASK-001
   make lint        # ruff check + ruff format --check + mypy
   ```
   plus конкретные ручные проверки `MN-п.NN` из `03 §13.3`, перечисленные в задаче.
3. **Регрессионный барьер.** Задача не считается готовой, если зелёные до неё тесты стали красными. Исключение — два теста из К-3, правка которых является частью TASK-002.
4. **Никаких продуктовых/архитектурных решений внутри задачи.** Если реализация требует решения, которого нет в `01`…`04` — остановить работу и эскалировать оркестратору (`ARCHITECTURE DECISION REQUIRED`).
5. **Защита scope.** Никаких задач и правок сверх AWP-01…AWP-15. «Улучшения по ходу» не вносятся.
6. **AR-02 — приоритет №1.** При работе с `index.html`, `app.js`, `state.js`, `i18n.js`, `main.py`, `INTERFACE.md` применять все 8 правил. При конфликте — остановка и эскалация.
7. **Коммиты в git запрещены** (политика конвейера).
8. **План меняется только через Planner.** Developer не правит план, порядок задач и их критерии.
