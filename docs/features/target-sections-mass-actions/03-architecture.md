# 03 — Техническая архитектура: секции целей, drag-and-drop, массовые действия, сортировка

| | |
|---|---|
| **MODE** | B — EXISTING SYSTEM (эволюция существующей архитектуры, без редизайна) |
| **ARCHITECTURE SCOPE** | Backend: миграция 002, `sections` CRUD, расширение контракта `settings`. Frontend: группировка таблицы целей, DnD, массовая панель, сортировка. Без изменений: mitmproxy-аддон, `services.py`, `ws.py`, вкладки «Трафик/Сценарии/Правила/Шаблоны» (кроме переноса `iconBtn()`). |
| **CURRENT STATE** | Рабочее приложение: FastAPI + asyncpg + PostgreSQL 16, vanilla JS ES modules + Tailwind (вендор, без сборщика), pytest + `node --test`. Версионированные миграции: применена только `(1, "scenarios")`. |
| **INPUTS** | `01-requirements.md` (BA, 1289 строк: FR-S/FR-D/FR-M/FR-O, BR-1…BR-22, AC-1…AC-88, PD-01…PD-33, NFR-1…NFR-8, §11 i18n); `02-ux-ui-spec.md` (UX, 2401 строка: §3…§16, D-1…D-12, K1…K7); код проекта; `docs/architecture/QA_SIMULATOR_ARCHITECTURE.md` (ADR-001…ADR-006). |
| **UNKNOWN / CONFLICTS** | 16 позиций — §15 «Конфликты с требованиями/UX». Три из них блокирующие (К-1, К-2, К-3) — требуют подтверждения оркестратора до старта разработки. |
| **ARCHITECTURAL DECISION** | Эволюция: 1 новая таблица + 1 новая колонка + 5 новых эндпоинтов + 1 новый роутер + 3 новых frontend-модуля. Batch-API **не** вводится (per-target). Сортировка клиентская, компараторы — в DOM-free модуле. DnD — нативный HTML5 API + обязательный `<select>`-эквивалент. |
| **NEXT STEP** | Planner: составить план реализации из 14 work packages (§14). |

**Правило цитирования ADR.** В проекте существует конфликт нумерации: `ADR-004` в `docs/architecture/QA_SIMULATOR_ARCHITECTURE.md` — «удаление цели со сценариями → 409», а `ADR-004` в `docs/architecture/ARCHITECTURE_REVIEW.md` — «Vanilla JavaScript Frontend». Поэтому в этом документе и в `04-adr.md` **любая ссылка на легаси-ADR даётся с именем файла**: `ADR-004 (QA_SIMULATOR_ARCHITECTURE.md)`. Новые ADR этой фичи нумеруются префиксом `TSM-` (Target Sections & Mass actions) — см. `TSM-011` в `04-adr.md`.

---

## 1. Architecture Gate

### 1.1 Статусы входов

| Вход | Статус | Комментарий |
|---|---|---|
| Направление продукта (секции + DnD + массовые действия + сортировка) | **CONFIRMED** | Задание владельца, 4 части A–D. |
| Область MVP | **CONFIRMED** | `01-requirements.md` §7 PD-01…PD-33; §10 OQ закрыты; **N11** (batch-эндпоинты API для массовых действий) вне MVP. *Внимание: в ранних редакциях этого документа batch ошибочно ссылался на `N18` — `N18` это «Импорт/экспорт секций, `.wsi.json`» (AR-11).* |
| Функциональные требования | **CONFIRMED** | FR-S-1…FR-S-24, FR-D-1…FR-D-12, FR-M-1…FR-M-21, FR-O-1…FR-O-16. |
| Нефункциональные требования | **CONFIRMED** | NFR-1…NFR-8. |
| Business rules | **CONFIRMED** | BR-1…BR-22. |
| Acceptance criteria | **CONFIRMED** | AC-1…AC-88. |
| UX/UI-спецификация | **CONFIRMED** | Разметка, классы, тексты, состояния — нормативны, архитектурой не переопределяются. |
| Тексты i18n | **RESOLVED (К-2 закрыт 2026-11-12)** | §11 даёт **68** ключей (65 исходных + 3 для `{names}`: `nameQuoted`/`namesTwo`/`namesMore`, тексты RU/EN утверждены BA — PD-34, `01 §11.2`); с K1…K7 из UX §13.2 — **75 ключей × 2 языка**. BR-21 (запрет конкатенации) соблюдается; `{more}` — готовая строка `targets.mass.moreNames`, не число. |
| Поведение при сбое `GET /api/sections` | **ASSUMPTION → решено здесь** | UX §16.3 эскалировал; принято решение TSM-006 (вариант В, фатально для вкладки). |
| 6 правок общих компонентов | **ASSUMPTION → решено здесь** | UX §16.4 И-9 эскалировал; принято решение TSM-007 (все 6 одобрены). |
| Ширина 8 колонок | **ASSUMPTION → решено здесь** | UX §16.1 эскалировал; принято решение TSM-008 (принято как есть). |
| Форма Pydantic-валидации имени секции | **CONFLICT (К-1)** | §9 требований предлагает `Field(min_length=1, max_length=60)`, что несовместимо с FR-S-7 (строковый `detail`). Решено TSM-009: валидация в слое данных. |
| `UNIQUE (order_index)` | **CONFLICT (К-4)** | BR-22 требует уникальности, DDL-скетч PD-12 её не содержит. Добавлено архитектором, TSM-010. |
| Управляющие символы в имени секции | **UNKNOWN → решено здесь** | FR-S-6.4 «прочие символы разрешены», но PostgreSQL не хранит U+0000, а C0-символы ломают рендер. Принято: `[\x00-\x1f\x7f]` → 422 (К-5). |
| Существующие тесты, которые сломает миграция 002 | **CONFLICT (К-3)** | `test_migrations.py::test_init_db_twice_...` и `test_db_guard.py::test_cleanup_order_children_before_parents` содержат жёсткие утверждения о числе миграций и составе `CLEANUP_TABLES`. |
| `node --test` в CI/Makefile | **UNKNOWN → принято как риск (К-8)** | Тесты `*.test.mjs` существуют (`conflicts.test.mjs`), но в `Makefile` не подключены. TSM-012 — предложение вне MVP. |
| `docs/product/PRODUCT_OVERVIEW.md` устарел | **CONFIRMED (факт)** | Не исправляется в этой задаче (OQ-12, задание оркестратора). |
| `backend/static/i18n.js` (513 строк) | **CONFIRMED: мёртвый дубль** | Проверено `grep -rn 'static/i18n' backend/` → **0 ссылок**. Живой файл — `backend/static/modules/i18n.js` (711 строк, импортируется `state.js`, `targets.js`, `app.js`). Третьего источника не создаём; удаление мёртвого файла — вне scope (§16, долг Д-3). |

### 1.2 Эскалации продуктового уровня (не решаются архитектурой)

| # | Вопрос | Кому | Почему не решаем здесь |
|---|---|---|---|
| Э-1 | К-2: не хватает 3 ключей i18n для сборки `{names}` без конкатенации | **BA** (тексты) + оркестратор | Тексты — продуктовый артефакт. Архитектор предлагает формулировки, но утверждать должен BA. |
| Э-2 | К-13: `loadTargets()` (`targets.js:42-56`) глушит ошибки `GET /api/settings` при старте приложения — вкладка «Цели» может открыться пустой без сообщения | **Оркестратор** (отдельная задача) | Существующий дефект вне scope этой фичи. Здесь он обходится локально (TSM-006 вводит `fetchTargets()`), но корневая причина остаётся. |
| Э-3 | К-16: `docs/product/PRODUCT_OVERVIEW.md` описывает SQLite и 5 вкладок | **Оркестратор** | Явно исключено заданием. |

---

## 2. Границы системы и затронутые компоненты

### 2.1 Внутри системы / снаружи

```text
┌──────────────────────── ВНУТРИ СИСТЕМЫ (WebTraffic Interceptor) ────────────────────────┐
│                                                                                          │
│  Браузер (web-UI, vanilla JS ES modules)                                                 │
│   ├─ вкладка «Цели»: группировка, DnD, чекбоксы, mass panel, сортировка   ← ИЗМЕНЯЕТСЯ   │
│   └─ общие компоненты: #toasts, #confirmOverlay, iconBtn()                ← ИЗМЕНЯЕТСЯ   │
│                        │ HTTP JSON (Bearer API_TOKEN)                                    │
│  FastAPI                                                                                 │
│   ├─ routers/settings.py    (+ маппинг SectionNotFoundError → 422)        ← ИЗМЕНЯЕТСЯ   │
│   ├─ routers/sections.py    (НОВЫЙ: 5 эндпоинтов)                         ← СОЗДАЁТСЯ    │
│   ├─ crud.py                (+ секции, + section_id в create/update)      ← ИЗМЕНЯЕТСЯ   │
│   ├─ models.py              (+ Section*, + section_id в Setting*)         ← ИЗМЕНЯЕТСЯ   │
│   ├─ database.py            (MIGRATIONS += (2, "sections", …))            ← ИЗМЕНЯЕТСЯ   │
│   ├─ main.py                (+ include_router(sections.router))           ← ИЗМЕНЯЕТСЯ   │
│   └─ services.py            (build_internal_rules)                        ← НЕ ТРОГАЕМ   │
│                        │ asyncpg                                                             │
│  PostgreSQL 16: settings (+section_id), sections (НОВАЯ), rules, scenarios, …            │
│                                                                                          │
└──────────────────────────────────────────────────────────────────────────────────────────┘
                                   ▲
                                   │ GET /api/internal/rules (INTERNAL_TOKEN, TTL 2 с)
┌──────────────────────────────────┴─────────────── СНАРУЖИ ───────────────────────────────┐
│  mitmproxy-аддон (addon.py, engine/matcher.py, engine/rules.py) — НЕ ИЗМЕНЯЕТСЯ.         │
│  Контракт: payload читает только socket/url_match/enabled/kind/method (BR-2).            │
└───────────────────────────────────────────────────────────────────────────────────────────┘
```

**Внешних зависимостей фича не добавляет.** Никаких новых сервисов, брокеров, кэшей, очередей, CDN, библиотек. Единственный внешний потребитель, которого касается изменение, — mitmproxy-аддон, и для него контракт **инвариантен** (инвариант И-3, §7).

### 2.2 Таблица затронутых компонентов

| Компонент | Файл | Изменение | Причина (FR/AC/PD/BR) |
|---|---|---|---|
| Миграции БД | `backend/app/database.py` | **MODIFY**: `MIGRATIONS` += `(2, "sections", <DDL>)`. `SCHEMA` и `_migrate()` не трогаются (заморожены). | FR-S-1, FR-S-2, BR-13, PD-12, AC-25, AC-26 |
| Pydantic-схемы | `backend/app/models.py` | **MODIFY**: `Setting`/`SettingCreate`/`SettingUpdate` += `section_id: int \| None = None`; **ADD**: `Section`, `SectionCreate`, `SectionRename`, `SectionReorder`, `SectionDeleteResult` | FR-S-22, BR-12, PD-12, AC-28 |
| Слой данных | `backend/app/crud.py` | **ADD**: 4 доменных исключения, `validate_section_name`, `list_sections`, `create_section`, `rename_section`, `delete_section`, `reorder_sections`, `_compact_order_index`. **MODIFY**: `create_setting` (+6-я колонка, +FK-маппинг), `update_setting` (+FK-маппинг) | FR-S-6…FR-S-13, FR-S-22…FR-S-24, BR-3, BR-10, BR-12, BR-15, BR-22, PD-02…PD-04 |
| Роутер секций | `backend/app/routers/sections.py` | **CREATE**: 5 эндпоинтов, тонкий слой, маппинг доменных исключений в `HTTPException` | FR-S-22, PD-24, AC-22…AC-24 |
| Роутер целей | `backend/app/routers/settings.py` | **MODIFY**: в `api_create_setting` и `api_update_setting` — `except crud.SectionNotFoundError → HTTPException(422, "section not found")` | BR-12, PD-23, AC-28 |
| Регистрация роутеров | `backend/app/main.py` | **MODIFY**: `from .routers import …, sections` + `app.include_router(sections.router)`. `_AUTH_EXEMPT_PREFIXES` **не** изменяется. | FR-S-22, BR-18, PD-24, AC-29 |
| Контракт аддона | `backend/app/services.py` | **NO CHANGE** (инвариант) | BR-2, AC-27 |
| Разметка | `backend/static/index.html` | **MODIFY**: тулбар (+`#btnNewSection`), форма `#newSectionForm`, `#ntSectionWrap` в `#newTargetForm`, `#massPanel` (с классом `mass-panel`), `#targetsPanel: grid gap-4 → space-y-4` + `aria-busy`, `#toasts: role/aria-live`, `#confirmOverlay: role/aria-modal/aria-labelledby` **и `z-index: 100 → 110`** (AR-03, стек слоёв — §8.4), `#confirmBox .msg: overflow-wrap`, **7 новых CSS-блоков** (полный перечень — таблица ниже; **блок 6** = `#targetsPanel .mass-panel { position: sticky; top: var(--wti-header-h, 68px); z-index: 10; }`, AR-01), bump кэша статики `app.js?v=<фактически найденное> → +1` (см. блок «⚠ Состояние рабочего дерева»). **НЕ ТРОГАТЬ:** `#versionBadge`, `#changelogOverlay`/`#changelogBox` (остаётся на `z-index: 100` без изменений), CSS-блок changelog | FR-S-4, FR-S-5, FR-S-17, FR-M-1…FR-M-8, NFR-4, UX И-9, UX §8.2, UX §15.1.1 |
| Точка входа | `backend/static/app.js` | **MODIFY**: импорты новых модулей, `Object.assign(window, …)` для inline-`onclick` (**дописывать свои ключи, не заменять объект целиком** — в нём уже присутствуют ключи changelog-фичи), слушатели формы секции, приоритет `Esc` (**только вставка своих ветвей ниже `isChangelogOpen()`**), очистка выбора в `setTab` через callback, **`setHeaderVar()` при инициализации + `window.addEventListener("resize", setHeaderVar)`** (нормативно: UX §8.2 и UX §15.2 п.5; код и обоснование — §8.4, AR-01). `initChangelog()`/`loadVersionBadge()` **не трогать** | FR-S-4, FR-S-5, FR-M-8, PD-07, AC-87 |
| Глобальное состояние | `backend/static/modules/state.js` | **MODIFY**: +7 полей (`sections`, `targetSelection`, `targetsSort`, `targetDrafts`, `busySockets`, `massBusy`, `renamingSectionId`); `setTab()` очищает `targetSelection` при уходе с вкладки | PD-07, PD-10, FR-M-6, D-6 |
| Общие утилиты | `backend/static/modules/utils.js` | **MODIFY**: +`iconBtn()` (перенос из `scenarios.js`), `confirmDialog()` — сохранение/возврат фокуса | UX И-9 (п.5, п.6), NFR-4, AC-87 |
| Сценарии | `backend/static/modules/scenarios.js` | **MODIFY**: удалить локальное определение `iconBtn()` (строки ~832-838), импортировать из `utils.js` | UX И-9 (п.5), DRY |
| Цели | `backend/static/modules/targets.js` | **MODIFY** (основной объём): `fetchTargets()`/`loadTargets()`, `targetRow()` (+2 колонки, +ручка, +чекбокс), `loadTargetsView()` (16 шагов), CRUD секций в UI, DnD, массовые операции, сортировка, `captureDrafts`/`restoreDrafts` | все FR-S/FR-D/FR-M/FR-O |
| Сортировка (чистый модуль) | `backend/static/modules/targetSorting.js` | **CREATE**: DOM-free, 0 импортов | FR-O-1…FR-O-16, NFR-6, PD-10, AC-74…AC-88 |
| Ядро целей (чистый модуль) | `backend/static/modules/targetsCore.js` | **CREATE**: DOM-free, импорт только `targetSorting.js` | NFR-2, NFR-6, PD-05, PD-06, BR-21 |
| Клиент секций | `backend/static/modules/sections.js` | **CREATE**: API-клиент, без toast/перерисовки | FR-S-22, PD-22, PD-23 |
| Тесты (node) | `backend/static/modules/targetSorting.test.mjs` | **CREATE** | NFR-6, AC-74…AC-88 |
| Тесты (node) | `backend/static/modules/targetsCore.test.mjs` | **CREATE** | NFR-2, NFR-6, PD-05, PD-06 |
| Переводы | `backend/static/modules/i18n.js` | **MODIFY**: +75 ключей × 2 языка = +150 строк (65 нормативных §11 + K1…K4 обязательных + K5…K7 опциональных + 3 новых для `{names}`, см. К-2) | BR-21, PD-25, NFR-5 |
| Тест-инфраструктура | `backend/tests/conftest.py` | **MODIFY**: `CLEANUP_TABLES` += `"sections"` (после `"settings"`) | защита БД, FK-порядок очистки |
| Существующие тесты | `backend/tests/test_migrations.py`, `backend/tests/test_db_guard.py` | **MODIFY** (см. К-3): утверждения о числе миграций и составе `CLEANUP_TABLES` | AC-25, AC-26 |
| Новые тесты | `backend/tests/test_sections.py` | **CREATE**: ~28 тест-кейсов (§13.1) | все AC серверной части |
| Документация | **`INTERFACE.md` — в КОРНЕ репозитория** (не `backend/INTERFACE.md`, не `backend/static/INTERFACE.md`), `docs/product/DOMAIN_MODEL.md`, `BUSINESS_RULES.md`, `CURRENT_FUNCTIONAL_REQUIREMENTS.md`, `REQUIREMENTS_TRACEABILITY.md` | **MODIFY** (по PD-26). Файла `backend/INTERFACE.md` в дереве исходников **не существует** — создавать его **запрещено** (AR-08, см. сноску под таблицей) | PD-26 |
| Аддон | `mitmproxy/**` | **NO CHANGE** | BR-2 |
| Docker | `docker-compose.yml`, `backend/Dockerfile` | **NO CHANGE** | миграция применяется автоматически в `init_db()` при старте |

**Сноска к строке «Документация» (AR-08).** Реальный файл — `INTERFACE.md` в корне репозитория (проверено: `Glob '**/INTERFACE.md'` → ровно один результат). Он **монтируется в контейнер** как `/app/INTERFACE.md` (`docker-compose.yml:41`: `- ./INTERFACE.md:/app/INTERFACE.md:ro`) и отдаётся маршрутом `GET /api/help/interface` (`main.py:253-256`, путь строится как `Path(__file__).resolve().parent.parent / "INTERFACE.md"`, то есть `/app/INTERFACE.md` **внутри контейнера**). Вкладка «Помощь» (`help.html:196-201`) рендерит его через `marked.parse(...)`, собственного текста вкладок не содержит — поэтому правка одного корневого файла автоматически видна в UI, а `help.html` в AWP-14 **не входит** (запрос UX `02:2184` избыточен; `02:2183` указывает несуществующий путь `backend/static/INTERFACE.md` — следовать настоящему документу). Создание `backend/INTERFACE.md` привело бы к тому, что локально (вне Docker) `/api/help/interface` отдавал бы новый файл, а в контейнере монтирование перезаписало бы его настоящим → правки молча теряются (нарушение PD-26).

#### CSS-блоки для `<style>` в `index.html` — перечень (нормативно: UX §15.1.1)

**7 новых блоков** (в порядке UX §15.1.1; блоки 1–5 размещаются после существующих правил и до `@media (prefers-reduced-motion)`):

| # | Селектор | Назначение | Источник |
|---|---|---|---|
| 1 | `tr.wti-dragging`, `tr.wti-dragging > td` | перетаскиваемая строка | UX §5.4 п.1 |
| 2 | `tbody.drop-target > tr > td`, `… > tr.grp-head > td`, `… > tr:last-child > td` | группа-приёмник (подсветка drop-зоны) | UX §5.4 п.2–4 |
| 3 | `body.wti-drag-active tr:not(.wti-dragging):hover > td` | гашение hover на время drag | UX §5.4 п.5 |
| 4 | `tr.wti-pending` | строка в ожидании ответа API | UX §5.6.1 |
| 5 | `tr.tgt-selected > td` (+ `:hover`, `::before`) | выделенная строка | UX §7.4 |
| **6** | **`#targetsPanel .mass-panel { position: sticky; top: var(--wti-header-h, 68px); z-index: 10; }`** | **sticky массовой панели — AR-01; без `var(--wti-header-h)` панель уезжает под шапку (нарушение MUST NOT из FR-M-8). Подробности и стек слоёв — §8.4** | **UX §8.2** |
| 7 | `@media (prefers-reduced-motion: reduce)` | уважение к prefers-reduced-motion | UX §5.4 п.6, §8.3 |

Плюс **2 правки существующих блоков** (не новые блоки): `#confirmBox .msg { overflow-wrap: anywhere; }` (TSM-007 п.6) и `#confirmOverlay { z-index: 100 → 110; }` (AR-03, §8.4). Итого 9 позиций — сходится с `02:1975`.

`.sr-only` отдельным блоком **не** нужен (утилита Tailwind); `cursor-grab`/`active:cursor-grabbing` — тоже Tailwind-классы (UX §15.1.1, примечания 1–2).

---

### ⚠ Состояние рабочего дерева (AR-02) — ОБЯЗАТЕЛЬНО К ПРОЧТЕНИЮ DEVELOPER'ОМ

> В репозитории присутствует **незакоммиченная** работа владельца над **другой** фичей — «журнал изменений». Она **не** зафиксирована в git, поэтому её потеря **невосстановима**. Фича «секции» правит **те же пять файлов**: `backend/static/index.html`, `backend/static/app.js`, `backend/static/modules/state.js`, `backend/static/modules/i18n.js`, `backend/app/main.py`.
>
> **Состав незакоммиченной работы (по состоянию на момент правки этого документа):**
>
> | Артефакт | Статус | Где |
> |---|---|---|
> | `CHANGELOG.md` | новый файл | корень репозитория |
> | `backend/static/modules/changelog.js` | новый модуль (77 строк); импортирует `./utils.js` (`$`, `esc`) и `./i18n.js` (`t`) | `backend/static/modules/` |
> | `backend/app/main.py` | +46 строк: `GET /api/version`, `GET /api/changelog` (`main.py:280`, `main.py:290`), записи `/api/version` и `/api/changelog` в `_AUTH_EXEMPT_PREFIXES` (`main.py:53-62`) | |
> | `backend/static/index.html` | +64 строки: `#versionBadge` (строка ~184), `#changelogOverlay`/`#changelogBox` (~419–427), CSS-блок changelog (~107–135, в нём `#changelogOverlay { z-index: 100 }` — строка 109) | |
> | `backend/static/app.js` | +6 строк: `import { initChangelog, loadVersionBadge, closeChangelog, isChangelogOpen }` (строка 15), `initChangelog(); loadVersionBadge();` (~95), **первая** ветвь цепочки `Escape`: `if (isChangelogOpen()) { closeChangelog(); return; }` (~251) | |
> | `backend/static/modules/state.js` | **+14 / −3**: переписан метод `setWsStatus()` — статус WS-канала перенесён из постоянной подписи в шапке в `title` точки, при подключении подпись скрывается (`label.className = "hidden"`). ⚠ **Артефактов фичи «журнал изменений» в `state.js` НЕТ** — эта правка относится к другой, косметической работе владельца. Критерий сохранности: hunk `setWsStatus()` (+14/−3) обязан оставаться в `git diff` без изменений (исправлено по факту исполнения TASK-005; прежнее «+17 строк changelog-фичи» было фактической ошибкой, способной вызвать ложную тревогу AR-02) | |
> | `backend/static/modules/i18n.js` | +14 строк | |
> | `INTERFACE.md`, `docker-compose.yml` (строки 41–42: монтирование `./CHANGELOG.md:/app/CHANGELOG.md:ro`), `pyproject.toml` | правки версии/документации | |

**Правила для Developer'а (нормативные, 8 пунктов):**

1. **Перечитывать каждый целевой файл с диска непосредственно перед правкой.** Номера строк, приведённые в этом документе (и в `02`/`06`), могли устареть — они даны как ориентир, а не как адрес записи. Привязываться к **содержимому** (имена селекторов, идентификаторы, текст), а не к номеру строки.
2. **Править хирургически — точечными вставками.** Переписывание файла «целиком под фичу» **запрещено**: это единственный сценарий, при котором чужая незакоммиченная работа теряется молча и безвозвратно.
3. **Не откатывать и не «чистить» чужие незакоммиченные правки.** Запрещены `git checkout --`, `git restore`, `git stash`, `git clean`, «приведение файла к последнему коммиту», а также удаление «непонятного» кода. Коммиты и любые git-операции — **только по явной команде владельца** (политика конвейера; оркестратор коммитить запретил).
4. **Не трогать артефакты changelog-фичи:** `CHANGELOG.md`, `backend/static/modules/changelog.js`, `#versionBadge`, `#changelogOverlay`/`#changelogBox`, CSS-блок changelog (`index.html` ~107–135), `initChangelog()`, `loadVersionBadge()`, `closeChangelog()`, `isChangelogOpen()`, маршруты `GET /api/version` и `GET /api/changelog`, а также их записи в `_AUTH_EXEMPT_PREFIXES`. `#changelogOverlay` **остаётся на `z-index: 100`** — поднимается только `#confirmOverlay` (до `110`, AR-03).
5. **Общие точки расширения — только аддитивно.** `Object.assign(window, {…})` в `app.js` уже содержит ключи changelog-фичи → **дописывать** свои ключи, не заменять объект. Цепочка `Escape` в `app.js` **начинается** с `isChangelogOpen()` → свои ветви **вставлять ниже**, сохраняя этот приоритет. В `main.py` добавляется **одна** строка `app.include_router(sections.router)` рядом с существующими (`main.py:181-187`); `_AUTH_EXEMPT_PREFIXES` не изменяется вообще (§10.1).
6. **Bump кэша статики — от фактически найденного значения**, а не от значения в документе: прочитать строку с `<script type="module" src="/static/app.js?v=…">` **с диска** и увеличить номер на 1 (на момент правки документа это `?v=12` → `?v=13`, строка ~431; если владелец уже поднял номер — идти от его значения). Запись «`?v=12 → ?v=13`» в этом документе — снимок состояния, а не предписание.
7. **Ведение `CHANGELOG.md` и bump версии в `pyproject.toml` — вне scope всех work packages** этой фичи (обязанность оркестратора/владельца). AWP-14 их **не** трогает.
8. **При любом конфликте — остановить работу и эскалировать оркестратору.** Конфликтом считается: обнаруженная правка, которой нет ни в этом документе, ни в `02`; расхождение содержимого файла с описанием в §2.2; ситуация, когда точечная вставка невозможна без изменения чужого кода. Самостоятельно «решать» конфликт (удалять, переписывать, переносить чужой код) **запрещено**.

*Дополнительная рекомендация оркестратору (не блокирует старт):* попросить владельца закоммитить параллельную работу **до** начала фичи — это даст точку отката. Решение принимает владелец; архитектурой не навязывается.

*Проверка соблюдения* — явный пункт в критериях готовности **AWP-05** и **AWP-06** (§14.1): перечисленные в п.4 артефакты changelog-фичи не затронуты (ревью diff).

### 2.3 Оценка решения «MODIFY vs REPLACE» (reuse-first)

| Возможность | Есть ли в проекте | Решение |
|---|---|---|
| Версионированные миграции | Да (`MIGRATIONS`, `schema_migrations`, `_run_versioned_migrations`) | **REUSE** без изменений механизма (ADR-005 `QA_SIMULATOR_ARCHITECTURE.md`) |
| Доменные исключения → HTTP | Да (`ScenarioNameConflictError`, `TargetHasScenariosError`, ARCH-002) | **REUSE** паттерна: 4 новых исключения того же вида |
| Динамический UPDATE по `exclude_unset` | Да (`update_setting`, `update_rule`, `update_message`) | **REUSE** без изменений |
| REST-роутер с `prefix`/`tags` | Да (`routers/scenarios.py`) | **REUSE** формы |
| Аутентификация | Да (`auth_middleware` по префиксу `/api`) | **REUSE**: новый префикс `/api/sections` попадает под правило автоматически |
| API-обёртка клиента | Да (`api()`, 18 строк, `err.status`) | **REUSE**: `err.status` уже есть — этого достаточно для bucket-классификации |
| Confirm-диалог | Да (`confirmDialog()`) | **EXTEND**: + возврат фокуса (UX И-9) |
| Toast | Да (`toast(msg, kind)`, kind ∈ ok/err/info/warn) | **REUSE** |
| Ghost-кнопка | Да (`iconBtn()` в `scenarios.js`) | **EXTEND + RELOCATE** в `utils.js` (UX И-9) |
| Warn-only детекция пересечений | Да (`conflicts.js`, DOM-free + `conflicts.test.mjs`) | **REUSE** как образец тестируемого модуля; массовое включение → один сводный toast (PD-06) |
| Массовые операции | Да, но `rules.js` использует `Promise.all` (fast-fail) | **НЕ переиспользуем**: NFR-2/AC-59 запрещает fast-fail. Новый `allSettledLimited()` в `targetsCore.js` |
| Drag-and-drop | Нет | **CREATE** на нативном HTML5 API (NFR-6: 0 npm-зависимостей) |
| Сортировка колонок | Нет | **CREATE**: DOM-free модуль компараторов |

---

## 3. Модель данных

### 3.1 Диаграмма связей (ASCII)

```text
                       ┌─────────────────────────────┐
                       │        sections  (НОВАЯ)    │
                       ├─────────────────────────────┤
                       │ id          SERIAL PK       │
                       │ name        TEXT NOT NULL   │
                       │ order_index INTEGER NOT NULL│──┐ UNIQUE(order_index)
                       │ created_at  TIMESTAMP       │  │ UNIQUE(lower(btrim(name)))
                       └──────────────▲──────────────┘  │
                                      │ 1               │
                                      │                 │
                              ON DELETE SET NULL        │
                                      │                 │
                       ┌──────────────┴──────────────┐  │
                       │        settings  (ЦЕЛЬ)     │  │
                       ├─────────────────────────────┤  │
                       │ socket      TEXT PK         │  │
                       │ url_match   TEXT NOT NULL   │  │
                       │ enabled     BOOLEAN         │  │
                       │ kind        TEXT            │  │
                       │ method      TEXT            │  │
                       │ section_id  INTEGER NULL  ──┼──┘ + idx_settings_section
                       └──────────────▲──────────────┘
                                      │ 1
                                      │ N   ON DELETE RESTRICT   ← ADR-004
                       ┌──────────────┴──────────────┐   (QA_SIMULATOR_ARCHITECTURE.md)
                       │        scenarios            │
                       │ socket TEXT NOT NULL FK     │
                       └─────────────────────────────┘

  «Без секции» — ВИРТУАЛЬНАЯ группа (section_id IS NULL). Строки в sections НЕТ (FR-S-3).
  rules / logs / messages / scenario_rules — не затрагиваются.
```

Кардинальность: **1 секция ↔ N целей**, вложенность секций отсутствует (FR-S-2: цель принадлежит не более чем одной секции).

### 3.2 DDL миграции 002 — готово к вставке в `MIGRATIONS`

Вставляется в `backend/app/database.py` **после** элемента `(1, "scenarios", …)` и **до** комментария про будущие фазы:

```python
    (
        2,
        "sections",
        """
-- Миграция 002: секции целей (группировка, FR-S-1…FR-S-3)
CREATE TABLE IF NOT EXISTS sections (
    id          SERIAL PRIMARY KEY,
    name        TEXT NOT NULL,
    order_index INTEGER NOT NULL DEFAULT 0,   -- серверный ручной порядок (PD-04, BR-15)
    created_at  TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Уникальность имени без учёта регистра после trim (BR-10, FR-S-6.3, AC-6).
-- Выражение иммутабельно: lower() и btrim(text) — IMMUTABLE в PostgreSQL.
CREATE UNIQUE INDEX IF NOT EXISTS uq_sections_name_lower
    ON sections (lower(btrim(name)));

-- Уникальность позиции: порядок секций без дублей (BR-22, AC-12). См. TSM-010.
CREATE UNIQUE INDEX IF NOT EXISTS uq_sections_order
    ON sections (order_index);

-- Привязка цели к секции. ON DELETE SET NULL — удаление секции ОСВОБОЖДАЕТ
-- цели, каскадное удаление целей запрещено (BR-3, PD-03, AC-10).
ALTER TABLE settings
    ADD COLUMN IF NOT EXISTS section_id INTEGER
        REFERENCES sections(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_settings_section
    ON settings (section_id);
""",
    ),
```

Комментарий в `MIGRATIONS` (`# будущие фазы добавляют (2, ...), (3, ...)`) обновляется на `(3, ...)`.

### 3.3 Обоснование каждого элемента DDL

| Элемент | Тип / ограничение | Обоснование | Проверка |
|---|---|---|---|
| `sections.id` | `SERIAL PRIMARY KEY` | Суррогатный ключ по FR-S-1. `SERIAL` — тот же паттерн, что в `rules`/`logs`/`messages`/`scenarios` (консистентность). `id` никогда не переиспользуется как бизнес-идентификатор. | `test_sections.py::test_objects_exist` |
| `sections.name` | `TEXT NOT NULL` | `TEXT` вместо `VARCHAR(60)`: лимит 60 считается **по кодовым точкам** (FR-S-6.2), а `VARCHAR(n)` в PostgreSQL считает **символы** — они совпадают, но перенос ограничения в DDL создал бы второй источник истины и дал бы ошибку БД вместо требуемого 422 со строковым `detail` (FR-S-7). Валидация — в `crud.validate_section_name` (TSM-009). `NOT NULL`: пустое имя невозможно (422 до INSERT). | `test_sections.py::test_name_invalid_*` |
| `sections.order_index` | `INTEGER NOT NULL DEFAULT 0` | Ручной серверный порядок (PD-04, BR-15). `DEFAULT 0` не используется кодом (INSERT всегда передаёт явное значение), но защищает от `NULL` при ручном вмешательстве. | `test_sections.py::test_create_appends_to_end` |
| `sections.created_at` | `TIMESTAMP NOT NULL DEFAULT NOW()` | Требуется FR-S-1 и входит в ответ `GET /api/sections` (FR-S-22). Приводится к ISO-строке существующим `row_to_dict()`. | `test_sections.py::test_list_sections_shape` |
| **`sections.updated_at` — ОТСУТСТВУЕТ** | — | Осознанное решение: ни одно требование не потребляет время изменения секции; переименование не влияет на поведение; рендер его не показывает. Добавление = мёртвая колонка + лишний `NOW()` в каждом UPDATE. Если понадобится — миграция 003 (append-only механизм это позволяет). | code review |
| `uq_sections_name_lower` | `UNIQUE (lower(btrim(name)))` | Дословно BR-10. Индексное выражение в PostgreSQL 16 корректно: `lower(text)` и `btrim(text)` — `IMMUTABLE`, что обязательно для индексного выражения (иначе `CREATE INDEX` отклоняется). Двойная защита: клиентская предпроверка (`validateSectionName`) + серверный индекс. Нарушение → `asyncpg.UniqueViolationError` с `constraint_name == "uq_sections_name_lower"` → `SectionNameConflictError` → **409**. | `test_sections.py::test_duplicate_name_case_insensitive_409` (включая `" auth "` → 409, AC-6) |
| `uq_sections_order` | `UNIQUE (order_index)` | BR-22: «порядок MUST быть уникальным». **Добавление архитектора** — DDL-скетч PD-12 его не содержал (К-4, TSM-010). Без него два параллельных `create_section` могли бы дать одинаковый `order_index`, и порядок групп стал бы недетерминированным (нарушение FR-S-12). Цена: требует двухфазной перенумерации (§6.4) и ограниченного ретрая при INSERT. | `test_sections.py::test_order_unique_after_concurrent_create` |
| `settings.section_id` | `INTEGER NULL` | FR-S-2: привязка необязательна. `NULL` = «Без секции» (виртуальная группа, FR-S-3). `INTEGER` совпадает с типом `sections.id` (`SERIAL` = `integer`). | `test_sections.py::test_settings_response_contains_section_id` |
| `REFERENCES sections(id) ON DELETE SET NULL` | FK | BR-3 / PD-03 / AC-10: удаление секции освобождает цели; **каскад строго запрещён** (иначе удаление «папки» уничтожило бы цели и их правила). `SET NULL` выполняется самим PostgreSQL атомарно — приложению не нужен отдельный UPDATE, и гонка «прочитал count → удалил» невозможна. Второе имя автогенерируется как `settings_section_id_fkey`. | `test_sections.py::test_delete_section_releases_targets` |
| `idx_settings_section` | `INDEX (section_id)` | Поддержка (а) `COUNT(*)` для `released` при удалении секции, (б) будущего `WHERE section_id = $1`. При ≤100 целях (PD-13) индекс не обязателен для производительности, но стоит 1 строку DDL и снимает риск при росте. Частичный индекс (`WHERE section_id IS NOT NULL`) не используется: при 100 строках разница несущественна, а обычный индекс проще. | `test_sections.py::test_objects_exist` |
| `IF NOT EXISTS` везде | — | BR-13: идемпотентность. `ALTER TABLE … ADD COLUMN IF NOT EXISTS … REFERENCES …` — валидный синтаксис PostgreSQL. Повторный прогон DDL не создаёт дублей и не падает. | `test_sections.py::test_migration_002_idempotent_on_populated_db` (AC-25, AC-26) |
| Backfill | **ОТСУТСТВУЕТ** | PD-12 / BR-14: существующие цели остаются с `section_id = NULL` → попадают в «Без секции»; при 0 секций таблица плоская и визуально идентична прежней (BR-20, AC-3). Никаких данных не теряется, никакая цель не меняет поведение перехвата. | `test_sections.py::test_no_backfill_existing_targets_null` |

### 3.4 Поведение при удалении

| Удаляется | Что происходит | Механизм | Откат |
|---|---|---|---|
| **Секция** (`DELETE /api/sections/{id}`) | Все её цели получают `section_id = NULL`. Цели, их `rules`, `scenarios`, `logs`, `messages` — **не затрагиваются**. `order_index` оставшихся секций перенумеровывается `0..N-1` с сохранением относительного порядка (FR-S-24, AC-12). | FK `ON DELETE SET NULL` + `_compact_order_index()` в одной транзакции | Отсутствует в проекте (PD-12) — принятый риск (§11.5) |
| **Цель** (`DELETE /api/settings/{socket}`) | Без изменений: удаляются её `rules`, затем строка `settings`. Если на цель ссылается сценарий → **409** `target has scenarios` (ADR-004 `QA_SIMULATOR_ARCHITECTURE.md`). `section_id` исчезает вместе со строкой; на прочие секции не влияет; `order_index` секций **не** меняется. | Существующий `crud.delete_setting()` — **не изменяется** | — |
| **Цель в массовом режиме** | То же поштучно; 409 попадает в bucket `blocked`, остальные цели удаляются (PD-05, AC-59, AC-60). | Клиентская агрегация `allSettledLimited` + `bucketMassResults` | — |
| **Все данные** (`DELETE /api/logs`) | Не затрагивает `sections` | — | — |

### 3.5 Жизненный цикл `order_index`

Инвариант (BR-22): **в любой момент после завершённой мутации значения `order_index` — это permutation `0..N-1`**.

| Операция | Изменение `order_index` | Транзакция |
|---|---|---|
| `create_section` | `max(order_index) + 1` (для первой — `0`) | нет (один INSERT … RETURNING) |
| `rename_section` | не меняется | нет |
| `delete_section` | перенумерация `0..N-1` после удаления | **да** (COUNT → DELETE → compact) |
| `reorder_sections` | полное присваивание по переданному списку | **да** (валидация → 2 фазы → SELECT) |

---

## 4. API-контракты

### 4.0 Общие правила

- Префикс: `/api/sections`. Аутентификация — существующий `auth_middleware` (`Bearer API_TOKEN`), префикс попадает под правило `path.startswith("/api")` автоматически. **В `_AUTH_EXEMPT_PREFIXES` НЕ добавляем** (BR-18, PD-24, AC-29). При неза заданном `API_TOKEN` auth отключён (существующее backward-compatible поведение).
- Формат ошибок — существующий `{"detail": "<строка>"}`. **Строковый `detail` обязателен** для всех доменных ошибок (FR-S-7); именно поэтому валидация не выносится в Pydantic (TSM-009, К-1).
- `Content-Type: application/json` везде.
- Логи — как в `routers/scenarios.py`: `logger.info(...)` на успешные мутации, без имени секции в логе **при ошибках** (имя — пользовательские данные; см. §10.4).

### 4.1 Порядок объявления маршрутов (критично)

```text
1. GET    /api/sections                ← api_list_sections
2. POST   /api/sections                ← api_create_section
3. PUT    /api/sections/reorder        ← api_reorder_sections   ★ ОБЯЗАТЕЛЬНО РАНЬШЕ {section_id}
4. PUT    /api/sections/{section_id}   ← api_rename_section
5. DELETE /api/sections/{section_id}   ← api_delete_section
```

FastAPI сопоставляет маршруты **в порядке объявления**. Если `PUT /{section_id}` объявить раньше, запрос `PUT /api/sections/reorder` попадёт в него, `section_id: int` не распарсит строку `"reorder"` → **422 с массивным `detail`** (внутренняя ошибка валидации FastAPI), и `reorder` станет недостижим. Требование зафиксировано в FR-S-22 / PD-24 / C6 (BA) и подтверждается отдельным тестом `test_reorder_route_is_not_shadowed` (§13.1, п.15).

Дополнительная защита: `section_id` объявляется как `int`, поэтому `PUT /api/sections/reorder` **никогда** не может быть перехвачен маршрутом `{section_id}` даже при ошибке порядка — но тогда пользователь получит неверный код/формат. Порядок остаётся нормативным требованием.

### 4.2 `GET /api/sections`

| | |
|---|---|
| Назначение | Список секций для рендера групп и всех `<select>` (FR-S-12, FR-S-18, FR-S-20) |
| Auth | `API_TOKEN` |
| Запрос | без тела, без параметров |
| SQL | `SELECT * FROM sections ORDER BY order_index, id` |
| Идемпотентность | да (чтение) |
| Кэш | нет (`Cache-Control` для `/api/*` не выставляется; `no-cache` middleware касается только `/` и `/static`) |

**200 OK** (всегда массив, даже при 0 секций — AC-3 опирается на `[]`):

```json
[
  {"id": 1, "name": "Майнеры", "order_index": 0, "created_at": "2026-11-11T14:02:11.482913"},
  {"id": 2, "name": "Платежи", "order_index": 1, "created_at": "2026-11-11T14:02:40.104377"}
]
```

**Ошибки:** `401` (нет/неверный токен) · `500` (`error_handling_middleware`).

### 4.3 `POST /api/sections`

| | |
|---|---|
| Назначение | Создать секцию в **конце** списка (FR-S-8) |
| Auth | `API_TOKEN` |
| Идемпотентность | **нет** (повторный вызов с тем же именем → 409; это и есть защита от двойного клика, §11.3) |

**Запрос:**

```json
{"name": "  Майнеры  "}
```

**200 OK** — объект созданной секции (имя — уже нормализованное, `trim` выполнен на сервере):

```json
{"id": 3, "name": "Майнеры", "order_index": 2, "created_at": "2026-11-11T14:05:02.117004"}
```

**Ошибки:**

| Код | `detail` | Условие | Исключение crud |
|---|---|---|---|
| 422 | `section name is invalid` | после `strip()`: длина 0 или > 60 кодовых точек; либо содержит `[\x00-\x1f\x7f]` (К-5) | `SectionNameInvalidError` |
| 409 | `section name already exists` | `lower(btrim(name))` уже занят (`Auth` / `auth` / `" AUTH "` — одно имя, AC-6) | `SectionNameConflictError` |
| 422 | (массивный `detail` FastAPI) | тело не JSON / нет поля `name` / `name` не строка | — (штатное поведение Pydantic) |
| 401 / 500 | | | |

Клиент **не** показывает сырой `detail` (UX §4.3): он классифицирует по `err.status` и берёт текст из i18n (§8.6).

### 4.4 `PUT /api/sections/reorder`

| | |
|---|---|
| Назначение | Сохранить полный новый порядок секций (FR-S-13, PD-04) |
| Auth | `API_TOKEN` |
| Идемпотентность | **да**: повторная отправка того же `order` даёт тот же результат (AC-24) |
| Транзакция | одна (валидация + присваивание) |
| Объявлен | **раньше** `/{section_id}` (§4.1) |

**Запрос** — полный список **всех** `id` секций в новом порядке (UX §4.6):

```json
{"order": [3, 1, 2]}
```

**200 OK** — полный список секций в новом порядке (клиент перерисовывает из ответа, PD-22):

```json
[
  {"id": 3, "name": "Платежи", "order_index": 0, "created_at": "2026-11-11T14:02:40.104377"},
  {"id": 1, "name": "Майнеры", "order_index": 1, "created_at": "2026-11-11T14:02:11.482913"},
  {"id": 2, "name": "Auth",    "order_index": 2, "created_at": "2026-11-11T14:03:02.551220"}
]
```

**Ошибки:**

| Код | `detail` | Условие |
|---|---|---|
| 422 | `invalid section order` | содержит дубли; содержит `id`, которого нет в БД; не покрывает все существующие секции; длина > `_SECTION_ORDER_MAX` (1000) |
| 401 / 500 | | |

**Пустой `order` — НЕ отдельный случай, а частный случай «перестановки всех `id`» (AR-05).** Валидируется не пустота массива, а его **соответствие множеству существующих `id`**:

| Состояние БД | Запрос | Результат | Почему |
|---|---|---|---|
| секций **0** | `{"order": []}` | **200** `[]` | пустой список — точная перестановка пустого множества (`len([]) == len(ids) == 0` и `set([]) == set()`); `UPDATE`/`executemany` по пустой таблице — no-op; `list_sections` возвращает `[]`. Идемпотентно (AC-24), ложного toast не возникает |
| секций **N > 0** | `{"order": []}` | **422** `invalid section order` | `len([]) != len(ids)` → «не покрывает все существующие секции» |

Guard'а `if not order` в реализации **нет** (§6.4) — он отклонял бы валидное состояние и делал обязательный тест PY-п.16(д) непроходимым. Оба случая зафиксированы тестами: PY-п.16(д) — 0 секций → 200 `[]`; PY-п.16(ж) — N > 0 → 422.

`404` для `reorder` **не** вводится: «секции не существует» здесь — ошибка валидации тела, а не отсутствующий ресурс пути (PD-23: сервер — источник истины, клиент обязан перерисоваться). Это отличает `reorder` от `PUT/DELETE /{id}`.

### 4.5 `PUT /api/sections/{section_id}`

| | |
|---|---|
| Назначение | Переименовать секцию (FR-S-10). Привязка целей **сохраняется** — меняется только `name`. |
| Auth | `API_TOKEN` |
| Идемпотентность | да (повтор с тем же именем → 200) |

**Запрос:**

```json
{"name": "Авторизация"}
```

**200 OK** — обновлённая секция.

**Ошибки:** `404 section not found` (нет такого `id`) · `409 section name already exists` · `422 section name is invalid` · `401` · `500`.

Порядок проверок: **сначала 404, потом валидация имени, потом уникальность**. Обоснование: если ресурса нет, обсуждать его имя бессмысленно; клиент при 404 обязан перерисоваться (PD-23), а не показывать ошибку имени.

### 4.6 `DELETE /api/sections/{section_id}`

| | |
|---|---|
| Назначение | Удалить секцию, освободив цели (FR-S-11, BR-3, PD-03) |
| Auth | `API_TOKEN` |
| Идемпотентность | **нет** по коду: повтор → 404. Эффект на данные идемпотентен (цели уже `NULL`). |
| Транзакция | одна: `COUNT` → `DELETE` (FK `SET NULL` срабатывает внутри) → `_compact_order_index` |

**200 OK** (форма ответа по PD-03 / FR-S-22 — нужна для выбора текста toast: `deletedReleased` vs `deletedEmpty`):

```json
{"ok": true, "released": 3}
```

`released` — число целей, которые **до** удаления были привязаны к секции (и теперь имеют `section_id = NULL`). `released = 0` для пустой секции. Цели и правила **не** удаляются.

**Ошибки:** `404 section not found` · `401` · `500`.

### 4.7 Изменения существующего контракта `settings`

| Эндпоинт | Изменение | Обоснование |
|---|---|---|
| `GET /api/settings` | Ответ автоматически дополняется полем `section_id` (`int \| null`) — `crud.list_settings` делает `SELECT *`, `row_to_dict` отдаёт все колонки. Изменений кода не требуется. | FR-S-20, AC-31 |
| `POST /api/settings` | Тело может содержать `"section_id": <int>` или `"section_id": null`/отсутствовать. INSERT расширяется до 6 колонок. Несуществующий `section_id` → **422** `section not found`. | FR-S-17, BR-12, AC-28 |
| `PUT /api/settings/{socket:path}` | Тело может содержать `"section_id"`. Семантика `exclude_unset` (§5.3): поле отсутствует → не меняется; `"section_id": null` → снять привязку; неизвестный `int` → **422** `section not found`. | BR-12, PD-12, PD-23, AC-28 |
| `DELETE /api/settings/{socket:path}` | **Без изменений** (ADR-004 `QA_SIMULATOR_ARCHITECTURE.md`: 409 при наличии сценариев) | инвариант И-2 |
| `GET /api/internal/rules` | **Без изменений** — `section_id` в payload аддона не попадает | BR-2, AC-27, инвариант И-3 |

**Решение: 422, а не 404/409, для несуществующего `section_id` в теле.** Обоснование (PD-23, BR-12):
- `404` зарезервирован за «ресурс из **пути** не найден» (`socket not found`, `section not found` для `/{section_id}`). Здесь путь валиден — невалидна **ссылка в теле**. Смешение двух смыслов в одном коде сделало бы клиентскую логику неоднозначной.
- `409` означает конфликт состояния ресурса (дубль имени). Отсутствие referent'а — не конфликт.
- Проект уже использует именно `422` для этой ситуации: `ScenarioTargetMissingError` → 422 `target not found` при несуществующем `socket` в теле `POST /api/scenarios` (ARCH-002). Решение **консистентно с существующим паттерном**.
- Механизм: `asyncpg.ForeignKeyViolationError` → `SectionNotFoundError` → 422 (второй барьер на гонку, как в `create_scenario`).

### 4.8 Batch vs per-target — РЕШЕНИЕ

> **Принято: per-target запросы с клиента. Batch-эндпоинты НЕ вводятся.** (TSM-002; подтверждает PD-14 / **N11** / FR-M-21 BA, конфликта нет.)

Массовые операции используют существующие эндпоинты:

| Действие | Запрос на каждую цель | Ошибки, значимые для агрегации |
|---|---|---|
| Запустить | `PUT /api/settings/{socket}` `{"enabled": true}` | 404 (цель удалена в другой вкладке) |
| Остановить | `PUT /api/settings/{socket}` `{"enabled": false}` | 404 |
| Удалить | `DELETE /api/settings/{socket}` | **409** `target has scenarios` → bucket `blocked`; 404 → bucket `failed` |

Параллельность — `allSettledLimited(tasks, 8)` (`targetsCore.js`), семантика `Promise.allSettled`: **ни один отказ не прерывает остальные** (NFR-2, AC-59; `Promise.all` из `rules.js` здесь запрещён).

**Обоснование (5 аргументов, каждый проверяем):**

1. **Нулевой риск расхождения с ADR-004.** Защита цели от удаления реализована один раз — в `crud.delete_setting()` (предпроверка `_has_scenarios` + FK `RESTRICT` как второй барьер). Batch-эндпоинт обязан был бы либо вызывать её N раз внутри транзакции (тогда один 409 откатил бы всё — нарушение PD-05 «частичный успех»), либо дублировать логику (риск расхождения). Per-target переиспользует её буквально. *Проверка:* `test_mass_delete_partial_success` (§13.1, п.24).
2. **Идемпотентность уже есть.** `PUT {"enabled": X}` и `DELETE` идемпотентны по эффекту; batch-эндпоинт потребовал бы отдельного решения о транзакционности и повторной отправке. *Проверка:* ревью + существующие тесты `test_api.py`.
3. **Латентность в бюджете с запасом.** N=100, параллельность 8 → 13 «волн». Одна операция на localhost = 1 HTTP round-trip + 1–2 однострочных SQL ≈ 3–6 мс. Итого ≈ **40–80 мс** сетевого времени, плюс предпроверка `GET /api/scenarios` (1 запрос) и финальная перерисовка (< 200 мс по NFR-1). Суммарно ≈ 0.3 с при лимите **5 с** (NFR-2). При N=20 — 3 волны ≈ 15 мс, лимит 1.5 с. *Проверка:* ручной замер в DevTools (§13.3).
4. **Пула подключений хватает.** `asyncpg.create_pool(max_size=10)`. 8 параллельных клиентских запросов + 1 опрос аддона (`GET /api/internal/rules`, TTL 2 с) = **9 ≤ 10**. Именно поэтому лимит параллельности — **8**, а не 16: при 16 пул начал бы выдавать таймауты ожидания соединения, и массовая операция деградировала бы в серию 500. *Проверка:* `test_allSettledLimited_respects_limit` (node) + ревью константы.
5. **Агрегация частичного успеха тривиальна на клиенте.** `api()` уже проставляет `err.status` (`api.js:14`) → `bucketMassResults()` раскладывает результаты в `deleted/blocked/failed` чистой функцией (NFR-6: тестируется `node --test` без DOM и без сети). Batch-эндпоинт потребовал бы **нового формата отчёта** в контракте, новой Pydantic-модели и новых тестов — больше поверхности при том же UX. *Проверка:* `targetsCore.test.mjs` (§13.2).

**Что отклонено и почему:**

| Альтернатива | Отклонено, потому что |
|---|---|
| `POST /api/settings/batch` (единый batch-эндпоинт) | См. 5 аргументов выше. Дополнительно: PD-14/**N11** BA явно вынесли batch за MVP; введение потребовало бы пересмотра продуктового решения и нового ADR в `QA_SIMULATOR_ARCHITECTURE.md`. |
| Последовательные запросы (`for … await`) | N=100 × 5 мс = 500 мс без параллелизма + N перерисовок; не укладывается в ощущение «мгновенно», хотя формально в NFR-2 проходит. Отклонено как неоправданно медленное. |
| `Promise.all` (паттерн `rules.js`) | Прямое нарушение NFR-2 / AC-59: первый же 409 прервал бы остальные удаления, пользователь потерял бы часть результата без отчёта. |
| Транзакция «всё или ничего» | Нарушает PD-05 (частичный успех с явным отчётом). |
| Один `PUT` с массивом `enabled` | Меняет существующий контракт `settings`, ломает идемпотентность и требует отдельной обработки ADR-004. |

### 4.9 Сводная таблица эндпоинтов фичи

| # | Метод | Путь | Тело | 200 | Ошибки |
|---|---|---|---|---|---|
| 1 | GET | `/api/sections` | — | `Section[]` | 401, 500 |
| 2 | POST | `/api/sections` | `SectionCreate` | `Section` | 422, 409, 401, 500 |
| 3 | PUT | `/api/sections/reorder` | `SectionReorder` | `Section[]` | 422, 401, 500 |
| 4 | PUT | `/api/sections/{section_id}` | `SectionRename` | `Section` | 404, 409, 422, 401, 500 |
| 5 | DELETE | `/api/sections/{section_id}` | — | `SectionDeleteResult` | 404, 401, 500 |
| 6 | POST | `/api/settings` *(изменён)* | `SettingCreate` + `section_id` | `Setting` | 409 (дубль socket), **422 (section not found)**, 401, 500 |
| 7 | PUT | `/api/settings/{socket:path}` *(изменён)* | `SettingUpdate` + `section_id` | `Setting` | 404 (socket), **422 (section not found)**, 401, 500 |
| 8 | GET | `/api/settings` *(изменён ответ)* | — | `Setting[]` с `section_id` | 401, 500 |
| 9 | GET | `/api/internal/rules` | — | **без изменений** | — |

---

## 5. Pydantic-модели

### 5.1 Новые модели (`backend/app/models.py`)

Добавляются отдельным блоком после моделей сценариев (в конце файла):

```python
# --------------------------------------------------------------------------
# Секции целей (MVP «Секции»: FR-S-1…FR-S-24, миграция 002, TSM-001)
# --------------------------------------------------------------------------
class Section(BaseModel):
    """Секция — именованная группа целей (FR-S-1). Не влияет на перехват (BR-1)."""

    id: int
    name: str
    order_index: int
    created_at: str


class SectionCreate(BaseModel):
    """Запрос создания секции. Валидация имени — в crud.validate_section_name
    (TSM-009): Field(min_length/max_length) дал бы массивный detail вместо
    требуемого строкового (FR-S-7)."""

    name: str


class SectionRename(BaseModel):
    """Запрос переименования секции (FR-S-10). Привязка целей сохраняется."""

    name: str


class SectionReorder(BaseModel):
    """Полный список id всех секций в новом порядке (FR-S-13, PD-04)."""

    order: list[int]


class SectionDeleteResult(BaseModel):
    """Результат удаления секции: released — число освобождённых целей (PD-03)."""

    ok: bool
    released: int
```

### 5.2 Изменённые модели

```python
class Setting(BaseModel):
    socket: str
    url_match: str
    enabled: bool = True
    kind: Kind = "ws"
    method: str | None = None
    # Привязка к секции; None = виртуальная группа «Без секции» (FR-S-2, FR-S-3).
    section_id: int | None = None


class SettingCreate(BaseModel):
    """Создание новой цели (WebSocket или HTTP)."""

    socket: str
    url_match: str
    enabled: bool = True
    kind: Kind = "ws"
    method: str | None = None
    section_id: int | None = None


class SettingUpdate(BaseModel):
    url_match: str | None = None
    enabled: bool | None = None
    kind: Kind | None = None
    method: str | None = None
    # Три состояния: поле отсутствует → не менять; null → снять привязку;
    # int → привязать (BR-12). Реализуемо ТОЛЬКО через exclude_unset (§5.3).
    section_id: int | None = None
```

**Обоснование `section_id: int | None = None` во всех трёх моделях** *(обоснование переписано по итогам ревью — AR-04; решение не изменилось)*.

> **⚠ Важно для Developer'а:** в `backend/app/routers/settings.py` **нет ни одного `response_model`** (проверено grep'ом по диску: 0 совпадений; четыре декоратора — строки 11, 17, 30, 39 — объявлены без него). Поэтому **добавлять `response_model` в этот роутер запрещено**: это изменило бы существующий контракт (сейчас клиент получает сырой dict из `SELECT *`) и заложило бы мину — любая будущая колонка `settings` перестала бы попадать в ответ без правки модели.

- **В `Setting` — документирующая роль, а не нагрузочная.** `GET /api/settings` **не** объявляет `response_model`, поэтому `section_id` попадает в ответ **автоматически** из `SELECT *` в `crud.list_settings` (§4.7: «изменений кода не требуется»). Поле в модели добавляется для документирования контракта и на случай будущего введения `response_model`; в HTTP оно нагрузочной роли **не** играет. *Проверка:* `test_settings_response_contains_section_id` (§13.1, п.19) — HTTP-проверка наличия ключа + утверждение об отсутствии `response_model`.
- **В `SettingCreate` — нагрузочная роль.** Без поля 6-колоночный `INSERT` (§6.5) физически не получит значение `section_id` → создание цели сразу в секции (FR-S-16, FR-S-17) невозможно. *Проверка:* §13.1, п.22.
- **В `SettingUpdate` — нагрузочная роль, и это главное обоснование всей правки.** `SettingUpdate.model_dump(exclude_unset=True)` служит **единственным источником имён колонок** для динамического `UPDATE` в `crud.update_setting` (f-string `f"{k} = ${i}"`, `crud.py:155-168`). Следовательно: **без `section_id` в модели это имя не попадёт в белый список, и привязать цель к секции через `PUT /api/settings/{socket}` будет физически невозможно** — ни DnD (FR-D-1…FR-D-12), ни `<select data-section>` (FR-S-18), ни снятие привязки (BR-12). *Проверка:* §13.1, п.20 (четыре случая AC-28) и п.21.

**Почему `Setting` и `SettingCreate` не объединены в `SettingBase`.** Существующий код их не объединяет (в отличие от `RuleBase`/`Rule`). Объединение изменило бы форму двух моделей сразу и потребовало бы проверить **все** места их использования (в том числе на предмет непреднамеренного появления `response_model` где-либо ещё). Минимальное изменение — добавить одно поле в каждую из трёх моделей. Принцип «MODIFY, не REPLACE». *(Аргумент «риск для `response_model` других роутеров» из ранней редакции убран как некорректный: роутеры `settings` его не используют — AR-04; содержательный аргумент — разные семантики `exclude_unset` у Create/Update, §5.3.)*

**Почему нет `Field(...)`-ограничений.** См. TSM-009 и §4.3. Кратко: (а) FR-S-7 требует `detail == "section name is invalid"` (строка), а `RequestValidationError` FastAPI даёт массив объектов; (б) лимит считается после `trim`, Pydantic считает до; (в) уникальность без учёта регистра в Pydantic невыразима в принципе — валидация всё равно оказалась бы в двух местах.

**Почему `SectionRename`, а не переиспользование `SectionCreate`.** Семантически это разные операции (404 vs отсутствие 404, разные логи). Физически модели идентичны, но разделение стоит 4 строки и делает контракт роутера самодокументируемым. Отклонённая альтернатива: `SectionCreate` для обоих — экономия 4 строк ценой неясности.

### 5.3 Семантика `exclude_unset` для `section_id` — критично

`crud.update_setting` остаётся **без изменений** в части построения патча:

```python
fields = patch.model_dump(exclude_unset=True)
```

| Тело запроса | `fields` | Результат SQL | Поведение |
|---|---|---|---|
| `{"enabled": true}` | `{"enabled": True}` | `UPDATE settings SET enabled = $1 WHERE socket = $2` | `section_id` **не трогается** ✔ |
| `{"section_id": null}` | `{"section_id": None}` | `UPDATE settings SET section_id = $1 WHERE socket = $2`, `$1 = NULL` | привязка **снята** ✔ (BR-12) |
| `{"section_id": 3}` | `{"section_id": 3}` | `… SET section_id = $1 …`, `$1 = 3` | привязка установлена; при отсутствии секции 3 → `ForeignKeyViolationError` → 422 ✔ |
| `{"enabled": false, "section_id": null}` | оба ключа | `… SET enabled = $1, section_id = $2 …` | составной патч ✔ |
| `{}` | `{}` | UPDATE пропускается, возвращается текущая строка | существующее поведение ✔ |
| `{"unknown": 1}` | `{}` (Pydantic игнорирует лишние поля) | UPDATE пропускается | инъекция через имя поля невозможна (§10.3) ✔ |

**Запрет:** заменять `exclude_unset=True` на `exclude_none=True` (явно указано в BR-12). При `exclude_none` ключ `section_id` со значением `None` был бы выброшен, и операция «снять привязку» (основа DnD в «Без секции», FR-D-3) стала бы **невыразимой** через API. Это единственное место, где такая замена сломала бы функциональность, поэтому требование закреплено тестом `test_update_setting_unset_vs_null` (§13.1, п.20) — четыре случая из AC-28.

**asyncpg-совместимость:** Python `None` → SQL `NULL` для `INTEGER`-колонки выполняется драйвером автоматически; явного `COALESCE`/каста не требуется.

**Безопасность динамического UPDATE.** Имена колонок попадают в f-string (`f"{k} = ${i}"`), поэтому источник ключей обязан быть закрытым белым списком. Он закрыт: ключи берутся из `SettingUpdate.model_fields` через `model_dump()`, а не из пользовательского JSON. Добавление `section_id` в модель **расширяет белый список на одно заведомо валидное имя колонки**. Значения всегда передаются параметрами (`$i`). *Проверка:* `test_update_setting_ignores_unknown_fields` (§13.1, п.21) + существующее игнорирование ruff `S608` (задокументировано как S-009).

---

## 6. Слой данных (`backend/app/crud.py`)

### 6.1 Доменные исключения и их маппинг

Добавляются в существующий блок «Исключения слоя данных» (после `TargetHasScenariosError`). Паттерн — дословно существующий (ARCH-002): исключение несёт **готовый строковый `detail`** как `message`, роутер делает `HTTPException(status_code=…, detail=str(exc))`.

```python
class SectionNameInvalidError(Exception):
    """Имя секции не прошло нормализацию/валидацию (признак для HTTP 422)."""

    def __init__(self, message: str = "section name is invalid"):
        super().__init__(message)


class SectionNameConflictError(Exception):
    """Дубль имени секции без учёта регистра после trim (признак для HTTP 409)."""

    def __init__(self, message: str = "section name already exists"):
        super().__init__(message)


class SectionNotFoundError(Exception):
    """Секция не найдена: 404 как ресурс пути, 422 как ссылка в теле (BR-12)."""

    def __init__(self, message: str = "section not found"):
        super().__init__(message)


class SectionOrderInvalidError(Exception):
    """Переданный порядок не является перестановкой id существующих секций (422)."""

    def __init__(self, message: str = "invalid section order"):
        super().__init__(message)
```

| Исключение | HTTP в `routers/sections.py` | HTTP в `routers/settings.py` |
|---|---|---|
| `SectionNameInvalidError` | 422 `section name is invalid` | — |
| `SectionNameConflictError` | 409 `section name already exists` | — |
| `SectionNotFoundError` | 404 `section not found` (путь `/{section_id}`) | **422** `section not found` (ссылка в теле) |
| `SectionOrderInvalidError` | 422 `invalid section order` | — |
| `TargetHasScenariosError` *(существующее)* | — | 409 (без изменений) |

Одно и то же исключение даёт разные коды в разных роутерах — это **намеренно** и согласуется с §4.7. Роутер знает контекст (путь vs тело), слой данных — нет.

### 6.2 Константы и чистая валидация

```python
# --- Секции (миграция 002, TSM-001/TSM-009/TSM-010) ---
SECTION_NAME_MAX = 60                     # кодовых точек Unicode (FR-S-6.2, PD-02)
_SECTION_ORDER_MAX = 1000                 # защитная граница длины order (PD-13: ≤ 20 секций)
_SECTION_NAME_INDEX = "uq_sections_name_lower"
_SECTION_ORDER_INDEX = "uq_sections_order"
_SECTION_INSERT_ATTEMPTS = 8              # бюджет ретрая на гонку order_index (TSM-010, Р-34)
# PostgreSQL не хранит U+0000; C0/DEL ломают рендер и toast (К-5).
_SECTION_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")


def normalize_section_name(raw: str) -> str:
    """Нормализация имени секции: удаление пробельных символов по краям.

    Python ``str.strip()`` убирает все Unicode-пробелы (включая U+00A0,
    U+2028), тогда как SQL ``btrim(name)`` — только ASCII-пробел. Расхождение
    снимается тем, что в БД ВСЕГДА пишется уже strip-нутое значение: выражение
    ``lower(btrim(name))`` для такого значения равно ``lower(name)``.
    """
    return raw.strip()


def validate_section_name(raw: str) -> str:
    """Нормализовать и проверить имя секции. Возвращает нормализованное имя.

    Поднимает SectionNameInvalidError (признак 422) если:
      * после strip длина 0 или > SECTION_NAME_MAX кодовых точек;
      * имя содержит управляющие символы C0/DEL/U+0000 (К-5).
    Уникальность без учёта регистра здесь НЕ проверяется — это состояние БД,
    её гарантирует uq_sections_name_lower (BR-10).
    """
    name = normalize_section_name(raw)
    if not name or len(name) > SECTION_NAME_MAX:
        raise SectionNameInvalidError()
    if _SECTION_CONTROL_RE.search(name):
        raise SectionNameInvalidError()
    return name
```

Требования к импортам: добавить `import re` в начало `crud.py` (ruff `I` — isort: стандартная библиотека trước сторонней, то есть `import json`, `import re`, затем `import asyncpg`).

**Про `len(name)`:** в Python `len(str)` считает **кодовые точки**, что буквально соответствует FR-S-6.2 («не по байтам»). Для эмодзи вне BMP (например, `👨‍👩‍👧` из нескольких кодовых точек) счёт будет по кодовым точкам, а не по графемам — это соответствует требованию и не уточняется дальше.

`validate_section_name` — **публичная чистая функция**: тестируется pytest без БД и без HTTP (NFR-6 в серверной части).

### 6.3 Сигнатуры функций

```python
async def list_sections(pool: asyncpg.Pool) -> list[dict]:
    """Список секций: ORDER BY order_index, id (FR-S-12)."""


async def create_section(pool: asyncpg.Pool, payload: SectionCreate) -> dict:
    """Создать секцию в конце списка (FR-S-8). Возвращает созданную строку."""


async def rename_section(pool: asyncpg.Pool, section_id: int, payload: SectionRename) -> dict:
    """Переименовать секцию. Поднимает SectionNotFoundError / SectionName*Error."""


async def delete_section(pool: asyncpg.Pool, section_id: int) -> int:
    """Удалить секцию одной транзакцией; возвращает число освобождённых целей.

    Поднимает SectionNotFoundError, если секции нет (транзакция откатывается).
    """


async def reorder_sections(pool: asyncpg.Pool, payload: SectionReorder) -> list[dict]:
    """Присвоить order_index по переданному списку одной транзакцией.

    Возвращает полный список секций в новом порядке. Поднимает
    SectionOrderInvalidError, если order не является перестановкой id.
    """


async def _compact_order_index(conn: asyncpg.Connection) -> None:
    """Перенумеровать order_index в 0..N-1 по текущему порядку (FR-S-24)."""
```

Отличия от существующего паттерна `scenarios` (осознанные, TSM-001):

1. **Функции поднимают исключения вместо возврата `None`-сентинела.** `get_scenario`/`update_scenario` возвращают `None`, и роутер сам поднимает 404. Для секций это неприемлемо в `delete_section` и `reorder_sections`: там работа идёт внутри `async with conn.transaction()`, и `return None` из тела `async with` **закоммитил бы** транзакцию (пустую, но с уже выполненным `COUNT`), а не откатил её. Исключение проходит через контекстный менеджер и корректно делает rollback. Единообразие внутри блока «секции» важнее сходства с блоком «сценарии».
2. **`delete_section` возвращает `int`, а не `bool`.** Число нужно для `released` в ответе (PD-03) и для выбора текста toast (`deletedReleased` vs `deletedEmpty`, FR-S-11). `0` одновременно означает «секция была пустой»; «секции не было» — это исключение, а не `0`.

### 6.4 Алгоритмы (спецификация для разработчика)

**`create_section` — INSERT с вычисляемым `order_index` + ограниченный ретрай.**

```python
async def create_section(pool: asyncpg.Pool, payload: SectionCreate) -> dict:
    name = validate_section_name(payload.name)
    for attempt in range(_SECTION_INSERT_ATTEMPTS):
        try:
            row = await pool.fetchrow(
                """INSERT INTO sections (name, order_index)
                   VALUES ($1, COALESCE((SELECT MAX(order_index) FROM sections), -1) + 1)
                   RETURNING *""",
                name,
            )
        except asyncpg.UniqueViolationError as exc:
            if exc.constraint_name == _SECTION_NAME_INDEX:
                raise SectionNameConflictError() from exc
            if exc.constraint_name == _SECTION_ORDER_INDEX and attempt + 1 < _SECTION_INSERT_ATTEMPTS:
                # Гонка: параллельный create_section занял тот же order_index.
                continue
            raise
        assert row is not None
        return row_to_dict(row)
    raise SectionNameInvalidError()  # недостижимо при _SECTION_INSERT_ATTEMPTS >= 1
```

Пояснения:
- `COALESCE((SELECT MAX(order_index) FROM sections), -1) + 1` — один атомарный INSERT, `0` для первой секции (FR-S-8). Отдельный `SELECT MAX` + `INSERT` дал бы окно гонки.
- `RETURNING *` + `row_to_dict` — тот же паттерн, что в `create_rule`/`create_message`, но без второго `SELECT` (экономия одного round-trip; `created_at` возвращается сразу).
- Дискриминация по `exc.constraint_name` обязательна: оба уникальных индекса дают один тип исключения, а коды разные (409 vs ретрай/500).
- Последняя строка — формальное требование mypy (функция обязана возвращать `dict` на всех путях). Она недостижима при любом `_SECTION_INSERT_ATTEMPTS >= 1`: последняя итерация не удовлетворяет условию `attempt + 1 < _SECTION_INSERT_ATTEMPTS` и уходит в «голый» `raise`, то есть пробрасывает `UniqueViolationError` → **500**, а не подменяет его на 422. `assert`-ом не заменяется, чтобы не маскировать реальную ошибку БД. Значение бюджета — **8** (**Р-34**, вывод достаточности — `04 TSM-010` §Решение п.2): каждый раунд ретрая гарантирует победу ровно одного INSERT, поэтому `K` одновременных созданий сходятся за `K` попыток, а `8` = нормативный предел `allSettledLimited(tasks, 8)` (§8.7).
- `mypy`/`warn_return_any`: `row_to_dict` аннотирована `-> dict`, возврат не `Any` ✔.

**`rename_section` — 404 → валидация → UPDATE.**

```python
async def rename_section(pool: asyncpg.Pool, section_id: int, payload: SectionRename) -> dict:
    name = await pool.fetchval("SELECT name FROM sections WHERE id = $1", section_id)
    if name is None:
        raise SectionNotFoundError()
    new_name = validate_section_name(payload.name)
    try:
        row = await pool.fetchrow(
            "UPDATE sections SET name = $1 WHERE id = $2 RETURNING *", new_name, section_id
        )
    except asyncpg.UniqueViolationError as exc:
        raise SectionNameConflictError() from exc
    assert row is not None
    return row_to_dict(row)
```

Порядок проверок соответствует §4.5. `order_index` не меняется → `uq_sections_order` здесь нарушен быть не может, но `except` оставлен общим для надёжности. Привязка целей не трогается — `section_id` в `settings` ссылается на `id`, а не на `name` (FR-S-10, AC-10).

**`delete_section` — одна транзакция, `COUNT` → `DELETE` → перенумерация.**

```python
async def delete_section(pool: asyncpg.Pool, section_id: int) -> int:
    async with pool.acquire() as conn, conn.transaction():
        released = await conn.fetchval(
            "SELECT COUNT(*) FROM settings WHERE section_id = $1", section_id
        )
        result = await conn.execute("DELETE FROM sections WHERE id = $1", section_id)
        if int(result.split()[-1]) == 0:
            raise SectionNotFoundError()          # → rollback, COUNT не «протекает»
        await _compact_order_index(conn)
    return int(released)
```

- `COUNT` выполняется **до** `DELETE`: после него `section_id` уже `NULL`, и посчитать `released` было бы невозможно.
- FK `ON DELETE SET NULL` срабатывает внутри `DELETE FROM sections` — отдельный `UPDATE settings` не нужен (атомарность гарантирована PostgreSQL).
- `raise` внутри `async with conn.transaction()` → rollback; функция ничего не возвращает.
- `int(released)` / `int(result.split()[-1])` — явные касты: `fetchval` возвращает `Any`, а `warn_return_any = true` в mypy иначе выдал бы предупреждение.

**`_compact_order_index` — двухфазная перенумерация (TSM-010).**

```python
async def _compact_order_index(conn: asyncpg.Connection) -> None:
    rows = await conn.fetch("SELECT id FROM sections ORDER BY order_index, id")
    ids = [r["id"] for r in rows]
    if not ids:
        return
    # Фаза 1: уводим все значения в отрицательную область, заведомо свободную.
    # Без этого присваивание 0,1,2… «в лоб» задевает uq_sections_order на
    # промежуточных шагах (напр. порядок [2,0,1] → UPDATE 2→0 конфликтует с существующим 0).
    await conn.execute("UPDATE sections SET order_index = -id - 1")
    # Фаза 2: расставляем целевые значения. Все они ≥ 0 и уникальны.
    await conn.executemany(
        "UPDATE sections SET order_index = $1 WHERE id = $2", list(enumerate(ids))
    )
```

Почему двухфазность обязательна: `uq_sections_order` проверяется **после каждого оператора** (не deferred). Наивная перенумерация `0,1,2,…` в произвольном существующем порядке неизбежно создаёт временный дубль. Отрицательные значения `-id - 1` уникальны (разные `id`) и не пересекаются с целевым диапазоном `0..N-1`. Стоимость: 2 дополнительных оператора на операцию, которая выполняется не чаще клика пользователя. `executemany` в asyncpg выполняется в одном prepared-statement batch.

*Проверка:* `test_delete_section_compacts_order` (§13.1, п.13) — 3 секции, удалить среднюю, ожидать `[0, 1]`.

**`reorder_sections` — валидация + две фазы, одна транзакция.**

```python
async def reorder_sections(pool: asyncpg.Pool, payload: SectionReorder) -> list[dict]:
    order = payload.order
    # AR-05: ТОЛЬКО верхняя граница (DoS-guard, §10.5). Пустота списка сама по себе
    # ошибкой не является: при 0 секций [] — точная перестановка пустого множества (§4.4).
    if len(order) > _SECTION_ORDER_MAX:
        raise SectionOrderInvalidError()
    async with pool.acquire() as conn, conn.transaction():
        rows = await conn.fetch("SELECT id FROM sections")
        ids = {r["id"] for r in rows}
        if len(order) != len(ids) or set(order) != ids:
            # Дубли, чужой id, неполное покрытие, пустой список при N>0 — всё сюда (AC-24).
            # Пустой список при N==0 сюда НЕ попадает: 0 == 0 и set() == set() → 200 [] (§4.4, AR-05).
            raise SectionOrderInvalidError()
        await conn.execute("UPDATE sections SET order_index = -id - 1")
        await conn.executemany(
            "UPDATE sections SET order_index = $1 WHERE id = $2", list(enumerate(order))
        )
    return await list_sections(pool)
```

- `set(order) != ids` покрывает сразу три случая: дубликаты (длина `set` меньше), чужие `id`, пропущенные `id`. Дополнительная проверка `len(order) != len(ids)` ловит дубликаты явно и раньше (дешевле, чем строить `set` для огромного списка — отсюда и `_SECTION_ORDER_MAX`).
- **Пустой `order` (AR-05)** отдельной ветки не имеет и обрабатывается той же формулой: при `ids = set()` → `len([]) != 0` есть `False` и `set([]) != set()` есть `False`, поэтому запрос проходит дальше; `UPDATE` по пустой таблице и `executemany([])` — no-op, ответ — `[]` (**200**). При N > 0 тот же код даёт **422**. Поведение однозначно и совпадает в §4.4, здесь и в PY-п.16(д)/(ж).
- Итоговый `list_sections(pool)` выполняется **после** commit'а (вне `async with`), чтобы ответ гарантированно отражал зафиксированное состояние (PD-22: клиент перерисовывается из ответа).
- Идемпотентность (AC-24): повторный вызов с тем же `order` присваивает те же значения.

### 6.5 Изменения существующих функций `settings`

**`create_setting`** — добавляется 6-я колонка и маппинг FK:

```python
async def create_setting(pool: asyncpg.Pool, s: SettingCreate) -> dict:
    try:
        await pool.execute(
            """INSERT INTO settings (socket, url_match, enabled, kind, method, section_id)
               VALUES ($1, $2, $3, $4, $5, $6)""",
            s.socket,
            s.url_match,
            s.enabled,
            s.kind,
            s.method,
            s.section_id,
        )
    except asyncpg.ForeignKeyViolationError as exc:
        # section_id ссылается на несуществующую секцию (BR-12, PD-23).
        raise SectionNotFoundError() from exc
    row = await pool.fetchrow("SELECT * FROM settings WHERE socket = $1", s.socket)
    assert row is not None
    return row_to_dict(row)
```

⚠ **Внимание к существующему FK.** `settings.socket` — родитель для `scenarios.socket` (`ON DELETE RESTRICT`), но **не** потомок ни одной таблицы. Поэтому `ForeignKeyViolationError` в `INSERT INTO settings` может возникнуть **только** из-за `section_id`. Маппинг однозначен. *Проверка:* `test_create_setting_with_unknown_section_422` (§13.1, п.22).

**`update_setting`** — тело не меняется, добавляется обёртка исключения:

```python
async def update_setting(pool: asyncpg.Pool, socket: str, patch: SettingUpdate) -> dict | None:
    fields = patch.model_dump(exclude_unset=True)
    if fields:
        parts: list[str] = []
        values: list = []
        for i, (k, v) in enumerate(fields.items(), start=1):
            parts.append(f"{k} = ${i}")
            values.append(v)
        idx = len(values) + 1
        values.append(socket)
        assignments = ", ".join(parts)
        try:
            await pool.execute(
                f"UPDATE settings SET {assignments} WHERE socket = ${idx}", *values
            )
        except asyncpg.ForeignKeyViolationError as exc:
            raise SectionNotFoundError() from exc
    row = await pool.fetchrow("SELECT * FROM settings WHERE socket = $1", socket)
    return row_to_dict(row) if row else None
```

Изменения: (а) `try/except ForeignKeyViolationError`; (б) явные аннотации `parts: list[str]` и `values: list` — без них mypy выводит `list[str]` для `parts` корректно, но `values` получает тип из первого `append` и может сузиться; явная аннотация устраняет риск и соответствует `check_untyped_defs = true`. Поведение при отсутствии патча и при `None`-возврате (404) — без изменений.

**`list_settings` — НЕ изменяется.** `SELECT * FROM settings ORDER BY socket` уже вернёт `section_id`. Порядок сортировки остаётся `ORDER BY socket` (BR-20: при 0 секций порядок серверный и прежний).

**`delete_setting` — НЕ изменяется.** ADR-004 (`QA_SIMULATOR_ARCHITECTURE.md`) сохраняется буквально; удаление цели не влияет на `sections`.

### 6.6 Транзакционность — сводка

| Операция | Транзакция | Обоснование |
|---|---|---|
| `list_sections` | нет | чтение |
| `create_section` | нет | один атомарный `INSERT … RETURNING` |
| `rename_section` | нет | `SELECT` + один `UPDATE`; гонка «переименовали в одно имя» ловится уникальным индексом → 409 |
| `delete_section` | **да** | `COUNT` + `DELETE` (с FK-эффектом) + перенумерация обязаны быть атомарны: иначе при сбое между `DELETE` и перенумерацией в `order_index` осталась бы «дыра» (нарушение BR-22/FR-S-24) |
| `reorder_sections` | **да** | частичное присваивание порядка недопустимо |
| `create_setting` / `update_setting` | нет | один оператор (как сейчас) |
| Массовая операция (клиент) | **нет** — по определению | PD-05: частичный успех. Каждая цель — независимый запрос; отказ одной не откатывает остальные |

---

## 7. Инварианты и защита от регрессий

> **О нумерации.** `И-1…И-14` ниже — **инварианты архитектуры** (этого документа). `UX И-9` — пункт таблицы §16.4 **UX-спецификации** (шесть правок общих компонентов); это другая нумерация, везде даётся с префиксом `UX`.

| # | Инвариант | Механизм в архитектуре | КАКОЙ тест подтверждает |
|---|---|---|---|
| **И-1** | Цель = строка `settings`, PK — `socket TEXT`; имя может содержать слэши | Колонка `section_id` **добавлена**, PK не тронут. Роутер `settings.py` сохраняет конвертер `{socket:path}`. Новый роутер использует `{section_id}` (`int`) — слэши невозможны. | `test_api.py` (существующие, регресс) + `test_settings_put_socket_with_slashes_still_works` (§13.1, п.23) |
| **И-2** | Цель со сценарием не удаляется → 409 (ADR-004 `QA_SIMULATOR_ARCHITECTURE.md`) | `crud.delete_setting` **не изменяется**. Массовое удаление идёт через тот же эндпоинт поштучно (TSM-002) → 409 попадает в bucket `blocked`. | `test_delete_target_with_scenario_409` (регресс, §13.1, п.25) + `test_mass_delete_partial_success` (п.24) + `targetsCore.test.mjs::bucketMassResults classifies by status` |
| **И-3** | `GET /api/internal/rules` не содержит `section_id`; payload аддона инвариантен | `services.build_internal_rules()` читает только `socket/url_match/enabled/kind/method` — **код не меняется**. `_new_bucket()` формирует словарь с фиксированным набором ключей, поэтому новая колонка физически не может попасть в payload. | **`test_internal_rules_payload_unchanged_by_sections`** (§13.1, п.26): создать цель → `GET /api/internal/rules` → снять слепок; создать секцию, привязать цель, переименовать, переместить, удалить секцию → `GET` снова → **deep-equal**; плюс явная проверка `"section_id" not in <каждый бакет>` (AC-27, BR-2) |
| **И-4** | Миграции append-only; применённые версии не редактируются | Только добавление `(2, "sections", …)`. `SCHEMA` и `_migrate()` не трогаются. | `test_schema_constant_has_no_section_objects`, `test_migrate_function_has_no_section_objects` (§13.1, п.1-2) — дословный аналог существующих тестов для сценариев |
| **И-5** | Warn-only детекция пересечений живёт на клиенте | `conflicts.js` не изменяется. Массовое включение → **один** сводный toast (PD-06), а не N toast-ов. | `targetsCore.test.mjs` + ручная проверка (§13.3, п.7) |
| **И-6** | i18n RU/EN; конкатенация строк запрещена | +75 ключей × 2 языка в `modules/i18n.js` (единственный живой источник). Составление `{names}` — только через `t()` (К-2 требует 3 новых ключа). | `test_i18n_key_parity` (§13.1, п.28) + `targetsCore.test.mjs::formatNames uses injected t and no concatenation` |
| **И-7** | Ноль npm-зависимостей, ноль сборщиков | DnD — нативный HTML5 API; сортировка — `Array.prototype.sort` + `localeCompare`; параллельность — `Promise` (TSM-004, NFR-6) | code review + отсутствие изменений в `package.json` (его нет) |
| **И-8** | `_AUTH_EXEMPT_PREFIXES` не расширяется | `main.py` меняется **только** строкой `include_router`. `/api/sections` попадает под общее правило `path.startswith("/api")`. Фактический литерал (8 записей) приведён в §10.1 (AR-10). | `test_sections_require_auth` + `test_auth_exempt_prefixes_unchanged` (§13.1, п.27) — основной тест утверждает `not any("section" in p for p in _AUTH_EXEMPT_PREFIXES)`; буквальное сравнение — только как canary (AC-29, BR-18) |
| **И-9** | Перерисовка не теряет несохранённые inline-правки | `captureDrafts()` до `panel.innerHTML = ""`, `restoreDrafts()` после; состояние — `state.targetDrafts` (D-6, FR-M-14, PD-21) | ручная проверка (§13.3, п.12) + `targetsCore.test.mjs::diffDraft and movedOrder` |
| **И-10** | При 0 секций вкладка визуально идентична прежней | 7 колонок (чекбокс + 6 прежних), нет `<tbody>`-групп, нет колонки «Секция», нет ручек `⠿`; порядок `ORDER BY socket` | ручная проверка (§13.3, п.1) + `test_list_sections_shape_and_order` (§13.1, **п.4**) (AC-3, BR-20) |
| **И-11** | Порядок секций не зависит от сортировки колонок | Сортировка применяется **внутри** каждой группы (`sortGroupItems` вызывается на элементах одного `<tbody>`); порядок `<tbody>` определяется исключительно `order_index` | `targetSorting.test.mjs` + ручная проверка (§13.3, п.9) (FR-S-12, FR-O-10) |
| **И-12** | `Promise.all` (fast-fail) в массовых операциях не используется | `allSettledLimited()` в `targetsCore.js`; ревью `targets.js` на отсутствие `Promise.all` в массовых путях | `targetsCore.test.mjs::allSettledLimited never rejects` + code review (NFR-2, AC-59) |
| **И-13** | `order_index` — всегда перестановка `0..N-1` | `UNIQUE(order_index)` + `_compact_order_index()` в каждой мутации порядка | `test_order_unique_after_concurrent_create`, `test_delete_section_compacts_order`, `test_reorder_*` (§13.1, п.11-16) |
| **И-14** | Существующие тесты не ломаются «молча» | К-3: два теста **обязаны** быть обновлены осознанно (число миграций, состав `CLEANUP_TABLES`), а не удалены | `make test` — полный набор зелёный после правки (§13.1, п.29-30) |

---

## 8. Frontend-архитектура

### 8.1 Декомпозиция модулей

| Файл | Статус | Импорты | Экспорты (нормативный набор) | DOM? | `node --test`? |
|---|---|---|---|---|---|
| `modules/targetSorting.js` | **CREATE** | **нет** (0 импортов) | `SORT_KEYS`, `SORT_DIRS`, `SORT_STORAGE_KEY`, `SORT_STORAGE_VERSION`, **`KIND_ORDER`** (Р-28, §18.4 п.1), `defaultSort`, `compareStrings`, `compareSockets`, `compareTargets`, `sortGroupItems`, `nextSortState`, `ariaSortValue`, `parseSort`, `stringifySort`, `loadSort`, `saveSort` | нет | **да** |
| `modules/targetsCore.js` | **CREATE** | `./targetSorting.js` | `SECTION_NAME_MAX`, `allSettledLimited`, `bucketMassResults`, `formatNames`, `pruneSelection`, `validateSectionName`, `sectionErrorKey`, `movedOrder`, `groupTargetsBySection`, `diffDraft` | нет | **да** |
| `modules/sections.js` | **CREATE** | **только `./api.js`** (**Р-36**) | `SectionApiError`, `loadSections`, `createSection`, `renameSection`, `deleteSection`, `reorderSections`, `sectionById`, `sectionNameById` | нет (только fetch) | нет (сеть) |
| `modules/targetsMass.js` | **CREATE** (Волна 9, **TSM-013**) | `./state.js`, `./api.js`, `./i18n.js`, `./utils.js`, `./targetsCore.js` — **но НЕ `./targets.js`** (ацикличность §8.2) | `initTargetsMass`, `onRowCheckChange`, `onBulkCheckChange`, `syncSelectionUI`, `runMassAction` | **да** | нет |
| `modules/targetsDnd.js` | **CREATE** (Волна 9, TASK-019) | `./i18n.js`, `./utils.js`, `./sections.js` — **но НЕ `./targets.js`** (ацикличность §8.2) | `initTargetsDnd`, `createDndState`, `isDragging`, `attachDragHandlers`, `dragHandleHtml`, `appendKbdHint` | **да** | нет |
| `modules/targets.js` | **MODIFY** | `state`, `api`, `i18n`, `utils`, `conflicts`, `targetSorting`, `targetsCore`, `sections`, **`targetsMass`** (TSM-013), **`targetsDnd`** (TASK-019) | существующие + `fetchTargets`, `loadTargetsView`, `renderTargetsTable`, `captureDrafts`, `restoreDrafts`, `onSortHeaderClick`, `attachDragHandlers`, …; **`syncSelectionUI` и `runMassAction` — реэкспорт из `targetsMass.js`**, **`attachDragHandlers` — реэкспорт из `targetsDnd.js`** (`import …; export { … }`) — контракт **Р-42** и этой таблицы сохранён | **да** | нет |
| `modules/utils.js` | **MODIFY** | `state` | + `iconBtn`; `confirmDialog` — с сохранением/возвратом фокуса | да | нет |
| `modules/scenarios.js` | **MODIFY** | + `iconBtn` из `utils.js`; локальное определение удалено | без изменений | да | нет |
| `modules/state.js` | **MODIFY** | `i18n` | `state` (+7 полей), `setTab` (+очистка выбора) | да | нет |
| `modules/i18n.js` | **MODIFY** | — | `t`, `applyStaticI18n`, `toggleLang` (+75 ключей × 2) | нет, но `localStorage` на уровне модуля | нет |
| `modules/api.js` | **NO CHANGE** | — | `api` | `window.__API_TOKEN__` на уровне модуля | нет |
| `modules/conflicts.js` | **NO CHANGE** | — | `detectConflicts`, `buildConflictToast`, `buildConflictTooltip` | нет | да (существует) |
| `app.js` | **MODIFY** | все | — | да | нет |

**Правило разделения «чистое / DOM».** NFR-6 требует, чтобы компаратор сортировки, логика bucket-ов массового отчёта, форматирование `{names}` и валидация имени секции были тестируемы без DOM. В проекте это возможно **только** для модулей с нулевыми «грязными» импортами, потому что:
- `api.js` читает `window.__API_TOKEN__` **на уровне модуля** (строка 4) → в Node бросит `ReferenceError`;
- `i18n.js` обращается к `localStorage` **на уровне модуля** → в Node недоступен;
- `utils.js` определяет `$ = (sel) => document.querySelector(sel)` и использует глобальный `t` → зависит от DOM.

Отсюда — два чистых модуля и правило: **`t` не импортируется, а инжектируется параметром** (`formatNames(sockets, t, lang)`), а все i18n-ключи живут в вызывающем коде или передаются как строковые константы-ключи (`sectionErrorKey` возвращает **ключ**, а не текст).

**Почему два чистых модуля, а не один.** UX §15.7 объявляет `targetSorting.js` **обязательным** отдельным модулем с конкретным именем и набором экспортов. Смешивать его с bucket-логикой и валидацией означало бы либо переименовать обязательный модуль, либо положить в «сортировку» несвязанные сущности. Поэтому: `targetSorting.js` = только порядок/состояние сортировки; `targetsCore.js` = прочие чистые функции вкладки «Цели». `targetsCore` импортирует `targetSorting` (нужно для правила «имена в `{names}` упорядочены тем же компаратором, что и колонка „Название“», UX §8.7.5) — зависимость односторонняя.

**Почему `sections.js` без toast и без перерисовки.** `sections.js` → `targets.js` (`loadTargetsView`) + `targets.js` → `sections.js` = **цикл**. Проект уже обходит циклы через `registerTabCallbacks` и `window.*`; здесь применён более простой приём — разделение ответственности: `sections.js` = транспорт (запрос/ответ/типизированная ошибка), `targets.js` = представление (toast, перерисовка, фокус). Побочный выигрыш: `sections.js` можно переиспользовать из другой вкладки, не тянув рендер целей.

**Почему `targetsMass.js` с инъекцией зависимостей, а не с импортом `targets.js` (TSM-013, Волна 9).** Тот же аргумент про цикл применим и к массовому коду: он обязан вызывать `loadTargetsView()` (перерисовка) и `conflictsMapOf()` (карта конфликтов), а `targets.js` обязан вызывать `onRowCheckChange`, `onBulkCheckChange` и `syncSelectionUI`. Прямой перенос дал бы цикл `targets ⇄ targetsMass`. Поэтому применён тот же приём, что в TSM-005 для `t`/`storage`: **зависимости инжектируются**. `targets.js` один раз на уровне модуля вызывает `initTargetsMass({ loadTargetsView, conflictsMapOf })`; при отсутствии функции `initTargetsMass` бросает `TypeError` (fail-fast, а не деградация в момент клика). Ребро графа остаётся **одно**: `targets.js → targetsMass.js`. Побочное требование: `syncSelectionUI` и `runMassAction` **реэкспортируются** из `targets.js` (`import …; export { … }`, а не `export … from`, потому что `syncSelectionUI` нужна ещё и как локальное связывание шага 14 `renderTargetsFromState`), так как §8.1 и **Р-42** называют их экспортами `targets.js`. Полный разбор альтернатив — `04-adr.md` TSM-013.

**Почему DnD-модуль повторяет тот же приём (TASK-019, Волна 9).** `targetsDnd.js` обязан вызывать `moveTargetToSection()` (единый путь перемещения, FR-D-8/AC-4) и `loadTargetsView()` (отложенная перерисовка R6), а `targets.js` обязан вызывать `attachDragHandlers`, `dragHandleHtml` и `appendKbdHint`. Прямой импорт дал бы цикл `targets ⇄ targetsDnd`, поэтому зависимости инжектируются тем же контрактом: `initTargetsDnd({ moveTargetToSection, loadTargetsView })` с `TypeError`-fail-fast, а `dragState` живёт в замыкании `createDndState()` и передаётся параметром (`attachDragHandlers(root, st)`) — **Р-47 п.1** («`dragState` как параметр, не как глобал») выполнен буквально. Ребро графа **одно**: `targets.js → targetsDnd.js`.

**Почему разметка DnD-аффорданса (`dragHandleHtml`, `appendKbdHint`) тоже в `targetsDnd.js` (Волна 9).** `02 §15.5.3` перечисляет состав модуля без этих двух функций, а карточка TASK-019 объявляла `index.html` файлом **MODIFY** ради sr-only подсказки. Оба отклонения обоснованы фактами и зафиксированы как **Р-52**: (1) **связность** — ручка и подсказка суть DOM самого перетаскивания, их нормативные разделы (`02 §5.1` и `§6.3`) описывают ровно этот модуль; (2) **лимит Р-47 п.3** — после TSM-013 в `targets.js` было **1495** строк из **1500**, а список из 14 классов §5.1 плюс sr-only-узел добавили бы ~10 строк и пробили бы лимит; вынос оставил **1496 из 1500**; (3) **`index.html` править не понадобилось вовсе** — утилита `.sr-only` генерируется вендорным Play CDN Tailwind (`02 §15.1` прим.1; проверено в рантайме: `position:absolute`, `width:1px`, `clip:rect(0px,0px,0px,0px)`), а сама подсказка по `02 §6.3`/§15.10 шаг 12 — **единственный узел в конце `#targetsPanel`**, то есть часть пути рендера, а не статической разметки. Итог: риск AR-02 для TASK-019 сведён к нулю (файл не тронут), а пункт «`index.html` MODIFY» карточки признан дефектом плана.

### 8.2 Граф зависимостей (ацикличность)

```text
                    ┌────────────────┐
                    │  targetSorting │  (0 импортов)
                    └───────▲────────┘
                            │
                    ┌───────┴────────┐
                    │   targetsCore  │◄───────────┐
                    └───────▲────────┘            │
                            │                     │
   ┌────────┐        ┌──────┴───────┐        ┌────┴───────┐
   │  api   │◄───────│   sections   │───────►│   state    │
   └────────┘        └──────▲───────┘        └───▲────────┘
                            │                    │
                            │              ┌─────┴────┐
                            │              │  utils   │◄──┐
                            │              └─────▲────┘   │
   ┌───────────┐   ┌────────┴─────────────────────┴────────┴──┐
   │ conflicts │◄──┤                targets                   │
   └───────────┘   └───▲───────────────────────▲──────────────▲─┘
                       │ (импорты, не цикл)     │              │ (два ребра,
                 ┌─────┴─────┐                  │              │  TSM-013 + TASK-019:
                 │   app.js  │── registerTab… ──┤              │  инъекция, а не цикл)
                 └───────────┘   ► state        │              │
                                     ┌──────────┴───┐  ┌───────┴──────┐
                                     │ targetsMass  │  │  targetsDnd  │
                                     └──────────────┘  └──────────────┘
                                      оба НЕ импортируют ./targets.js

   i18n ──► (ничего)      state ──► i18n      scenarios ──► utils (iconBtn)
   targetsDnd ──► i18n, utils, sections  (все рёбра односторонние)
```

Проверка ацикличности: единственный потенциальный цикл `targets ↔ sections` разорван (§8.1); потенциальный цикл `targets ↔ targetsMass` разорван **инъекцией зависимостей** `initTargetsMass(deps)` (**TSM-013**, Волна 9) — `targetsMass.js` не импортирует `./targets.js`; потенциальный цикл `targets ↔ targetsDnd` разорван **тем же приёмом** `initTargetsDnd(deps)` (**TASK-019**, Волна 9) — `targetsDnd.js` не импортирует `./targets.js`. `state → i18n`, `utils → state`, `targetsCore → targetSorting`, `targetsMass → targetsCore`, `targetsDnd → {i18n, utils, sections}` — все односторонние. Циклов нет; `registerTabCallbacks`/`window.*` для новой функциональности **не требуются**.

**Как ацикличность проверяется инструментально** (а не «на глаз»): `grep -c '"./targets.js"' backend/static/modules/targetsMass.js` MUST вернуть `0`; то же для `sections.js` (**Р-36**) и для `targetsDnd.js` (Волна 9). Проверка включена в `static_checks()` гейтов Волны 9 (`.qa_tmp/wave9_gate.py`, `.qa_tmp/wave9b_gate.py`).

**Что публикуется в `window`** (только для inline-`onclick` в генерируемом HTML и для кросс-модульных вызовов из `app.js`):

| Глобал | Зачем | Где используется |
|---|---|---|
| `loadTargetsView` | уже есть | `<button onclick="loadTargetsView()">` в панели ошибки (`common.retry`) |
| `targetsSortBy` | **НЕ опубликован** (**Р-41**, Волна 7) | ~~`onclick` у `<button data-sort>` в `<th>`~~ Выбран предпочтительный вариант §8.2: делегирование `click` на `<table>` + `addEventListener`, обработчик — экспорт `onSortHeaderClick` (§8.1) |
| `massAction` | **НЕ опубликован** (**Р-42**, Волна 8) | ~~`onclick` у кнопок `#massPanel`~~ Панель создаётся/удаляется динамически (PR-05), поэтому обработчики вешаются `addEventListener` в момент создания узла (`targetsMass.js`); `runMassAction` экспортируется из `targets.js` реэкспортом |
| `toggleSectionForm` | **НЕ опубликован** (Волна 9) | ~~`onclick` у `#btnNewSection`~~ Выбран второй вариант этой строки: `addEventListener` в `app.js:261`; функция импортируется из `targets.js`, а не читается из `window` |

**Итог по факту Волны 9:** фича не добавила **ни одного** нового `window`-глобала — `Object.assign(window, …)` в `app.js:22-53` не изменён (в блоке `// Targets` по-прежнему только `loadTargets`, `fillTargetSelects`, `loadTargetsView`, `createTargetFromConn`). Это строже правила §8.2: предпочтение «все новые обработчики через `addEventListener`» выполнено полностью.

**Архитектурное правило (предпочтение):** все новые обработчики вешать через `addEventListener` в `app.js` / `targets.js`, а `window`-экспорты ограничить существующим `loadTargetsView`. Inline-`onclick` требует глобала и ломает CSP; в проекте он уже есть в одном месте, и расширять этот паттерн не следует. Если UX-разметка (§3.2) использует `data-*` атрибуты (а она использует), делегирование событий на контейнере покрывает всё без единого нового глобала. *Проверка:* code review — в `app.js` не появляются новые ключи `Object.assign(window, …)`, кроме перечисленных выше при явной необходимости.

### 8.3 Состояние клиента

**Где живёт.** Расширение `state.js` (глобальный объект `state`), а не локальное состояние модуля.

| Поле | Тип | Кто пишет | Кто читает | Жизненный цикл |
|---|---|---|---|---|
| `state.sections` | `Array<{id,name,order_index,created_at}>` | вызывающий код (`targets.js`) — присваиванием результата `sections.loadSections()` (**Р-36**) | рендер, `<select>`-ы, форма цели, валидация дублей | перезаписывается при каждой загрузке |
| `state.targetSelection` | `Set<string>` (socket) | чекбоксы, mass panel, `pruneSelection` | рендер (`tgt-selected`), mass panel, `syncSelectionUI` | **очищается** при уходе с вкладки «Цели» (PD-07) и при полной перезагрузке страницы |
| `state.targetsSort` | `{key: string\|null, dir: "asc"\|"desc"}` | `onSortHeaderClick` → `nextSortState` + `saveSort` | рендер (`groupTargetsBySection`, которая сортирует **внутри** — Р-30), `aria-sort`, `formatNames` | литерал `defaultSort()` в `state.js:25`; фактическое значение читается из `localStorage` вызовом `loadSort()` в `loadTargetsView` шаг 6 — **при каждом открытии вкладки** (**Р-40**, TASK-015 п.6, PD-10) |
| `state.targetDrafts` | `{[socket]: {url_match?, method?}}` | `captureDrafts()` | `restoreDrafts()` | **не** очищается при смене вкладки (UX §15.3): черновик должен пережить переход туда-обратно |
| `state.busySockets` | `Set<string>` | DnD-`drop`, `<select data-section>` change | guard: `.wti-pending`, блокировка повторного drop/change | очищается в `finally` каждого запроса |
| `state.massBusy` | `boolean` | `runMassAction` | disabled-состояние кнопок mass panel; no-op для drop/`<select>` | `false` в `finally` |
| `state.renamingSectionId` | `number\|null` | клик `✎`, сохранение/отмена | рендер заголовка группы (режим правки) | `null` после успеха/отмены |

**Обоснование выбора «глобальный `state`», а не локальные переменные модуля:**
1. `setTab()` живёт в `state.js` и обязан очищать выбор при уходе с вкладки (PD-07). Если бы `targetSelection` был локальной переменной `targets.js`, `state.js` пришлось бы импортировать `targets.js` → **цикл** (`targets.js` уже импортирует `state.js`).
2. Черновики должны переживать смену вкладки (UX §15.3) — значит, их владелец не может быть привязан к жизни DOM вкладки.
3. Сортировка нужна `formatNames` (упорядочить имена тем же компаратором) и массовым операциям — то есть минимум трём разным функциям.
4. Единая точка состояния упрощает отладку (`window.state` в DevTools) и соответствует существующему паттерну проекта (`state.targets`, `state.filters`, `state.rulesData`).

**Что НЕ кладётся в `state` (локально в `targets.js`):**

| Переменная | Почему локальная |
|---|---|
| `dragState` (`{socket, fromSectionId, tr}` или `null`) | Транзиентная механика HTML5 DnD (UX §5.2 прямо предписывает «модульный уровень»). Никто вне `targets.js` её не читает; в глобальном контракте ей не место. Обнуляется **только** в `dragend`. |
| `pendingRerender` (`boolean`) | Флаг «перерисовка запрошена во время drag» (§8.5, новое правило архитектора). Внутренняя деталь. |
| `focusRestore` (`{selector, socket/id}`) | Возврат фокуса после перерисовки (AC-87). Живёт один цикл рендера. |

### 8.4 Схема рендера

**Один `<table>`, один `<thead>`, N+1 `<tbody>`** (UX §3.1, D-1). Альтернативы (таблица на секцию, `<div>`-сетка, вложенные таблицы) отклонены UX-спекой; архитектура принимает это решение без изменений, поскольку оно дополнительно упрощает DnD (`<tbody data-section-id>` — готовый единый приёмник, `dragover`/`drop` всплывают к нему).

```text
#targetsPanel  (space-y-4, aria-busy)                        ← UX И-9 п.5: НЕ grid
│
├─ #massPanel  (role="region", aria-label=t("targets.mass.panelAria"),
│              class="mass-panel …"  → position: sticky;
│                                       top: var(--wti-header-h, 68px);
│                                       z-index: 10)          ← AR-01: нормативно UX §8.2 / §15.1.1 блок 6
│    └─ скрыт при state.targetSelection.size === 0
│
└─ div.bg-panel.border.border-edge.rounded-lg.overflow-x-auto
     └─ table.w-full.text-sm
          ├─ thead
          │    └─ tr.border-b…
          │         ├─ th  scope=col  (чекбокс «выбрать все»: #tgtSelectAll + data-select-all)  ← ширина 36px, Р-39
          │         ├─ th  scope=col aria-sort  button[data-sort=kind]      «Тип»
          │         ├─ th  scope=col aria-sort  button[data-sort=socket]    «Название»
          │         ├─ th  scope=col aria-sort  button[data-sort=url_match] «URL содержит»
          │         ├─ th  scope=col                                        «Метод»
          │         ├─ th  scope=col                                        «Правил»
          │         ├─ th  scope=col                                        «Секция»   (только при ≥1 секции)
          │         └─ th  scope=col aria-sort  button[data-sort=status]    «Действия»
          │
          ├─ tbody[data-section-id="1"][data-section-name="Майнеры"]   ← секция, order_index 0
          │    ├─ tr.grp-head   > td[colspan=COLS]  (чекбокс группы, имя, счётчик, .drop-hint, ↑ ↓ ✎ ✕ | +)
          │    ├─ tr.grp-empty  > td[colspan=COLS]  (только если целей 0)
          │    └─ tr × N        (строки целей, отсортированные sortGroupItems)
          │
          ├─ tbody[data-section-id="2"] …                              ← order_index 1
          │
          └─ tbody[data-section-id=""][data-section-name="Без секции"] ← ВСЕГДА последняя
               ├─ tr.grp-head (только чекбокс + имя + счётчик; БЕЗ ↑ ↓ ✎ ✕ +)
               └─ tr × N
```

**`COLS` вычисляется динамически:**

```js
const COLS = state.sections.length ? 8 : 7;
```

- `state.sections.length === 0` → **7 колонок**: чекбокс + 6 существующих, **без** «Секции», **без** `<tbody>`-групп и **без** заголовков групп, **без** ручек `⠿`; один `<tbody>`; порядок строк = серверный (`ORDER BY socket`). **Колонка чекбоксов присутствует всегда**, в том числе при 0 секций, — 0 секций является состоянием приложения сразу после миграции 002, и без чекбоксов запрос владельца (C) не был бы доставлен.

  > ⚠ **Точность формулировки BR-20 (исправлено по PR-02, 2026-11-12).** Требование «как до фичи» распространяется **только на содержимое ячеек**, а не на таблицу целиком: до фичи колонок **6**, после — **7**, поэтому «таблица пиксель-в-пиксель как до фичи» невыполнимо буквально. Разрешённые отличия перечислены в `02 §2.3` п.1-4 (кнопка «+ Секция», колонка чекбоксов `☐` первой, кликабельные заголовки сортируемых колонок, `#massPanel` после первого клика) — и ничем иным. Пиксель-в-пиксель обязаны совпадать: badge имени, badge «демо», warn-badge `⚠` с native `title`, метка «⏸ подмена отключена», inline-`<input>` «URL содержит», `<select>` «Метод» или `—`, счётчик правил, 4 кнопки «Действий», пустое состояние `empty.noTargets` + `empty.noTargetsHint`. Скриншот-дифф с `main` допустим как **иллюстрация**, а не как критерий.
- `state.sections.length > 0` → **8 колонок**; колонка «Секция» — **7-я из 8**, между «Правил» и «Действия» (UX §6.1, PD-29).

Порядок колонок (нормативный, UX §15.11 п.4):
`[☐] Тип | Название | URL содержит | Метод | Правил | Секция | Действия`

Относительный порядок существующих шести колонок сохранён — добавлены только чекбокс слева и «Секция» перед «Действиями» (BR-20).

**Порядок `<tbody>`:** секции по `order_index` (при равенстве — по `id`), затем «Без секции» **последней** (FR-S-12). «Без секции» отображается **всегда**, если есть хотя бы одна секция, даже пустая (FR-S-3(а)) — она является зоной-приёмником DnD.

**Производительность рендера (SHOULD, не MUST):** строки каждого `<tbody>` собирать в одну HTML-строку и присваивать одним `innerHTML`, а не `appendChild` по строке. При N=100 это 20–21 присваивание вместо 100+ вставок в живой DOM. Обработчики вешаются **делегированием** на `<table>` (один набор слушателей, а не 6 × N), что одновременно снимает проблему переприсоединения после перерисовки. Обязательным это не делается: `targetRow()` сейчас возвращает `<tr>` с навешанными слушателями, и полный переход на делегирование — отдельная работа (риск регрессии). Минимальное требование: **не** вызывать `appendChild` в цикле по строкам внутри уже присоединённого `<tbody>`.

#### 8.4.1 Sticky массовой панели — нормативное CSS (AR-01, FR-M-8)

Ранняя редакция этого раздела задавала `sticky top-0`, что **противоречит нормативному UX §8.2** и нарушило бы MUST NOT из FR-M-8 («панель массовых действий **не** перекрывает шапку приложения»): шапка — `<header class="sticky top-0 z-20 bg-base/90 backdrop-blur border-b border-edge">` (`backend/static/index.html:157`, значение `z-20` перепроверено чтением с диска). Панель с `top-0` уползала бы под шапку (или, при равном стековом контексте, перекрывала её содержимое).

**Единственно корректное объявление (дословно из UX §15.1.1, CSS-блок 6):**

```css
/* 6. Sticky массовая панель (UX §8.2) */
#targetsPanel .mass-panel { position: sticky; top: var(--wti-header-h, 68px); z-index: 10; }
```

| Свойство | Значение | Зачем |
|---|---|---|
| `position: sticky` | — | Панель остаётся видимой при скролле длинного списка целей (FR-M-8) |
| `top` | `var(--wti-header-h, 68px)` | Прилипает **ниже** шапки, а не под ней. `68px` — fallback на случай, если `setHeaderVar()` ещё не отработал |
| `z-index` | `10` | Выше строк таблицы, но **ниже** шапки (`z-20`) → FR-M-8 выполнен |
| Селектор | `#targetsPanel .mass-panel` | Специфичность (1,1,0) выше любого Tailwind-утилити на панели; правило не затрагивает прочие вкладки |

**Обязательное условие работы `position: sticky`:** контейнер `#targetsPanel` должен быть `space-y-4`, а **не** `grid gap-4` (UX И-9 п.5). Сейчас в `backend/static/index.html:279` — `<div id="targetsPanel" class="grid gap-4">`; в grid-контейнере `sticky` по вертикали не срабатывает, потому что элемент растягивается на всю высоту строки сетки. Это правка существующей строки, а не новый CSS-блок (перечислена в §2.2 и в UX §15.1.1 как предсуществующее изменение).

**`--wti-header-h` измеряется в JS, потому что высота шапки непостоянна.** Шапка собрана с `flex-wrap`: при сужении окна и/или длинных текстах i18n её кнопки переносятся на вторую строку, и фактическая высота плавает примерно в диапазоне **65 → 110 px**. Статическое число в CSS (`68px`) было бы неверным на части конфигураций.

**Нормативный код (UX §8.2, регистрируется по UX §15.2 п.5 — `app.js`, этап инициализации):**

```js
// app.js — инициализация (рядом с прочими init-* вызовами)
function setHeaderVar() {
  const h = document.querySelector("header");
  if (h) document.documentElement.style.setProperty("--wti-header-h", `${h.offsetHeight}px`);
}
setHeaderVar();
window.addEventListener("resize", setHeaderVar);
```

Пояснения для Developer'а:

1. Функция объявляется в `app.js` (не в модуле вкладки): шапка — общий компонент, а `--wti-header-h` может понадобиться другим вкладкам. Это согласуется с UX §15.2 п.5 («инициализация» `app.js`).
2. `resize`-слушатель **обязателен**, иначе после изменения ширины окна панель прилипнет на устаревшей высоте. Деданс/`ResizeObserver` не требуются: `offsetHeight` — дешёвое синхронное чтение, а `resize` и так не высокочастотен в сценарии «пользователь тянет окно».
3. Смену языка (`__onLangChange`) покрывать отдельным вызовом **не нужно**, если перерисовка шапки происходит синхронно до следующего кадра; однако вызов `setHeaderVar()` после перерисовки шапки стоит добавить как страховку — длина подписей кнопок зависит от локали (`i18n.js`, 711 строк, RU/EN).
4. `document.documentElement` (`:root`) — владелец переменной; не `body` и не `#targetsPanel`, иначе `var()` в CSS-блоке 6 не разрешится.

**Проверка:** MN-п.13 (панель видна при скролле **и** прилипает ниже шапки, не перекрывая её — включая кейс с изменением ширины окна) + MN-п.20 (стек слоёв целиком). Трассировка: FR-M-8 / AC-43 — см. `05-traceability.md`.

#### 8.4.2 Стек слоёв `z-index` — норматив (AR-03)

Проблема, найденная ревью: `#confirmOverlay` (`backend/static/index.html:41`) и `#changelogOverlay` (`backend/static/index.html:109`, незакоммиченная работа владельца, см. §2.2 «⚠ Состояние рабочего дерева») имеют **одинаковый `z-index: 100`**. При равных значениях порядок отрисовки определяется порядком в DOM: `#changelogOverlay` (~строка 419) объявлен **позже** `#confirmOverlay` (~строка 408), значит подтверждение массового удаления окажется **под** открытой модалкой журнала изменений — диалог станет недостижим для клика, а `Esc` будет перехвачен веткой `isChangelogOpen()` (`app.js:251`).

**Фиксируемый стек слоёв (норматив для фичи):**

| Слой | Селектор | `z-index` | Контекст | Источник / правка |
|---|---|---|---|---|
| 1 | `<header class="sticky top-0 z-20">` | **20** | свой стековый контекст (sticky) | существует, `index.html:157` — **не менять** |
| 2 | `#targetsPanel .mass-panel` | **10** | **внутри** `#targetsPanel`, не конкурирует с header | **новый** CSS-блок 6 (§8.4.1) |
| 3 | `#toasts` | **50** | `fixed`, корневой контекст | существует, `index.html:405` (`class="fixed bottom-4 right-4 z-50 space-y-2"`) — **не менять** |
| 4 | `#changelogOverlay` | **100** | `fixed`, корневой контекст | незакоммиченная работа владельца, `index.html:109` — **не трогать** (§2.2, AR-02) |
| 5 | `#confirmOverlay` | **110** | `fixed`, корневой контекст | **ПРАВКА: `100 → 110`**, `index.html:41` |

Ключевые следствия:

- **`mass-panel` = 10 < `header` = 20** → FR-M-8 (MUST NOT перекрывать шапку) выполнен. Значение 10 не «проигрывает» header'у, несмотря на малую цифру: `sticky`-панель живёт внутри `#targetsPanel` и не пересекается с шапкой по оси z, а `top: var(--wti-header-h)` физически уводит её ниже. Оба механизма работают вместе.
- **`confirmOverlay` = 110 > `changelogOverlay` = 100** → диалог подтверждения всегда поверх журнала изменений. Это **минимальная** правка одной цифры в существующем CSS-блоке; она не затрагивает сам changelog-блок и потому не конфликтует с незакоммиченной работой владельца (§2.2, AR-02, правило 5).
- **`toasts` = 50 < `changelogOverlay` = 100** — существующее поведение сохранено: toast об итогах массовой операции, показанный при открытом журнале, окажется под ним. Это **осознанно не меняется**: сценарий «открыт журнал + одновременно выполняется массовая операция» недостижим штатно (модалка журнала модальна, выбор целей делается на вкладке «Цели»). Зафиксировано как наблюдаемое ограничение, а не как дефект фичи.
- Порядок в DOM больше **не** является носителем семантики слоёв — все значения различны. Это снимает класс регрессий «кто объявлен позже, тот и сверху» при будущих вставках в `index.html`.

**Проверка:** MN-п.13 (подтверждение поверх контента) + MN-п.20 (полный стек слоёв: открыть журнал изменений → открыть confirm → confirm сверху; `Esc` закрывает confirm первым только если журнал закрыт, иначе первым закрывается журнал — существующее поведение `app.js:250-251`, **не менять**).

### 8.5 Drag-and-drop на нативном HTML5 API

**Обязательное условие (TSM-004):** DnD — **дополнение**, а не единственный путь. Полноценный эквивалент — `<select data-section>` в каждой строке (FR-S-18, UX §6.1). DnD может не работать (тач-устройства, настройки браузера, средства доступности) — продукт обязан оставаться полностью функциональным без него.

**Разметка ручки** (UX §5.1, нормативно): `<span data-drag-handle draggable="true" role="button" tabindex="0" aria-describedby="wti-drag-kbd-hint">⠿</span>` — **внутри** первой ячейки строки, `draggable` **только** на ручке. **По факту Волны 9** разметку генерирует `dragHandleHtml(socket)` из `targetsDnd.js` (**Р-52**, §8.1) — вместе с полным нормативным списком из **14** классов `02 §5.1` (`wti-drag-handle inline-flex items-center justify-center w-5 h-5 -ml-1 mr-1 align-middle rounded text-slate-600 cursor-grab active:cursor-grabbing hover:text-slate-300 hover:bg-panel2 focus-visible:ring-1 focus-visible:ring-emerald-500/70 focus-visible:text-slate-200`), `title`/`aria-label` = `targets.section.dragHandleTitle` и глифом `\u283f` в виде экранированной последовательности. Класс `select-none` из временной заглушки **Р-19** сознательно **не** перенесён — в нормативном списке `02 §5.1` его нет, а выделять в ручке нечего. Гейт Волны 9 сверяет строку классов **дословно** и измеряет размер **20×20 px** (`w-5 h-5`).

**Почему `draggable` НЕ на `<tr>`** (5 регрессий, перечисленных UX §5.1, — архитектура принимает их как ограничения):
1. текст в `<input data-url>` и `<select>` нельзя выделить/перетащить — браузер перехватывает жест;
2. inline-правка URL ломается: попытка поставить курсор drag'ом утаскивает строку;
3. `dragstart` срабатывает на любом элементе строки → ложные перемещения;
4. курсор «grab» на всей строке конфликтует с `cursor-pointer` кнопок;
5. нативный drag текста из ячейки (скопировать URL) становится невозможным.

**Пять известных рисков HTML5 DnD и механизмы их снятия** (UX §5; здесь — архитектурная фиксация):

| # | Риск | Механизм | Проверка |
|---|---|---|---|
| R1 | `dataTransfer.getData()` **недоступен** во время `dragover` (только в `drop`) — нельзя узнать, что именно тащат | Данные держим в **модульной переменной `dragState`** (`{socket, fromSectionId, tr}`), а не в `dataTransfer`. `setData("text/plain", socket)` вызывается **только** для совместимости (внешние drop-зоны, отладка) и никогда не читается в `dragover`. | code review + ручная проверка (§13.3, п.4) |
| R2 | `dragleave` срабатывает на **детях** приёмника (при наведении на `<span>`, кнопку) → подсветка мигает | Проверка `relatedTarget`: `if (tbody.contains(e.relatedTarget)) return;` — уход на потомка игнорируется. Счётчик enter/leave **не** используется (менее надёжен при вложенных `<tbody>`). | ручная проверка: наведение на имя секции, счётчик, кнопки — подсветка стабильна |
| R3 | Курсор «можно бросить» задаётся CSS и не соответствует реальному `dropEffect` | `e.dataTransfer.dropEffect = "move"` в `dragover` (+ `e.preventDefault()`, без него drop запрещён). Для запрещённой зоны — `dropEffect = "none"`. **CSS `cursor` не используется** как носитель смысла. | ручная проверка (FR-D-5); в автоматизации — **шпион за сеттером** (см. ниже) |
| R4 | `Esc` прерывает drag **без** события `drop` → подсветка и `busySockets` «залипают» | Очистка состояния — **только в `dragend`** (гарантированно fires на источнике в конце любого drag, включая отмену). В `drop` — только прикладное действие; `dragState = null` и снятие CSS-классов — в `dragend`. | ручная проверка: Esc во время drag → подсветка исчезла, строка на прежнем месте (§13.3, п.6) |
| R5 | `setDragImage()` должен вызываться **синхронно** в `dragstart`; асинхронный вызов игнорируется | `e.dataTransfer.setDragImage(tr, 20, 14)` — первая синхронная операция в обработчике `dragstart`, до любых `await`/`setTimeout`. Кастомный «призрак» (клон строки) **не** создаётся. | ручная проверка: призрак = перетаскиваемая строка |

**Дополнительное архитектурное правило (новое, не из UX):**

> **R6. Перерисовка во время drag запрещена.** Если `dragState !== null`, `loadTargetsView()` **не** выполняется: устанавливается `pendingRerender = true`, а фактическая перерисовка производится в `dragend` после очистки `dragState`.

Обоснование: `panel.innerHTML = ""` уничтожает узел, который браузер считает источником drag. Поведение при этом не определено спецификацией: Chrome молча отменяет drag **без** `dragend` (состояние залипает), Firefox может продолжить drag «призрака» несуществующего узла. Источники перерисовки во время drag реальны: live-канал WebSocket (`ws.py`) обновляет `match_count` правил, другая вкладка браузера меняет данные, фоновый `loadTargets()` из `init()`. Без R6 получаем недетерминированный «залипший» интерфейс. *Проверка:* ручная (§13.3, п.5) — начать drag, в этот момент инициировать перерисовку из второй вкладки; drag должен завершиться корректно.

**Последовательность `drop` (нормативная, UX §5.5 + D-5):**

```text
1. e.preventDefault()
2. if (!dragState) return;
3. const { socket, fromSectionId } = dragState;
4. const targetSectionId = norm(tbody.dataset.sectionId);   // "" → null
5. if (norm(fromSectionId) === targetSectionId) return;     // no-op, без запроса (UX §5.5)
6. if (state.busySockets.has(socket) || state.massBusy) return;
7. state.busySockets.add(socket); строка получает .wti-pending (opacity .55, pointer-events none)
8. try  await api(`/api/settings/${encodeURIComponent(socket)}`,
                  {method:"PUT", body: JSON.stringify({section_id: targetSectionId})})
9.      локальное эхо: state.targetsByName[socket].section_id = targetSectionId  (D-5)
10.     toast ok  →  loadTargetsView()  (PD-22: перерисовка из свежих серверных данных)
11. catch → toast err (e.message) + loadTargetsView()  (откат к серверному состоянию)
12. finally → state.busySockets.delete(socket);  (в dragend — очистка dragState и CSS)
```

**D-5: «локальное эхо, а не оптимистичный UI».** Строка перемещается в новую группу **только после** успешного ответа сервера; до этого она остаётся на месте с `.wti-pending`. Оптимистичное перемещение с последующим откатом отклонено: откат при ошибке выглядел бы как «цель прыгнула обратно», а PD-22 требует перерисовки из свежих данных в любом случае — двойная работа.

**Реализация по факту Волны 9 (TASK-019): четыре уточнения нормативного текста.**

1. **Шаги 7-12 делегированы, а не продублированы.** `onDrop` выполняет шаги **1-6** (включая no-op FR-D-6 и guard `busySockets || massBusy` — §8.5 п.6), затем вызывает `void moveTargetToSection(socket, targetSectionId, "handle")`, которая и делает шаги 7-12. Это прямое следствие **FR-D-8/AC-4** («`<select>` и DnD — один и тот же код, результат идентичен»): два независимых тела запроса неизбежно разошлись бы. Гейт Волны 9 проверяет идентичность **сравнением фактических PUT и toast'ов** двух путей: оба дают `PUT /api/settings/<socket>` с телом `{"section_id": <id>}` и toast `targets.section.moved`.
2. **Шаг 10 выполняется отложенно, а не сразу.** `toast ok → loadTargetsView()` при живом `dragState` упирается в **R6**: `loadTargetsView` в самом начале спрашивает `isDragging(st)` и, если drag ещё идёт, только выставляет `pendingRerender = true`. Фактическая перерисовка происходит в `dragend`. Гейт доказывает это наблюдаемо: на `<table>` ставится метка `data-probe`, после `drop` сервер уже изменился (`GET /api/settings/<socket>` → новый `section_id`), а метка **уцелела** и цель на экране всё ещё в прежней группе; после `dragend` метка **исчезла** и цель отрисована в новой группе.
3. **Корень делегирования — `#targetsPanel`, а не `<table>`.** `02 §15.7` объявляла сигнатуру `attachDnD(table)`; фактическая — **`attachDragHandlers(root, st)`** с `root = $("#targetsPanel")` (**Р-53**). Причина: `<table>` пересоздаётся при каждой перерисовке, а панель — узел стабильный, поэтому восемь слушателей (`dragstart`, `dragover`, `dragleave`, `drop`, `dragend`, `keydown`, и `focusin`/`focusout` не требуются) вешаются **один раз** на уровне модуля, а не на каждом рендере. Второй параметр `st` — состояние из `createDndState()`: это буквальное исполнение **Р-47 п.1** («`dragState` как параметр, не как глобал»). Обработчики отбирают цель через `e.target.closest("[data-drag-handle]")` и `tbodyAt(e.target)`.
4. **R3/R5 проверяются шпионом за сеттером, а не чтением значения (ограничение инструментария).** Blink **не хранит** `effectAllowed`/`dropEffect` на объекте, созданном через `new DataTransfer()`: сеттер молча игнорируется, геттер всегда возвращает `'none'` — и во время диспатча, и после. Поэтому гейт Волны 9 подменяет сеттеры в `DataTransfer.prototype` и записывает присвоенные значения (`spiedAllowed == ["move"]`, `spiedEffect` содержит `"move"` над зоной и **не растёт** вне зон — FR-D-9). Чтение `DataTransfer.prototype.effectAllowed` вне экземпляра бросает `TypeError: Illegal invocation` — это свойство платформы, а не дефект продукта. **Указание QA:** «`effectAllowed` равен `none`» в синтетическом DnD-тесте — сначала исключить это ограничение, и только затем заводить дефект.

**Клавиатурный путь: расхождение документов разрешено (Р-54).** `03 §13.3` MN-п.8 и карточка TASK-019 (п.6, AC-4) описывали «Tab → Enter „взять“ → ↑/↓ → Enter „положить“», причём п.6 ссылался на **FR-D-12**, который на самом деле запрещает перетаскивание **заголовков секций** (неверная ссылка). Нормативны **FR-D-1** + `02 §5.1` + `02 §6.3` + живой ключ словаря `targets.section.dragKbdHint` («Перемещение с клавиатуры: выберите секцию в поле „Секция“ в этой строке.»), защищённый тестом паритета `test_i18n_key_parity`. Поэтому `Enter`/`Space` на ручке — **мост фокуса** на `<select data-section>` той же строки, а **не** клавиатурная эмуляция drag; `Space` дополнительно получает `preventDefault()` (иначе страница прокрутится). Клавиатурной эмуляции перемещения стрелками в продукте **нет** и не должно быть: эквивалентом служит сам `<select>` (TSM-004). Гейт проверяет это **позитивно**: после `Enter` и после `Space` фокус на `<select data-section="<socket>">` той же строки, **0** сетевых запросов, **0** toast'ов, прокрутка не изменилась, ↑/↓ на ручке не меняют ни подсветку, ни состояние drag.

### 8.6 `captureDrafts()` / `restoreDrafts()` (D-6, FR-M-14, PD-21)

Любая перерисовка панели (`panel.innerHTML = ""`) уничтожает несохранённые значения `<input data-url>` и `<select data-method>`. Решение — трёхслойное сохранение (UX §5.7):

```text
СЛОЙ 1 — captureDrafts(panel)                       ВЫЗЫВАЕТСЯ ДО panel.innerHTML = ""
  проход по panel.querySelectorAll("[data-url], [select data-method]")
  для каждого socket: сравнить ТЕКУЩЕЕ значение DOM с state.targetsByName[socket]
  (state ещё хранит серверные данные ПРЕДЫДУЩЕГО рендера — capture выполняется
   на шаге 3, а fetch на шаге 5 нормативного loadTargetsView)
  различие → state.targetDrafts[socket] = { url_match?, method? }
  чистой части соответствует diffDraft(domValues, serverTarget)

СЛОЙ 2 — state.targetDrafts                          ЕДИНСТВЕННЫЙ ИСТОЧНИК
  переживает перерисовку, смену вкладки, смену языка
  НЕ переживает перезагрузку страницы (несохранённая правка — по определению локальна)
  запись удаляется после успешного «Сохранить» или «Отмены»

СЛОЙ 3 — restoreDrafts(panel)                        ВЫЗЫВАЕТСЯ ПОСЛЕ рендера строк
  для каждого socket из state.targetDrafts, если строка существует:
     input.value = draft.url_match / select.value = draft.method
     + class "border-amber-500/60"  (визуальный маркер черновика)
     + title = t("targets.draftHint")   ← ключ K3 (обязателен)
     + saveBtn.disabled = false         (иначе правку нельзя сохранить)
  если цели больше нет (удалена) → запись удаляется из state.targetDrafts
```

**Почему не нужны новые DOM-атрибуты (`data-original-*`).** Существующий `targetRow()` уже вычисляет `origUrl`/`origMethod` как локальные замыкания (строки 137-138), но они недоступны снаружи. Вместо добавления атрибутов используется `state.targetsByName` — он содержит ровно те значения, которые были отрисованы, и доступен на шаге capture. Это экономит разметку и не расходится с сервером.

**Запрет (UX §5.7):** никаких модальных окон и `confirmDialog` во время capture/restore — прерывание потеряло бы состояние. `confirmDialog` вызывается **до** (`runMassAction`: сначала блокировка кнопок, потом диалог — UX §8.7.1) или **после** полного цикла рендера.

### 8.7 `allSettledLimited(tasks, limit = 8)`

Единственная новая «инфраструктурная» функция. Размещение — **`targetsCore.js`** (решение архитектора по вопросу, оставленному UX §15.5.3): `utils.js` зависит от DOM и глобального `t`, поэтому положить её туда означало бы сделать её нетестируемой (нарушение NFR-6).

**Сигнатура и контракт:**

```js
/**
 * Promise.allSettled-семантика с ограничением параллельности.
 * @param {Array<() => Promise<any>>} tasks  фабрики промисов (НЕ промисы!)
 * @param {number} [limit=8]                 максимум одновременно активных
 * @returns {Promise<Array<{status:"fulfilled",value:any}|
 *                        {status:"rejected",reason:any}>>}
 *          массив ТОЙ ЖЕ длины и в ТОМ ЖЕ порядке, что и tasks
 *          функция НИКОГДА не отклоняется
 */
export async function allSettledLimited(tasks, limit = 8) { … }
```

Требования к реализации:
1. **Фабрики, а не промисы.** `tasks` — массив `() => Promise`. Если передать готовые промисы, все N запросов стартуют немедленно и ограничение окажется фикцией.
2. **Пул воркеров:** `const n = Math.min(limit, tasks.length)` воркеров, каждый в цикле берёт следующий индекс из общего счётчика. Воркеры **никогда не отклоняются** (внутри `try/catch`), поэтому внешний `Promise.all(workers)` безопасен — это не fast-fail.
3. **Порядок результата** — по индексу задачи, а не по времени завершения (иначе bucket-логика не сможет сопоставить результат с `socket`).
4. **`limit = 8`** — не произвольное число, а производная от `asyncpg max_size=10` (§4.8, аргумент 4).
5. Пустой `tasks` → немедленно `[]`.

**Парная функция `bucketMassResults(sockets, results)`** — чистая классификация (PD-05):

```js
export function bucketMassResults(sockets, results) {
  // → { deleted: [socket…], blocked: [socket…], failed: [socket…] }
  // fulfilled                          → deleted
  // rejected && reason.status === 409  → blocked   (ADR-004: есть сценарии)
  // rejected (иначе, вкл. 404/сеть)     → failed
}
```

Классификация опирается на `err.status`, который `api.js` проставляет уже сегодня (строка 14). Никакого парсинга тела ответа: `api()` бросает `Error(detail || statusText)`, где `detail` — **сырой текст** ответа (например, `{"detail":"target has scenarios"}`), и его разбор был бы хрупким. *Проверка:* `targetsCore.test.mjs` (§13.2).

**Правило для UI:** цели из `blocked` и `failed` **остаются выбранными** (UX §8.7.4) — пользователь видит, что именно не обработано, и может повторить. Цели из `deleted` исчезают вместе со строками; `pruneSelection()` удаляет из `state.targetSelection` socket'ы, которых больше нет в `state.targets`.

### 8.8 Возврат фокуса (AC-87, NFR-4, UX И-9 п.6)

Перерисовка уничтожает активный элемент → фокус проваливается в `<body>`. Правила:

| Ситуация | Куда возвращается фокус | Механизм |
|---|---|---|
| Перерисовка после сортировки | на тот же `<button data-sort>` | запомнить `document.activeElement` (селектор + `data-sort`) до `innerHTML=""`, восстановить после |
| Перерисовка после DnD / смены `<select data-section>` | на ручку `⠿` / `<select data-section>` той же строки | селектор `[data-drag-handle="{socket}"]` / `[data-section="{socket}"]` (через `cssEsc`) |
| Перерисовка после массового действия | на кнопку mass panel, которой нажали; если панель скрылась (выбор пуст) → на `#btnNewTarget` | то же |
| Удаление секции | на `#btnNewSection` (узел `✕` уничтожен) | UX §4.5 |
| Переименование секции | на `[data-sec-rename="{id}"]` | UX §4.4 |
| Создание секции | на `#btnNewSection` | FR-S-9 |
| `confirmDialog()` закрыт | на элемент, имевший фокус **до** открытия | изменение в `utils.js` (UX И-9 п.6) |
| Цель удалена в массовом режиме, фокус был на её строке | на `#btnNewTarget` | fallback, если селектор не найден |

**Общий алгоритм:** `const restore = captureFocus(panel)` → рендер → `restoreFocus(panel, restore)`; если узел не найден — fallback `#btnNewTarget`. Фокус **не** восстанавливается, если `document.activeElement` был вне `#targetsPanel` (иначе перерисовка украла бы фокус у пользователя, работающего в другой вкладке).

**Реализация по факту Волны 9: как две строки таблицы различаются в коде.** Обе ситуации (DnD и `<select>`) идут через **одну** функцию `moveTargetToSection(socket, sectionId, focusKind)` — поэтому выбор «ручка или `<select>`» определяется её **необязательным третьим параметром** `focusKind`, а не дублированием логики: `"handle"` (передаёт `onDrop`) → в `state.focusRestore` пишется `dragHandle`, иначе — `sectionSelect`. Шаг 2 `renderTargetsFromState` строит по этому полю селектор `[data-drag-handle="…"]` либо `[data-section="…]` (оба через `cssEsc`). Параметр **необязательный** намеренно: существующие вызовы из `<select>`-пути (TASK-017) и из формы новой цели не меняются — обратная совместимость без правки вызывающих мест. Гейт Волны 9 проверяет **оба** исхода раздельно: после DnD-`drop` + `dragend` `document.activeElement` — `<span data-drag-handle="<socket>">` **той же строки**; после смены `<select>` — `<select data-section="<socket>">`. Именно это различие доказывает, что `focusKind` действительно доходит до рендера, а не теряется.

**Порядок событий при DnD существенен.** `drop` → `moveTargetToSection` → (сервер подтвердил) → `loadTargetsView`, которая из-за **R6** лишь выставляет `pendingRerender` → `dragend` → очистка `dragState` → отложенная перерисовка → восстановление фокуса на ручке. То есть фокус возвращается **после** `dragend`, а не в момент `drop` — иначе перерисовка уничтожила бы узел-источник посреди жеста (ровно тот сценарий, который R6 запрещает).

Изменение `confirmDialog()` (UX И-9 п.6) — минимально и обратно совместимо:

```js
export function confirmDialog(message) {
  return new Promise((resolve) => {
    const previouslyFocused = document.activeElement;   // ← ДОБАВЛЕНО
    …
    const cleanup = (result) => {
      …
      if (previouslyFocused && previouslyFocused.isConnected) previouslyFocused.focus();  // ← ДОБАВЛЕНО
      resolve(result);
    };
```

Риск регрессии для других вкладок: `focus()` на элемент, который всё ещё в DOM, — безвреден. Если элемент удалён (`isConnected === false`) — фокус не трогаем. *Проверка:* ручная по всем вкладкам, использующим `confirmDialog` (Сценарии, Правила, Цели, Логи, Шаблоны) — §13.3, п.14.

> ⚠ **`Esc` НЕ является путём закрытия `confirmDialog`** (исправлено по факту исполнения TASK-005). `#confirmOverlay` — обычный `<div>` с классом `.show`, а **не** нативный `<dialog>`; ветви для него в цепочке `Escape` (`app.js:250-263`) **нет и не должно быть**: нормативный состав цепочки задан `02 §4.2` (5 уровней) и `02 §15.1 п.3 [M]`, ни один из них `#confirmOverlay` не включает, а §8.4.2 (AR-03) прямо требует **не менять** существующее поведение `app.js:250-251`. Прежнее обоснование («браузер уже вернул бы фокус неявно при `Esc` в нативном диалоге») опиралось на неверное предположение о природе `#confirmOverlay`.
>
> Фактические пути закрытия: **OK**, **Отмена**, **клик по фону оверлея**. Реализация возврата фокуса помещена в общий `cleanup(result)`, поэтому **автоматически** покроет `Esc`, если такая ветвь когда-либо появится. Ручная проверка п.14 проверяет три существующих пути.

---

## 9. Сортировка

### 9.1 Архитектурное решение

**Клиентская сортировка** (PD-10). Обоснование: вкладка уже загружает **все** цели одним запросом (`GET /api/settings`, `ORDER BY socket`); данных ≤ 100 (PD-13, тест до 200). Серверная сортировка потребовала бы параметра `?sort=` и round-trip на каждый клик по заголовку, что нарушило бы NFR-1 («переключение сортировки < 50 мс **без сети**»). Отклонено без дополнительных альтернатив — решение доминирующее (TSM-003).

**Компараторы — в отдельном DOM-free модуле `targetSorting.js`** (UX §15.7: «отдельный модуль обязателен»). Причина техническая, а не стилистическая: `targets.js` импортирует `utils.js` → `document`; `node --test` такой модуль не загрузит. NFR-6 требует тестируемости компаратора.

### 9.2 Сортируемые колонки

| # | Колонка | `<th>` | `data-sort` | Ключ | Тип значения |
|---|---|---|---|---|---|
| 1 | (чекбоксы) | нет | — | — | — |
| 2 | Тип | да | `kind` | `kind` | `"ws"` \| `"http"` |
| 3 | Название | да | `socket` | `socket` | string |
| 4 | URL содержит | да | `url_match` | `url_match` | string \| null |
| 5 | Метод | **нет** | — | — | — |
| 6 | Правил | **нет** | — | — | — |
| 7 | Секция | **нет** | — | — | — |
| 8 | Действия | да | `status` | `enabled` | boolean |

`SORT_KEYS = ["kind", "socket", "url_match", "status"]` — закрытый список; любой другой ключ отбрасывается `parseSort` (защита от испорченного `localStorage`, FR-O-14).

### 9.3 Сигнатуры компараторов (нормативные)

```js
/** Направление: "asc" | "desc". */
export const SORT_DIRS = ["asc", "desc"];

/** Состояние «без сортировки»: серверный порядок (FR-O-5). */
export function defaultSort() { return { key: null, dir: "asc" }; }

/**
 * Сравнение строк: locale-aware + детерминированный tie-break.
 * @param {*} a @param {*} b  любые значения; null/undefined → ""
 * @param {string} [lang]     локаль ("ru" | "en"); undefined → локаль браузера
 * @returns {number}  <0 | 0 | >0
 */
export function compareStrings(a, b, lang) { … }

/** Сравнение имён целей (socket) — тот же алгоритм, отдельное имя для читаемости. */
export function compareSockets(a, b, lang) { return compareStrings(a, b, lang); }

/**
 * Полный компаратор двух целей.
 * @param {object} a @param {object} b   объекты settings
 * @param {string|null} key              один из SORT_KEYS либо null
 * @param {"asc"|"desc"} dir
 * @param {string} [lang]
 * @returns {number}
 */
export function compareTargets(a, b, key, dir, lang) { … }

/**
 * Сортировка элементов ОДНОЙ группы.
 * key === null → возвращает ТОТ ЖЕ массив (без копии) — серверный порядок (FR-O-5).
 * Иначе → НОВЫЙ отсортированный массив (исходный не мутируется).
 */
export function sortGroupItems(items, key, dir, lang) { … }

/** Цикл состояний заголовка: null → asc → desc → null (FR-O-4). */
export function nextSortState(current, clickedKey) { … }

/** Значение aria-sort для <th>: "ascending" | "descending" | "none". */
export function ariaSortValue(sort, key) { … }
```

### 9.4 Алгоритм `compareStrings` — три уровня

```js
export function compareStrings(a, b, lang) {
  const sa = String(a ?? "");
  const sb = String(b ?? "");
  const r = sa.localeCompare(sb, lang, { sensitivity: "base", numeric: true });
  if (r !== 0) return r;
  // Уровень 3: детерминированный tie-break по кодовым точкам.
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}
```

| Уровень | Что делает | Зачем |
|---|---|---|
| 1. `localeCompare(lang, {sensitivity: "base"})` | Игнорирует регистр и диакритику: `auth` = `Auth` = `AUTH` | FR-O-7 п.1: «регистр и диакритика не учитываются на первом проходе» |
| 2. `numeric: true` | `target2` < `target10` (естественная сортировка чисел в строках) | FR-O-7 п.2: «числовые подстроки сравниваются по значению». Без `numeric` порядок был бы `ws1, ws10, ws2` — практически бесполезен |
| 3. tie-break `sa < sb` | Сравнение по кодовым точкам, когда уровни 1–2 дали 0 | FR-O-7 п.3: «MUST применяться вторичное регистрозависимое сравнение по кодовым точкам, чтобы порядок был тотальным и детерминированным». **Без него сортировка нестабильна:** `sensitivity: "base"` уравнивает `Auth` и `auth`; `Array.prototype.sort` в V8 стабилен, но результат зависел бы от исходного порядка, то есть от `ORDER BY socket` (который сам зависит от collation БД). Уровень 3 делает результат **функцией только множества строк**, а не истории (FR-O-7 п.6). |

**Кириллица.** `localeCompare` с явной локалью (`"ru"` или `"en"`) даёт корректный алфавитный порядок для кириллицы (`а…я`, `ё` после `е` в русской локали). Локаль берётся из активного языка UI (`i18n.js` хранит его в `localStorage['wti_lang']`) и **передаётся параметром** — модуль не читает `localStorage` сам (иначе он перестал бы быть DOM-free/средо-независимым). *Проверка:* `targetSorting.test.mjs::compareStrings cyrillic order` (§13.2, п.4) — набор `["Яблоко","абрикос","Банан","ёлка"]` с `lang="ru"`.

**Особые случаи (FR-O-7 п.4-5):**
- `null`/`undefined` → `""` → **наименьшее** значение (`"" < любая непустая строка`). Применимо к `url_match`/`method`. FR-O-7 п.4: «пустая строка — наименьшее значение: при `asc` пустые `url_match` идут первыми, при `desc` — последними».
- Префикс `[DEMO]` **не** снимается: `[DEMO] Target` сортируется как есть, по символу `[` (код 0x5B — после заглавных букв, перед строчными в code-point tie-break, но в `localeCompare` пунктуация обычно игнорируется на уровне 1). Нормативно: FR-O-7 п.5 запрещает специальную обработку префикса («сравнивается полное значение `socket`»).

### 9.5 `compareTargets` и правило tie-break

```js
const KEY_GETTER = {
  kind:      (t) => KIND_ORDER[String(t?.kind)] ?? KIND_ORDER.ws,   // http → 0, ws → 1;
                                                                   // неизвестное/отсутствующее → ws (AR-06)
  socket:    (t) => t?.socket ?? "",
  url_match: (t) => t?.url_match ?? "",
  status:    (t) => (t?.enabled ? 0 : 1),                        // enabled → 0, disabled → 1
};

export function compareTargets(a, b, key, dir, lang) {
  if (key === null || key === undefined) return 0;
  const sign = dir === "desc" ? -1 : 1;
  const r = compareByKey(a, b, key, lang);
  if (r !== 0) return sign * r;
  return compareSockets(a?.socket, b?.socket, lang);   // ★ НЕ инвертируется
}
```

**Правило глобального tie-break (нормативное):**

> При равенстве по сортировочному ключу цели **всегда** упорядочиваются по `socket` **по возрастанию**, независимо от `dir`. Инверсия применяется только к первичному сравнению.

Обоснование: FR-O-9 требует детерминированного глобального tie-break по `socket`. Если бы tie-break тоже инвертировался, то при `desc` две цели с одинаковым `url_match` менялись бы местами относительно `asc` — порядок стал бы зависящим от направления без причины, а «стабильный остов» таблицы исчезал бы. Неинвертированный tie-break даёт: `asc` и `desc` — точные зеркальные образы **по ключу**, при этом внутри равных групп порядок всегда один и тот же.

**Порядок значений по ключам (FR-O-8):**

| Ключ | `asc` | `desc` |
|---|---|---|
| `kind` | `http`, затем `ws` | `ws`, затем `http` |
| `socket` | по `compareStrings` | обратный |
| `url_match` | `""`/`null` первыми, затем по `compareStrings` | обратный |
| `status` | **enabled (`true`) первыми** (`true → 0`, `false → 1`) | disabled первыми |

`KIND_ORDER = { http: 0, ws: 1 }` — задаёт порядок `asc` **явной константой**, а не лексикографически. Случайно `h < w`, поэтому лексикографика дала бы тот же результат, но явная константа защищает от изменения имён типов и делает правило читаемым/тестируемым.

`status` — **не** поле `enabled` в ключе: ключ называется `status`, потому что сортируется колонка «Действия» (где виден статус ▶/⏸), а читается из поля `enabled`. Соответствие «колонка → ключ → поле» зафиксировано в `KEY_GETTER` и не выводится.

### 9.6 Цикл состояний заголовка (FR-O-4)

```js
export function nextSortState(current, clickedKey) {
  if (!current || current.key !== clickedKey) return { key: clickedKey, dir: "asc" };
  if (current.dir === "asc")  return { key: clickedKey, dir: "desc" };
  return defaultSort();                                        // desc → без сортировки
}
```

| Текущее | Клик | Результат | `aria-sort` |
|---|---|---|---|
| `null` (или другая колонка) | колонка K | `{K, asc}` | `ascending` на K, `none` на остальных |
| `{K, asc}` | K | `{K, desc}` | `descending` на K |
| `{K, desc}` | K | `{null, asc}` | `none` на всех → серверный порядок |
| `{K, …}` | колонка J | `{J, asc}` | `ascending` на J |

`ariaSortValue(sort, key)`: `key !== sort.key → "none"`; `sort.key === null → "none"`; иначе `"ascending"`/`"descending"`. Единственный корректный способ передать направление скринридеру (FR-O-15).

### 9.7 Взаимодействие с группировкой по секциям

> Сортировка применяется **строго внутри** каждой группы. Порядок самих групп определяется `order_index` и **не зависит** от сортировки (FR-S-12, FR-O-10, И-11).

```text
renderTargetsTable():
  groups = groupTargetsBySection(state.targets, state.sections, state.targetsSort, currentLang())   // targetsCore
  for (const g of groups) {                        // g.id = section_id | null, порядок = order_index
      const items = sortGroupItems(g.items, state.targetsSort.key,
                                   state.targetsSort.dir, currentLang());
      → <tbody data-section-id="{g.id ?? ''}"> … items …
  }
```

`groupTargetsBySection(targets, sections, sort, lang)` — чистая функция в `targetsCore.js` (**Р-30**: ранняя форма `(targets, sections, noneLabel)` заменена — см. §18.5 п.2; `noneLabel` **не вводится**, группа «Без секции» идентифицируется по `id === null`, локализованный заголовок подставляет вызывающий код. Сортировка выполняется **внутри** группировки, поэтому отдельный вызов `sortGroupItems` в псевдокоде выше избыточен):
- возвращает массив `{ id: number|null, name: string, items: object[] }`;
- секции — по `order_index` (при равенстве — по `id`);
- цель попадает в группу по `section_id`; `null`/несуществующий `id` → группа «Без секции»;
- группа «Без секции» — **последняя**, присутствует **всегда**, если `sections.length > 0` (FR-S-3(а)), даже при `items.length === 0`;
- при `sections.length === 0` возвращает **один** элемент `{ id: null, name: null, items: targets }` — сигнал рендеру не рисовать заголовки групп (BR-20, AC-3). `name: null` (а не локализованная строка) — чтобы чистая функция не зависела от i18n; текст берёт вызывающий код.

**Следствие:** «снять выделение с сортировки» (третье состояние) возвращает серверный порядок `ORDER BY socket` внутри каждой группы — то есть буквально прежнее поведение таблицы (FR-O-5, И-10).

### 9.8 `localStorage`: ключ и версионирование формата

| Параметр | Значение |
|---|---|
| Ключ | `wti_targets_sort` (FR-O-14, дословно) |
| Версия формата | `SORT_STORAGE_VERSION = 1` |
| **Записываемое** значение | `{"v":1,"key":"socket","dir":"asc"}` |
| **Принимаемое** значение | `{"key":"socket","dir":"asc"}` (без `v` — неявная версия 1, буквально FR-O-14) **и** `{"v":1,"key":…,"dir":…}` |

```js
export function parseSort(raw) {
  if (typeof raw !== "string" || !raw) return defaultSort();
  let obj;
  try { obj = JSON.parse(raw); } catch { return defaultSort(); }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return defaultSort();
  const v = obj.v === undefined ? 1 : obj.v;         // отсутствие v = версия 1
  if (v !== SORT_STORAGE_VERSION) return defaultSort();
  const key = obj.key === null ? null : obj.key;
  if (key !== null && !SORT_KEYS.includes(key)) return defaultSort();
  if (!SORT_DIRS.includes(obj.dir)) return defaultSort();
  return { key, dir: obj.dir };
}

export function stringifySort(sort) {
  return JSON.stringify({ v: SORT_STORAGE_VERSION, key: sort?.key ?? null,
                          dir: SORT_DIRS.includes(sort?.dir) ? sort.dir : "asc" });
}

export function loadSort(storage = globalThis.localStorage) { … try/catch → parseSort … }
export function saveSort(sort, storage = globalThis.localStorage) { … try/catch, молча … }
```

**Зачем версионирование.** FR-O-14 фиксирует формат `{"key":…,"dir":…}`. Если в будущем добавится четвёртая сортируемая колонка, изменится семантика `key` или появится третий параметр (например, «сортировать внутри групп отдельно»), старые записи в `localStorage` пользователей станут невалидными. Поле `v` позволяет отличить «старый формат» от «нового» и мигрировать/сбросить детерминированно, вместо того чтобы угадывать по составу полей. Запись **с** `v`, чтение **с и без** `v` — это означает, что текущая реализация удовлетворяет буквальному требованию FR-O-14 (схема валидна) и одновременно готова к эволюции.

**Отказоустойчивость (FR-O-14, AC-82, AC-83):**
- `localStorage` недоступен (Safari private mode, отключённые cookies) → `loadSort()` возвращает `defaultSort()`, `saveSort()` молча ничего не делает. **Рендер не ломается.**
- значение не JSON / битое / неизвестный `key` / неизвестный `dir` / другая версия → `defaultSort()`.
- `loadSort`/`saveSort` — тонкие обёртки `try/catch` над чистыми `parseSort`/`stringifySort`, поэтому вся логика валидации тестируется в Node без `localStorage` (NFR-6).

**Инжекция хранилища:** параметры по умолчанию `storage = globalThis.localStorage` позволяют в тестах передать `{getItem,setItem}`-заглушку и проверить ветку «хранилище бросает исключение» (AC-83). Модуль остаётся загружаемым в Node, потому что обращение к `globalThis.localStorage` происходит **в момент вызова**, а не на уровне модуля (в отличие от `api.js`/`i18n.js`).

---

## 10. Безопасность

### 10.1 Аутентификация и авторизация

| Аспект | Решение |
|---|---|
| Аутентификация новых эндпоинтов | Наследуется от `auth_middleware` (`main.py:100-136`): любой путь, начинающийся с `/api`, требует `Bearer API_TOKEN`, кроме перечисленных в `_AUTH_EXEMPT_PREFIXES`. `/api/sections` в этот список **НЕ** добавляется (BR-18, PD-24, AC-29, И-8). |
| `INTERNAL_TOKEN` | Не применяется: `/api/sections` не начинается с `/api/internal/`. Аддону секции не нужны (BR-2). |
| Авторизация (роли, владение ресурсом) | **Отсутствует в продукте как класс**: локальный однопользовательский QA-инструмент, один владелец, одна модель доступа. Вводить RBAC для секций — scope creep. Все действия с секциями доступны любому аутентифицированному клиенту. |
| Auth отключён при пустом `API_TOKEN` | Существующее backward-compatible поведение (`main.py:122-124`). Не изменяется; фиксируется как принятый риск для локального инструмента (уже описан в `SECURITY_REVIEW.md`). |
| CORS | Существующая политика `CORS_ORIGINS` (по умолчанию `http://localhost:8888`). Новые эндпоинты наследуют её автоматически. |

*Проверка:* `test_sections_require_auth` (401 без токена при заданном `API_TOKEN`) + `test_auth_exempt_prefixes_unchanged` — §13.1, п.27. **Основное утверждение второго теста (AR-10):** `assert not any("section" in p for p in main._AUTH_EXEMPT_PREFIXES)` — именно оно проверяет BR-18/PD-24/AC-29 по существу и не ломается при легитимном добавлении новых exempt-маршрутов. Буквальное сравнение всего кортежа сохраняется только как отдельный **canary** с комментарием об ожидаемости падения.

**Фактический литерал `_AUTH_EXEMPT_PREFIXES` (AR-10)** — `backend/app/main.py:53-62`, **8 записей** (перепроверено чтением с диска; рабочее дерево отличается от последнего коммита):

```python
_AUTH_EXEMPT_PREFIXES = (
    "/api/health",
    "/api/help",
    "/api/version",       # ← добавлено параллельной фичей «журнал изменений» (незакоммичено)
    "/api/changelog",     # ← добавлено параллельной фичей «журнал изменений» (незакоммичено)
    "/api/demo/payload",
    "/static",
    "/ws",
    "/favicon.ico",
)
```

Актуально **на момент этой фичи**; `/api/version` и `/api/changelog` добавлены параллельной фичей владельца (§2.2 «⚠ Состояние рабочего дерева», AR-02). Литерал приведён **справочно** — для canary-теста; нормативным остаётся утверждение про отсутствие подстроки `section`.

**Почему префиксное совпадение безопасно:** `auth_middleware` использует `any(path.startswith(p) for p in _AUTH_EXEMPT_PREFIXES)`. Ни одна из восьми записей не является префиксом `/api/sections…`, и `/api/sections` не является префиксом ни одной из них → BR-18/PD-24/AC-29 выполнены **конструктивно**, без изменения кортежа.

**⚠ Неточность источника (отмечена, `01-requirements.md` НЕ правится — AR-10):** BR-18 в требованиях цитирует устаревший диапазон `main.py:95-131`. Нормативна привязка — **`main.py:100-136`** (`@app.middleware("http")` на 100, `async def auth_middleware` на 101, проверка exempt на 111). Расхождение возникло после параллельной фичи, сдвинувшей строки; `01` как BA-артефакт правке архитектором не подлежит (DEFER, информирование BA).

### 10.2 XSS

Имя секции — **единственные новые пользовательские данные, попадающие в DOM**. Разрешённые символы по FR-S-6.4 включают `<`, `>`, `"` и `/`, поэтому без экранирования имя `<img src=x onerror=alert(1)>` выполнилось бы.

| Место рендера | Механизм защиты | Правило |
|---|---|---|
| Заголовок группы: `<span>Имя</span>` | `esc(name)` при сборке HTML | Обязательно |
| Заголовок группы: `data-section-name="{name}"`, `title="{name}"` | `esc(name)` — `esc()` экранирует `"` → `&quot;`, поэтому выход из атрибута невозможен | Обязательно |
| `<option value="1">Имя</option>` в `<select data-section>` | `esc(name)` | Обязательно |
| `<option>` в `#ntSection` (форма новой цели) | `esc(name)` | Обязательно |
| `<input data-sec-rename-input value="{name}">` | `esc(name)` для атрибута **или** присваивание `input.value = name` (DOM-свойство, не HTML) | Предпочтительно второе: значение не проходит через парсер HTML |
| `confirmDialog(...)` для удаления секции | Существующий `msgEl.textContent = message` (`utils.js:105`) — HTML не парсится | Уже безопасно; **запрещено** заменять на `innerHTML` |
| `toast(...)` | Существующий `esc(msg)` (`utils.js:93`) | Уже безопасно |
| `aria-label` с `{name}` / `{socket}` | `esc(...)` | Обязательно |

**Общее правило (нормативное):** значение `id` секции в `data-*`/`value` — **целое число** из серверного ответа; в `data-section-id` пишется `String(section.id)` без экранирования (число не может содержать метасимволы). Всё строковое — только через `esc()` или через DOM-свойства (`textContent`, `value`, `title`).

**Остаточный риск.** `esc()` не экранирует `'` (одинарную кавычку). Все новые атрибуты в разметке UX-спеки заключены в **двойные** кавычки, поэтому риск отсутствует. Правило для разработчика: не использовать одинарные кавычки в HTML-атрибутах вкладки «Цели». *Проверка:* code review + ручная проверка с именем `<img src=x onerror=alert(1)>` и `'; DROP TABLE sections;--` (§13.3, п.11).

### 10.3 SQL-инъекции

| Место | Риск | Механизм |
|---|---|---|
| Все новые запросы в `crud.py` (`list/create/rename/delete/reorder_sections`, `_compact_order_index`) | — | **Только параметризованные** запросы asyncpg (`$1`, `$2`, …). Ни одной f-string с пользовательскими данными. |
| `UPDATE sections SET order_index = -id - 1` | — | Полностью статический SQL, без параметров |
| `executemany("UPDATE sections SET order_index = $1 WHERE id = $2", …)` | — | Значения — параметры; имена `id` получены из БД, а не из запроса |
| Существующий динамический UPDATE в `update_setting` (f-string `f"{k} = ${i}"`) | Имя колонки попадает в SQL-текст | Ключи берутся из `SettingUpdate.model_dump(exclude_unset=True)`, то есть из **закрытого белого списка** полей модели. Pydantic отбрасывает неизвестные поля JSON, поэтому пользователь не может подставить произвольное имя. Добавление `section_id` расширяет список на одно заведомо валидное имя. Значения — всегда параметры. Ruff `S608` игнорируется глобально (задокументировано как S-009). *Проверка:* `test_update_setting_ignores_unknown_fields` (§13.1, п.21) |
| `reorder_sections`: список `order` из тела | Дубликаты/чужие id/огромный список | Валидация `len(order) != len(ids) or set(order) != ids` + `_SECTION_ORDER_MAX` (§6.4). Пустой `order` отдельной ветки не имеет (§4.4, AR-05). Значения передаются параметрами через `enumerate(order)` |
| `DELETE FROM {table}` в `conftest._wipe_tables` | Только тестовая инфраструктура, `CLEANUP_TABLES` — литерал в коде | Не пользовательский ввод |

### 10.4 Валидация ввода и данные

| Аспект | Решение |
|---|---|
| Длина имени | ≤ 60 **кодовых точек** после `strip()` (`len()` в Python = кодовые точки). Проверка на сервере — обязательна; на клиенте — для UX (FR-S-7: клиент не отправляет заведомо невалидное). Клиент **не** является границей доверия. |
| `maxlength="80"` в `<input>` (UX §4.3, D-3) | Намеренно больше бизнес-лимита 60: позволяет пользователю ввести 61–80 символов и получить внятную ошибку `errTooLong` со счётчиком, вместо «невидимого» обрезания браузером (иначе AC-5 нельзя было бы проверить). Сервер всё равно отклонит > 60. |
| Управляющие символы | `[\x00-\x1f\x7f]` → 422 (К-5). Обоснование: PostgreSQL **физически не хранит** U+0000 (`invalid byte sequence` / `unsupported Unicode escape`), то есть без проверки запрос упал бы в 500; C0-символы (перевод строки, таб, ESC) ломают однострочный рендер заголовка группы, `title`, toast и `aria-label`. FR-S-6.4 («прочие символы разрешены») трактуется как «прочие **печатные** символы». |
| Пробельные символы | `str.strip()` (Python) убирает все Unicode-пробелы; в БД пишется уже strip-нутое значение → `lower(btrim(name))` совпадает с `lower(name)`; расхождение Python/SQL устранено (§6.2). |
| Normalization form (NFC/NFD) | **Не применяется** сознательно. `lower()` в PostgreSQL и `String.prototype.toLowerCase()` в JS используют разные алгоритмы для некоторых символов (например, `İ`), а NFC-нормализация создала бы расхождение между тем, что видит пользователь, и что хранится. Риск: два визуально одинаковых имени, различающихся формой нормализации, будут считаться **разными**. Принято: инструмент локальный, сценарий маловероятен, а сложность нормализации (и её несогласованность между двумя реализациями) выше выгоды. Зафиксировано как архитектурный долг Д-2. |
| Логирование | `logger.info("section %s: id=%d", "created", section_id)` — **без имени**. Имя секции — пользовательские данные; их попадание в логи не требуется для диагностики и противоречит принципу минимизации. Ошибки БД логируются существующим `error_handling_middleware` (traceback, без тела запроса). |
| Секреты | Новые эндпоинты не работают с секретами. `API_TOKEN` не логируется и не возвращается (существующее поведение `/api/config`). |
| Чувствительные данные | Отсутствуют: имена секций — организационные метки QA-инженера. Шифрование не требуется. |
| **Известное свойство: `SELECT *` → все колонки уходят клиенту (добавлено по AR-04)** | `GET /api/settings` **не** объявляет `response_model` (`routers/settings.py`, 0 совпадений), а `crud.list_settings` делает `SELECT *` + `row_to_dict`. Следствие: **любая** новая колонка таблицы `settings` автоматически попадает в ответ **всем** клиентам, без модели-фильтра и без явного решения. Для `section_id` это **желаемое** поведение (§4.7: «изменений кода не требуется»). Как свойство архитектуры оно фиксируется здесь явно: (а) в `settings` **запрещено** добавлять чувствительные колонки (секреты, токены, персональные данные) без одновременного введения явной проекции колонок; (б) **запрещено** «приводить код в соответствие с архитектурой», добавляя `response_model=list[Setting]` в существующие маршруты `settings` — это изменило бы действующий контракт и создало бы риск молчаливой потери будущих колонок (§5.2). Ограничение принято осознанно: модель-фильтр для локального однопользовательского инструмента — избыточная сложность без требования. *Проверка:* §13.1 п.19 (утверждение об отсутствии `response_model`) + code review |

### 10.5 Abuse / DoS

| Вектор | Оценка | Мера |
|---|---|---|
| Создание тысяч секций | Низкий (локальный инструмент, один пользователь) | PD-13: ≤ 20 секций — продуктовое ограничение. Технически `_SECTION_ORDER_MAX = 1000` ограничивает размер `reorder`. Rate limiting **не** вводится: существующая архитектура его не имеет, добавление — scope creep. |
| Огромный `order` (100k элементов) | Низкий | `_SECTION_ORDER_MAX` → 422 до начала транзакции |
| Массовая операция на 100 целей | Ожидаемое поведение | `allSettledLimited(…, 8)` ограничивает параллельность; пул `max_size=10` не исчерпывается (§4.8) |
| Одновременные запросы из двух вкладок браузера | Реально (локальное приложение, но вкладки бывают) | PD-23: сервер — источник истины. Конфликт → ошибка + полная перерисовка из свежих данных. `UNIQUE`-индексы гарантируют целостность на уровне БД. |

---

## 11. Надёжность и отказы

### 11.1 Поведение при сбое каждого внешнего вызова

| # | Вызов | Сбой | Обнаружение | Поведение системы | Что видит пользователь | Восстановление |
|---|---|---|---|---|---|---|
| F1 | `GET /api/settings` при загрузке вкладки | 500 / сеть / 401 | `Promise.all` отклоняется | **Фатально для вкладки**: частичная отрисовка запрещена | `common.loadError` с `{err}` + кнопка `common.retry` → `loadTargetsView()` | повтор по кнопке |
| F2 | `GET /api/rules` при загрузке вкладки | то же | то же | то же | то же | то же |
| F3 | **`GET /api/sections`** при загрузке вкладки | то же | то же | **то же — фатально** (TSM-006, закрывает UX §16.3). Рендер «цели без групп» при живом `/api/settings` **запрещён**: пользователь увидел бы плоскую таблицу и решил бы, что секции исчезли (потеря данных в его ментальной модели), а DnD/`<select>` стали бы неработоспособными без объяснения | то же | то же |
| F4 | `POST /api/sections` | 409 / 422 / 500 / сеть | `err.status` | Форма **остаётся открытой**, значение сохраняется, `#nsAdd` разблокируется, фокус в `#nsName` + `select()` | toast `err`: `errDuplicate{name}` (409) / `errEmptyName` или `errTooLong` (422) / `e.message` (прочее) | повторная отправка |
| F5 | `PUT /api/sections/{id}` (переименование) | 404 / 409 / 422 / сеть | `err.status` | Режим правки **сохраняется** (не закрывается), `readonly` снимается, фокус в `<input>` + `select()`. При **404** — additionally `loadSections()` + перерисовка (PD-23: секции уже нет) | toast `err` | повтор / отмена (`Esc`) |
| F6 | `DELETE /api/sections/{id}` | 404 / сеть | `err.status` | Перерисовка из свежих данных в **любом** случае (PD-23): при 404 секции уже нет — таблица должна это отразить | toast `err` с сообщением API | не требуется |
| F7 | `PUT /api/sections/reorder` (↑/↓) | 422 / сеть | `err.status` | **Откат к серверному порядку**: `loadSections()` + перерисовка (FR-S-13). Кнопки `↑ ↓` разблокируются | toast `err`; порядок вернулся к серверному | повторный клик |
| F8 | `PUT /api/settings/{socket}` `{"section_id": X}` (drop / `<select>`) | 404 (секция удалена в другой вкладке) / 422 / сеть | `err.status` | Откат: `busySockets.delete(socket)`, снятие `.wti-pending`, перерисовка из свежих данных (цель остаётся в прежней группе) | toast `err` | повторный drop; `<select>` уже содержит актуальный список секций после перерисовки |
| F9 | Массовое действие, отказ **одной** цели | 409 / 404 / сеть | `allSettledLimited` → `bucketMassResults` | **Остальные продолжаются** (NFR-2, И-12). Один сводный toast (PD-06/UX §8.7.4). `blocked` + `failed` **остаются выбранными** | одна из 8 строк таблицы исходов UX §8.7.4, напр. «Удалено целей: 3. Не удалено (есть сценарии): 2 (имена)» | повторное нажатие на ту же кнопку для оставшихся |
| F10 | Массовое действие, отказ **всех** целей | — | то же | то же | «Не удалено целей: 5 (имена)» | — |
| F11 | `GET /api/scenarios` (предпроверка для массового удаления) | любой | `try/catch` | **Не фатально** (UX §8.7.2): `console.error`, `k = 0`, продолжаем. Без предпроверки confirm-текст теряет число «защищённых» целей, но сама операция выполняется корректно, а реальные 409 придут поштучно | confirm-диалог без числа `k` | не требуется |
| F12 | Перерисовка во время drag | — | `dragState !== null` | **Отложена** (`pendingRerender = true`), выполняется в `dragend` (правило R6, §8.5) | drag завершается штатно | автоматическое |
| F13 | Live-канал WebSocket (`/ws/logs`) разорван | — | существующий механизм | Не влияет на вкладку «Цели»: данные целей не приходят по WS | индикатор `status.reconnecting` в шапке | автопереподключение |
| F14 | `localStorage` недоступен / испорчен | `try/catch` | `loadSort` → `defaultSort()` | Рендер не ломается, сортировка сбрасывается в «по умолчанию» | нет видимого изменения (или сортировка не та, что была) | не требуется |
| F15 | Миграция 002 упала при старте | `init_db()` бросает | lifespan → приложение не стартует | Транзакция миграции откатывается целиком: `schema_migrations` **не** содержит версию 2, схема остаётся в состоянии версии 1. Данные `settings` не теряются (`ADD COLUMN` с `IF NOT EXISTS`, без backfill). | контейнер не поднимается; в логе — причина | исправить причину, перезапустить: миграция применится заново (append-only + идемпотентный DDL) |

### 11.2 Решение по UX §16.3 (эскалированный вопрос №1)

> **ПОДТВЕРЖДАЮ вариант В: сбой `GET /api/sections` фатален для вкладки «Цели».** Частичная отрисовка запрещена. (TSM-006)

**Порядок и параллельность запросов (нормативно):**

```js
const [targets, rules, sections] = await Promise.all([
  fetchTargets(),                       // ← БРОСАЕТ исключение (см. ниже)
  api("/api/rules"),
  loadSections(),                       // ← БРОСАЕТ исключение
]);
```

Три запроса — **параллельно**, а не последовательно. Обоснование:
1. **Единая точка отказа — это правильно.** Все три набора данных нужны для одного рендера. Группы без целей, цели без числа правил, `<select>` без списка секций — каждое частичное состояние хуже ошибки.
2. **Производительность лучше, чем сейчас.** Сегодня `loadTargetsView()` делает два запроса **последовательно** (`await loadTargets()` → `await api("/api/rules")`). Три параллельных запроса занимают `max(t1, t2, t3)` вместо `t1 + t2` — вкладка откроется **быстрее**, несмотря на лишний запрос (§12).
3. **`Promise.all` здесь допустим**, хотя для массовых операций запрещён (NFR-2). Различие принципиально: fast-fail запрещён там, где каждая задача — **независимая мутация с собственным результатом** (потеря части результата недопустима). При загрузке вкладки все три запроса — части **одного** атомарного рендера: провал любого делает рендер невозможным, поэтому прерывание остальных корректно и экономит ресурсы.

**Обязательное сопутствующее изменение (К-12).** Существующая `loadTargets()` (`targets.js:42-56`) **глушит** собственные ошибки (`catch (e) { console.error(e); }`) и возвращает `undefined`. Помещённая в `Promise.all`, она не отклонила бы промис при провале `/api/settings` — и UX §15.5.2 шаг 5 вступил бы в прямое противоречие с §10/§16.3. Решение:

```js
/**
 * Загружает цели в state. БРОСАЕТ исключение при сбое — для loadTargetsView().
 * AR-09: выполняет ВСЕ ШЕСТЬ побочных эффектов текущей loadTargets()
 * (backend/static/modules/targets.js:42-56, перепроверено чтением с диска)
 * В ТОМ ЖЕ ПОРЯДКЕ. Два из них обслуживают ЧУЖИЕ вкладки — их потеря
 * не ловится ни одним pytest/node-тестом (§13.3, п.19).
 */
export async function fetchTargets() {
  const targets = await api("/api/settings");            // без try/catch — бросает

  state.targets = targets;                               // 1. источник истины списка
  state.targetsByName = Object.fromEntries(              // 2. baseline для diffDraft (§7 И-9,
    targets.map((t) => [t.socket, t])                    //    ND-п.22): без него — ложные
                                                         //    confirmDialog о потере правок
  );
  state.settingsMap = state.targetsByName;               // 3. алиас ТОЙ ЖЕ ссылкой (не копия!) —
                                                         //    используется другими вкладками

  if (!state.ruleSocket || !state.targetsByName[state.ruleSocket]) {
    state.ruleSocket = targets.length ? targets[0].socket : "";   // 4. guard вкладки «Правила»
  }

  fillTargetSelects();                                   // 5. заполняет #fltSocket (Трафик,
                                                         //    index.html:202), #ruleSocket (Правила,
                                                         //    :287), #msgSocket (Шаблоны, :330)
                                                         //    — targets.js:63-71
  window.renderTrafficRail();                            // 6. лента трафика (глобаль из traffic.js,
                                                         //    импортируется в app.js:10)
}

/** Обёртка с глотанием ошибки — для init() в app.js (существующее поведение). */
export async function loadTargets() {
  try { await fetchTargets(); } catch (e) { console.error(e); }
}
```

**Нормативное требование (AR-09):** `loadTargets()` сохраняет **только** `try/catch` с `console.error`. Все шесть побочных эффектов живут **внутри** `fetchTargets()`. Если Developer напишет `fetchTargets()` «тонкой обёрткой» буквально (`return await api("/api/settings")`) и оставит побочные эффекты в `loadTargets()`, то новый путь `loadTargetsView()` (три параллельных запроса) перестанет их выполнять → опустеют `<select>` целей во вкладках «Трафик»/«Правила»/«Шаблоны», погаснет traffic rail, сломается baseline для `diffDraft`. **Запрещено** также переносить пункты 5 и 6 в `loadTargetsView()`: тогда `loadTargets()` (которую вызывает `app.js init()`) потеряет их при старте приложения.

**Уточнение к строке 3.** В текущем коде это `state.settingsMap = state.targetsByName;` — присваивание **той же ссылки**, а не копии. Так и оставить: если сделать копию, другие вкладки, держащие `state.settingsMap`, разойдутся с `state.targetsByName`.

**Порядок пунктов 1–6 нормативен** и совпадает с текущим `targets.js:42-56` (перепроверено чтением с диска). Пункт 4 зависит от пункта 2 (`state.targetsByName` уже заполнен), пункты 5–6 зависят от пункта 1 (`state.targets`) — менять порядок нельзя.

- `loadTargetsView()` использует **`fetchTargets()`** → ошибка всплывает до `catch` и рисует панель `common.loadError`.
- `app.js init()` (строка 279) продолжает вызывать **`loadTargets()`** → поведение при старте приложения не меняется (регрессии нет).
- `window.loadTargets` остаётся экспортированным (используется другими модулями).

Это минимально инвазивное решение: существующий дефект не исправляется глобально (это отдельная задача, эскалация Э-2), но новый код от него не наследуется.

### 11.3 Гонки и конкурентность — политика

| Сценарий | Механизм | Поведение |
|---|---|---|
| **Двойной клик** по кнопке mass panel | `state.massBusy = true` **до** `confirmDialog` (UX §8.7.1) → все три кнопки `disabled` + текст «Выполняется…» | Второй клик игнорируется (элемент `disabled`) |
| **Двойной клик** «Создать секцию» | `#nsAdd.disabled = true` + `#nsName.readOnly = true` в состоянии `submitting` (UX §4.3) + серверный 409 как второй барьер | Один запрос; при гонке двух вкладок вторая получит 409 |
| **Двойной клик** `✕` удаления секции | Кнопка `disabled` на время запроса (FR-M-18) + серверный 404 при повторе | Один запрос |
| **Drop во время незавершённого запроса** по той же цели | `state.busySockets: Set<socket>` → guard в начале `drop` (§8.5 шаг 6) + `.wti-pending` на строке | Drop игнорируется (без toast: пользователь видит полупрозрачную строку) |
| **Изменение `<select data-section>` во время запроса** | Тот же `busySockets` + `select.disabled` (UX §6.4) | Изменение игнорируется |
| **Drop во время массовой операции** | Guard проверяет и `state.massBusy` | Drop игнорируется; после завершения массовая операция перерисует таблицу |
| **Массовая операция во время DnD** | `massBusy` не блокирует начало drag, но `drop` проверяет `massBusy` | Drop отклоняется; цель могла быть удалена массовой операцией — перерисовка (PD-22) устранит несоответствие |
| **Перерисовка во время drag** | Правило **R6** (§8.5): `pendingRerender` | Перерисовка откладывается до `dragend` |
| **Две параллельные массовые операции** | Невозможно: `massBusy` блокирует все три кнопки; панель одна | — |
| **Клик по строке цели во время `massBusy`** | Кнопки **строки** (`⏸/▶`, `Открыть правила`, `Сохранить`, `✕`) **НЕ** блокируются | Осознанное решение: блокировка N строк × 4 кнопок ради редкой гонки дороже, чем сама гонка. Результат гонки benign: PD-22 гарантирует перерисовку из свежих серверных данных, поэтому «последняя запись побеждает» и UI всегда согласован с БД. Риск: toast от одиночного действия может появиться поверх сводного toast-а массовой операции — допустимо (оба информативны). |
| **Два клиента (две вкладки браузера)** | PD-23: сервер — источник истины. Любая ошибка → toast + **полная перерисовка** из свежих `GET /api/settings` + `GET /api/sections` | Пример: вкладка А удалила секцию 5, вкладка Б перетаскивает цель в секцию 5 → `404 section not found` → toast + перерисовка; цель осталась в прежней группе |
| **Переименование секции в другой вкладке** | Обнаруживается при следующей перерисовке | Имя обновляется everywhere (FR-S-10) — перерисовка строит `<select>`-ы и заголовки из `state.sections` |
| **Удалённая цель осталась в `targetSelection`** | `pruneSelection(selection, targets)` на шаге 8 `loadTargetsView()` (UX §15.5.2) | «Мёртвые» socket'ы удаляются из выбора; счётчик mass panel корректируется; если выбор опустел — панель скрывается |

**Инвариант согласованности:** после **любой** мутации (успешной или нет) выполняется полная перерисовка из свежих серверных данных (PD-22). Клиент никогда не «чинит» локальное состояние эвристиками — это устраняет целый класс гонок (расхождение локальной копии и БД) ценой 2–3 дополнительных запросов.

### 11.4 Откат (rollback)

| Уровень | Возможность отката |
|---|---|
| Миграция 002 (downgrade) | **Отсутствует** — в проекте нет механизма отката миграций (PD-12). Принятый риск (§11.5). |
| Удаление секции | Не обратимо (секция и её `order_index` исчезают); **цели и правила сохраняются** и переходят в «Без секции». Потеря данных ограничивается именем секции и её позицией. |
| Удаление цели | Существующее поведение: `rules` цели удаляются безвозвратно; при наличии сценариев — 409 (ADR-004 `QA_SIMULATOR_ARCHITECTURE.md`) |
| Массовое действие | Частичный успех необратим для уже удалённых целей; именно поэтому UX §8.7.3 требует явного confirm-диалога со списком имён и числом защищённых целей |
| Перемещение цели в секцию | Полностью обратимо одним действием (drop в «Без секции» / выбор `— Без секции —`) |
| Порядок секций | Полностью обратим (↑/↓) |
| Переименование | Полностью обратимо |
| Сортировка | Полностью обратима (третье состояние = серверный порядок) |

### 11.5 Принятые риски

| Риск | Вероятность | Влияние | Митигация |
|---|---|---|---|
| Миграция 002 необратима: откат версии приложения оставит в БД таблицу `sections` и колонку `section_id` | LOW (локальный инструмент, откаты версий редки) | LOW: старая версия кода просто не читает новые объекты. **Митигация переписана по AR-04:** прежняя формулировка («старый `Setting` без `section_id` отбросил бы его при сериализации `response_model`) описывала механизм, которого **не существует** — `response_model` в `routers/settings.py` не используется (0 совпадений). Фактическая картина: старый билд **тоже** вернул бы `section_id` (сырой dict из `SELECT *`), и откат всё равно безопасен — но по другой причине: лишний ключ **игнорируется старым JS** | Фиксируется как принятый (PD-12). Механизм down-миграций **не** вводится: для локального инструмента это несоразмерная сложность. См. также К-15 и Д-5 |
| `UNIQUE(order_index)` + двухфазная перенумерация — нестандартный приём | LOW | MEDIUM: ошибка в `_compact_order_index` нарушила бы порядок групп | Отдельный тест на каждый путь (§13.1, п.11-16); приём изолирован в одной приватной функции |
| Нестабильность HTML5 DnD между браузерами | MEDIUM | LOW: `<select data-section>` — полноценный эквивалент (TSM-004) | Ручная проверка в целевом браузере; правило R6 |
| ~~`node --test` не подключён к `make test`/CI → новые чистые модули могут не запускаться в проверке~~ — **РИСК СНЯТ** | ~~MEDIUM~~ → LOW | ~~MEDIUM~~ → LOW | **AWP-15 промоутирован в MVP** решением оркестратора по итогам ревью: цель `test-js: node --test backend/static/modules/*.test.mjs` в `Makefile`, критерий готовности AWP-07 — **`make test-js`** (прежний «обязательный ручной запуск» заменён). Обоснование: `make test` в проекте уже host-level (`Makefile`: `cd backend && $(PY) -m pytest tests/ -v`, Docker не задействован), поэтому отсутствие `node` в `backend/Dockerfile` не препятствие. TSM-012 → **ACCEPTED**; К-8 и Д-4 закрыты |
| Рост `targets.js` до ~900–1100 строк | HIGH (оценка UX) | LOW-MEDIUM: ухудшение сопровождаемости. **Волна 9: фактический рост до 1754 строк после TASK-018 — лимит Р-47 п.3 нарушен, сработал блокирующий триггер** | Декомпозиция (§8.1): чистая логика вынесена в `targetSorting.js` и `targetsCore.js`, транспорт — в `sections.js`. В `targets.js` остаётся только DOM. Дальнейшее дробление: **(а) mass-код ВЫНЕСЕН в `targetsMass.js` в Волне 9 — TSM-013, `targets.js` 1754 → 1441**; **(б) DnD по решению Р-47 написан СРАЗУ в отдельный `targetsDnd.js` (TASK-019, 441 строка), вместе с разметкой DnD-аффорданса — Р-52; итог `targets.js` = 1496 ≤ 1500**. Остаточный риск: **LOW** — оба направления Д-1 закрыты/выполнены, триггер пересмотра — повторное превышение 1500 (запас — **4** строки, то есть следующая фича, трогающая этот файл, обязана начать с нового извлечения) |

---

## 12. Производительность

### 12.1 Бюджет (из NFR-1 / NFR-2)

| Метрика | Требование | Оценка архитектуры | Запас |
|---|---|---|---|
| Рендер 100 целей + 20 секций | < 200 мс | ~120 `<tr>` (100 целей + 20 заголовков групп) × 8 `<td>`. Сборка HTML-строк + 21 присваивание `innerHTML` + делегированные слушатели ≈ 30–80 мс | 2.5–6× |
| Рендер 200 целей (стресс) | < 500 мс | ~2× от 100 ≈ 60–160 мс | 3–8× |
| Переключение сортировки | < 50 мс **без сети** | `sortGroupItems` на 20 группах × ≤100 элементов: ~100·log₂100 ≈ 700 сравнений на группу, всего ≤ 700 сравнений (элементы распределены по группам) + перерисовка ≈ 30–80 мс. **Сеть отсутствует** (PD-10) | 1.6–6× |
| Детекция пересечений | < 100 мс | Существующая O(N²) в `conflicts.js`, вызывается **один раз** на рендер: 100² / 2 = 5000 пар ≈ 5–15 мс. Не изменяется | 6–20× |
| Массовая операция, N ≤ 20 | < 1.5 с | 3 волны × ~5 мс ≈ 15 мс + предпроверка ~10 мс + перерисовка ~80 мс ≈ **~0.1 с** | 15× |
| Массовая операция, N = 100 | ≤ 5 с | 13 волн × ~5 мс ≈ 65 мс + предпроверка ~10 мс + перерисовка ~80 мс ≈ **~0.16 с** | 30× |

**Вывод:** узкое место — **перерисовка DOM**, а не сеть. Поэтому меры направлены на DOM (§12.3), а не на запросы.

### 12.2 Количество запросов к БД / HTTP

| Сценарий | Было | Стало | Комментарий |
|---|---|---|---|
| Открытие вкладки «Цели» | 2 HTTP **последовательно** (`/api/settings`, `/api/rules`) = 2 SQL | **3 HTTP параллельно** (`/api/settings`, `/api/rules`, `/api/sections`) = 3 SQL | Время = `max(t₁,t₂,t₃)` вместо `t₁+t₂` → **быстрее**, несмотря на лишний запрос. `sections` — 20 строк, ~1 мс |
| Создание секции | — | 1 HTTP + 1 INSERT … RETURNING | |
| Переименование | — | 1 HTTP + 1 SELECT + 1 UPDATE | SELECT нужен для 404-проверки до валидации имени (§4.5) |
| Удаление секции | — | 1 HTTP + 1 транзакция (COUNT + DELETE + SELECT + 2 UPDATE-оператора перенумерации) | Перенумерация — `executemany` в одном prepared statement |
| ↑/↓ порядок | — | 1 HTTP + 1 транзакция (SELECT + 2 фазы) + 1 SELECT на ответ | Полный список в ответе позволяет перерисовать без второго `GET` |
| Перемещение цели в секцию (drop / `<select>`) | — | 1 HTTP + 1 UPDATE, затем полная перерисовка = 3 HTTP | Перерисовка обязательна (PD-22) |
| Массовое действие, N целей | — | 1 (`GET /api/scenarios`) + N (по одному на цель) + 3 (перерисовка) = **N + 4** | N = 100 → 104 запроса, параллельность 8 |

**`LEFT JOIN` не требуется.** Отклонённая альтернатива: объединить `GET /api/settings` и `GET /api/sections` в один запрос с `LEFT JOIN` и отдать денормализованный payload. Причины отклонения: (а) меняет существующий контракт `settings` (риск для других вкладок и для `fillTargetSelects`); (б) при 20 секциях и 100 целях денормализация размножает 100 строк по 60 символов имени; (в) экономия — один локальный запрос ~1 мс, что несопоставимо со стоимостью перерисовки; (г) клиенту всё равно нужны **оба** набора отдельно (список секций используется в `<select>`-ах и в форме, независимо от целей).

### 12.3 Меры (в порядке обязательности)

| # | Мера | Статус | Эффект |
|---|---|---|---|
| P1 | Три запроса загрузки — `Promise.all`, а не последовательно | **MUST** | Время загрузки вкладки уменьшается относительно текущего |
| P2 | Делегирование событий на `<table>` вместо слушателей на каждой строке | **MUST** | 6·N слушателей → ~8 на таблицу; меньше работы GC при перерисовке |
| P3 | Сборка строк каждого `<tbody>` одной HTML-строкой, одно присваивание | SHOULD | 100+ вставок в живой DOM → 21 |
| P4 | `sortGroupItems` возвращает **тот же массив** при `key === null` | **MUST** | Отсутствие лишнего копирования в штатном режиме (FR-O-5) |
| P5 | `conflictsMapOf(targets)` вызывается **один раз** на рендер (как сейчас) | **MUST** | O(N²) не умножается на число групп |
| P6 | `allSettledLimited(…, 8)` — не выше | **MUST** | Защита пула asyncpg (§4.8, аргумент 4) |
| P7 | `truncate max-w-[280px]` на имени секции + `shrink-0` на кнопках заголовка | **MUST** (UX §3.1) | Имя в 60 символов не растягивает `<td colspan>` и не пересчитывает ширины всех колонок |
| P8 | Никаких CSS-`transition` на `<tr>`/`<tbody>` (кроме существующего `transition-colors` на hover) | **MUST** (UX §4.6: анимация перестановки не добавляется) | Перестановка групп не вызывает N анимаций layout |
| P9 | Кэширование `/api/sections` на клиенте | **НЕ ДЕЛАЕМ** | PD-22/PD-23 требуют свежих данных после каждой мутации; кэш создал бы риск рассинхрона между вкладками |

### 12.4 Масштабируемость (границы применимости)

Проектирование выполнено под PD-13: **≤ 100 целей, ≤ 20 секций**, стресс-проверка до 200 целей. Архитектура деградирует предсказуемо:

| N целей | Что деградирует | Когда потребуется пересмотр |
|---|---|---|
| ≤ 200 | ничего (в пределах NFR-1) | — |
| 200–1000 | перерисовка всей таблицы (O(N) DOM); O(N²) детекция пересечений станет заметной (~0.5 с при N=1000) | при N > 500: виртуализация списка и/или серверная пагинация + серверная сортировка |
| > 1000 | массовые операции: 1000 запросов × 8 параллельно ≈ 1 с сети, но 1004 HTTP-запроса — уже заметная нагрузка | **тогда** и только тогда batch-эндпоинт (**N11**) становится оправданным; TSM-002 подлежит пересмотру |

Условия пересмотра зафиксированы, чтобы временное MVP-решение не стало постоянным молча (§16).

---

## 13. Тестовая стратегия

### 13.0 Разделение ответственности между инструментами

| Инструмент | Что покрывает | Почему именно он | Запуск |
|---|---|---|---|
| **pytest** (`backend/tests/test_sections.py`, правки `test_migrations.py` / `test_db_guard.py`) | DDL и объекты БД, идемпотентность миграции, все HTTP-контракты секций, коды ошибок, `ON DELETE SET NULL`, перенумерацию `order_index`, `exclude_unset`-семантику `section_id`, частичный успех массового удаления, **инвариантность `/api/internal/rules`**, auth | Требует реальной PostgreSQL (поведение `UniqueViolationError`/`ForeignKeyViolationError`, `lower(btrim())`-индекс, FK-каскады) — проверяется только на живой БД. `conftest.py` уже обеспечивает guard (`TESTING=1`, суффикс `_test`, `_test_marker`, очистка по FK) | `make test` |
| **`node --test`** (`targetSorting.test.mjs`, `targetsCore.test.mjs`) | Компараторы (включая кириллицу, `numeric`, tie-break), цикл состояний заголовка, `parseSort`/`stringifySort`/версионирование, `allSettledLimited`, `bucketMassResults`, `formatNames`, `validateSectionName`, `sectionErrorKey`, `pruneSelection`, `groupTargetsBySection`, `diffDraft`, `movedOrder` | NFR-6: чистая логика обязана быть тестируемой. DOM-free модули загружаются в Node без jsdom/happy-dom (новых зависимостей нет — И-7). Образец: существующий `conflicts.test.mjs` | **`make test-js`** (AWP-15, **в MVP** по решению оркестратора; TSM-012 ACCEPTED). Ручной эквивалент: `node --test backend/static/modules/*.test.mjs` |
| **Ручная проверка** (чек-лист §13.3) | Пиксельная совместимость при 0 секций, DnD-фидбек, sticky mass panel, возврат фокуса, XSS в живом DOM, производительность на 200 целях | Поведение HTML5 DnD, `position: sticky`, `:focus-visible` и фактический тайминг рендера не проверяются юнит-тестами без браузерного раннера, которого в проекте нет (и добавлять вне MVP нельзя) | по чек-листу, целевой браузер — Chrome/Chromium |
| **Code review** | Отсутствие `Promise.all` в массовых путях, отсутствие новых `window`-глобалов, отсутствие f-string в новом SQL, отсутствие конкатенации i18n-строк, отсутствие одинарных кавычек в HTML-атрибутах вкладки «Цели» | Инварианты И-6, И-7, И-12 — свойства «отсутствия», их дешевле и надёжнее проверить ревью, чем тестом | ревью PR |

**Обязательное условие:** ни один новый pytest-тест не опускает планку guard'а. `CLEANUP_TABLES` расширяется, а не заменяется; `_test_marker` и проверка суффикса `_test` не трогаются.

### 13.1 pytest — обязательные тест-кейсы (`backend/tests/test_sections.py`, если не указано иное)

Нумерация сквозная; на неё ссылаются §3, §4, §5, §6, §7, §10, §11.

| # | Тест | Что утверждает | Требование / инвариант |
|---|---|---|---|
| п.1 | `test_schema_constant_has_no_section_objects` | `"section" not in database.SCHEMA` (регистронезависимо). Аналог существующего теста для сценариев | И-4, BR-13 |
| п.2 | `test_migrate_function_has_no_section_objects` | `inspect.getsource(database._migrate)` не содержит `section` | И-4 |
| п.3 | `test_objects_exist` | После `init_db()`: таблица `sections` существует; уникальные индексы `uq_sections_name_lower` и `uq_sections_order` существуют (`pg_indexes`); колонка `settings.section_id` существует, nullable, тип `integer`; FK `settings_section_id_fkey` имеет `confdeltype = 'n'` (`SET NULL`); индекс `idx_settings_section` существует | FR-S-1, BR-3, BR-10, BR-22, PD-12 |
| п.4 | `test_list_sections_shape_and_order` | `GET /api/sections` → `list[dict]`, ключи ровно `{id, name, order_index, created_at}`, `created_at` — ISO-строка, порядок строго `ORDER BY order_index, id` | FR-S-22, AC-22 |
| п.5 | `test_migration_002_registered_once` | В `schema_migrations` ровно одна строка `version = 2`, `name = "sections"`; повторный `init_db()` не добавляет вторую | BR-13, AC-26 |
| п.6 | `test_migration_002_idempotent_on_populated_db` | **(AC-25, AC-26)** Создать цель и секцию → выполнить SQL миграции 002 **вручную второй раз** → не падает, данные на месте, `section_id` цели сохранён. Затем `init_db()` ещё раз → то же | BR-13, PD-12, AC-25, AC-26 |
| п.7 | `test_no_backfill_existing_targets_null` | Цель, созданная **до** применения миграции 002 (эмуляция: `INSERT` напрямую в `settings` без `section_id`), после миграции имеет `section_id IS NULL` и попадает в «Без секции»; её `rules` не тронуты | PD-12, BR-14, AC-3 |
| п.8 | `test_delete_section_releases_targets` | Секция с 2 целями → `DELETE /api/sections/{id}` → 200 `{"ok": true, "released": 2}`; обе цели существуют, `section_id IS NULL`; их `rules` целы; `GET /api/sections` не содержит удалённую | BR-3, PD-03, AC-10, FR-S-11 |
| п.9 | `test_duplicate_name_case_insensitive_409` | Создать `"Auth"` → `POST {"name": "auth"}` → **409**, `detail` — **строка** `"section name already exists"`; `POST {"name": " AUTH "}` → тоже **409**; в БД по-прежнему одна секция | BR-10, FR-S-6.3, AC-6, FR-S-7 |
| п.10 | `test_name_invalid_422` | `""`, `"   "`, `"\t\n"`, строка из **61** кодовой точки, строка с `\x00`/`\x1f` → **422** со строковым `detail` `"section name is invalid"`; **60** кодовых точек и `" Auth "` (trim до 4) → **200**. Отдельный кейс: имя из 60 emoji (по 2 UTF-16-единицы) — принимается, потому что лимит в кодовых точках | FR-S-6.1, FR-S-6.2, FR-S-7, К-5 |
| п.11 | `test_create_appends_to_end` | 3 последовательных `POST` → `order_index` = `0, 1, 2`; `GET /api/sections` возвращает их в этом порядке | BR-15, FR-S-8, AC-7 |
| п.12 | `test_order_unique_after_concurrent_create` | `asyncio.gather` из 5 одновременных `POST` с разными именами → все 200; `SELECT order_index` даёт перестановку `0..4` без дублей (проверяет ограниченный ретрай при `UniqueViolationError` на `uq_sections_order`) | BR-22, TSM-010, И-13 |
| п.13 | `test_delete_section_compacts_order` | 3 секции с `order_index 0,1,2` → удалить **среднюю** → оставшиеся имеют `0,1` (а не `0,2`), относительный порядок сохранён | FR-S-24, AC-12, И-13 |
| п.14 | `test_section_not_found_404` | `PUT /api/sections/999999`, `DELETE /api/sections/999999` → **404** `"section not found"` | FR-S-23, AC-23 |
| п.15 | `test_reorder_route_is_not_shadowed` | `PUT /api/sections/reorder` с валидным телом → **200**, а не 422 «`reorder` is not a valid integer». Отдельно: `PUT /api/sections/reorder` с невалидным телом → 422 с телом Pydantic, а не 404/422 от `{section_id}` | BR-17, К-6 (BA/C6), §4.1 |
| п.16 | `test_reorder_cases` | (а) валидная перестановка `[2,0,1]` → 200, ответ — полный список в новом порядке, `order_index` = `0,1,2`; (б) не-перестановка `[0,0,1]` → **422** `"invalid section order"`; (в) неполный список `[0,1]` при 3 секциях → **422**; (г) неизвестный `id` → **422**; (д) **пустой список при 0 секций → 200 `[]`**; (е) после провала порядок в БД не изменился (транзакционность); **(ж) пустой список при N > 0 секций → 422** — то есть валидируется **не пустота массива**, а его соответствие множеству существующих `id` (AR-05; поведение однозначно описано в §4.4, §6.4 и здесь) | BR-15, BR-16, FR-S-13, PD-04, AC-12, AC-24 |
| п.17 | `test_rename_section_preserves_target_links` | Секция с 2 целями → `PUT /api/sections/{id} {"name":"New"}` → 200, имя изменилось, `id` тот же, обе цели по-прежнему привязаны (`section_id` не изменился), `order_index` не изменился | FR-S-10, AC-8 |
| п.18 | `test_rename_section_conflict_409` | Переименование в имя существующей секции (с учётом регистра/trim) → **409**; в имя самой себя (тот же `id`) → **200** (no-op, не конфликт) | BR-10, FR-S-11 |
| п.19 | `test_settings_response_contains_section_id` | `GET /api/settings` → у каждой цели есть ключ `section_id` (`null` или `int`); после привязки — соответствующий `id`. **Явное утверждение о механизме (AR-04):** `"response_model" not in inspect.getsource(routers.settings)` — маршрут **не** объявляет `response_model`, поэтому поле приходит из сырого dict (`SELECT *` в `crud.list_settings`). Проверка «`Setting`-модель сериализует поле» из ранней редакции **исключена как вакуумная**: модель в HTTP-контракте `GET /api/settings` не участвует, тест прошёл бы тривиально и ничего не доказал. Нагрузочная роль модели проверяется в п.20 (`SettingUpdate` → `exclude_unset` → динамический `UPDATE`) и п.22 (`SettingCreate` → 6-колоночный `INSERT`) | FR-S-20, AC-31, §4.6, §5.2 |
| п.20 | `test_update_setting_unset_vs_null` | **(AC-28, 4 случая)** Цель в секции A: (1) `PUT {}` → `section_id` **не изменился**; (2) `PUT {"enabled": false}` → `section_id` не изменился; (3) `PUT {"section_id": null}` → `section_id IS NULL`, `enabled` не изменился; (4) `PUT {"section_id": B}` → `section_id = B`, прочие поля не изменились. Проверка идёт и через HTTP-ответ, и через прямой `SELECT` | PD-12, BR-12, AC-28, §5.3 |
| п.21 | `test_update_setting_ignores_unknown_fields` | `PUT {"unknown_field": 1, "enabled": true}` → 200, `enabled` изменён, SQL не содержит `unknown_field` (динамический UPDATE строится только из полей модели) — защита от инъекции имён колонок | §5.3, §10.3 |
| п.22 | `test_create_setting_with_unknown_section_422` | `POST /api/settings {"socket":"s1", …, "section_id": 999999}` → **422** `"section not found"`; цель **не создана** (нет «полусозданной» строки); `PUT /api/settings/s1 {"section_id": 999999}` → **422**, цель не изменилась | BR-12, PD-23, §4.7 |
| п.23 | `test_settings_put_socket_with_slashes_still_works` | Цель `socket = "ws/chat/v2"` → `PUT /api/settings/ws/chat/v2 {"section_id": 1}` → **200**, привязана. Конвертер `{socket:path}` не сломан новым роутером | И-1, BR-1 |
| п.24 | `test_mass_delete_partial_success` | 3 цели: одна со сценарием. Последовательно (эмуляция `allSettledLimited`) вызвать `DELETE` для всех трёх → результаты `[200, 409, 200]`; в БД осталась ровно одна (защищённая) цель, её `rules` целы; сценарий не повреждён. Тест фиксирует **серверную** сторону PD-05: 409 одной цели не влияет на остальные | PD-05, AC-59, И-2, TSM-002 |
| п.25 | `test_delete_target_with_scenario_409` | Регрессия ADR-004 (`QA_SIMULATOR_ARCHITECTURE.md`): удаление цели, на которую ссылается сценарий → **409** `"target has scenarios"`. Существующее поведение, тест подтверждает, что миграция 002 его не изменила | И-2, BR-4 |
| п.26 | `test_internal_rules_payload_unchanged_by_sections` | **(AC-27, BR-2, И-3)** Создать 2 цели → `GET /api/internal/rules` (с `INTERNAL_TOKEN`) → сохранить слепок. Далее: создать секцию, привязать обе цели, переименовать секцию, изменить `order_index`, отвязать одну, удалить секцию → после **каждого** шага `GET /api/internal/rules` → **deep-equal** исходному слепку. Плюс явное утверждение: `"section_id"` отсутствует и в каждом бакете, и в сериализованном JSON целиком (`"section_id" not in json.dumps(payload)`). Плюс: `services.build_internal_rules` вызывается с теми же входами — проверка, что `services.py` не изменён (`inspect.getsource` не содержит `section`) | И-3, BR-2, AC-27 |
| п.27 | `test_sections_require_auth` + `test_auth_exempt_prefixes_unchanged` | **(AC-29, И-8)** При заданном `API_TOKEN`: все 5 эндпоинтов `/api/sections*` без `Authorization` → **401**; с неверным токеном → 401; с верным → **200** (согласно §4.3; консистентно с существующим `POST /api/settings`, `routers/settings.py:17` — вариант «200/201» из ранней редакции устранён, AR-11). Второй тест (основной, AR-10): `assert not any("section" in p for p in main._AUTH_EXEMPT_PREFIXES)` — именно это проверяет BR-18/PD-24/AC-29 по существу. Дополнительно — **canary**-тест на точный состав кортежа (8 записей, литерал приведён в §10.1) с обязательным комментарием: «падение при легитимном добавлении нового exempt-маршрута **ожидаемо** и требует осознанного обновления теста». Литеральное сравнение **не** является носителем требования BR-18 | И-8, BR-18, PD-24, AC-29 |
| п.28 | `test_i18n_key_parity` | Парсинг `backend/static/modules/i18n.js` (регуляркой, без Node): множество ключей в `ru` равно множеству ключей в `en`; все 75 новых ключей фичи присутствуют в обоих; значения — непустые строки; для ключей с параметрами набор `{…}`-плейсхолдеров **идентичен** в ru и en | BR-21, NFR-5, PD-25, К-2 |
| п.29 | **UPDATE** `test_migrations.py::test_init_db_twice_is_safe_and_registry_not_duplicated` | Существующее утверждение `len(rows) == 1 and rows[0]["version"] == 1` → заменить на проверку «множество версий = `{1, 2}`, дублей нет, каждая версия встречается ровно один раз». Тест **обязан быть обновлён, а не удалён** | К-3, И-14 |
| п.30 | **UPDATE** `test_db_guard.py::test_cleanup_order_children_before_parents` | Существующее утверждение о точном составе `CLEANUP_TABLES` → обновить до `("scenario_rules", "scenarios", "rules", "logs", "settings", "sections", "messages")`. Критично: `"sections"` стоит **после** `"settings"` (дети раньше родителей), иначе очистка упадёт на FK | К-3, И-14 |

**Итого: 30 pytest-кейсов (28 новых + 2 обновлённых существующих).**

### 13.2 `node --test` — обязательные тест-кейсы

Файлы: `backend/static/modules/targetSorting.test.mjs`, `backend/static/modules/targetsCore.test.mjs`. Нумерация сквозная.

| # | Тест | Утверждение | Требование |
|---|---|---|---|
| п.1 | `compareStrings is case-insensitive then deterministic` | `compareStrings("auth","AUTH","ru") !== 0` (уровень 1 даёт 0, уровень 3 — по кодовым точкам: `"AUTH" < "auth"`); повторный вызов с переставленными аргументами даёт противоположный знак; результат **не зависит от исходного порядка массива** (перемешать вход, отсортировать, сравнить с эталоном) | FR-O-7, §9.4 |
| п.2 | `compareStrings numeric option` | `["ws1","ws10","ws2"]` → `["ws1","ws2","ws10"]` | FR-O-7 п.2, §9.4 |
| п.3 | `compareStrings edge values` | `null`/`undefined` → наименьшее; `""` < `"a"`; `"[DEMO] Target"` сортируется без снятия префикса (сравнить с `"ZTarget"` и `"AA"`, зафиксировать фактический порядок как нормативный) | FR-O-7 п.4-5 |
| п.4 | `compareStrings cyrillic order and locale is actually passed` | **(а)** `compareStrings` по набору `["Яблоко","абрикос","Банан","ёлка"]` с `lang="ru"` → `["абрикос","Банан","ёлка","Яблоко"]`. **(б)** Смена `lang` не ломает детерминированность: два прогона с одной локалью дают идентичный результат; перестановка исходного массива не меняет результата. **(в)** Доказательство применения локали — **spy** над `String.prototype.localeCompare`: перехватить вызовы, записать второй аргумент, утверждать `[...new Set(captured)]` === `["ru"]` (и отдельно `"en"`). Модуль `targetSorting.js` имеет 0 импортов (§8.1), поэтому подмена глобальной функции в тесте безопасна; после теста оригинал восстанавливается (`finally`). **Утверждение «с `lang="en"` результат отличается» из ранней редакции УБРАНО как заведомо невыполнимое (AR-07)** — эмпирическое доказательство приведено ниже | FR-O-7, FR-O-13, NFR-5, §9.4, **AR-07** |
| п.5 | `sortGroupItems returns same array when key is null` | `assert.strictEqual(sortGroupItems(arr, null, "asc", "ru"), arr)` — identity, а не копия; порядок элементов = входной | FR-O-5, P4 |
| п.6 | `compareTargets tie-break by socket is not inverted` | Два элемента с одинаковым `url_match` и разными `socket` → порядок по `socket` **одинаков** при `dir="asc"` и `dir="desc"` (глобальный tie-break не инвертируется) | §9.5, детерминизм |
| п.7 | `compareTargets status order` | `status asc` → `enabled=true` раньше `enabled=false`; `status desc` → наоборот; при равенстве статусов — tie-break по `socket` | FR-O-8, AC-78 |
| п.8 | `compareTargets kind order` | `kind asc` → `http` раньше `ws`; неизвестный/отсутствующий `kind` трактуется как `"ws"` | FR-O-8, AC-74 |
| п.9 | `compareTargets null key is a no-op` | `compareTargets(a,b,null,"asc","ru") === 0` для любых `a`,`b` | FR-O-5 |
| п.10 | `nextSortState cycles` | `null → asc → desc → null`; смена `key` сбрасывает `dir` на `asc`; `ariaSortValue` → `"none"`/`"ascending"`/`"descending"` | FR-O-4, FR-O-15, AC-75, AC-76 |
| п.11 | `parseSort accepts legacy and versioned shapes` | `{"key":"socket","dir":"asc"}` (литерал BA, PD-10) → принято как v1; `{"v":1,"key":"socket","dir":"asc"}` → принято; `{"v":99,…}` → `defaultSort()`; `"мусор"`, `null`, `{}`, `{"key":"nope","dir":"sideways"}` → `defaultSort()`; `stringifySort` всегда пишет `v` | §9.8, PD-10 |
| п.12 | `loadSort/saveSort with injected storage` | Фейковый storage (`getItem`/`setItem` как `Map`): `saveSort` → `loadSort` даёт то же состояние; при `getItem`, бросающем исключение, `loadSort` возвращает `defaultSort()` и не падает; при отсутствии storage (аргумент не передан, в Node `globalThis.localStorage === undefined`) — не падает | §9.8, NFR-6 |
| п.13 | `groupTargetsBySection` | «Без секции» всегда **последняя** группа; порядок групп = `order_index`; внутри группы при `key=null` — исходный порядок (`ORDER BY socket`); цель с `section_id`, которого нет в списке секций, попадает в «Без секции» (устойчивость к рассинхрону) | FR-S-3, FR-S-12, И-11 |
| п.14 | `allSettledLimited never rejects` | Одна из задач отклоняется → возвращённый промис **fulfilled**; длина и порядок результата = входным; `status`/`reason` корректны | NFR-2, AC-59, И-12 |
| п.15 | `allSettledLimited respects limit` | 50 задач, `limit = 8`: счётчик одновременно активных никогда не превышает 8 (инкремент при входе, декремент в `finally`); итог — 50 результатов | §4.8 арг.4, §8.7 |
| п.16 | `allSettledLimited is lazy and handles empty` | Фабрики вызываются **по мере** освобождения слотов (не все сразу — проверить порядком вызовов); `allSettledLimited([], 8)` → `[]`; `limit` больше длины → работает как `allSettled` | §8.7 п.1, п.5 |
| п.17 | `bucketMassResults classifies by status` | `fulfilled` → `deleted`; `rejected` с `reason.status === 409` → `blocked`; с `404` → `failed`; с `500`/`undefined`/`TypeError` (сеть) → `failed`; сумма длин трёх bucket'ов = числу входов; порядок внутри bucket'ов = входной | PD-05, AC-60…AC-64, §8.7 |
| п.18 | `formatNames uses injected t and no concatenation` | 1 имя → вызван `targets.mass.nameQuoted`; 2 → `namesTwo`; 3+ → `namesMore`, где `{more}` — **готовая строка** `t("targets.mass.moreNames", { k: N − 2 })` (вложенная подстановка), а **не** число: глиф `+` и пробел приходят только из словаря, в коде их быть не должно (`01 §11.2`, PD-34); имена упорядочены тем же `compareStrings`; `t` — **параметр**, а не импорт (проверить, что модуль не импортирует `i18n.js`); при пустом списке — ключ «ни одной цели» | BR-21, К-2, PD-06, PD-34, AC-61 |
| п.19 | `validateSectionName` | Пустое/только пробелы → ключ ошибки; 60 кодовых точек → `null` (ok); 61 → ошибка; 60 emoji (по 2 UTF-16-единицы) → ok (подсчёт по `[...s].length`, не по `s.length`); `"\x00"`, `"\x1f"`, `"\x7f"` → ошибка; возврат — **trimmed** имя; функция чистая (нет сети/DOM) | FR-S-6, FR-S-16, К-5, §10.4 |
| п.20 | `sectionErrorKey maps status to i18n key` | **Р-29 (правка по факту исполнения ВОЛНЫ 4).** `409 → targets.section.errDuplicate`; `422 → targets.section.errEmptyName`; **все прочие** статусы (`404`, `500`, `undefined`) → **`null`**, и вызывающий код при `null` показывает `err.message` через существующий механизм `api()` и перерисовывает список (нормативно `02 §4.3`, строка «error: сеть / 500», и `02 §4.5`, строка «404 → toast kind `err` с сообщением API + перерисовка», PD-23). Вход — только `err.status`, **без** парсинга `err.message`. Параметры подставляет вызывающий код (`errDuplicate` требует `{name}` — имя в том виде, в каком его ввёл пользователь после `trim`, а не из БД). **Обоснование `422 → errEmptyName`:** К-5 задаёт для управляющих символов **тот же** 422 с **тем же** `detail` `section name is invalid`, что и FR-S-7 строка 1, а её санкционированные сообщения — `errEmptyName` **или** `errTooLong`; пустое и слишком длинное имя клиент блокирует локально и запрос не отправляет, поэтому серверный 422 фактически всегда означает управляющие символы, и требование `02 §4.3` «тот же текст, что и для локальной ошибки» выполняется **без** разбора `detail`. ⚠ Ранняя редакция требовала ключей `targets.section.invalid` / `.duplicate` / `.notFound` / `common.error` — **ни одного из них нет** в словаре из 75 ключей (`01 §11` + `02 §13.2`); их использование вывело бы **сырой ключ** на экран (нарушение NFR-5). Обоснование — §18.5 п.1 | §8.7, К-1, К-5, **Р-29** |
| п.21 | `pruneSelection` | Удаляет socket'ы, отсутствующие в свежем списке целей; возвращает `Set`; при полном опустошении — пустой `Set` (mass panel скрывается); не мутирует входной массив целей | §11.3, FR-M-6 |
| п.22 | `diffDraft and movedOrder` | `diffDraft` находит изменённые `url_match`/`method` относительно эталона и **не** находит неизменённые (предотвращает ложный `confirmDialog` о потере правок); `movedOrder([0,1,2], 2, -1)` → `[0,2,1]`; граничные индексы (первый вверх / последний вниз) → массив без изменений | И-9, D-6, FR-S-13 |

**Итого: 22 node-кейса.** Оба файла загружаются в Node **без** полифилов DOM: доказательство того, что декомпозиция (§8.1) корректна.

**Запуск — `make test-js`** (AWP-15, в MVP; TSM-012 ACCEPTED), что заменяет прежний критерий готовности AWP-07 «ручной прогон `node --test`».

#### 13.2.1 Эмпирическая проверка ND-п.4 (AR-07) — выполнена, результат зафиксирован

Ревью рекомендовало подтвердить вывод одним реальным прогоном Node. Прогон выполнен **до** внесения правки.

**Команда** (содержимое скрипта воспроизведено полностью, чтобы QA мог повторить):

```bash
node /tmp/ar07_final.mjs   # сортировка тем же компаратором, что предписан §9.4:
                           # localeCompare(b, lang, {sensitivity:"base", numeric:true})
                           # + tie-break по кодовым точкам
```

**Фактический вывод (копипаст, без правок):**

```text
node v26.5.0 icu full langs ru,en,de,sv
A1 cyr/ru = ["абрикос","Банан","ёлка","Яблоко"]
A2 cyr/en = ["абрикос","Банан","ёлка","Яблоко"]
A3 cyr ru===en ? true
B1 uml/de = ["a","ä","z"]
B2 uml/ru = ["a","ä","z"]
B3 uml de===ru ? true
C1 spy langs (unique) = ["ru"]
C2 spy called times = 5 | all === 'ru' ? true
D1 uml/sv = ["a","z","ä"] (supplementary: de !== sv)
D2 uml de===sv ? false
E1 stability ru (input order independent) ? true
E2 stability en ? true
```

**Выводы (три, все подтверждены):**

1. **Диагноз ревью верен.** Кириллический набор даёт **идентичный** результат при `ru` и `en` (`A3 = true`). Утверждение «с `lang="en"` результат отличается» невыполнимо → ND-п.4 в прежней формулировке уронила бы AWP-07. Причина ровно та, что названа в ревью: `sensitivity:"base"` игнорирует вторичное различие `е`/`ё` (CLDR), а уровень 3 (tie-break по кодовым точкам) от локали не зависит.
2. **Вариант (A), предложенный самим ревью (`["ä","z","a"]`, `de` vs `ru`), эмпирически НЕ работает**: `B3 = true`, обе локали дают `["a","ä","z"]`. Поэтому он **не** принят. Причина та же: `sensitivity:"base"` схлопывает `ä` → `a`, а дальше срабатывает locale-независимый tie-break по кодовым точкам.
3. **Принят вариант (B) — spy над `localeCompare`**: `C1 = ["ru"]`, `C2 = 5 вызовов, все с `"ru"` → тест проходит и доказывает ровно то, что требовалось (локаль реально передаётся в `localeCompare`, а не зашита), **без** зависимости от поведения ICU конкретной сборки.

**Дополнительно (НЕ блокирующе, на усмотрение Developer'а).** Прогон нашёл набор, где локали действительно расходятся: `["ä","z","a"]` при `de` → `["a","ä","z"]`, при `sv` → `["a","z","ä"]` (`D1`/`D2`). В шведском `ä` — отдельная буква алфавита (после `z`), в немецком — вариант `a`. Такой кейс **можно** добавить как второй, необязательный, с пометкой «зависит от полноты ICU сборки»: на Node с `icu_small` он может дать иной результат. Он **не** входит в критерий готовности AWP-07 — именно потому, что чувствителен к окружению (§13.4, строка про кросс-браузерную collation).

**Что НЕ изменилось:** сам компаратор `compareStrings` (§9.4) корректен и правке не подлежит. Риск, названный в ревью («Developer начнёт чинить рабочий код, добавляя искусственное различие локалей»), снят: требовать разного порядка для `ru`/`en` документ больше не просит.

### 13.3 Ручная проверка — чек-лист

| # | Проверка | Ожидаемый результат | Требование |
|---|---|---|---|
| п.1 | Открыть вкладку «Цели» при **0 секций** | Ровно **7 колонок**: `☐` первой + 6 прежних в прежнем относительном порядке (Тип, Название, URL содержит, Метод, Правил, Действия); нет заголовков групп; нет колонки «Секция»; нет ручек `⠿`; один `<tbody>`; порядок строк `ORDER BY socket`; пустое состояние `empty.noTargets` + `empty.noTargetsHint` сохранено; **содержимое ячеек** (badge имени, badge «демо», warn-badge `⚠` с native `title`, метка «⏸ подмена отключена», inline-`<input>` «URL содержит», `<select>` «Метод» или `—`, счётчик правил, 4 кнопки «Действий») **пиксель-в-пиксель как до фичи**. Отличия от `main` ограничены перечнем `02 §2.3` п.1-4 и ничем иным. Скриншот-дифф с `main` — вспомогательная иллюстрация, **не** критерий: расхождения из `02 §2.3` п.1-4 нарушением не являются | И-10, BR-20, AC-3, PD-01, `03 §8.4` |
| п.2 | Создать первую секцию | Появился заголовок группы; колонка «Секция» появилась во всех строках (8 колонок); цели без секции — в группе «Без секции» **последней**; фокус на `#btnNewSection` | FR-S-4, FR-S-8, AC-4 |
| п.3 | Переименовать секцию inline | Инпут на месте имени, Enter → сохранило, Esc → отменило, клик вне → отменило; счётчик целей не изменился; привязки сохранены | FR-S-10, AC-8, AC-9 |
| п.4 | DnD: взять цель за ручку `⠿` и вести над группами | Курсор — `copy`/`move` (управляется `dropEffect`, а не CSS) — **R3**; подсветка целевой группы **не мигает** при переходе между её дочерними `<td>`/`<tr>` — **R2**; подсветка появляется сразу, а не после первого `dragover` с данными — **R1** (`getData()` в `dragover` недоступен, используется `dragState`) | FR-D-1…FR-D-8, §8.5 |
| п.5 | Во время drag вызвать перерисовку (WS-событие / вторая вкладка меняет цель) | Таблица **не** перерисовывается до `dragend`; после `dragend` перерисовка выполняется (правило **R6**, `pendingRerender`) | §8.5 R6, §11.3 |
| п.6 | Нажать `Esc` во время drag | Drag отменён, подсветка снята, `dragState` очищен, цель не перемещена, `drop` не сработал. Проверить в Chrome и Firefox (очистка **только** в `dragend` — **R4**) | FR-D-11, §8.5 R4 |
| п.7 | Выделить 3 пересекающиеся цели и «Запустить» | **Один** сводный toast со списком имён (а не 3 отдельных); все три включены | PD-06, И-5, BR-8 |
| п.8 | Клавиатурный путь перемещения | Tab до ручки `⠿` → Enter/пробел «взять» → стрелки ↑/↓ между группами → Enter «положить»; sr-only подсказка `#wti-drag-kbd-hint` озвучивается скринридером; результат идентичен DnD | FR-D-12, NFR-4, TSM-004 |
| п.9 | Отсортировать по «Название», затем по «URL содержит», затем снять | Порядок **секций не меняется** ни при одном состоянии; сортировка применяется только внутри групп; третье состояние = серверный порядок; `aria-sort` на `<th>` соответствует иконке | И-11, FR-O-10, FR-O-4, FR-O-5 |
| п.10 | `<select data-section>` в каждой строке | Полный эквивалент DnD: выбор секции перемещает цель, выбор `— Без секции —` освобождает; после перерисовки `<select>` показывает актуальное значение; фокус возвращён на тот же `<select>` | FR-S-17, FR-S-18, TSM-004, AC-87 |
| п.11 | Создать секцию с именем `<img src=x onerror=alert(1)>` и цель с тем же именем | Имя отображается **как текст**, `alert` не срабатывает, DOM не содержит элемента `<img>`; то же для `"><script>` и для имени с одиночной кавычкой `'`; tooltip (`title`) не «ломает» атрибут | §10.2, BR-19, NFR-3 |
| п.12 | Начать inline-правку URL (не сохранять) → создать секцию / отсортировать / переместить другую цель / изменить `order_index` | Правка **сохранена** после каждой перерисовки; несохранённые правки прочих строк тоже; `confirmDialog` во время capture/restore не появляется | И-9, D-6, FR-M-14, PD-21 |
| п.13 | Прокрутить длинный список (20+ целей) при открытом mass panel | Панель **прилипает** к верху viewport (`position: sticky`); не перекрывает заголовок таблицы; при скрытии панели таблица не «прыгает». Критично: работает только потому, что `#targetsPanel` — `space-y-4`, а не `grid gap-4` (И-9 п.5). **Дополнительно (AR-01):** панель прилипает **ниже** шапки приложения (`top: var(--wti-header-h, 68px)`), а **не** под ней и **не** перекрывает её (FR-M-8 MUST NOT). Проверить при ширине окна 1280 / 768 / 360 px — шапка `flex-wrap`, высота плавает ~65→110 px (§8.4.1): после `resize` панель по-прежнему ниже шапки (работает `resize`-слушатель `setHeaderVar`) | FR-M-8, NFR-4, TSM-007, **AR-01** |
| п.14 | Закрыть `confirmDialog` всеми **существующими** путями — **OK / Отмена / клик по фону** — на каждой вкладке, которая его использует (Цели, Сценарии, Правила, Логи, Шаблоны). ⚠ Пути `Esc` для `#confirmOverlay` в проекте **не существует** (§8.4.2 AR-03, `02 §4.2` — 5 уровней цепочки без confirm-оверлея), проверять его не надо | Фокус возвращается на кнопку, открывшую диалог; прокрутка не прыгает; поведение диалога не изменилось | AC-87, NFR-4, И-9 п.6 |
| п.15 | Остановить backend (или заблокировать `/api/sections` в DevTools) и открыть вкладку «Цели» | Показывается `common.loadError` + кнопка `common.retry`; **частичная отрисовка отсутствует** (нет «половины таблицы»); после `retry` при живом backend вкладка отрисовывается полностью; в консоли — одна ошибка, а не три | TSM-006, §11.2, §16.3 UX |
| п.16 | Двойной/тройной клик по «Удалить» в mass panel; клик по другой кнопке панели во время выполнения | Второй и последующие клики игнорируются; **все 4 кнопки панели `disabled`, `#targetsPanel` имеет `aria-busy="true"`, текст счётчика `[data-mass-count]` заменён на `targets.mass.inProgress`** (`setMassPanelBusy`, `targets.js:541-552`); повторного удаления не происходит; по завершении кнопки разблокированы, счётчик возвращён к `targets.mass.selectedCount`. **⚠ `.wti-pending` здесь НЕ критерий:** это класс **строки** таблицы (`<tr>`), он ставится при перемещении цели между секциями (TASK-017, `02 §6.4`) и проверяется отдельно; на кнопки mass panel он не навешивается — решение зафиксировано в комментарии к функции: «Спиннер не добавляется: текст «Выполняется…» + disabled-кнопки однозначны» | §11.3, FR-M-19, `massBusy` |
| п.17 | Две вкладки браузера: в одной удалить цель, во второй (не обновляя) выполнить массовое действие, включающее её | Цель попала в bucket `failed` (404), отчёт корректен, остальные обработаны; после перерисовки «мёртвая» цель исчезла и удалена из выбора | §11.3, PD-05 |
| п.18 | Производительность: сгенерировать 200 целей, открыть вкладку, переключить сортировку, выполнить массовую операцию над 100 целями | Замер в DevTools (Performance + Network): рендер < 500 мс; переключение сортировки < 50 мс и **0 сетевых запросов**; массовая операция ≤ 5 с и не более 8 одновременных запросов в Network-таймлайне | NFR-1, NFR-2, §12.1, PD-13 |
| п.19 | **Кросс-вкладочная регрессия `fetchTargets()` (AR-09).** Открыть вкладку «Цели» (или перезагрузить страницу на ней), затем поочерёдно перейти: «Трафик», «Правила», «Шаблоны» | (1) `<select>` целей **заполнены** во всех трёх вкладках: `#fltSocket` (`index.html:202`, фильтр логов), `#ruleSocket` (`index.html:287`, Правила), `#msgSocket` (`index.html:330`, Шаблоны) — результат `fillTargetSelects()` (`targets.js:63-71`). (2) Лента трафика **отрисована** — результат `window.renderTrafficRail()`. (3) Вкладка «Правила» открылась на корректной цели, а не пустая — guard `state.ruleSocket` отработал. (4) Начать inline-правку URL в «Целях» → создать секцию → `confirmDialog` о потере правок **не** появляется ложно (baseline `state.targetsByName` для `diffDraft` обновлён). Проверка обязательна потому, что два из шести побочных эффектов `loadTargets()` обслуживают **чужие** вкладки, и ни один pytest/node-кейс их не ловит | И-9, TSM-006, §11.2, **AR-09** |
| п.20 | **Стек слоёв `z-index` (AR-03).** Открыть журнал изменений (`#versionBadge` → `#changelogOverlay`) → вызвать `confirmDialog` (например, массовое удаление на вкладке «Цели») | `#confirmOverlay` (**110**) поверх `#changelogOverlay` (**100**): диалог виден, кликабелен, кнопки достижимы. `Esc` закрывает журнал первым (существующая первая ветка `app.js:251` `isChangelogOpen()` — **не менять**). Шапка (`z-20`) перекрывает mass panel (`z-index: 10`) — панель никогда не поверх шапки (FR-M-8). `#toasts` (`z-50`) поверх контента, но под модалками — существующее поведение сохранено (§8.4.2) | FR-M-8, NFR-4, §8.4.2, **AR-03** |

**Итого: 20 ручных проверок** (было 18; п.19 добавлен по AR-09, п.20 — по AR-03; п.13 расширен по AR-01).

### 13.4 Что НЕ тестируется и почему

| Не тестируется | Причина | Компенсация |
|---|---|---|
| Визуальная разметка (классы Tailwind, точные размеры) | В проекте нет браузерного тест-раннера; добавление Playwright/jsdom = новая зависимость, запрещённая NFR-6/И-7 | Ручная проверка (§13.3) + нормативная разметка UX-спеки как источник истины при ревью |
| Реальное поведение HTML5 DnD в разных браузерах | События DnD эмулируются только браузером; юнит-тест невозможен без раннера | `<select>`-эквивалент обязателен (TSM-004) — функциональность не зависит от DnD; ручная проверка в Chrome/Firefox |
| Кросс-браузерная collation `localeCompare` | Результат зависит от ICU конкретной сборки Node/браузера | Уровень 3 (tie-break по кодовым точкам) гарантирует **детерминированность** при любой collation; ND-п.4 фиксирует фактический кириллический порядок, детерминированность и **передачу `lang` в `localeCompare` через spy** — но **не** требует разного результата для разных локалей: эмпирическая проверка (§13.2.1) показала, что для `ru`/`en` при `sensitivity:"base"` он идентичен, а предложенный ревью набор `["ä","z","a"]` `de` vs `ru` — тоже (AR-07) |
| Поведение при одновременной работе двух клиентов | Требует двух браузерных сессий в тесте | Серверная сторона покрыта (п.24, п.27); клиентская — ручной проверкой п.17 и инвариантом «полная перерисовка после любой мутации» (§11.3) |
| Откат миграции 002 | Механизма отката в проекте нет (PD-12) | Зафиксировано как принятый риск (§11.5) |

---

## 14. Architectural Work Packages

Пакеты — **вход для Planner**. Порядок и детальные задачи определяет Planner; здесь заданы только границы, состав файлов, архитектурные ограничения и критерии готовности. Зависимости образуют DAG (циклов нет), пакеты без зависимостей могут выполняться параллельно.

### 14.1 Пакеты MVP (15)

| ID | Название | Цель | Затрагиваемые файлы | Зависимости | Архитектурные ограничения | Критерий готовности |
|---|---|---|---|---|---|---|
| **AWP-01** | Миграция 002 и тест-инфраструктура | Ввести объекты БД, не тронув замороженные `SCHEMA`/`_migrate()` | `backend/app/database.py` (`MIGRATIONS` += `(2,"sections",…)`), `backend/tests/conftest.py` (`CLEANUP_TABLES`), `backend/tests/test_migrations.py`, `backend/tests/test_db_guard.py` | — | DDL дословно из §3.2; `SCHEMA`/`_migrate()` не менять (И-4); `CLEANUP_TABLES`: `sections` **после** `settings`; два существующих теста обновить, не удалить (К-3) | `make test` зелёный; тесты §13.1 п.1-8, п.29, п.30 проходят; миграция идемпотентна на заполненной БД |
| **AWP-02** | Pydantic-модели и контракт `settings` | Прокинуть `section_id` через модели и существующие эндпоинты целей | `backend/app/models.py`, `backend/app/routers/settings.py` | AWP-01 | Модели дословно из §5.1-§5.2; **без** `Field(min_length/max_length)` у имени секции (TSM-009, К-1); `exclude_none` не использовать нигде (§5.3); `except crud.SectionNotFoundError → HTTPException(422)` | Тесты §13.1 п.19-п.23 проходят; `make lint` (ruff + mypy) зелёный; `GET /api/settings` отдаёт `section_id` |
| **AWP-03** | Слой данных и роутер секций | Реализовать CRUD и порядок секций | `backend/app/crud.py` (4 исключения, валидация, 6 функций, `_compact_order_index`, правки `create_setting`/`update_setting`), `backend/app/routers/sections.py` (CREATE), `backend/app/main.py` (одна строка `include_router`) | AWP-01, AWP-02 | Сигнатуры и алгоритмы из §6; функции секций **бросают** исключения, а не возвращают `None` (иначе `async with conn.transaction()` закоммитит); `int(...)`-касты для mypy `warn_return_any`; только параметризованный SQL; `/api/sections/reorder` объявлен **раньше** `/{section_id}` (§4.1); `_AUTH_EXEMPT_PREFIXES` не менять | Тесты §13.1 п.4, п.9-п.18 проходят; `make lint` зелёный |
| **AWP-04** | Инвариантные и регрессионные тесты | Закрепить инварианты, которые легко нарушить случайно | `backend/tests/test_sections.py` (или отдельные `test_invariants.py`) | AWP-01, AWP-02, AWP-03 | Тесты §13.1 п.24-п.28; п.26 обязан делать deep-equal слепка `/api/internal/rules` **до и после** всех мутаций секций и явно утверждать отсутствие `"section_id"` в сериализованном JSON | Все 30 pytest-кейсов зелёные; `make test` полностью зелёный |
| **AWP-05** | i18n: 75 ключей × 2 языка | Обеспечить все новые строки переводами без конкатенации | `backend/static/modules/i18n.js` | — (параллельно с AWP-01…04) | Единственный живой источник — `modules/i18n.js`; **не** трогать и не оживлять `backend/static/i18n.js` (мёртвый дубль, долг Д-3); **68 ключей из §11 требований** (включая 3 ключа для `{names}` — К-2 закрыт, тексты RU/EN утверждены BA в `01-requirements.md §11.2` + PD-34) **+ K1…K7 из UX §13.2 = 75 ключей × 2 языка**; все параметры через `{placeholder}`; BR-21: никакой конкатенации, в том числе `{more}` — готовая строка `targets.mass.moreNames`, глиф `+` в коде не хардкодить. **⚠ AR-02:** `i18n.js` содержит незакоммиченные правки владельца (+14 строк, фича «журнал изменений») — перечитать файл с диска непосредственно перед правкой, вставлять свои блоки **хирургически** (отдельные объекты `ru`/`en`), существующие ключи журнала **не переписывать и не удалять** | Тест §13.1 п.28 проходит (множества ключей ru/en равны, плейсхолдеры совпадают); оба языка переключаются в UI без «сырых» ключей. **Проверка AR-02:** `git diff backend/static/modules/i18n.js` не содержит удалённых/изменённых строк, принадлежащих фиче журнала изменений (только добавления новых ключей фичи «секции») |
| **AWP-06** | Общие компоненты и состояние клиента | Подготовить фундамент вкладки: a11y-атрибуты, sticky-контейнер, `iconBtn`, `state`, возврат фокуса | `backend/static/index.html`, `backend/static/modules/state.js`, `backend/static/modules/utils.js`, `backend/static/modules/scenarios.js`, `backend/static/app.js` | AWP-05 | Все 6 правок И-9 по §16.4 UX в объёме, утверждённом TSM-007; **обязательно** `#targetsPanel: grid gap-4 → space-y-4` (без этого `position: sticky` не работает и FR-M-8 нереализуем); **CSS-блок 6 (§8.4.1, AR-01): `#targetsPanel .mass-panel { position: sticky; top: var(--wti-header-h, 68px); z-index: 10; }`**; **`setHeaderVar()` + `resize`-слушатель в `app.js` (§8.4.1, AR-01)**; **`#confirmOverlay: z-index 100 → 110` (§8.4.2, AR-03)**; `iconBtn()` в `utils.js` принимает **явный** label-параметр (не вызывает глобальный `t`); `confirmDialog()` сохраняет/возвращает фокус (§8.8); 7 новых полей `state` (§8.3); `setTab()` очищает `targetSelection`. **⚠ AR-02:** все пять файлов этого пакета содержат незакоммиченные правки владельца — правила из §2.2 «⚠ Состояние рабочего дерева» обязательны | Регрессионная проверка `confirmDialog` по всем вкладкам (§13.3 п.14) пройдена; вкладки «Сценарии»/«Правила» визуально и функционально не изменились; bump кэша статики **от фактически найденного значения** (`app.js?v=<N> → ?v=<N+1>`, сейчас `?v=12` → `?v=13`; AR-02, правило 6). **Проверка AR-02 (обязательная):** артефакты changelog-фичи **не затронуты** — `CHANGELOG.md` и `backend/static/modules/changelog.js` отсутствуют в `git status` как изменённые; `#versionBadge`, `#changelogOverlay`, `#changelogBox` и CSS-блок changelog в `index.html` не изменены (кроме соседних вставок блоков фичи); `initChangelog()`/`loadVersionBadge()` и первая ветка `Esc` (`isChangelogOpen()`) в `app.js` сохранены; `GET /api/version` и `GET /api/changelog` не тронуты; `git diff` не содержит откатов чужих правок |
| **AWP-07** | Чистые модули: сортировка и ядро целей | Реализовать всю тестируемую логику без DOM | `backend/static/modules/targetSorting.js` (CREATE), `backend/static/modules/targetsCore.js` (CREATE), `targetSorting.test.mjs` (CREATE), `targetsCore.test.mjs` (CREATE) | AWP-05, **AWP-15** | Экспорты и сигнатуры **дословно** из §8.1, §8.7, §9.3; `targetSorting.js` — **0 импортов**; `targetsCore.js` — импорт только `./targetSorting.js`; `t` и `storage` **инжектируются параметрами**; оба модуля не обращаются к `document`/`window`/`localStorage` на уровне модуля; `limit = 8` (§4.8 арг.4); fallback неизвестного `kind` — `KIND_ORDER.ws` (§9.5, AR-06); ND-п.4 — **без** требования различного порядка для `ru`/`en`, доказательство локали через spy (§13.2 п.4, §13.2.1, AR-07) | **`make test-js` зелёный** (все 22 кейса §13.2) — критерий готовности; прежняя формулировка «ручной запуск `node --test`» **заменена** на `make test-js` (AWP-15 в MVP, TSM-012 ACCEPTED); оба файла импортируются в Node без полифилов |
| **AWP-08** | Транспортный клиент секций | Отделить сеть от представления | `backend/static/modules/sections.js` (CREATE) | AWP-03, AWP-07 | **Без** toast и **без** вызова `loadTargetsView()` (иначе цикл `targets ↔ sections`, §8.1); ошибки типизированы (`SectionApiError` + `err.status`), классификация — только по `status` (не по тексту `message`, §8.7); экспорт `sectionById`/`sectionNameById` | Модуль загружается из `targets.js` без цикла (проверка в DevTools: нет `SyntaxError: Circular dependency`); ошибки пробрасываются наверх |
| **AWP-09** | Группированный рендер + совместимость при 0 секций | Одна `<table>`, несколько `<tbody data-section-id>`; плоская таблица при отсутствии секций | `backend/static/modules/targets.js` (`fetchTargets`, `loadTargets`, `loadTargetsView` 16 шагов, `renderTargetsTable`, `targetRow` +2 колонки), `backend/static/index.html` | AWP-06, AWP-07, AWP-08 | Порядок колонок нормативный (§8.4); `const COLS = state.sections.length ? 8 : 7`; три запроса — `Promise.all` (§11.2); разделение `fetchTargets()` (бросает) / `loadTargets()` (глушит) **обязательно** (К-12); делегирование событий на `<table>` (P2); `pruneSelection` на шаге 8; любая ошибка из трёх → `common.loadError` + `common.retry`, частичная отрисовка запрещена (TSM-006) | §13.3 п.1 (пиксель-в-пиксель), п.2, п.15 пройдены; вкладка открывается быстрее, чем до фичи (P1) |
| **AWP-10** | Сортировка колонок (UI) | Кликабельные заголовки, цикл из 3 состояний, `aria-sort`, `localStorage` | `backend/static/modules/targets.js`, `backend/static/index.html` (заголовки + CSS) | AWP-09 | Вся логика порядка — из `targetSorting.js` (в UI не дублировать компараторы); сортировка **внутри** групп (И-11); `saveSort` после каждого изменения; третье состояние = серверный порядок; иконки и `aria-sort` по UX §11 | §13.3 п.9 пройден; §13.2 п.5, п.10 зелёные; переключение сортировки не делает сетевых запросов |
| **AWP-11** | Чекбоксы, черновики, массовая панель | Выбор целей, sticky-панель, 3 массовых действия с отчётом о частичном успехе | `backend/static/modules/targets.js`, `backend/static/index.html` (`#massPanel` + CSS sticky) | AWP-09, AWP-10 | `Promise.all` **запрещён** — только `allSettledLimited(…, 8)` (И-12); отчёт собирается `bucketMassResults` + `formatNames`; **один** сводный toast при пересечениях (PD-06, И-5); `blocked`/`failed` остаются выбранными (§8.7); `captureDrafts()`/`restoreDrafts()` вокруг **любой** перерисовки (И-9, D-6); guard `massBusy` + `busySockets` + `.wti-pending` (§11.3); confirm-диалог со списком имён — **до** старта запросов | §13.3 п.7, п.12, п.13, п.16, п.17 пройдены; §13.2 п.14-п.18, п.21-п.22 зелёные |
| **AWP-12** | Drag-and-drop + `<select>`-эквивалент | Перемещение цели в секцию двумя независимыми способами | `backend/static/modules/targets.js`, `backend/static/index.html` (CSS drop-зоны, `.sr-only`, `#wti-drag-kbd-hint`) | AWP-09, AWP-11 | Нативный HTML5 API, **0 зависимостей** (И-7, TSM-004); все 5 рисков UX §5 учтены механизмами R1…R5 + правило **R6** (никакой перерисовки во время drag, `pendingRerender`); очистка **только** в `dragend`; `setDragImage` синхронно в `dragstart`; `<select data-section>` — **обязательный** полноценный эквивалент, а не «дополнение»; нормативная 12-шаговая последовательность `drop` (§8.5) | §13.3 п.4, п.5, п.6, п.8, п.10 пройдены в Chrome **и** Firefox; при программно отключённом DnD всё перемещение доступно через `<select>` |
| **AWP-13** | CRUD секций в UI | Создание, inline-переименование, удаление с confirm, ↑/↓ порядок | `backend/static/modules/targets.js`, `backend/static/index.html` (`#btnNewSection`, `#newSectionForm`), `backend/static/app.js` (слушатели формы, приоритет `Esc`) | AWP-08, AWP-09 | Все вызовы — через `sections.js`; toast/перерисовка/фокус — только в `targets.js` (§8.1); имена — **только** через `esc()`/`textContent` (§10.2); в генерируемом HTML вкладки «Цели» **никаких одинарных кавычек** в атрибутах (`esc()` их не экранирует); предпроверка имени на клиенте (`validateSectionName`) не отменяет серверную; `Esc` в инпуте имени **не** должен закрывать диалог/вкладку — приоритет обработчиков (§11.3); возврат фокуса по таблице §8.8 | §13.3 п.2, п.3, п.11 пройдены; удаление секции освобождает цели и показывает `released` в toast |
| **AWP-14** | Документация | Синхронизировать документацию с новой моделью | **`INTERFACE.md` — в КОРНЕ репозитория** (не `backend/INTERFACE.md` и не `backend/static/INTERFACE.md`; AR-08, сноска в §2.2), `docs/product/DOMAIN_MODEL.md`, `BUSINESS_RULES.md`, `CURRENT_FUNCTIONAL_REQUIREMENTS.md`, `REQUIREMENTS_TRACEABILITY.md`, `docs/architecture/QA_SIMULATOR_ARCHITECTURE.md` (новый ADR-007 о секциях **или** ссылка на `04-adr.md`) | AWP-01…AWP-13 | PD-26; цитирование легаси-ADR — **с именем файла** (TSM-011); `docs/product/PRODUCT_OVERVIEW.md` **не трогать** (К-16, Э-3); **не создавать новых документов сверх перечисленных** — в частности, **запрещено** создавать `backend/INTERFACE.md` (такого файла в дереве исходников нет; настоящий монтируется в контейнер, см. сноску §2.2); `help.html` **не** входит в пакет (чистый просмотрщик `marked.parse(md)` — правка `INTERFACE.md` видна в UI автоматически); **⚠ AR-02:** `INTERFACE.md` и `docker-compose.yml` также содержат незакоммиченные правки владельца (раздел про журнал изменений) — править хирургически, не откатывать | Документы не противоречат реализации; `05-traceability.md` закрыт по всем FR/BR/AC/PD/NFR; **проверка AR-02:** раздел(ы) владельца про `GET /api/version`, `GET /api/changelog` и `#versionBadge` в `INTERFACE.md` **сохранены без изменений** |
| **AWP-15** | `make test-js` — подключение node-тестов к workflow проекта | Сделать 22 node-кейса §13.2 (плюс существующий `conflicts.test.mjs`) запускаемыми одной командой, чтобы QA-агент мог их прогнать без знания внутренней кухни | `Makefile` (новая цель `test-js`; **существующая цель `test` не меняется по смыслу** — см. ограничения) | — (не зависит ни от чего; логически **предшествует** AWP-07, поскольку задаёт его критерий готовности) | Цель: `test-js` → `node --test backend/static/modules/*.test.mjs`. Глоб обязателен: без него `node --test <dir>` подхватывает и будущие файлы, и (в зависимости от версии Node) может не найти `.mjs`. **Никаких новых зависимостей** в `pyproject.toml`/`package.json` (последнего в проекте нет) — используется системный `node`. `node` **не** добавляется в `backend/Dockerfile`: `make test` в проекте уже host-level (`cd backend && $(PY) -m pytest tests/ -v`, `Makefile:61` строк, Docker не задействован), поэтому `test-js` исполняется на хосте так же. Включение `test-js` в агрегирующую цель — **отдельное решение**: не менять `test:` (её вызывает существующая документация и привычка владельца); допустимо добавить convenience-цель `test-all: test test-js`, если Planner сочтёт нужным | `make test-js` запускается с корня репозитория, находит все `*.test.mjs` в `backend/static/modules/` и возвращает ненулевой код при падении; `make test` продолжает работать как раньше; `conflicts.test.mjs` (существующий) проходит вместе с новыми файлами. Критерий готовности AWP-07 (`make test-js` зелёный) технически недостижим без этого пакета |

### 14.2 Граф зависимостей (DAG)

```text
 AWP-01 ─┬─► AWP-02 ─┬─► AWP-03 ─┬─► AWP-04
         │           │           │
         └───────────┴───────────┴──► AWP-08 ─┐
                                              │
 AWP-05 ─┬─► AWP-06 ─────────────────┐        │
         │                           ├─► AWP-09 ─┬─► AWP-10 ─┬─► AWP-11 ─┬─► AWP-12
 AWP-15 ─┴─► AWP-07 ─────────────────┘           │           │           │
                        │                        └───────────┴───────────┤
                        └───────────────────────────► AWP-08             │
                                                          │              │
                                                          └─► AWP-13 ◄───┘
                                                                         │
                              AWP-01…AWP-13 ───────────────────► AWP-14 ─┘
```

**Изменение после ревью (AWP-15 в MVP):** добавлена вершина `AWP-15` **без входящих рёбер** и одно новое ребро `AWP-15 → AWP-07` (пакет задаёт критерий готовности AWP-07 — `make test-js`). Циклов по-прежнему нет.

**Критический путь: НЕ изменился** — AWP-01 → AWP-02 → AWP-03 → AWP-08 → AWP-09 → AWP-11 → AWP-12 → AWP-14. Обоснование: `AWP-15` — одна цель в `Makefile` (минимальный пакет во всём наборе), а ветка `AWP-15 → AWP-07 → AWP-09` короче backend-ветки `AWP-01 → AWP-02 → AWP-03 → AWP-08 → AWP-09`, поэтому `AWP-09` по-прежнему ждёт именно backend-часть. **Практическое следствие для Planner:** `AWP-15` выполняется **в первой волне** (строго до завершения AWP-07), иначе AWP-07 нечем закрыть; критический путь он при этом не удлиняет.
**Параллелизуемо без ограничений:** AWP-05 (i18n), AWP-07 (чистые модули) и **AWP-15 (`Makefile`)** не зависят от backend-части; AWP-06 зависит только от AWP-05; AWP-07 — от AWP-05 и AWP-15. Эти три пакета можно выдать одновременно в самом начале.

### 14.3 Вне MVP (предложение, не входит в 15 пакетов)

| ID | Название | Суть | Статус |
|---|---|---|---|
| **AWP-15** | `make test-js` | Добавить в `Makefile` цель `test-js: node --test backend/static/modules/*.test.mjs` | **ПРОМОУТИРОВАН В MVP** решением оркестратора по итогам ревью архитектуры. Полное описание — §14.1, строка AWP-15; обоснование и статус ADR — **TSM-012 (ACCEPTED)**. Прежняя формулировка «до его внедрения запуск node-тестов — обязательный ручной критерий готовности AWP-07» **больше не действует**: критерий готовности AWP-07 теперь `make test-js`. Конфликт **К-8** и долг **Д-4** закрыты. **Вне MVP остаётся только** включение `test-js` в агрегирующую цель `make test` / в CI — это меняет общий developer-workflow шире, чем нужно фиче, и требует отдельного решения |

*Раздел сохранён намеренно (история решения о промоуции). Прочие отложенные направления — в §16 (архитектурный долг Д-1…Д-9).*

---

## 15. Конфликты с требованиями / UX-спецификацией

Типы: **БЛОК.** — требует решения оркестратора/BA до старта соответствующего AWP; **ПРИН.** — архитектор принял решение в рамках своей компетенции, требуется только информирование; **ФИКС.** — зафиксированный факт, действий не требует.

| # | Тип | Что не удалось реализовать буквально | Почему | Принятое решение | Куда эскалируется |
|---|---|---|---|---|---|
| **К-1** | **БЛОК.** | Требования §9 предлагают `Field(min_length=1, max_length=60)` в Pydantic для имени секции | FastAPI при `RequestValidationError` возвращает `detail` **массивом** объектов (`[{"type":"string_too_short","loc":[…],…}]`), а FR-S-7 нормативно требует **строку**. Одновременно выполнить оба невозможно | Валидация имени — **в слое данных** (`crud.validate_section_name`), Pydantic-модель принимает `str` без ограничений по длине. Ошибка → `SectionNameInvalidError` → **422** со строкой `"section name is invalid"`. Побочный плюс: одна и та же валидация работает и для `PUT` (переименование), и для `POST`, и защищает от обхода через прямой вызов `crud` | **TSM-009**; подтверждение оркестратора (расхождение с буквой §9 при сохранении смысла FR-S-6/FR-S-7) |
| **К-2** | **ЗАКРЫТ** (2026-11-12). | §11 требований давал **65** ключей i18n; UX §13.2 добавляет K1…K7. Этого **недостаточно** для сборки `{names}` в toast-ах массовых действий | BR-21 запрещает конкатенацию строк, но ни одного ключа для «кавычек вокруг имени», «соединителя двух имён» и «хвоста „и ещё N“» нет. Без них разработчик неминуемо напишет `'«' + name + '»'` — прямое нарушение BR-21 | Добавлены **3 ключа**: `targets.mass.nameQuoted` (`«{name}»` / `"{name}"`), `targets.mass.namesTwo` (`{a}, {b}` — одинаково в RU и EN), `targets.mass.namesMore` (`{two} {more}`). **`{more}` — готовая строка** `t("targets.mass.moreNames", { k: N − 2 })` (`+{k}`), а не число: глиф `+` в коде появляться не должен, иначе `targets.mass.moreNames` становится мёртвым ключом (нарушение AC-61). Итого **65 + 3 = 68** ключей в `01 §11`, а с K1…K7 — **75 ключей × 2 языка** в `i18n.js`. **Точные тексты RU/EN утверждены BA (PD-34) и внесены в `01-requirements.md §11.2`** вместе с нормативным правилом составления `{names}` (таблица «N → результат → дословный вызов `t()`» + 6 обязательных условий). Порог сокращения — **2 имени** (подтверждён FR-M-16/PD-33, проверяется AC-61). AWP-05 больше ничем не заблокирован | Закрыт оркестратором: тексты — источник истины `01-requirements.md §11.2` + PD-34; AWP-05 берёт их оттуда. Расхождение п.18 (§13.2) с нормой §11.2 устранено |
| **К-3** | **БЛОК.** | Инвариант «существующие тесты не ломаются» нарушается **самим фактом** миграции 002 | `test_migrations.py::test_init_db_twice_is_safe_and_registry_not_duplicated` утверждает `len(rows) == 1`; `test_db_guard.py::test_cleanup_order_children_before_parents` утверждает точный состав из 6 таблиц. Оба падают сразу после добавления `(2,"sections",…)` и `"sections"` в `CLEANUP_TABLES` | Тесты **обновить осознанно**, а не удалить и не ослабить: п.29 (множество версий `{1,2}`, без дублей) и п.30 (`CLEANUP_TABLES` = 7 таблиц, `sections` после `settings`). Правки — часть AWP-01, критерий готовности — `make test` полностью зелёный | Оркестратор: подтвердить, что правка двух существующих тестов допустима (это не «регрессия», а необходимое сопровождение миграции) |
| **К-4** | ПРИН. | DDL-скетч в PD-12 **не содержит** `UNIQUE (order_index)`, хотя BR-22 требует уникальности порядка | Без уникальности два параллельных `create_section` дают одинаковый `order_index` → порядок групп недетерминирован (нарушение FR-S-12), а `reorder` теряет смысл «перестановки» | Добавлено `CREATE UNIQUE INDEX uq_sections_order`. Цена: двухфазная перенумерация через отрицательные значения (`_compact_order_index`, §6.4) и ограниченный ретрай при INSERT (§6.4). Обе цены покрыты тестами п.12, п.13, п.16 | **TSM-010**; информирование BA (DDL-скетч уточнён, поведение не изменено) |
| **К-5** | ПРИН. | FR-S-6.4: «прочие символы разрешены» — буквально разрешает управляющие символы | PostgreSQL **не хранит** `U+0000` (`invalid byte sequence`/`unsupported Unicode escape`), а C0-символы (`\n`, `\t`, `\x1b`) ломают рендер однострочного заголовка группы и tooltip | `[\x00-\x1f\x7f]` в имени → **422** `"section name is invalid"`. Это сужение «прочих символов» на 33 кодовые точки; все печатные (включая emoji, CJK, кириллицу, пробел внутри) разрешены | Информирование BA; тест п.10, §10.4 |
| **К-6** | ПРИН. | UX §15.7 предполагает, что `sections.js` сам показывает toast и вызывает перерисовку | Это создаёт цикл `targets.js ↔ sections.js`. Проект обходит такие циклы через `registerTabCallbacks`/`window.*`, но здесь есть более простое решение | `sections.js` = **транспорт** (запрос/ответ/типизированная ошибка), `targets.js` = **представление** (toast/перерисовка/фокус). Цикла нет, новых `window`-глобалов не требуется | Информирование UX: распределение ответственности изменено, видимое поведение — нет |
| **К-7** | ПРИН. | UX §15.7 относит `groupTargetsBySection`, `formatNames`, `pruneSelection` к `targets.js` | Все три — чистые функции, и NFR-6 требует их тестируемости. В `targets.js` они не загружаются под `node --test` (импорт `utils.js` → `document`) | Перенесены в `targetsCore.js`. Экспорт из `targets.js` при этом сохраняется (re-export), чтобы вызывающий код UX-разметки не менялся | Информирование UX |
| **К-8** | **ЗАКРЫТ** (был ПРИН.) | Новые чистые модули тестируются `node --test`, но он **не был подключён** к `Makefile` | `Makefile` содержал только pytest-цель; существующий `conflicts.test.mjs` тоже запускался вручную. Подключение — изменение общего workflow проекта | **Решено промоуцией AWP-15 в MVP** (решение оркестратора по итогам ревью): цель `test-js: node --test backend/static/modules/*.test.mjs` в `Makefile`, критерий готовности AWP-07 — `make test-js`. Риск «регрессия не будет замечена» снят. **Вне MVP осталось только** включение `test-js` в агрегирующую цель `make test`/CI | Закрыт. TSM-012 → **ACCEPTED**; см. §14.1 AWP-15, §16 Д-4 |
| **К-9** | ПРИН. | 8 колонок ≈ 1094–1260px при ~1248px доступных → горизонтальный скролл на узких окнах | Требование владельца («добавь сортировку в колонки Тип/Название/URL содержит» + «Секция» + чекбокс + mass-столбец) и UX-спека (порядок и ширины колонок) в сумме дают именно 8 колонок. Убрать колонку — значит нарушить PD-29; сузить — значит нарушить UX-разметку | **Принято как есть** (TSM-008). Скролл — штатное поведение `<table>`; sticky mass panel при этом остаётся видимой (sticky по `top`, не по `left`). Дополнительных мер не вводим: `table-fixed` и скрытие колонок меняли бы UX | Информирование UX/владельца (§16.1 закрыт) |
| **К-10** | ПРИН. | Кнопка «Удалить» в mass panel — красная (деструктивная), хотя удаляет пачку | UX §8.3 задаёт именно такую стилистику; требований «мягкого» удаления целей нет | Подтверждено без изменений. Компенсация — обязательный `confirmDialog` со списком имён и числом защищённых целей (UX §8.7.3) + bucket `blocked` в отчёте | Информирование |
| **К-11** | ПРИН. | UX §16.3: поведение при сбое `GET /api/sections` не описано в требованиях | Три запроса вкладки независимы; частичная отрисовка создала бы ложное впечатление «секций нет» (пользователь начал бы привязывать цели не туда, а при восстановлении backend'а увидел бы другую группировку) | **Вариант В подтверждён** (TSM-006): сбой любого из трёх запросов фатален для вкладки → `common.loadError` + `common.retry`, частичная отрисовка запрещена. Запросы — параллельно (`Promise.all`), единая точка отказа | §16.3 закрыт; информирование UX |
| **К-12** | ПРИН. | UX §15.5.2 шаг 5 требует `Promise.all([loadTargets(), …])`, но `loadTargets()` не способна отклониться | Существующая реализация (`targets.js:42-56`) обёрнута в `try { … } catch (e) { console.error(e); }` — она **глушит** ошибку `/api/settings` и всегда возвращает `undefined`. В `Promise.all` это означало бы молчаливый успех при мёртвом backend'е | Разделить на `fetchTargets()` (без `try/catch`, бросает) и `loadTargets()` (тонкая обёртка, глушит — для обратной совместимости с `app.js`/`init()`). В `loadTargetsView()` используется **только** `fetchTargets()` | Информирование UX; тест — §13.3 п.15 |
| **К-13** | **ФИКС.** | `loadTargets()` при старте приложения глушит ошибку `GET /api/settings`: вкладка «Цели» может открыться пустой без сообщения | Существующий дефект, не связан с этой фичей. Локально обходится решением К-12, но корневая причина (молчаливое глотание при `init()`) остаётся | **Не исправляем в этой задаче** (выходит за scope, риск задеть инициализацию всех вкладок) | **Э-2 → оркестратор** (отдельная задача) |
| **К-14** | ПРИН. | BA вынес batch-API в **N11** (вне MVP), PD-14 — «per-target запросы» *(в ранних редакциях ошибочно указывался `N18` — это импорт/экспорт `.wsi.json`; исправлено по AR-11)* | Требовалось проверить архитектурно, а не принять на веру | Проверено: per-target подтверждён **5 аргументами** (§4.8), включая арифметику латентности (~0.16 с при N=100 против лимита 5 с) и запас пула asyncpg (9 ≤ 10). **Конфликта нет** — решение BA совпало с оптимальным | — |
| **К-15** | **ФИКС.** | Откат миграции 002 невозможен | Механизма down-миграций в проекте нет; PD-12 фиксирует append-only | Принятый риск (§11.5). **Обратная совместимость при откате версии приложения обеспечена иным механизмом, чем утверждалось в ранней редакции (AR-04):** `response_model` в `routers/settings.py` **не используется вовсе** (0 совпадений, 4 декоратора без него), поэтому старый билд **тоже** вернул бы `section_id` в `GET /api/settings` как часть сырого dict из `SELECT *`. Откат безопасен, потому что старый JS игнорирует неизвестный ключ, а старые Pydantic-модели не участвуют в формировании ответа. Незакрытым остаётся только отсутствие down-миграции для объектов `sections` (Д-5) | Информирование |
| **К-16** | **ФИКС.** | `docs/product/PRODUCT_OVERVIEW.md` описывает SQLite и 5 вкладок | Документ устарел до этой фичи; оркестратор явно исключил его из scope | **Не трогаем** (AWP-14 не включает этот файл) | **Э-3 → оркестратор** |

**Сводка по блокирующим:** К-1 (валидация в слое данных вместо Pydantic), К-2 (3 недостающих ключа i18n), К-3 (правка двух существующих тестов). Все три имеют готовые решения и **не останавливают** проектирование; К-2 блокирует только финальное утверждение текстов в AWP-05, К-1 и К-3 — информирование о расхождении с буквой требований.

**Покрытые требования без конфликтов:** 100% FR-S/FR-D/FR-M/FR-O, BR-1…BR-22, AC-1…AC-88, PD-01…PD-33, NFR-1…NFR-8 имеют архитектурную реализацию — см. `05-traceability.md`. Требований, которые архитектура **не покрывает**, нет.

---

## 16. Архитектурный долг

Осознанно отложенные решения. Цель раздела — временное MVP-решение не стало постоянным молча.

| # | Отложенное решение | Почему отложено | Внесённый риск | Триггер пересмотра | Возможное направление |
|---|---|---|---|---|---|
| **Д-1** | Дальнейшее дробление `targets.js` (вынос DnD в `targetsDnd.js`, массовых действий в `targetsMass.js`). **⚠ ТРИГГЕР СРАБОТАЛ в Волне 8: `targets.js` = 1252 строки > 1200 (Р-47, §18.9). ⚠ В Волне 9 сработал и промежуточный лимит Р-47 п.3: после TASK-018 — 1754 > 1500** | UX оценивает рост до ~900–1100 строк. Чистая логика уже вынесена (§8.1), в файле остаётся только DOM-код. Дробление сейчас = 3 дополнительных модуля и 3 дополнительных цикла `window`-глобалов ради inline-обработчиков | Снижение сопровождаемости одного файла; риск «божественного модуля» | **Обновлён (Р-47, затем TSM-013):** `targets.js` > **1500** строк после выполнения п.1-2 направления **или** появление второго потребителя mass-кода. **После Волны 9 (обе задачи): 1496 ≤ 1500 — не сработал** | **ЗАКРЫТО ПОЛНОСТЬЮ (Волна 9). (1) Выполнено штатно:** TASK-019 написал DnD **сразу** в новый `targetsDnd.js` (441 строка) с явным контрактом `dragState` как параметра (не как глобала) — в `targets.js` DnD-код не появился вовсе, переносить нечего; туда же вынесена разметка DnD-аффорданса (`dragHandleHtml`, `appendKbdHint` — **Р-52**), что и удержало файл в лимите. **(2) ЗАКРЫТО — вынос mass-кода выполнен:** `backend/static/modules/targetsMass.js` (419 строк), перенос **байт-в-байт**; архитектурный выбор (цикл импортов против инъекции) разрешён **ADR TSM-013** в пользу `initTargetsMass({ loadTargetsView, conflictsMapOf })` с `TypeError`-fail-fast; `targets.js` реэкспортирует `syncSelectionUI`/`runMassAction` (Р-42 сохранён). Выполнено **блокирующим шагом до TASK-019**, как и требовал Р-47 п.3. **(3) Промежуточный лимит соблюдён:** 1754 → 1410 (извлечение) → 1441 (TASK-018 правки) → **1496** (TASK-019: вызовы `dragHandleHtml`/`appendKbdHint` и инъекция DnD) ≤ **1500**. Запас — 4 строки, поэтому следующая задача, трогающая `targets.js`, обязана начинаться с пересмотра Д-1 |
| **Д-2** | Unicode-нормализация имён секций (NFC/NFD) | `lower(btrim(name))` не приводит `"é"` (U+00E9) и `"é"` (U+0065 U+0301) к одному значению — такие имена могут сосуществовать. Вероятность в локальном QA-инструменте пренебрежимо мала; NFC-нормализация потребовала бы ещё одной функции в `crud` и ещё одного тест-кейса | Два визуально одинаковых имени секции | Первое же обращение пользователя / появление имён, вводимых не с клавиатуры (копипаст из macOS) | `unicodedata.normalize("NFC", name)` в `normalize_section_name` **до** `lower()`; уникальность индекса сохраняется автоматически |
| **Д-3** | Удаление мёртвого дубля `backend/static/i18n.js` (513 строк, **0 ссылок** — проверено `grep -rn 'static/i18n' backend/`) | Вне scope этой фичи; живой источник — `backend/static/modules/i18n.js`. Удаление требует отдельной проверки, что файл не подхватывается напрямую по URL | Риск, что разработчик добавит ключи **не в тот** файл (третий источник истины). Явно запрещён в AWP-05 | Любая задача, затрагивающая i18n | Удалить файл отдельным коммитом + добавить проверку в `test_i18n_key_parity` (`assert not os.path.exists("backend/static/i18n.js")`) |
| **Д-4** | ~~`node --test` не подключён к `make test`/CI (= К-8, TSM-012)~~ — **ЗАКРЫТ: AWP-15 промоутирован в MVP** | Решение оркестратора по итогам ревью архитектуры: 22 node-теста иначе запускаются только вручную, а QA-агент обязан их прогнать; `make test` в проекте уже host-level, поэтому отсутствие `node` в `backend/Dockerfile` не препятствие | Риск снят: `make test-js` — критерий готовности AWP-07 | — | Включено в §14.1 как AWP-15; TSM-012 → ACCEPTED. **Отдельно отложенным остаётся** включение `test-js` в агрегирующую цель `make test` / в CI (триггер: появление CI в проекте) |
| **Д-5** | Down-миграции / откат схемы | PD-12 фиксирует append-only; локальный инструмент, откаты версий редки | Откат версии приложения оставляет в БД неиспользуемые объекты | Переход к многопользовательскому/хостируемому режиму | Отдельный реестр `down`-скриптов или переход на инструмент миграций (Alembic) — **не** в этой архитектуре |
| **Д-6** | Batch-эндпоинты для массовых операций (**N11**) | Per-target укладывается в бюджет с запасом ×30 (§12.1) | При N > 1000 целей — 1000+ HTTP-запросов на одно действие | **N > 500 целей** в реальной эксплуатации (замер по §12.4) | `POST /api/settings/batch` с per-item отчётом (не транзакция!) — чтобы сохранить PD-05; пересмотр TSM-002 |
| **Д-7** | Серверная сортировка и пагинация | PD-10 фиксирует клиентскую сортировку; данные и так загружаются целиком | При N > 500 — O(N²) детекция пересечений и перерисовка всей таблицы | N > 500 (таблица §12.4) | `ORDER BY` на сервере + виртуализация списка; потребует переноса состояния сортировки в query-параметры |
| **Д-8** | `utils.js` использует **имплицитный глобальный** `t` (не импортирует `i18n.js`) | Существующая хрупкость, не связанная с фичей. Исправление затронуло бы все вкладки | `iconBtn()`, положенная в `utils.js`, не может вызвать `t()` — поэтому принимает **явный** label-параметр (§8.1, И-9 п.5) | Любой рефакторинг `utils.js` | Явный `import { t } from "./i18n.js"` в `utils.js` (цикла нет: `i18n.js` ничего не импортирует) |
| **Д-9** | `docs/product/PRODUCT_OVERVIEW.md` (SQLite, 5 вкладок) = К-16 | Явно исключено заданием оркестратора | Документация расходится с реальностью | Отдельная задача | Обновить в рамках ревизии продуктовой документации (Э-3) |

---

## 17. Сводка для Planner (handoff)

> **Редакция после ревью архитектуры (2026-11-12).** Сводка отражает **пост-ревью** состояние: 11 findings (4 MAJOR, 7 MINOR) приняты оркестратором и внесены. Главные отличия от первой редакции: **пакетов в MVP — 15, а не 14** (AWP-15 промоутирован); критерий готовности AWP-07 — **`make test-js`**, а не ручной прогон; добавлен блок «⚠ Состояние рабочего дерева» (AR-02); ручных проверок **20**, а не 18. Полный перечень изменений — **§18**.

```text
ARCHITECTURE           → MODE B, эволюция; 1 таблица + 1 колонка + 5 эндпоинтов + 1 роутер
                          + 3 новых frontend-модуля + 2 файла тестов + 1 цель Makefile (AWP-15).
                          Ноль новых зависимостей (npm/PyPI/Docker-образов).
COMPONENTS             → §2.2 (таблица из 24 строк: CREATE / MODIFY / NO CHANGE)
                          + блок «⚠ Состояние рабочего дерева» (AR-02) — ОБЯЗАТЕЛЕН к передаче
MODULE BOUNDARIES      → §8.1, §8.2 (ациклический граф; targets ↔ sections разорван)
DATA MODEL             → §3.2 (DDL готов к вставке в MIGRATIONS как (2, "sections", …))
API CONTRACTS          → §4.2…§4.7 + сводка §4.9; порядок маршрутов §4.1 (reorder РАНЬШЕ {id});
                          пустой order в reorder: 200 [] при 0 секций, 422 при N>0 (§4.4, AR-05)
INTEGRATIONS           → нет новых; контракт аддона инвариантен (§7, И-3)
SECURITY REQUIREMENTS  → §10 (auth не расширяет _AUTH_EXEMPT_PREFIXES — литерал из 8 записей
                          приведён в §10.1, AR-10; esc()/textContent; только параметризованный SQL;
                          никаких одинарных кавычек в атрибутах; SELECT * → все колонки client'у, §10.4)
UI / CSS REQUIREMENTS  → §8.4.1 нормативное sticky-CSS (top: var(--wti-header-h, 68px); z-index: 10)
                          + setHeaderVar()/resize в app.js (AR-01); §8.4.2 стек z-index
                          (header 20 → mass panel 10 → toasts 50 → changelog 100 → confirm 110, AR-03)
ARCHITECTURAL CONSTRAINTS
                       → append-only MIGRATIONS; SCHEMA/_migrate() заморожены;
                          exclude_unset (никогда exclude_none); доменные исключения → HTTPException
                          в роутере; limit = 8; Promise.all в массовых путях запрещён;
                          t и storage инжектируются параметрами в чистые модули;
                          response_model в routers/settings.py НЕ добавлять (§5.2, §10.4);
                          KIND_ORDER fallback = ws, не http (§9.5, AR-06);
                          fetchTargets() обязан сохранять ВСЕ 6 побочных эффектов (§11.2, AR-09)
DEPENDENCIES           → AWP-01 ← AWP-02 ← AWP-03 ← {AWP-04, AWP-08};
                          AWP-05 ← AWP-06; {AWP-05, AWP-15} ← AWP-07;
                          AWP-09 ← AWP-10 ← AWP-11 ← AWP-12; критический путь §14.2
WORK PACKAGES          → §14.1 — **15 пакетов MVP** (AWP-01…AWP-15);
                          §14.3 — вне MVP (агрегация test-js в make test/CI, help.html и др.)
TESTING                → §13: 30 pytest (make test) + 22 node (**make test-js**) + 20 ручных
                          + code review. §13.2.1 — эмпирическая проверка AR-07 (Node, выполнена)
KNOWN RISKS            → §11.5 (4 активных принятых риска; 5-й снят промоуцией AWP-15)
                          + §15 (3 блокирующих конфликта: К-1, К-2, К-3; К-8 — ЗАКРЫТ)
                          + §16 (долги Д-1…Д-9; Д-4 — ЗАКРЫТ)
REVIEW LOG             → §18 (журнал исправлений по 06-architecture-review.md)
```

### 17.1 ⚠ Состояние рабочего дерева — дубль-напоминание (AR-02)

Нормативный текст — **§2.2, блок «⚠ Состояние рабочего дерева»** (8 правил). Здесь — сокращённое напоминание, которое Planner обязан **включить в описание каждой задачи**, затрагивающей `index.html`, `app.js`, `state.js`, `i18n.js`, `main.py` или `INTERFACE.md`:

1. В репозитории лежит **незакоммиченная** работа владельца над фичей «журнал изменений». Её потеря **невосстановима**.
2. **Перечитывать каждый целевой файл с диска непосредственно перед правкой.** Номера строк в этом документе — снимок состояния и могут устареть; привязываться к содержимому.
3. **Править хирургически** — точечными вставками. Переписывание файла целиком **запрещено**.
4. **Не откатывать и не «чистить» чужие правки** (`git checkout --`, `git restore`, `git stash`, `git clean` — запрещены). Коммиты — только по явной команде владельца.
5. **Не трогать артефакты changelog-фичи:** `CHANGELOG.md`, `changelog.js`, `#versionBadge`, `#changelogOverlay`/`#changelogBox`, CSS-блок changelog, `GET /api/version`, `GET /api/changelog`, их записи в `_AUTH_EXEMPT_PREFIXES`.
6. **Общие точки расширения — только аддитивно** (`Object.assign(window, …)`, цепочка `Escape`, `include_router`).
7. **Bump кэша статики — от фактически найденного значения** (`?v=12` → `?v=13` на момент правки документа; если владелец поднял номер — идти от его).
8. **При конфликте — остановить работу и эскалировать оркестратору**, не решая самостоятельно.

**Проверка соблюдения** — явный пункт критериев готовности **AWP-05** и **AWP-06** (§14.1): перечисленные артефакты changelog-фичи не затронуты и не откачены (ревью diff). QA дублирует эту проверку (§9 `05-traceability.md`).

### 17.2 Что Planner обязан учесть при составлении плана

1. AWP-01 **блокирует** всю backend-часть; AWP-05, AWP-07 и **AWP-15** можно начинать немедленно и параллельно (первая волна).
2. К-2 (3 ключа i18n) требует подтверждения BA **до** завершения AWP-05; **имена ключей зафиксированы** (`targets.mass.nameQuoted`, `targets.mass.namesTwo`, `targets.mass.namesMore`), **точные тексты RU/EN утверждает BA в `01-requirements.md §11`** отдельным вызовом. Архитектор их не формулирует и `01` не правит.
3. К-3: правка двух существующих тестов — часть AWP-01, а не отдельная задача; без неё `make test` красный.
4. AWP-06 **обязан** предшествовать AWP-09: без `space-y-4` на `#targetsPanel` и без CSS-блока 6 (§8.4.1) sticky mass panel (FR-M-8) не работает физически, а без `top: var(--wti-header-h, 68px)` панель оказывается **под** шапкой (`z-20`) — прямое нарушение MUST NOT из FR-M-8.
5. AWP-12 зависит от AWP-11 (правило R6 требует, чтобы массовые операции тоже уважали `dragState`).
6. **AWP-15 предшествует AWP-07**: критерий готовности AWP-07 — **`make test-js`** (прежний «ручной запуск `node --test`» заменён решением оркестратора). Если AWP-15 не выполнен, AWP-07 **нечем закрыть**. **Критический путь при этом не изменился** (§14.2): AWP-15 — минимальный пакет (3 строки в `Makefile` + `.PHONY`), ветка `AWP-15 → AWP-07 → AWP-09` короче backend-ветки.
7. **К-8 закрыт, Д-4 закрыт** (TSM-012 ACCEPTED). Вне MVP осталась только агрегация `test-js` в `make test`/CI — в план её включать **не нужно**, это отдельный долг с триггером «появление CI».
8. AWP-14: `INTERFACE.md` — **в корне репозитория** (AR-08, монтируется в контейнер через `docker-compose.yml:41`), а не `backend/INTERFACE.md`; `help.html` в пакет **не входит**. Ведение `CHANGELOG.md` и bump версии в `pyproject.toml` — **вне scope** всех пакетов (правило 7 §2.2).
9. Каждая задача, перечисленная в §17.1, обязана нести ограничения AR-02 в своём описании — это единственный механизм защиты чужой незакоммиченной работы при запрете на коммиты.

---

## 18. Журнал исправлений по ревью архитектуры

**Источник:** `06-architecture-review.md` (вердикт «ГОТОВО С УСЛОВИЯМИ»: 0 BLOCKER, 4 MAJOR, 7 MINOR).
**Решение оркестратора:** все 11 findings — **ACCEPT**; дополнительно промоутирован AWP-15.
**Дата второго прохода:** 2026-11-12.
**Характер работ:** точечные текстовые правки трёх артефактов архитектора (`03`, `04`, `05`). **Перепроектирования не было**: ни одно архитектурное решение не отменено, не заменено и не «упрощено»; 16 пунктов, признанных ревью удачными (§8 отчёта), не затронуты. Новые файлы не создавались; разделы не удалялись.

| Finding | Severity | Что изменено | Где (раздел/строка) | Статус |
|---|---|---|---|---|
| **AR-01** | 🟠 MAJOR | Приведён в соответствие с нормативом `02 §8.2`: (а) в §8.4 диаграмма рендера теперь содержит `position: sticky; top: var(--wti-header-h, 68px); z-index: 10`; (б) добавлен §8.4.1 с 6-м CSS-блоком, таблицей свойств, кодом `setHeaderVar()` + слушателем `resize` и обоснованием `flex-wrap` (65→110px); (в) 6-й CSS-блок и `setHeaderVar()` внесены в перечень правок §2.2; (г) обновлены строки FR-M-8 и AC-43 в `05`; (г') учтена z-index-иерархия (см. AR-03). MN-п.13 расширен проверкой «панель ниже шапки» + resize на 1280/768/360px | `03`: §2.2 (таблица компонентов, перечень CSS-блоков и правок `app.js`), §8.4 (диаграмма), **новый §8.4.1**, §13.3 MN-п.13, §14.1 AWP-06, §17; `04`: TSM-007 (строка сводной таблицы); `05`: §0.2, §1.C FR-M-8 + итог 1.C, §4 PD-31, §5.D AC-43, §6.3 AWP-06, §7 | ✅ ЗАКРЫТ |
| **AR-02** | 🟠 MAJOR | Добавлен нормативный блок «⚠ Состояние рабочего дерева» с таблицей состава незакоммиченной работы (10 артефактов) и **8 правилами** для Developer'а (перечитывать файл с диска перед правкой; править хирургически; не откатывать/не «чистить»; не трогать артефакты changelog-фичи; аддитивность общих точек расширения; bump кэша от фактического значения; `CHANGELOG.md`/`pyproject.toml` вне scope; эскалация при конфликте). Добавлены явные проверки неприкосновенности changelog-артефактов в критерии готовности **AWP-05** и **AWP-06**. Добавлен дубль-напоминание в §17.1 и разделы для Planner/QA/Developer в `05 §9` | `03`: **новый §2.2 «⚠ Состояние рабочего дерева»**, §10.1 (пометка про `/api/version`, `/api/changelog` в литерале), §8.4.2 (слой 4 — «не трогать»), §14.1 AWP-05/AWP-06, **§17.1**, §17.2 п.9; `04`: TSM-001 (строка «Пересмотрено»), §«Ревизия» в шапке; `05`: шапка («Ревизия»), §6.3 AWP-05/AWP-06, §9 Planner/QA/Developer | ✅ ЗАКРЫТ |
| **AR-03** | 🟡 MINOR | Зафиксирован явный стек слоёв: header **20** → mass panel **10** → toasts **50** → changelog **100** → confirm **110**. Назначена правка `#confirmOverlay` `z-index: 100 → 110` (`index.html:41`); `#changelogOverlay` **не трогать** (остаётся 100, AR-02). Задокументированы 4 следствия, включая осознанно неизменённое `toasts 50 < changelog 100`. Добавлена ручная проверка MN-п.20 | `03`: **новый §8.4.2** (таблица 5 слоёв + следствия), §13.3 **новый MN-п.20** + итог «20 ручных проверок», §14.1 AWP-06, §17; `05`: §0.2, §4 PD-31, §5.D AC-43, §6.3 AWP-06, §7 (новая строка «Стек z-index»), §9 QA | ✅ ЗАКРЫТ |
| **AR-04** | 🟠 MAJOR | Удалено **ложное** обоснование про `response_model` (в `backend/app/routers/settings.py` — 0 совпадений, четыре декоратора без него); **само решение сохранено без изменений**. Новое фактическое обоснование: `SettingUpdate.model_dump(exclude_unset=True)` — единственный источник имён колонок для динамического `UPDATE` в `crud.update_setting` (f-string `f"{k} = ${i}"`, `crud.py:155-168`), поэтому без поля в модели привязка через `PUT /api/settings/{socket}` физически невозможна. Добавлен запрет вводить `response_model` в роутер `settings` и новая строка §10.4 про известное свойство `SELECT *`. Убран вакуумный пункт из PY-п.19 (заменён на `"response_model" not in inspect.getsource(routers.settings)`). Переписана митигация риска К-15 и строка §11.5. Исправлены TSM-001 (положительные и отрицательные последствия) | `03`: §5.2 (3 пункта + предупреждающий блокквот), §5.3, §10.4 (новая строка), §11.5 (строка «Миграция 002 необратима»), §13.1 PY-п.19, §15 К-15; `04`: TSM-001 (Последствия ×2 + строка «Пересмотрено по итогам ревью (AR-04)»), сводная таблица; `05`: §8 К-15. **Grep-проверка выполнена**: ложный тезис не остался ни в одном из трёх файлов | ✅ ЗАКРЫТ |
| **AR-05** | 🟠 MAJOR | Устранено рассогласование «код vs обязательный тест». Guard в `crud.reorder_sections` сокращён до `if len(order) > _SECTION_ORDER_MAX` (ветка `not order` удалена); «order пуст» убран из таблицы 422 в §4.4; поведение приведено к единой формуле `len(order) != len(ids) or set(order) != ids`: при 0 секций пустой список → **200 `[]`**, при N>0 → **422**. Добавлен тест-кейс **(ж)** в PY-п.16. Поведение однозначно описано в §4.4, §6.4, §10.3 и §13.1 | `03`: §4.4 (таблица 422 + пояснение), §6.4 (guard + комментарий про пустой `order`), §10.3 (строка `reorder_sections`), §13.1 PY-п.16 (случаи а–ж); `05`: §5.B AC-24, §6.3 AWP-08, §9 QA | ✅ ЗАКРЫТ |
| **AR-06** | 🟡 MINOR | Исправлен fallback для неизвестного/отсутствующего `kind`: `KIND_ORDER[String(t?.kind || "ws")] ?? 0` → `KIND_ORDER[String(t?.kind)] ?? KIND_ORDER.ws`. Теперь ND-п.8 (требует ws) согласован с кодом; совпадает с `database.py:83 DEFAULT 'ws'` | `03`: §9.5 (код + комментарий), §14.1 AWP-07 (ограничение), §17 (ARCHITECTURAL CONSTRAINTS); `05`: §6.3 AWP-07 | ✅ ЗАКРЫТ |
| **AR-07** | 🟡 MINOR | ND-п.4 переформулирован в **заведомо выполнимый**: утверждение «с `lang="en"` результат отличается» **удалено** (по CLDR `ё` — вторичный вариант `е`, а `sensitivity:"base"` его игнорирует). Новый тест: (а) фиксированный порядок кириллицы, (б) детерминизм, (в) **spy над `String.prototype.localeCompare`**, доказывающий факт передачи `lang`. **Выполнена реальная проверка Node** — результат записан в новый §13.2.1 дословно. Вариант (А), предложенный самим ревью (`["ä","z","a"]`, de vs ru), **эмпирически не проходит** (`B3 = true`) и потому не принят — задокументировано. Критерий готовности AWP-07 заменён на `make test-js` | `03`: §13.2 ND-п.4, **новый §13.2.1** (команда + verbatim-вывод + 3 вывода), §13.4 (строка `localeCompare`), §14.1 AWP-07; `05`: §3 NFR-5, §6.3 AWP-07, §9 QA | ✅ ЗАКРЫТ |
| **AR-08** | 🟡 MINOR | Пути к `INTERFACE.md` приведены к факту: файл лежит **в корне репозитория** и монтируется в контейнер (`docker-compose.yml:41` — `./INTERFACE.md:/app/INTERFACE.md:ro`). Добавлена сноска про монтирование. `help.html` в AWP-14 **не добавлен** (решение ревью подтверждено) | `03`: §2.2 (строка `INTERFACE.md`), §14.1 AWP-14, §17.2 п.8; `04`: TSM-009 (отрицательные последствия) + сводная таблица; `05`: §6.3 AWP-14, §9 Developer | ✅ ЗАКРЫТ |
| **AR-09** | 🟡 MINOR | Многоточие в `fetchTargets()` заменено полным телом с **явным перечислением всех 6 побочных эффектов** текущей `loadTargets()` (`targets.js:42-56`, перепроверено чтением с диска) в нормативном порядке: (1) `state.targets`, (2) `state.targetsByName` — baseline для `diffDraft`, (3) `state.settingsMap` — алиас той же ссылкой, (4) guard `state.ruleSocket`, (5) `fillTargetSelects()` — заполняет `#fltSocket` (Трафик, `index.html:202`), `#ruleSocket` (Правила, `:287`), `#msgSocket` (Шаблоны, `:330`), (6) `window.renderTrafficRail()`. Добавлены запрет «тонкой обёртки» и запрет переноса п.5–6 в `loadTargetsView()`. Добавлена ручная проверка **MN-п.19** (вкладки «Правила»/«Шаблоны» + traffic rail) | `03`: §11.2 (полный код + 3 нормативных абзаца), §13.3 **новый MN-п.19** + итог «20», §14.1 AWP-09; `05`: §0.2, §7, §9 QA | ✅ ЗАКРЫТ |
| **AR-10** | 🟡 MINOR | Приведён **фактический литерал** `_AUTH_EXEMPT_PREFIXES` — **8 записей** (`main.py:53-62`, перепроверено с диска), с пометкой, какие две добавлены параллельной фичей. Хрупкое буквальное сравнение заменено основным утверждением `assert not any("section" in p for p in main._AUTH_EXEMPT_PREFIXES)`; буквальное сравнение понижено до canary с комментарием об ожидаемости падения. Добавлено доказательство безопасности префиксного совпадения. Неточность источника (BR-18 цитирует устаревший `main.py:95-131`, нормативно `main.py:100-136`) **отмечена**, `01-requirements.md` **не правился** (DEFER, информирование BA) | `03`: §10.1 (литерал + обоснование + «⚠ Неточность источника»), §7 И-8, §13.1 PY-п.27; `05`: §2 BR-18, §5.B AC-29, §6.3 AWP-03, §9 QA | ✅ ЗАКРЫТ |
| **AR-11** | 🟡 MINOR | Три точечных исправления: (1) `N18` → **`N11`** везде, где речь о batch-эндпоинтах (`N18` в `01 §5` — это «Импорт/экспорт секций»); (2) унификация кода успеха `PUT /api/sections/reorder`: **200** (было «200/201» в PY-п.27 при «200» в §4.3); (3) опечатка в `04` TSM-010: «обеспечен ограничением БД, а только кодом» → «а **не** только кодом» | `03`: §16 Д-6, §15 К-14, §13.1 PY-п.27, §1 (строка «Область MVP» в таблице Architecture Gate — пояснительное упоминание), §14.3; `04`: TSM-002 (Контекст, Альтернатива A, Граница пересмотра, Статус + строка «Пересмотрено по итогам ревью (AR-11)»), TSM-010, сводная таблица; `05`: §4 PD-14, §7 (не введено), §8 К-14 | ✅ ЗАКРЫТ |
| **AWP-15**<br/>(решение оркестратора, не finding) | — | **Промоуция `make test-js` из «вне MVP» в MVP.** Добавлен полноценный **AWP-15** (цель, зависимости, критерий готовности); TSM-012 переведён `PROPOSED` → **`ACCEPTED`** с полным обоснованием (в т.ч. опровержением прежнего аргумента: `make test` уже host-level — `Makefile:49-50`); критерий готовности AWP-07 заменён на `make test-js`; К-8 и Д-4 **закрыты**; строка риска §11.5 **снята**; граф зависимостей дополнен вершиной `AWP-15` без входящих рёбер и ребром `AWP-15 → AWP-07`; **критический путь не изменился** (обосновано) | `03`: §13.0 (колонка «Запуск»), §13.2 (итог), §11.5, §14.1 (заголовок «15» + новый AWP-15 + AWP-07), §14.2 (диаграмма + «Критический путь: НЕ изменился»), §14.3, §15 К-8, §16 Д-4, §17; `04`: **TSM-012** (Заголовок, Контекст, Решение, Альтернативы A/F/G, Последствия, Статус + «Пересмотрено»), шапка, сводная таблица + новая таблица «Результат второго прохода»; `05`: шапка, §0.2, §3 NFR-6, §6.3 AWP-07/AWP-15 + проверка полноты, §7, §8, §9 Planner/QA | ✅ ВНЕСЕНО |
| **К-2 / Э-1**<br/>(отдельный поток, не finding) | — | Пометка «под флагом до утверждения BA» **заменена** на ссылку: точные тексты RU/EN трёх ключей **утверждает BA в `01-requirements.md §11`** отдельным вызовом оркестратора. **Имена ключей оставлены как есть** (`targets.mass.nameQuoted`, `targets.mass.namesTwo`, `targets.mass.namesMore`) и объявлены стабильными: правка BA меняет только значения строк, не состав словаря (75 × 2) и не сигнатуру `formatNames`. Тексты архитектором **не формулировались**; `01-requirements.md` **не правился** | `03`: §15 К-2, §8.1, §14.1 AWP-05, §17.2 п.2; `05`: §1.C FR-M-16 + итог 1.C, §6.2 п.1, §6.3 AWP-05, §8 К-2, §9 Planner | ✅ ВНЕСЕНО |

### 18.1 Что сознательно НЕ изменено

Ревью (§8 отчёта, 16 пунктов) признало удачными и **не требовало правок** — при внесении 11 findings эти решения сохранены дословно, «упрощение» не проводилось:

| Сохранено без изменений | Где |
|---|---|
| `services.py` — **NO CHANGE** + инвариантный тест PY-п.26 | §2.2, И-3, §13.1 |
| Лимит параллелизма **8**, выведенный из `asyncpg max_size=10` | §4.8 арг.4, TSM-002 |
| `UNIQUE(order_index)` + двухфазная перенумерация как следствие MUST-требования BR-22 | §3.5, §6.4, TSM-010 |
| Валидация имени в `crud.py`, а не в Pydantic (**TSM-009**) | §6.2, §5.2 |
| Находка `grid gap-4 → space-y-4` на `#targetsPanel` (без неё `sticky` не работает) | §8.4.1, TSM-007 п.5 |
| Отсутствие `help.html` в AWP-14 (подтверждено ревью — AR-08) | §14.1 AWP-14 |
| Per-target вместо batch (**TSM-002**) | §4.8 |
| DOM-free `targetSorting.js` (0 импортов) | §8.1, TSM-003 |
| Прочие: §13.1 PY-п.1…PY-п.30 (кроме п.16/19/27), §3.2 DDL, §4.1 порядок маршрутов, §6.5 `INSERT`, §8.5 DnD R1–R6, §8.8 таблица возврата фокуса, §9.1–§9.4 сортировка, §12 бюджет производительности | по всему документу |

**Заключение ревью, подтверждённое вторым проходом:** избыточной сложности в архитектуре нет, future-proofing «на вырост» не обнаружен. Все 11 findings закрыты **точечными правками**; количество архитектурных решений не изменилось (12 ADR, все `ACCEPTED`); новых ADR не создавалось; новых файлов не создавалось; разделы не удалялись.

### 18.2 Правка по итогам ревью ПЛАНА (третий проход, точечный)

**Источник:** `docs/plans/target-sections-mass-actions/PLAN_REVIEW.md`, finding **PR-02** (🔴 BLOCKER), рекомендация 3 — «флаг для Architect'а».
**Решение оркестратора:** ACCEPT. Дефект формулировки MN-п.1 унаследован планом из `03 §13.3` и потому устраняется в источнике, иначе следующий план унаследует его снова.
**Дата:** 2026-11-12. **Характер:** текстовая правка двух мест, архитектурное решение не изменялось.

| Где | Было | Стало |
|---|---|---|
| §13.3 MN-п.1 | «Таблица **пиксель-в-пиксель** как до фичи: 7 колонок … Сравнить скриншотом с `main`» — внутренне противоречиво (до фичи колонок **6**) и невыполнимо буквально как стоп-критерий | Перечислимый критерий BR-20 по `02 §2.3`: 7 колонок (`☐` первой), состав запрещённых/обязательных элементов, **содержимое ячеек** пиксель-в-пиксель, отличия ограничены п.1-4; скриншот — иллюстрация, не критерий |
| §8.4 (пояснение к `COLS`, 0 секций) | «Визуально — как сегодня (BR-20, AC-3, И-10)» | Явно: колонка чекбоксов присутствует **всегда**, в том числе при 0 секций (иначе запрос владельца (C) не доставляется в состоянии сразу после миграции 002) + предупреждающий блокквот с точной границей применимости BR-20 и перечнем элементов, обязанных совпадать пиксель-в-пиксель |

**Не изменялось:** `COLS = state.sections.length ? 8 : 7`, состав и порядок колонок, DDL §3.2, API §4, `03 §13.1` (30 pytest), `03 §13.2` (22 node), число ручных проверок (20), AWP-01…AWP-15, TSM-001…TSM-012.

### 18.3 Правки по факту исполнения ВОЛНЫ 2 (четвёртый проход, точечный)

**Источник:** отчёт Developer'а по TASK-004/TASK-005, эскалации №1 и №5.
**Решение оркестратора:** ACCEPT обеих эскалаций как **дефектов документации**, а не как запросов на изменение архитектуры. Ни одно архитектурное решение не пересмотрено; новых ADR, файлов и разделов не создано.
**Дата:** 2026-11-12. **Характер:** три текстовые правки + одна поправка факта.

| # | Где | Было | Стало | Основание |
|---|---|---|---|---|
| 1 | §2.2, строка `state.js` | «+17 строк» (без расшифровки), трактовалось как артефакт changelog-фичи | **+14 / −3, переписан `setWsStatus()`**; явно зафиксировано, что артефактов changelog-фичи в `state.js` **нет** | Измерено `git diff`. Прежняя формулировка создавала **ложный количественный критерий AR-02**: исполнитель, не нашедший «+17 строк changelog-фичи», мог решить, что чужая работа утрачена, и попытаться её «восстановить» |
| 2 | §8.8 | Обоснование возврата фокуса ссылалось на «неявный возврат фокуса браузером при `Esc` в нативном диалоге» | Добавлен предупреждающий блокквот: **`Esc` не является путём закрытия `confirmDialog`**; фактические пути — OK / Отмена / клик по фону | `#confirmOverlay` — обычный `<div class="show">`, а не `<dialog>`; ветви в цепочке `Escape` нет. Нормативный состав цепочки (`02 §4.2`, `02 §15.1 п.3 [M]`) её **не предусматривает**, а §8.4.2 (AR-03) запрещает менять `app.js:250-251`. Значит требовать проверку «третьего пути» некорректно |
| 3 | §13.3 п.14 | «Закрыть `confirmDialog` (OK / Отмена / **Esc**) … (Цели, Сценарии, Правила, Логи)» | «…всеми **существующими** путями — **OK / Отмена / клик по фону** — … (Цели, Сценарии, Правила, Логи, **Шаблоны**). Пути `Esc` не существует, проверять его не надо» | То же. Дополнительно в список вкладок внесены **Шаблоны** (`templates.js:169,198` вызывают `confirmDialog`) — ранее перечень был неполным, из-за чего регрессия на пятой вкладке осталась бы непроверенной |

**Отдельно рассмотрено и ОТКЛОНЕНО:** добавление ветви `Esc` для `#confirmOverlay` в `app.js`. Отклонение обосновано: (а) ни один FR/AC/BR этого не требует; (б) это изменило бы поведение **пяти** вкладок, а `app.js` — AR-02-критичный файл владельца; (в) §8.4.2 (AR-03) прямо фиксирует приоритет `isChangelogOpen()` как «существующее поведение, не менять»; (г) `02 §4.2` задаёт закрытый список из 5 уровней `Esc`, и §15.1 п.3 [M] предписывает вставить в него ровно две новые ветви (режим переименования и `#newSectionForm`). Реализация TASK-005 (возврат фокуса в общем `cleanup(result)`) уже покрывает `Esc` автоматически, если такая ветвь когда-либо появится.

**Не изменялось:** §8.8 как норма реализации возврата фокуса (минимальный diff подтверждён как корректный), состав и порядок колонок, `COLS`, DDL §3.2, API §4, §13.1 (30 pytest), §13.2 (22 node), число ручных проверок (20), AWP-01…AWP-15, TSM-001…TSM-012, инварианты И-1…И-14.

### 18.4 Правки по факту исполнения ВОЛНЫ 3 (пятый проход, точечный)

**Источник:** отчёт Developer'а по TASK-006/TASK-007/TASK-008 — эскалации №1…№3 и наблюдение о составе экспортов.
**Решение оркестратора:** ACCEPT всех трёх эскалаций как **дефектов документации**, а не как запросов на изменение архитектуры. Ни одно архитектурное решение не пересмотрено; новых ADR, файлов и разделов не создано. Реализация Волны 3 принята без изменений кода.
**Дата:** 2026-11-12. **Характер:** одно дополнение нормативного перечня + три ретро-правки в `02`/плане, зафиксированные как решения **Р-25…Р-28** (Приложение C плана).

| # | Где | Было | Стало | Основание |
|---|---|---|---|---|
| 1 | §8.1, строка `modules/targetSorting.js` | Нормативный набор экспортов — 15 имён, **без `KIND_ORDER`** | 16 имён, `KIND_ORDER` включён (**Р-28**) | §9.5 использует `KIND_ORDER[String(t?.kind)] ?? KIND_ORDER.ws` как константу модуля, а AR-06 сделал значение fallback частью нормы. TASK-008 п.1 и AC-4 требуют экспорта; без него §8.1 противоречил §9.5 |
| 2 | план: TASK-006 п.1, п.6; TASK-009 (таблица маппинга исключений) | `InvalidSectionOrderError` | **`SectionOrderInvalidError`** (**Р-25**) | Этот документ (§6.1 — объявление класса и таблица маппинга в HTTP-коды, §6.4 — 2 вхождения в телах `reorder_sections`) и `06-architecture-review.md` (2 вхождения) единообразно дают `SectionOrderInvalidError` — всего 7; расхождение было только в плане (3 вхождения). Архитектура — приоритетный источник. ⚠ Критично для TASK-009: `except crud.SectionOrderInvalidError`, иначе `AttributeError` в рантайме на 422-ветке reorder |
| 3 | `02 §15.7` строка 2 и §15.10 шаг 11 | `sortGroupItems(items, sort, lang)` | **`sortGroupItems(items, key, dir, lang)`** (**Р-27**) | §9.3 (объявление), §9.7 (вызов `sortGroupItems(g.items, state.targetsSort.key, state.targetsSort.dir, currentLang())`) и §13.2 ND-п.5 (`sortGroupItems(arr, null, "asc", "ru")` → идентичность) задают 4 параметра. С 3-параметрной формой обязательный тест ND-п.5 невыполним |
| 4 | `02 §15.7` | `compareTargets … по §9.6`; `targetSorting.test.mjs` — **SHOULD** | `по §9.5`; **MUST** (12 кейсов ND-п.1…п.12) | §9.6 — цикл состояний заголовка и `ariaSortValue`, компаратор описан в §9.5. Статус SHOULD устарел: §13.2 задаёт 22 обязательных node-кейса, они входят в критерий готовности AWP-07 и в гейт волны |

**Отдельно рассмотрено и ОТКЛОНЕНО:** трактовка AR-02 как количественного ограничения на число `-` строк в `git diff --numstat`. Нормативные 8 правил §2.2 **качественные** и числовых порогов не задают; при этом AC-1/3/4/5 TASK-007 и §8.4.2 (AR-03) прямо **требуют** изменить предсуществующие закоммиченные строки (`#targetsPanel: grid gap-4 → space-y-4`, `#confirmOverlay: z-index 100 → 110` + `role`/`aria-modal`/`aria-labelledby`, `#confirmBox .msg`, `#toasts`), что технически даёт пары `-`/`+`. Факт после Волны 3: `index.html` **102 / 6**, из 6 удалений **ни одно не принадлежит работе владельца** (5 — строки HEAD, изменённые по AC самой задачи; 1 — собственное удаление владельца `?v=11` → `?v=12`, сохранено); `app.js` **20 / 0**; все артефакты changelog-фичи присутствуют в diff **только как `+`**. Критерий переформулирован как содержательный (**Р-26**) и в таком виде применяется к TASK-016/018/019, которые тоже правят `index.html`.

**Не изменялось:** DDL §3.2, API §4, §6 (слой данных — реализация совпала с нормой по сигнатурам и алгоритмам), §8.4.1/§8.4.2 (sticky и стек z-index подтверждены фактически: `#confirmOverlay` 110, `#changelogOverlay` 100, mass panel 10), §9.1…§9.8, §13.1 (30 pytest), §13.2 (22 node), §13.3 (20 ручных), AWP-01…AWP-15, TSM-001…TSM-012, инварианты И-1…И-14, §18.1…§18.3.

**Измерено оркестратором после Волны 3:** `TESTING=1 make test` → **355 passed**; `make test-js` → **41 passed** (29 базовых + 12 ND-п.1…п.12); `make lint` → чисто (`All checks passed!`, 38 files formatted, mypy 16 source files).

### 18.5 Правки по факту исполнения ВОЛНЫ 4 (шестой проход, точечный)

**Источник:** отчёт Developer'а по TASK-009/TASK-010 — эскалации АД-1 и АД-2, плюс два расхождения счётчиков.
**Решение оркестратора:** обе эскалации приняты как **дефекты документации**. АД-1 требует **точечной правки кода** (`sectionErrorKey` + ND-п.20) — единственное изменение реализации за Волну 4; оно назначено решением **Р-29** и выполнено до старта TASK-014. АД-2 решено ретро-правкой документов (**Р-30**), код Волны 4 не меняется. Ни одно архитектурное решение не пересмотрено; новых ADR, файлов и разделов не создано.
**Правка Р-29 применена оркестратором самостоятельно** (а не делегирована): при её подготовке в коде найден связанный дефект **Р-33**, требующий понимания обеих норм одновременно. Объём — 6 строк в `targetsCore.js` плюс утверждения ND-п.19/п.20; гейт после правки — **367 / 51 / чисто**.
**Дата:** 2026-11-12. Зафиксировано как решения **Р-29…Р-33** (Приложение C плана).

| # | Где | Было | Стало | Основание |
|---|---|---|---|---|
| 1 (**Р-29**) | §13.2 ND-п.20, §8.1 (`sectionErrorKey`); план TASK-010 п.6; код `targetsCore.js` | `422 → targets.section.invalid`, `409 → targets.section.duplicate`, `404 → targets.section.notFound`, прочее → `common.error` | `409 → targets.section.errDuplicate`; `422 → targets.section.errEmptyName`; **все прочие статусы → `null`** (вызывающий код показывает `err.message` через существующий `api()`) | **Проверено grep'ом: ни один из четырёх прежних ключей в `backend/static/modules/i18n.js` НЕ присутствует** (0 совпадений на каждый). Словарь из **75 ключей × 2** утверждён `01 §11` (68) + `02 §13.2` (K1…K7), реализован в Волне 1 и **заперт** проходящим PY-п.28 (`test_i18n_key_parity`). Вариант «добавить 4 ключа» отклонён: ломает утверждённый счётчик и PY-п.28, требует правки сданной Волны 1 и создаёт смысловой дубль `errDuplicate`/`duplicate` (нарушение AC-61). Вариант «оставить как есть» отклонён: `t()` вернул бы **сырой ключ** на экран (нарушение NFR-5). `02 §4.3` — UX-норматив по текстам ошибок — предписывает для 409 `errDuplicate`, а для непредвиденных ошибок `e.message`; именно это и реализовано. ⚠ **Первая формулировка Р-29 была шире и исправлена до применения:** «все прочие статусы, **включая 422** → `null`» на достижимом пути вывело бы сырой `detail` `section name is invalid`, что прямо запрещено строкой «error: 422 от сервера» той же `02 §4.3`. Поэтому 422 выделен в отдельную ветку со своим ключом |
| 2 (**Р-30**) | §9.7 (вызов в псевдокоде `renderTargetsTable` и объявление функции); `02 §15.5.3`, `02 §15.10` шаг 10 | `groupTargetsBySection(targets, sections, noneLabel)` — 3 параметра, сортировка **снаружи** | **`groupTargetsBySection(targets, sections, sort, lang)`** — 4 параметра, сортировка **внутри**; `noneLabel` не вводится | В документах сосуществовали **четыре** несовместимые формы (2 параметра в `02 §15.5.3`/§15.10 шаг 10, 3 в §9.7, 4 в плане TASK-010 п.7). §13.2 ND-п.13 требует утверждать «внутри группы при **`key = null`** — исходный порядок», что непроверяемо, если функция не получает ключ сортировки. Прецедент — **Р-27** (`sortGroupItems`: 3 параметра → 4 по той же причине). Дополнительно снято внутреннее противоречие §9.7: строка «`name: null` — чтобы чистая функция не зависела от i18n» несовместима с параметром `noneLabel` в той же норме |
| 3 (**Р-31**) | Базовая линия в плане | Ожидание после Волны 4 — **366** pytest; финал — **372** | **367** pytest; финал — **373** | §13.1 п.27 объявляет в одной строке таблицы **две** тест-функции (`test_sections_require_auth` **+** `test_auth_exempt_prefixes_unchanged`), то есть 30 нормативных пунктов ≠ 30 функций. Факт измерен: 355 + 12 = **367** |
| 4 (**Р-32**) | Критерий AR-02 для `backend/app/routers/settings.py` | «`-` обязан остаться **0**» | Критерий **содержательный**: среди `-` строк нет ни одной принадлежащей работе владельца | Пункт 5 TASK-009 требует обернуть вызовы `crud.create_setting` / `crud.update_setting` в `try/except crud.SectionNotFoundError`. Python требует увеличить отступ оборачиваемых операторов, поэтому git трактует смену отступа как пару `-`/`+`. Получить `-` = 0 при обёртке в `try` **невозможно**. Факт: numstat **25 / 2**, обе `-` строки — собственные операторы фичи Волны 2, перенесённые в `try:` без изменения семантики; все 11 `+` строк владельца сохранены |
| 5 (**Р-33**) | Код `targetsCore.js` (ветка управляющих символов в `validateSectionName`); §13.2 ND-п.19 | Ветка возвращала `sectionErrorKey(422)` — локальная предпроверка имени была **связана** с классификатором серверных ответов | Ветка возвращает **литерал** `targets.section.errEmptyName`; ND-п.19 дополнен утверждениями на точное значение ключа для `\x1b` и `\x7f` | Дефект найден оркестратором при применении Р-29, **до** правки классификатора. Если бы связность была сохранена, то `422 → null` привело бы к тому, что `validateSectionName` начала бы возвращать `errorKey: null` для управляющих символов, то есть **клиентская проверка К-5 молча отключилась** бы: имя с `U+0000` ушло бы на сервер, где PostgreSQL не может его сохранить (это и есть обоснование К-5), а запрос завершился бы необработанной ошибкой. Порядок веток сохранён: он зеркалит серверный `crud.validate_section_name` (пустое/слишком длинное → управляющие символы), поэтому объединять ветки 1 и 3 **нельзя** — имя, одновременно длиннее 60 и содержащее управляющий символ, обязано давать `errTooLong`, а не `errEmptyName` |

**Подтверждено фактически и НЕ изменялось:** `main.py` numstat **47 / 2** — точно по прогнозу Р-26; `-` строка владельца (комментарий «Пути, не требующие аутентификации…») на месте; `_AUTH_EXEMPT_PREFIXES` = **8 записей** без изменений, подстроки `section` нет (И-8, AC-29); все 6 артефактов changelog-фичи в `main.py` целы; `services.py` отсутствует в diff (И-3); `index.html` 102/6, `app.js` 20/0, `state.js` 27/3, `i18n.js` 181/2 — без изменений. Порядок маршрутов `03 §4.1` реализован дословно (`reorder` объявлен раньше `{section_id}`, PY-п.15 зелёный); `PUT /api/sections/reorder` → 200 (AR-11); `detail` во всех доменных ошибках — строка (К-1); `response_model` не добавлен (AR-04); батч-эндпоинтов нет (TSM-002). Имя исключения — **`SectionOrderInvalidError`** (Р-25 подтверждён: `InvalidSectionOrderError` отсутствует во всём `backend/`).

**Измерено оркестратором после Волны 4:** `TESTING=1 make test` → **367 passed**; `make test-js` → **51 passed** (полный нормативный набор фичи: 12 + 10 + 29 существующих); `make lint` → чисто (`All checks passed!`, 39 files formatted, mypy 17 source files).

**Повторный прогон после применения Р-29/Р-33 в коде:** те же счётчики — **367 / 51 / чисто**. Число тест-функций не изменилось (правка затронула утверждения внутри существующих `validateSectionName` и `sectionErrorKey maps status to i18n key`), поэтому **51 остаётся ожидаемым значением `make test-js` до конца проекта**: все 22 нормативных node-кейса ND-п.1…п.22 уже поставлены. Связность устранена: `sectionErrorKey` упоминается в `targetsCore.js` только в собственном объявлении и в комментарии.

### 18.6 Правки по факту исполнения ВОЛНЫ 5 (седьмой проход, точечный)

**Источник:** отчёт Developer'а по TASK-011/TASK-012/TASK-013 — одна блокирующая эскалация (PY-п.12) плюс наблюдения О-1…О-3 и Н-1…Н-3.
**Решение оркестратора:** блокирующая эскалация признана **дефектом продуктового кода Волны 3**, а не дефектом теста: план TASK-011 («Ограничения и запреты») прямо предписывает «Если PY-п.12 падает — это дефект ретрая в `create_section` (TASK-006), исправлять нужно **там**, а не ослаблять тест». Исправление назначено решением **Р-34** и применено оркестратором самостоятельно (одна константа). О-1…О-3 признаны **дефектами документации**: код Волны 5 соответствует требованиям `01`/`02`, расходились только таблицы сигнатур и состояний (**Р-35**, **Р-36**). Н-2/Н-3 — рассинхрон цитируемых имён тестов в §7 (**Р-37**, **Р-38**). **Ни одно архитектурное решение не пересмотрено:** TSM-010 остаётся ACCEPTED в составе «уникальный индекс + ограниченный ретрай», новых ADR, файлов и разделов не создано.
**Дата:** 2026-11-12. Зафиксировано как решения **Р-34…Р-38** (Приложение C плана).

| # | Где | Было | Стало | Основание |
|---|---|---|---|---|
| 1 (**Р-34**) | Код `crud.py` (`_SECTION_INSERT_ATTEMPTS`); §6.2, §6.4 (пояснение про недостижимую строку); `04 TSM-010` §Решение п.2 и §Последствия | `_SECTION_INSERT_ATTEMPTS = 2` («повторяет **один раз**») | `_SECTION_INSERT_ATTEMPTS = 8` | Нормативный PY-п.12 (§13.1, 5 одновременных созданий) падал **детерминированно**: независимо воспроизведено оркестратором 3/3 и измерено Developer'ом — **16 провалов из 20** запусков при `attempts=2`, 0 из 20 при `attempts=8`. **Вывод достаточности, а не подбор эмпирического числа:** каждый раунд ретрая гарантирует победу ровно одного INSERT (`uq_sections_order` сериализует конкурентов, а `UniqueViolationError` поднимается только после коммита победителя, поэтому пересчитанный `MAX(order_index)+1` обязательно включает его строку) ⇒ `K` одновременных созданий сходятся не более чем за `K` попыток ⇒ условие достаточности **`attempts ≥ K`**. Значение `8` = нормативный предел клиентской конкурентности `allSettledLimited(tasks, 8)` (§8.7), сам выведенный из `asyncpg max_size=10`; при `K > 8` запросы упираются в пул, то есть сценарий недостижим в рамках одного клиента. **Отклонено:** (а) `pg_advisory_xact_lock` — пересматривает ACCEPTED-решение TSM-010 и повторяет отклонённую альтернативу I; (б) «всегда вызывать `_compact_order_index`» — отклонённая альтернатива G, к тому же тоже гонкая; (в) ослабить тест до 2 клиентов — прямо запрещено планом TASK-011 и сняло бы проверку BR-22/И-13. Побочная проверка: trailing-`raise` остаётся недостижимым, поэтому 500 не подменяется на 422 |
| 2 (**Р-35**) | План TASK-013 п.1, строка 5 таблицы сигнатур | `deleteSection(id)`: `(id: number) => Promise<void>` | `(id: number) => Promise<{ok: boolean, released: number}>` | Строка плана была **единственным** местом с `void` против ~15 нормативных ссылок на `released`: `01:376` (таблица API — `200: {"ok": true, "released": <int>}`), `01:382`, `01:325` (FR-S-11), `01:901` (**PD-03** — DECISION), `02:468-469` (выбор toast `deletedReleased` с `{count}` против `deletedEmpty`), `02:1451`, `02:1611`, `02:1756-1757` (i18n-ключи), §4.1 (ответ `{"ok": true, "released": 3}`), §5.1 (`SectionDeleteResult.released: int`), §6.3 п.2 («`delete_section` возвращает `int`, а не `bool`. Число нужно для `released` … и для выбора текста toast»), §13.1 PY-п.8, §14.1 AWP-13 («показывает `released` в toast»). При сигнатуре `void` нормативный выбор текста toast **нереализуем**. Сервер уже возвращает тело (`routers/sections.py`), `api()` его разбирает — транспорт обязан его передать |
| 3 (**Р-36**) | §8.1 (колонка «Импорты» для `modules/sections.js`); §8.3 (колонка «Кто пишет» для `state.sections`) | Импорты: `./api.js`, `./state.js`, `./targetsCore.js`. Пишет: `sections.loadSections()` | Импорты: **только `./api.js`**. Пишет: вызывающий код (`targets.js`) присваиванием результата `loadSections()` | Обе колонки противоречили нормативному потоку: §11.2 и `02 §15.5.2` шаги 5-6 помещают присваивание в `targets.js`, где три запроса вкладки собираются в `Promise.all` с **единой точкой отказа** (TSM-006: любая ошибка из трёх → `common.loadError`, частичная отрисовка запрещена). Если бы `loadSections()` писал в `state` сам, то при отклонении одного из трёх запросов состояние осталось бы **частично перезаписанным** — ровно то, что TSM-006 запрещает. Импорт `./targetsCore.js` не нужен (классификацией ошибки занимается вызывающий код), `./state.js` — тем более (оба чистых хелпера `sectionById`/`sectionNameById` принимают список параметром). Сохранение transport-only роли — условие К-6 и ацикличности §8.2 |
| 4 (**Р-37**) | §7, строка **И-10** (колонка «КАКОЙ тест подтверждает») | `test_list_sections_returns_empty_array` | `test_list_sections_shape_and_order` (§13.1, **п.4**) | Флаг **PR-08** закрыт по факту исполнения Волны 5. Теста с прежним именем нет и никогда не было в нормативном списке §13.1 (30 кейсов), но требуемое утверждение **существует**: PY-п.4 начинается с `assert (await client.get("/api/sections")).json() == []` и его собственный комментарий гласит «Пустая БД — всегда МАССИВ, а не null: AC-3/BR-20 опираются на `[]`». То есть расхождение было **только в имени**, а не в покрытии. Вариант PR-08 «убрать pytest-ссылку и подтвердить И-10 лишь ручной MN-п.1» отклонён как ослабляющий проверяемость: автоматическое утверждение `[]` уже поставлено, и его следует цитировать. Значение для QA: карта «инвариант → тест» в §7 теперь полностью разрешима в существующие имена |
| 5 (**Р-38**) | §7, строки **И-2**, **И-6**, **И-9**, **И-12** (колонка «КАКОЙ тест подтверждает») | `bucketMassResults maps 409 to blocked`; `formatNames`; `diffDraft`; `allSettledLimited does not reject on failure` | `bucketMassResults classifies by status`; `formatNames uses injected t and no concatenation`; `diffDraft and movedOrder`; `allSettledLimited never rejects` | Имена в §7 разошлись с **нормативными** именами §13.2 ND-п.13…п.22, которые и поставлены в `targetsCore.test.mjs` (проверено grep'ом по фактическим `test("…")`). Два имени были вымышленными полностью (`…does not reject on failure`, `…maps 409 to blocked`), два — усечёнными префиксами. Дефект редакционный (норма не меняется), но материальный для QA: поиск по имени `node --test --test-name-pattern` с прежней строкой дал бы **0 совпадений**, то есть молча «подтвердил» бы отсутствие покрытия И-2/И-12 |

**Инцидент Н-1 (внешний, не связан с фичей) и его устранение.** В ходе Волны 5 расширение IDE `ms-python.autopep8` (два процесса LSP) пакетно переформатировало **8 Python-файлов**, из-за чего `make lint` начал падать с «8 files would be reformatted». Форматирование возвращено к каноническому `ruff format`. В `backend/app/main.py` остался один след: trailing-комментарий владельца `# backend/ (локально) или /app (Docker)` был оторван от строки `_APP_DIR = …` и превращён в отдельную висячую строку, что давало numstat **48 / 2** вместо документированного Р-26 прогноза **47 / 2**. Первоначальный текст восстановлен **не по догадке**, а из снимков локальной истории IDE (`User/History/2fa6dfe3/`): снимок `fqEq.py` (последняя осознанная правка, «Agent Editing») против снимка `Q2tk.py` (14:21:46 — момент вмешательства autopep8). Файл снова **байт-в-байт** совпадает с `fqEq.py`, numstat вернулся к **47 / 2**, `make lint` чист. ⚠ **Требует внимания владельца:** autopep8 продолжает работать в IDE и может повторно ломать `ruff`-форматирование; рекомендуется отключить `ms-python.autopep8` в этом репозитории (канонический форматтер здесь — `ruff format`, см. `Makefile` и `.pre-commit-config.yaml`).

**Подтверждено фактически и НЕ изменялось:** AR-02 — все файлы владельца в сохранности: `main.py` **47 / 2** (ровно по Р-26; обе `-` строки ожидаемые, все 6 артефактов changelog-фичи целы, `_AUTH_EXEMPT_PREFIXES` = 8 записей без подстроки `section`), `settings.py` **25 / 2** (по Р-32), `index.html` **102 / 6**, `app.js` **20 / 0**, `state.js` **27 / 3**, `i18n.js` **181 / 2**; `services.py` **отсутствует в diff** (И-3, подтверждён PY-п.26). Барьер защиты от потери данных не ослаблен, а **усилен**: `Makefile` только добавляет цель `test-js` и имя в `.PHONY`; `CLEANUP_TABLES` добавляет `"sections"` **после** `"settings"` (корректный порядок FK); `test_db_guard.py` переведён с `set(...) ==` на точное сравнение кортежа плюс новое утверждение о порядке. `sections.js`: ровно **один** `import` (`./api.js`), **8** экспортов, 0 вхождений `toast`/`loadTargetsView`/`moveSection`/`window`/`document`, `node --check` проходит. Новые pytest-кейсы **сверх нормативных 30 не добавлены** (запрет TASK-012 AC-5): `test_sections.py` содержит 29 функций в 13 классах, все имена — из §13.1.

**Измерено оркестратором после Волны 5 (после применения Р-34 и восстановления `main.py`):** `TESTING=1 make test` → **373 passed** (ровно финальный гейт Р-31, достигнут на 5 волн раньше срока — оставшиеся волны тестов не добавляют); `make test-js` → **51 passed**; `make lint` → чисто (`All checks passed!`, 39 files already formatted, mypy 17 source files). PY-п.12 прогнан **20 раз подряд: 20/20 зелёных**.

### 18.7 Правки по факту исполнения ВОЛНЫ 6 (восьмой проход, точечный)

**Источник:** независимая верификация TASK-014 оркестратором. Отчёт Developer'а по Волне 6 **не был получен** (сбой доставки результата субагента при исчерпании квоты — `error code 112`), при этом сам код был написан: `backend/static/modules/targets.js` вырос с 283 до 616 строк. Поэтому оркестратор верифицировал результат **сам**, полностью: статически (diff против `git show HEAD:`) и **в настоящем Chrome через CDP** (43 утверждения, harness `.qa_tmp/wave6_gate.py`).
**Решение оркестратора:** найдено **6 дефектов разметки чекбоксов** (Д-1…Д-6) — все являются отступлением от уже утверждённых норм `02 §7.1/§7.2/§7.3` и исправлены в коде. Новое решение потребовалось только для одного расхождения между `02` и `03` (**Р-39**). Ни одно архитектурное решение не пересмотрено, новых ADR, файлов и разделов не создано; граница Р-19 соблюдена.
**Дата:** 2026-11-12. Зафиксировано как решение **Р-39** (Приложение C плана).

| # | Где | Было | Стало | Основание |
|---|---|---|---|---|
| Д-1 | `targetRow()`, `<tr>` строки цели | `<tr>` без идентификатора цели | `tr.setAttribute("data-socket", socket)` | `02 §7.5` шаг 2 — **единственный нормативный алгоритм `syncSelectionUI()`** — обходит именно `tr[data-socket]`. Без атрибута TASK-016 не смог бы ни включать `.tgt-selected`, ни синхронизировать `input[data-select].checked` без полной перерисовки, что прямо запрещено §7.5 («Клик по чекбоксу MUST NOT вызывать `loadTargetsView()`»). Атрибут ставится **только** на строки целей: `tr.grp-head` и `tr.grp-empty` его не имеют и `.tgt-selected` никогда не получают (§7.4) |
| Д-2 | `targetRow()`, чекбокс строки | `data-select-row="{socket}"` | `data-select="{socket}"` | Имя `data-select-row` **не встречается ни в одном документе** (проверено grep'ом по `docs/`); нормативное имя — `data-select` (8 вхождений в `02`: §7.1:893, §7.1:909, §7.5:982, §15.x:1536, 1557, 1596, 1636, 1646). `02 §7.1:909` дополнительно фиксирует, что обработчик вешается на `change` конкретного `input[data-select]` (FR-M-2: клик по строке вне чекбокса MUST NOT менять выбор) |
| Д-3 | `renderTargetsTable()`, `<th>` чекбокса «выбрать все» | `<input data-select-all>` без `id` | `<input id="tgtSelectAll" data-select-all>` | **Р-39** (см. ниже): `02` обращается к элементу по `#tgtSelectAll` в 10 местах, `03 §8.4` задаёт `data-select-all`; корректны оба атрибута одновременно |
| Д-4 | классы всех трёх чекбоксов | `rounded border-edge` | `accent-emerald-500` (строка и «выбрать все»); `accent-emerald-500 shrink-0 disabled:opacity-40 disabled:cursor-not-allowed` (группа) | `02 §7.1` (таблица, строка «Класс чекбокса»): «**Дословно** как у всех существующих чекбоксов продукта (`#fltChanged`, `.rule-select-all`, `.gen-all-chk`). Новый визуальный стиль чекбокса был бы дефектом согласованности». Проверено фактически: `index.html:245`, `:346`, `:397` — все три существующих чекбокса имеют `class="accent-emerald-500"`. `shrink-0` и `disabled:*` — дословно из `02 §7.3` |
| Д-5 | обёртка чекбоксов строки и «выбрать все» | `<input>` прямо в `<td>`/`<th>` | `<label class="flex items-center justify-center w-8 h-7 -my-1 cursor-pointer" title="…">` вокруг **только** чекбокса | `02 §7.1` (строка «Обёртка `<label>`») и §7.2 (блок кода): нативный чекбокс ≈13px — меньше минимального touch-таргета, `<label>` расширяет зону до 32×28px; `-my-1` компенсирует высоту, чтобы ячейка не стала выше. Существенно: `<label>` оборачивает **только** чекбокс, а не всю строку, иначе нарушается FR-M-2 |
| Д-6 | `<th>` чекбокса «выбрать все»; чекбокс пустой группы | `<th class="w-8 px-3 py-2.5">` без `scope`; групповой чекбокс всегда активен | `<th class="px-3 py-2.5 w-8" scope="col">`; `disabled` при `group.items.length === 0` | `02 §7.2` (блок кода, строка 914) задаёт `<th class="px-3 py-2.5 w-8" scope="col">`; §7.x строка 1338 прямо оговаривает: «`scope="col"` добавляется ко всем `<th>` … Существующий код его не имеет; добавление улучшает семантику таблицы **без визуальных изменений**». `disabled` для пустой группы — AC-47 и §7.3 («Пустая группа: `checked = false`, `indeterminate = false`, `disabled = true` + классы `disabled:opacity-40 disabled:cursor-not-allowed`); это **структура**, вычисляемая из входных данных рендера, поэтому относится к Волне 6, а не к поведению TASK-016 |

**Р-39 (единственное новое решение).** `02 §7.2` и ещё 9 мест `02` (§7.5 шаг 4, §8.6, §15.10 шаг 11, §15.x tab-order и a11y-таблица, §13.2) обращаются к чекбоксу «выбрать все» по **идентификатору** `#tgtSelectAll`, тогда как дерево DOM в §8.4 задаёт для него **атрибут** `data-select-all`. Требования не взаимоисключающие: элемент обязан иметь оба. **Отклонено** «выбрать одно»: отказ от `id` сломал бы нормативный возврат фокуса после «Снять выделение» (`02 §8.6`, §15.10 шаг 11) и шаг 4 `syncSelectionUI`; отказ от `data-select-all` разошёлся бы с архитектурным деревом §8.4. Правка §8.4 — редакционная (дерево дополнено упоминанием `#tgtSelectAll`), норма не изменена.

**Граница Р-19 подтверждена grep'ом и в рантайме:** в `targets.js` **0** обработчиков для `data-sec-up/down/rename/delete/addtarget`, `data-select*`, `data-drag-handle`; **0** вхождений `draggable`/`dragstart`/`dragover`/`drop`; **0** вхождений `aria-sort`/`data-sort`/`sortKey` (сортировка — TASK-015); `syncSelectionUI()` остаётся **заглушкой** с комментарием-указанием на TASK-016. Волна 6 поставила структуру и не залезла в чужие волны.

**Совместимость содержимого ячеек (перечислимый критерий BR-20/PR-02) проверена diff'ом против `git show HEAD:backend/static/modules/targets.js`, а не скриншотом** (план прямо называет скриншот-дифф иллюстрацией, а не критерием). Результат: шаблон строки отличается **тремя** интерполяциями — `${checkboxTd}` (новая первая колонка, разрешена `02 §2.3` п.2) и `${dragHandle}` + `${sectionTd}`, которые при 0 секций являются **пустыми строками**. Все прочие ячейки (badge имени, badge «демо», warn-badge `⚠` с native `title`, метка «⏸ подмена отключена», inline-`<input>`, `<select>` метода или `—`, счётчик правил, 4 кнопки) — **байт-в-байт**. Строки пустого состояния (`empty.noTargets` + `empty.noTargetsHint`) и панели ошибки (`common.loadError` + `common.retry`) совпадают с HEAD **полностью**. Отличия `02 §2.3` п.1 (кнопка «+ Секция»), п.3 (`<button>`-заголовки сортировки) и п.4 (`#massPanel`) в Волне 6 **отсутствуют** — они принадлежат TASK-018/015/016, что соответствует Р-19.

**Рантайм-гейт Волны 6 пройден в headless Chrome (CDP): 43/43 утверждения.** Ключевые факты:
- **MN-п.1** (0 секций, 4 цели): `thead th` = **7**; тексты заголовков = `['', Тип, Название, URL содержит, Метод, Правил, Действия]` — `☐` первой, 6 прежних в прежнем порядке; `<tbody>` = **1**; `tr.grp-head` = **0**; `[data-drag-handle]` = **0**; `select[data-section]` = **0**; `<td>` в каждой из 4 строк = **7**; порядок строк = `alpha, bravo, charlie, delta` (`ORDER BY socket`).
- **Разметка чекбоксов** (после Д-1…Д-6, снято с живого DOM): `#tgtSelectAll` — `class="accent-emerald-500"`, `data-select-all`, внутри `<label class="flex items-center justify-center w-8 h-7 -my-1 cursor-pointer">` с `title`/`aria-label` «Выбрать все цели», `<th class="px-3 py-2.5 w-8" scope="col">`; чекбокс строки — `input[data-select]` × 4, `accent-emerald-500`, `<label>`-обёртка, `<td class="px-3 py-2.5 align-top w-8">`; `tr[data-socket]` × 4.
- **MN-п.2** (секция «Майнеры» создана через `POST /api/sections`): `thead th` = **8**; порядок `<tbody>` = `['Майнеры', 'Без секции']` — «Без секции» **последняя**; `tr.grp-head` = 2; `select[data-section]` = 4; `[data-drag-handle]` = 4; `<td>` = 8 во всех строках; у «Без секции» `data-section-id=""` и **0 кнопок** ↑↓✎✕+ (§8.4); чекбокс пустой группы «Майнеры» — `disabled: true` + строка `tr.grp-empty` (AC-47).
- **MN-п.15** (перехвачен `fetch` на `/api/sections`): частичная отрисовка **отсутствует** (`table` = null, `tr` = 0), показаны `common.loadError` («Ошибка загрузки: Failed to fetch») и кнопка `common.retry`; в консоли **ровно одна** ошибка, а не три — `SectionApiError: Failed to fetch at send (sections.js:65) at async Promise.all (index 2) at async loadTargetsView (targets.js:548)`, что напрямую подтверждает TSM-006 (единая точка отказа); после `retry` при живом backend вкладка отрисована полностью (`th` = 8).
- **MN-п.19 (1)-(3)** (AR-09, кросс-вкладочная регрессия): `#fltSocket` = 5 option (4 цели + «Все цели»), `#ruleSocket` = 4, `#msgSocket` = 5; `#trafficRail` содержит 5 дочерних узлов — эффект (6) `window.renderTrafficRail()` отработал; переход на «Правила» открыл вкладку на корректной цели. Подпункт (4) не проверялся — по **PR-06** он перенесён в TASK-018.
- При штатном рендере — **0** `console.error`, **0** `Runtime.exceptionThrown`, **0** записей `Log.entryAdded` уровня error; **0** одинарных кавычек в атрибутах (BR-19); **0** сырых i18n-ключей на экране (NFR-5): из **45** ключей, используемых в `targets.js`, отсутствуют в словаре **0**.
- Пустое состояние проверено отдельным диагностическим прогоном: при 0 целей панель показывает `empty.noTargets` («Целей пока нет») + `empty.noTargetsHint` — разметка совпадает с HEAD.

**Инцидент Н-4 (среда, не продукт).** Первый прогон браузерного гейта вернул **все нули** (`th` = 0, `#fltSocket` = 1). Причина не в коде: между сидированием целей и прогоном был выполнен `TESTING=1 make test`, а `conftest.CLEANUP_TABLES` очищает `settings` и `sections` в БД `app_test` — вкладка корректно отрисовала **пустое состояние**. Вывод для QA (a11): сидировать данные **после** последнего прогона pytest либо использовать отдельную БД; harness `.qa_tmp/wave6_gate.py` теперь сидирует БД сам и идемпотентен.

**Инцидент Н-5 (инструментарий).** Headless Chrome **не запускается** из-под sandbox'а агента: `sandbox_extension_issue_file_to_process failed … Operation not permitted`, `bootstrap_check_in … Permission denied (1100)`, FATAL `base/apple/mach_port_rendezvous_mac.cc:159`. Требуется запуск вне sandbox'а. Дополнительно: `localStorage` недоступен на `about:blank` (opaque origin) — перед установкой `wti_tab` необходимо перейти на origin приложения. Оба факта учтены в harness.

**Инцидент Н-6 (среда владельца, КРИТИЧЕСКИЙ, требует действия владельца).** В ходе Волны 6 Docker Desktop **остановился из-за нехватки места на диске**: в `com.docker.virtualization.log` зафиксировано `no space left on device` при записи `log/vm/console.log`, затем `VM has stopped gracefully`; `electron-2026-11-12.log` — `errno: -28, code: 'ENOSPC'`. Хостовый `com.docker.backend` при этом **заклинил** (бесконечный цикл `ipc … GET /ping: context deadline exceeded`), из-за чего любая команда `docker` **висла навсегда**, а не возвращала ошибку. Следствие: PostgreSQL (контейнер `wsi-postgres`, хост-порт 5432) стал недоступен, и `TESTING=1 make test` падал с «Не удалось подготовить тестовую БД `app_test`: [Errno 61] Connect call failed». Восстановлено оркестратором: принудительный перезапуск процессов Docker Desktop + `open -a Docker` (демон поднялся за ~10 с), контейнер `wsi-postgres` стартовал сам (`restart: unless-stopped`) и стал `healthy`; гейт повторно зелёный (373 / 51 / чисто). **Данные не потеряны** (том `pg-data` на диске, ВМ была остановлена graceful). ⚠ **Диск заполнен на 99%: 194Gi занято из 228Gi, свободно 2.7Gi**; `Docker.raw` занимает 25G. Оркестратор **сознательно не удалял** файлы владельца. **Требуется действие владельца:** освободить место (иначе ВМ Docker будет падать повторно, в т.ч. посреди прогонов QA), например `docker system prune -a --volumes` после ревизии неиспользуемых образов/томов и очистка `~/Library/Caches`. Для QA (a11): перед прогоном **обязательно** проверять доступность 5432 (`nc -z 127.0.0.1 5432`) и не интерпретировать «Connect call failed» как дефект продукта.

**Подтверждено фактически и НЕ изменялось:** `fetchTargets()` содержит **все 6** побочных эффектов в нормативном порядке §11.2 и **не** имеет `try/catch`; `loadTargets()` — тонкая обёртка; три запроса идут **параллельно** одним `Promise.all`. `02 §15.5.2` шаги 1-16 реализованы дословно, включая `captureDrafts()` **до** `innerHTML = ""` (шаг 3) и `restoreDrafts()` **после** рендера (шаг 13). Требование §8.4 «не вызывать `appendChild` в цикле по строкам внутри **уже присоединённого** `<tbody>`» выполнено: строки добавляются в ещё не присоединённый `<tbody>`, а `table.appendChild(tbody)` — после цикла. Порядок колонок `[☐] Тип | Название | URL содержит | Метод | Правил | Секция | Действия` (§8.4, UX §15.11 п.4) соблюдён. **AR-02:** `targets.js` **456 / 115**, и **ни одна** из 115 `-` строк не относится к changelog-фиче владельца (проверено grep'ом по `git diff -U0`); `CHANGELOG.md` и `modules/changelog.js` — **untracked**, не затронуты; `index.html` **102 / 6** и `app.js` **20 / 0** в Волне 6 **не правились** (прогноз оркестратора подтвердился: `#targetsPanel` — пустой `<div>`, а `window.loadTargetsView` уже был зарегистрирован в `Object.assign`); `main.py` **47 / 2**, `settings.py` **25 / 2**, `state.js` **27 / 3**, `i18n.js` **181 / 2** — без изменений; `services.py` в diff **отсутствует** (И-3). Стек z-index (AR-03) не тронут: confirm 110 / changelog 100 / toasts 50 / header `z-20` / mass-panel 10.

**Измерено оркестратором после Волны 6:** `TESTING=1 make test` → **373 passed**; `make test-js` → **51 tests / 51 pass / 0 fail**; `make lint` → чисто (`All checks passed!`, 39 files already formatted, mypy 17 source files). Счётчики не изменились относительно Волны 5, как и предусмотрено планом: TASK-014 — UI-задача и новых автоматических тестов не добавляет (**Р-31**).

### 18.8 Правки по факту исполнения ВОЛНЫ 7 (девятый проход, точечный)

**Источник:** независимая верификация TASK-015 оркестратором. Как и в Волне 6, отчёт Developer'а **не получен** (исчерпание квоты субагентов — `error code 112`), поэтому TASK-015 реализован и верифицирован оркестратором самостоятельно: одна правка `backend/static/modules/targets.js` (8 замен, **+138 / −34**, файл 616 → **728** строк) и runtime-гейт в настоящем Chrome через CDP (**50 утверждений**, harness `.qa_tmp/wave7_gate.py`).
**Решение оркестратора:** новых архитектурных решений **не потребовалось** — весь порядок и состояние сортировки уже нормативно вынесены в `targetSorting.js` (15 экспортов) и `targetsCore.groupTargetsBySection` (Р-30). Зафиксированы **2 редакционные правки** (§8.3 и §8.2 — Р-40/Р-41), устраняющие несогласованность таблиц с уже принятыми решениями, и **1 методологический инцидент** (Н-7), критичный для QA. Ни один ADR не пересмотрен; новых файлов и разделов не создано; граница Р-19 соблюдена.
**Дата:** 2026-11-12. Зафиксировано как решения **Р-40**, **Р-41** (Приложение C плана).

| # | Где | Было | Стало | Основание |
|---|---|---|---|---|
| 1 (**Р-40**) | §8.3, строка `state.targetsSort` (колонки «Кто читает» и «Жизненный цикл») | Читает: «рендер (`sortGroupItems`)». Цикл: «инициализируется из `localStorage` при загрузке модуля (PD-10)» | Читает: «рендер (`groupTargetsBySection`, которая сортирует **внутри** — Р-30), `aria-sort`, `formatNames`». Цикл: «литерал `defaultSort()` в `state.js:25`; фактическое значение читается из `localStorage` вызовом `loadSort()` в `loadTargetsView` шаг 6 — **при каждом открытии вкладки** (TASK-015 п.6, PD-10)» | Обе колонки расходились с фактом и с уже принятыми решениями. **(а)** `sortGroupItems` в `targets.js` **не вызывается** и не должен: Р-30 (§9.7) зафиксировал, что 4-параметрная `groupTargetsBySection(targets, sections, sort, lang)` сортирует внутри группировки, а отдельный вызов избыточен; строка §8.3 осталась от ранней формы. **(б)** «при загрузке модуля» нереализуемо: §8.1 нормативно задаёт импорты `state.js` = **только `i18n`**, поэтому `loadSort()` из `targetSorting.js` там не вызывается; фактически `state.js:25` содержит литерал `{ key: null, dir: "asc" }`, что **в точности равно** `defaultSort()` — состояние безопасно инициализировано без импорта. Чтение при каждом открытии вкладки **строго сильнее** однократного чтения при загрузке модуля: оно подхватывает изменение, сделанное в другой вкладке браузера, и не зависит от порядка загрузки модулей. PD-10/AC-6 при этом выполнены и проверены в браузере: состояние переживает перезагрузку, легаси-запись без `v` принимается, мусор → `defaultSort()` |
| 2 (**Р-41**) | §8.2, строка глобала `targetsSortBy` | «**новый** … Публикуется **только** если используется inline-обработчик» | «**НЕ опубликован** (Волна 7): выбран предпочтительный вариант §8.2 — делегирование `click` на `<table>` + экспорт `onSortHeaderClick`» | Условная формулировка оставляла QA два взаимоисключающих ожидания. Факт: grep по `targets.js` даёт **0** вхождений `Object.assign(window` и **0** обращений к `window.targetsSortBy` — новых глобалов в Волне 7 нет, что соответствует архитектурному правилу §8.2 («все новые обработчики вешать через `addEventListener` … `window`-экспорты ограничить существующим `loadTargetsView`») и не ломает CSP. Обработчик вешается на `<button data-sort>`, а **не** на `<th>` — сознательно: `<th>` штатно не фокусируется Tab и не активируется Enter/Space, что нарушило бы FR-O-15 (проверено в гейте: обе клавиши активируют заголовок, все 4 кнопки достижимы Tab). Экспорт `onSortHeaderClick` — нормативный (§8.1) |

**Граница Р-19 подтверждена grep'ом и в рантайме.** Волна 7 добавила **только** сортировку. В `targets.js` по-прежнему: `syncSelectionUI()` — **заглушка** (поведение — TASK-016); разметка `data-sec-up/down/rename/delete/addtarget` присутствует, но **0** обработчиков (TASK-018); разметка `data-drag-handle` присутствует, но **0** вхождений `draggable`/`dragstart`/`dragover`/`drop` (TASK-019); `#massPanel` не создаётся (TASK-016, PR-05 — только динамически, `index.html` не правится).

**Дублирование логики исключено (перечислимый критерий).** grep по `targets.js`: `localeCompare`, `KIND_ORDER`, `compareStrings`, `compareSockets`, `compareTargets`, `sortGroupItems` — **0** вхождений в исполняемом коде (единственные совпадения — в комментариях со ссылкой на Р-30). Весь порядок живёт в `targetSorting.js`/`targetsCore.js`, как требуют NFR-6 и §8.1.

**Новая внутренняя функция `renderTargetsFromState(panel, focusSelector)` — не нарушение §8.1.** Шаги 9-15 из `02 §15.5.2` вынесены в приватный (не экспортируемый) хелпер, который `loadTargetsView` вызывает в конце. Причина: TASK-015 обязан перерисовывать таблицу **без единого сетевого запроса** (AC-5, PD-10), а дублирование семи шагов в двух местах неизбежно разошлось бы — в первую очередь по `captureDrafts`/`restoreDrafts` (ЛОВУШКА 4). Хелпер **не** входит в нормативный набор экспортов §8.1 и не добавляет глобалов; тот же путь перерисовки является целевым для TASK-016 (mass panel) и TASK-017 (`<select>` секции), что предотвращает появление третьей копии. §8.1 не правится: перечень в нём — **экспорты**, а многоточие в конце строки `targets.js` явно допускает внутренние функции.

**i18n: изменений не потребовалось (проверено, а не предположено).** Все **7** ключей `targets.sort.*` (`byKind`, `byName`, `byUrl`, `byStatus`, `ascMark`, `descMark`, `a11yName`) уже присутствуют в **живом** словаре `backend/static/modules/i18n.js` (ru 407-413, en 819-825), добавленном в Волне 3. Поэтому `i18n.js` в Волне 7 **не правился** (numstat остался **181 / 2**) и счётчик 75 ключей × 2 (PY-п.28) не изменился. ⚠ Напоминание для QA: `backend/static/i18n.js` — **мёртвый дубликат** (долг Д-3, план:243); проверять ключи надо в `modules/i18n.js`. `aria-label` собирается **одним** ключом `targets.sort.a11yName` с двумя параметрами (`{col}`, `{action}`), конкатенация строк в JS не используется (BR-21, UX §13.2 K1) — подтверждено снятым с DOM значением «Название — Сортировать по названию цели».

**Рантайм-гейт Волны 7 пройден в headless Chrome (CDP): 50/50 утверждений.** Сидирование: 6 целей × 2 секции («Майнеры» → «Бета» → «Без секции»), значения подобраны так, чтобы каждая сортировка давала порядок, **отличный** от серверного хотя бы в одной группе (иначе проверка вырождается в тавтологию). Ключевые факты:
- **Структура заголовков (UX §9.2/§9.3):** `<th>` = **8**; ровно **4** содержат `<button type="button" data-sort>` в порядке `kind, socket, url_match, status`, у всех 4 `<th scope="col">`; исходно `aria-sort="none"` и маркер **пуст**, при этом `<span class="inline-block w-3 text-center" aria-hidden="true">` **присутствует всегда** — иначе ширина колонки «прыгала» бы при активации; у несортируемых `☐`/Метод/Правил/Секция `aria-sort` **отсутствует** и кнопки нет.
- **И-11 (главное утверждение MN-п.9):** порядок `<tbody>` = `['Майнеры', 'Бета', 'Без секции']` **не изменился ни при одном** из трёх состояний и ни на одной из четырёх колонок — проверялось после каждого из 10 переключений. Сортировка применяется строго внутри групп.
- **Цикл из трёх состояний (§9.6):** клик 1 → `aria-sort="ascending"` + `▲` + `text-emerald-300` (остальные три — `none`, маркер пуст, `text-slate-500`); клик 2 → `descending` + `▼`; клик 3 → `none` у всех, маркеры пусты, а порядок строк **в точности серверный** (`ORDER BY socket`), а не «обратный». `aria-sort` и иконка соответствуют друг другу во всех трёх состояниях.
- **AC-5/PD-10 (0 запросов):** счётчик `Network.requestWillBeSent` с `/api/` в URL — **было 12 → стало 12** за три переключения сортировки. Перерисовка идёт исключительно из `state`.
- **Компараторы (§9.6):** AC-74 «Тип» asc → `http` раньше `ws` в каждой группе, desc → наоборот; AC-78 «Действия» asc → **запущенные** (`enabled=true`) раньше остановленных, desc → наоборот; «URL содержит» asc → пустая строка является наименьшим значением.
- **AC-76:** клик по другой колонке снимает маркер и `aria-sort` с прежней — активна ровно одна колонка.
- **AC-6/§9.8 (персистентность и отказоустойчивость):** `localStorage['wti_targets_sort'] === '{"v":1,"key":"socket","dir":"asc"}'`; до первого клика записи **нет**; после перезагрузки состояние и порядок секций сохраняются; **легаси**-запись `{"key":"socket","dir":"desc"}` без `v` принимается (неявная версия 1, буквально FR-O-14); `не-json`, `{"v":99,…}` и `{"v":1,"key":"hacked",…}` → `defaultSort()`, рендер не сломан (AC-82).
- **ЛОВУШКА 4 / FR-M-14:** несохранённый ввод в inline-`<input>` «URL содержит» (`/draft/alpha`) **пережил** перерисовку от клика по сортировке — `captureDrafts()` до `innerHTML = ""`, `restoreDrafts()` после рендера.
- **§12.4 п.4 (фокус):** после каждого переключения фокус возвращается на `button[data-sort="{key}"]`, включая активацию **с клавиатуры**.
- **Чистота:** **0** `console.error`, **0** `Runtime.exceptionThrown`, **0** записей `Log.entryAdded` уровня error за весь прогон; **0** одинарных кавычек в атрибутах (BR-19); **0** сырых i18n-ключей на экране (NFR-5) — из **50** ключей, используемых в `targets.js`, отсутствуют в словаре **0**.

**Инцидент Н-7 (инструментарий; ЛОЖНЫЙ FAIL продукта — критично для QA).** Первый прогон гейта дал 47/48: единственное падение — «FR-O-15: заголовок активируется Enter с клавиатуры». Причина **не в продукте**: CDP `Input.dispatchKeyEvent` с `type="keyDown"` **без параметра `text`** не порождает DOM-событие `keypress`, а Blink привязывает активацию `<button>` по Enter именно к `keypress`. Доказано отдельной диагностикой `.qa_tmp/wave7_kb_probe.py`, регистрировавшей **реальные** DOM-события на документе:

| Как диспатчили клавишу | DOM-события, порождённые Chrome | Результат |
|---|---|---|
| Enter: `keyDown`+`keyUp` **без `text`** | `keydown`, `keyup` — **без `keypress`, без `click`** | активации нет |
| Enter: `keyDown` **с `text="\r"`** + `keyUp` | `keydown → keypress → click → keyup` | `socket=ascending` ✅ |
| Enter: `rawKeyDown` + `char` + `keyUp` | `keydown → keypress → click → keyup` | `socket=ascending` ✅ |
| Space (`text=" "`) — контроль | `keydown → keypress → keyup → click` | `socket=ascending` ✅ |

Физическая клавиатура **всегда** порождает `keypress` для Enter, то есть вариант «без `text`» проверяет нажатие, которого в реальности не существует. Продукт соответствует HTML activation behavior; исправлен **harness** (`press_key()` обязан передавать `text`), после чего гейт дал 50/50 и дополнительно покрыл Space и достижимость Tab. **Указание QA (a11):** при проверке клавиатурной активации через CDP всегда передавать `text`; сообщение «Enter не работает» в автоматизации — сначала исключить Н-7, и только затем заводить дефект.

**Состояние среды на момент Волны 7:** Docker и `wsi-postgres` (5432) после восстановления по Н-6 работали штатно, гейт зелёный. Диск по-прежнему заполнен на **99%** (свободно 3.9Gi из 228Gi) — требование действия владельца из Н-6 **остаётся в силе**.

**Подтверждено фактически и НЕ изменялось:** `targetSorting.js` (184 строки, 15 экспортов, **0** импортов) и `targetsCore.js` в Волне 7 **не правились** — вся логика порядка была поставлена в Волнах 3-5 и покрыта 51 node-тестом. `fetchTargets()`/`loadTargets()`/`Promise.all` из трёх запросов (TSM-006) не тронуты. Порядок колонок `[☐] Тип | Название | URL содержит | Метод | Правил | Секция | Действия` (§8.4, UX §15.11 п.4) сохранён — сортировка добавлена ровно в 4 колонки, запрошенные владельцем (D). **AR-02:** все файлы владельца на эталонных значениях — `main.py` **47 / 2**, `settings.py` **25 / 2**, `index.html` **102 / 6**, `app.js` **20 / 0**, `state.js` **27 / 3**, `i18n.js` **181 / 2**, `utils.js` **23 / 0**, `scenarios.js` **1 / 9**; `targets.js` **566 / 121** (было 456 / 115; из 121 `-` строки **0** относятся к changelog-фиче владельца — проверено grep'ом по `git diff -U0`: все удалённые строки принадлежат дорефакторенному коду таблицы); `services.py` в diff **отсутствует** (И-3); `CHANGELOG.md` и `modules/changelog.js` — **untracked**, не затронуты. Стек z-index (AR-03) не тронут: confirm 110 / changelog 100 / toasts 50 / header `z-20` / mass-panel 10.

**Измерено оркестратором после Волны 7:** `TESTING=1 make test` → **373 passed**; `make test-js` → **51 tests / 51 pass / 0 fail**; `make lint` → чисто (`All checks passed!`, 39 files already formatted, mypy 17 source files); runtime-гейт → **50/50**. Счётчики не изменились относительно Волн 5-6, как и предусмотрено **Р-31**: TASK-015 — UI-задача и новых автоматических тестов не добавляет (**51** node-тест — ожидаемое значение до конца проекта).

### 18.9 Правки по факту исполнения ВОЛНЫ 8 (десятый проход, точечный)

Волна 8 = **TASK-016** (чекбоксы + динамическая sticky-панель массовых действий) и **TASK-017** (колонка «Секция», `<select>`-эквивалент DnD). Обе задачи реализованы; два независимых рантайм-гейта в headless Chrome (CDP) — **128/128** (`.qa_tmp/wave8_gate.py`, TASK-016) и **72/72** (`.qa_tmp/wave8b_gate.py`, TASK-017). Правки нормативных разделов точечные.

| # | Раздел | Было | Стало | Обоснование |
|---|---|---|---|---|
| 1 (**Р-42**) | §8.2, таблица глобалов | — (строки про массовые действия не было) | Глобал **`window.massAction` НЕ публикуется**; обработчики кнопок `#massPanel` вешаются через `addEventListener` при создании узла, `runMassAction` экспортируется из `targets.js` | §8.2 «Архитектурное правило (предпочтение)»: `window`-экспорты ограничить существующим `loadTargetsView`. Панель создаётся и удаляется динамически (PR-05), поэтому inline-`onclick` потребовал бы глобала; делегирование его не требует. Подтверждено grep'ом: `Object.assign(window` в `targets.js` — **0** вхождений |
| 2 (**Р-43**) | §11.3, bucket-модель массового **переключения** (▶/⏸) | «отчёт по bucket'ам `deleted`/`blocked`/`failed`» | Для `PUT` bucket **`blocked` не формируется**: `bucketMassResults` кладёт в `blocked` только **409**, а `PUT /api/settings/{socket}` 409 не возвращает. Текст «не удалось» собирается как `failed ∪ blocked` (`targets.js:662`) — на случай неожиданного статуса | 409 — это «на цель есть сценарий», что возможно только при `DELETE` (ADR-004). Оставить `blocked` в отчёте переключения значило бы вечно пустой bucket и недостижимую ветку i18n. Объединение `failed ∪ blocked` сохраняет корректность текста, если сервер когда-нибудь начнёт отвечать 409 на `PUT` |
| 3 (**Р-44**) | §11.3, предпроверка защищённых целей | «цели, защищённые сценарием, отсеиваются до запросов» | Отсеянные предпроверкой цели попадают в bucket **`blocked`**, а не «исчезают»: `blocked = buckets.blocked.concat(guarded)` (`targets.js:746`). Прунинг выбора (FR-M-13 п.6) их **сохраняет** | Иначе пользователь, выбравший 5 целей и получивший «удалено 3», не узнал бы, куда делись остальные две. `deletedBlocked` буквально означает «не удалено (на цель есть сценарий)» — то есть именно про них |
| 4 (**Р-45**) | `02 §8.2` (line 1045) против §8.4.1 (line 1184) | `02`: `--wti-header-h = offsetHeight + 8`; `03`: `= offsetHeight` | **Нормативен §8.4.1**: `setHeaderVar()` пишет `${h.offsetHeight}px` **без** `+8`. `02 §8.2` исправлен в этой волне | Два документа задавали взаимоисключающие значения одной переменной — QA получил бы два противоположных ожидания. `+8` не нужен: зазор обеспечивает `space-y-4` у `#targetsPanel`, а `top: var(--wti-header-h)` обязан равняться **фактической** нижней границе шапки. Гейт проверяет равенство `cssVar === headerH + "px"` при 1280/768/360 px (MN-п.13) |
| 5 (**Р-46**) | §13.2 K1…K7, `02 §6.4`, TASK-017 «Файлы» | 75 ключей фичи; `02 §6.4`: `catch (e) { toast(e.message, "err") }`; TASK-017 объявлял единственный файл `targets.js` | **77 ключей** (K8 `targets.section.moveErrGone`, K9 `targets.section.moveErrNoSection`); добавлены `moveErrorKey(status)` и `normSectionId(id)` в `targetsCore.js`; `02 §6.4` исправлен; в список файлов TASK-017 дописаны `targetsCore.js`, `i18n.js`, `backend/tests/test_sections.py` | `api.js:13` бросает `new Error(detail || res.statusText)`, то есть **`e.message` — это сырой серверный `detail`** (`{"detail":"section not found"}`). Буквальное исполнение `02 §6.4` нарушило бы AC-4 TASK-017 и NFR-5. Готового ключа в словаре не было (`common.loadError`/`loadFailed` семантически про загрузку вкладки, а не про перемещение), а BR-21 запрещает клиентскую склейку строк. **422 и 404 различаются намеренно**: один и тот же статус 422 на `PUT /api/settings` значит «секции нет», а на `POST /api/sections` — «пустое имя», поэтому `moveErrorKey` — отдельный классификатор рядом с `sectionErrorKey`, а не объединение с ним. Нормативное число ключей вынесено в константу `FEATURE_I18N_KEY_COUNT = 77` вместо шести разрозненных литералов `75` |
| 6 (**Р-47**) | §16, строка **Д-1** | Триггер: «`targets.js` > 1200 строк **или** вторая фича, меняющая тот же файл» | Триггер **СРАБОТАЛ**: после TASK-017 в `targets.js` **1252** строки. Направление подтверждено без изменений, исполнение разнесено по шагам (см. ниже) | Д-1 требует **пересмотра**, а не немедленного рефакторинга; пересмотр проведён и зафиксирован здесь, чтобы решение не стало постоянным молча |

**Решение по Д-1 (Р-47), по пунктам.**
1. **Основное направление Д-1 выполняется штатно и в срок:** TASK-019 пишет DnD **сразу в новый модуль `backend/static/modules/targetsDnd.js`** с явным контрактом `dragState` как параметра (не как глобала). В `targets.js` DnD-код не появляется вовсе — то есть «вынос» не потребуется, переносить будет нечего.
2. **Второе направление (`targetsMass.js`) отложено на отдельный шаг ПОСЛЕ Волны 9 и ДО старта QA (a11).** Причины: (а) извлечение ~370 строк mass-кода в середине волны потребовало бы повторной сертификации уже зелёных 128 утверждений; (б) вынос упирается в архитектурный выбор — цикл импортов `targets.js ⇄ targetsMass.js` против внедрения зависимостей (`initTargetsMass(deps)`), а такой выбор — предмет ADR (`04-adr.md`), а не правки по ходу волны; (в) после Волны 9 весь фичевой код уже на месте, и один рефакторинг + один полный прогон гейтов закрывают всё сразу.
3. **Промежуточный лимит (обязателен к проверке в конце Волны 9):** `targets.js` **MUST NOT** превысить **1500 строк**. Если TASK-018 выводит файл за этот предел, извлечение `targetsMass.js` становится **блокирующим** и выполняется до TASK-019.
4. **Триггер пересмотра Д-1 обновляется:** «`targets.js` > 1500 строк после выполнения п.1-2 **или** появление второго потребителя mass-кода».

**Дефект документации MN-п.16 (исправлен в этой волне).** `03 §13.3 п.16` требовал: «все кнопки панели неактивны **и имеют `.wti-pending`**». Класс `.wti-pending` (CSS-блок 4) определён для **строк** таблицы и применяется при per-target операциях (перемещение через `<select>`, TASK-017 п.3); к кнопкам `#massPanel` он отношения не имеет. Фактическая реализация (`setMassPanelBusy`) блокирует все 4 кнопки (`disabled`) и подменяет текст счётчика на `targets.mass.inProgress` («Выполняется…») — спиннер сознательно не добавляется (D-8). Формулировка п.16 приведена в соответствие: критерий — `disabled` всех кнопок + текст «Выполняется…», а `.wti-pending` проверяется на **строке** при перемещении.

**Граница Р-19 подтверждена grep'ом и в рантайме.** Волна 8 добавила поведение чекбоксов, массовой панели и `<select>` «Секция». В `targets.js` по-прежнему: разметка `data-sec-up/down/rename/delete/addtarget` присутствует, но **0** обработчиков (TASK-018); разметка `data-drag-handle` присутствует (**4** узла `⠿` в гейте TASK-017), но **0** вхождений `draggable`/`dragstart`/`dragover`/`drop` (TASK-019). Гейт TASK-017 доказал это **перечислением реально установленных слушателей** через `DOMDebugger.getEventListeners` на `window`, `document`, `body` и всём поддереве `#targetsPanel` (`depth=-1, pierce=true`): пересечение с `{dragstart, drag, dragenter, dragover, dragleave, drop, dragend}` — **пусто на всех четырёх узлах**, при том что механизм опроса заведомо работает (на `<table>` найдены `change`, `click`, `input`). Это строже ручной формулировки AC-2 («отключить DnD-код в DevTools»): отключать нечего, и перемещение при этом полностью работает — TSM-004 выполнен.

**Инцидент Н-9 (инструментарий; ЛОЖНЫЙ FAIL продукта — критично для QA).** Первый прогон гейта Волны 8 дал 120/128: все 7 падений — в MN-п.13 (sticky-панель ниже шапки при 1280/768/360 px), симптом — счётчик `resize` равен **0**. Корень установлен бисекцией `.qa_tmp/bisect_resize.py` (шаги 5-7) и **не в продукте**:

| Факт | Наблюдение |
|---|---|
| `Browser.setWindowBounds` в headless | bounds окна меняются, но `window.innerWidth` остаётся **1440**, `resize` **не** доставляется; ширина клампится снизу **500px** — способ непригоден для проверки адаптивности |
| `Emulation.setDeviceMetricsOverride` + `clearDeviceMetricsOverride` подряд на той же ширине | Blink **коалесцирует** пару — события нет |
| Реальный оверрайд до 360px **после накопления состояния страницы** | `innerWidth`/`innerHeight` меняются корректно (360×149), но `resize` **не приходит даже свежеустановленному счётчику harness'а** (`syn=0`) — то есть событие не доставляется никому, слушатель продукта физически не мог его получить |
| `window.dispatchEvent(new Event('resize'))` в том же состоянии | вызывает **оба** слушателя; `--wti-header-h` сходится `105px → 149px` при `offsetHeight = 149` |
| Проверка «модальной ловушки» | `htmlOv/bodyOv = 'visible'`, `bodyStyle = null`, `onresize = null`, `changelog/confirm` закрыты — переполнения и перехвата нет |

Вывод: `setHeaderVar()` (`app.js:291-296`) жив и корректен, ненадёжна **доставка** события браузером в headless. Гейт не вправе ни маскировать это, ни зависеть от него, поэтому MN-п.13 переписан на два **независимых штатных** пути: (1) `Page.reload` при уже выставленной ширине — путь инициализации, которым приходит пользователь с узким окном; срез снимается **до** всякого `dispatchEvent`, то есть без вмешательства harness'а; (2) `dispatchEvent('resize')` — ровно тот обработчик, который в реальном браузере вызвал бы Blink. Путь (1) проходит при `rz = 0` и `cssVar === headerH` — это сильнейшее из доступных доказательств. Некорректный контроль через `setWindowBounds` из гейта удалён. **Указание QA (a11):** сообщение «resize не работает» в headless-автоматизации — сначала исключить Н-9, и только затем заводить дефект; адаптивность проверять перезагрузкой при выставленной ширине, а не изменением размеров живого окна.

**Два дефекта самого harness'а, найденные прогоном TASK-017 (72 утверждения).** Оба — в гейте, не в продукте; зафиксированы здесь, чтобы QA не повторил: (1) `calls(snap, since)` читал **сохранённую копию** `window.__calls`, а список растёт в странице — срез всегда пустой (5 ложных FAIL); исправлено на перечитывание при каждом вызове; (2) toast живёт несколько секунд и исчезает сам, поэтому чтение **после** трёхсекундного опроса `confirmDialog` дало `[]` (1 ложный FAIL); исправлено накоплением увиденного на каждом тике с выходом по факту появления toast'а. Отдельно: в f-строке билдера одиночная `}` запрещена — `node --check` через `wave8_js_probe.py` ловит это до запуска Chrome, для чего инлайновые выражения гейтов вынесены в константы уровня модуля (эвристика `looks_js`) либо в хук `PROBE_EXTRA()`.

**Существующий дефект продукта, НЕ относящийся к этой фиче (найден в Волне 8, оставлен как есть).** В панели ошибки загрузки `targets.js` рендерит `<button onclick="loadTargetsView()">`, однако глобала `loadTargetsView` в `window` нет (§8.2 ограничивает `window`-экспорты, и этот — не публикуется) → кнопка «Повторить» мертва. `git show HEAD` подтверждает: строка существовала **до** начала работ. Вне scope MVP-фичи (MN-п.15 требует лишь наличия кнопки и полной отрисовки после retry); зафиксировано для владельца и для QA как известный дефект с рекомендацией: заменить inline-`onclick` на `addEventListener` в месте создания узла.

**Состояние среды на момент Волны 8:** Docker и `wsi-postgres` (5432) работали штатно. Диск — **100%**, свободно **1.2Gi из 228Gi**; требование действия владельца из **Н-6/Н-8 остаётся в силе и стало острее**: виртуальный диск `Docker.raw` ограничен 228 GB (весь диск), из-за чего Docker VM уже падал с ENOSPC один раз. `.qa_tmp` занимает ~151 MB, из них 4 профиля Chrome ~115 MB — подлежат удалению в финальной уборке.

**Подтверждено фактически и НЕ изменялось:** `targetsCore.js` после TASK-017 — **397 строк** (было 349; добавлены `moveErrorKey` и `normSectionId`, оба чистые, DOM не трогают — К-6 соблюдён), `targetSorting.js` — **183**, `sections.js` — **196**. Единственный `Promise.all` в `targets.js` — по-прежнему в `loadTargetsView` (TSM-006); в массовых путях и в перемещении — **0** вхождений (И-12). Стек z-index (AR-03) не тронут: confirm 110 / changelog 100 / toasts 50 / header `z-20` / mass-panel 10; MN-п.20 проверен в рантайме.

**AR-02:** все файлы владельца на эталонных значениях — `main.py` **47 / 2**, `settings.py` **25 / 2**, `index.html` **102 / 6**, `app.js` **20 / 0**, `state.js` **27 / 3**, `utils.js` **23 / 0**, `scenarios.js` **1 / 9**, `pyproject.toml` **1 / 1**; `services.py` в diff **отсутствует** (И-3). Изменился только `i18n.js`: **181 / 2 → 185 / 2** (+4 = 2 новых ключа × 2 языка, Р-46). Проверка содержательным критерием (Р-26/Р-32): выгружены **все** `-` строки восьми файлов владельца — ни одна не относится к changelog-фиче (это строки импорта роутеров, комментария об auth-exempt, `create_setting`/`update_setting`, z-index `#confirmOverlay`, `#confirmBox .msg`, `<div id="targetsPanel">`, `<div id="toasts">`, `<div id="confirmOverlay">`, `app.js?v=11`, двух ключей `status.live`, строки импорта `state.js`, тела `iconBtn` и трёх строк `#wsDot`/`#wsStatus`). Артефакты changelog живы: 14 совпадений `changelogOverlay|versionBadge|changelogBox` в `index.html`, 9 ключей `changelog` в `i18n.js`, `CHANGELOG.md` 2868 B, `modules/changelog.js` 3034 B, первая ветка `Esc` (`isChangelogOpen()`, `app.js:251`) сохранена; оверлей журнала дополнительно проверен в рантайме (MN-п.20).

**Измерено оркестратором после Волны 8:** `TESTING=1 make test` → **373 passed**; `make test-js` → **53 tests / 53 pass / 0 fail** (было 51; +2 — `moveErrorKey` и `normSectionId`, Р-46); `make lint` → чисто (`All checks passed!`, 39 files already formatted, mypy 17 source files); runtime-гейты → **128/128** (TASK-016) и **72/72** (TASK-017). Ключевые числа гейта TASK-016: рендер 200 целей **118.3 мс** (лимит 500, NFR-1), медиана переключения сортировки **41.7 мс** (лимит 50, MN-п.18), массовая операция над 100 целями **1337 мс** (лимит 5 с, NFR-2) при максимальной одновременности **ровно 8** (И-12) и **100 PUT**. Ключевые числа MN-п.13: `{1280:(1280,65), 768:(768,105), 360:(360,149)}`, `cssVar` `{1280:'65px', 768:'105px', 360:'149px'}`.

### 18.10 Правки по факту исполнения ВОЛНЫ 9 (одиннадцатый проход, точечный)

Волна 9 = **TASK-018** (CRUD секций в UI), **блокирующий шаг TSM-013** (извлечение `targetsMass.js` по Р-47 п.3), **TASK-019** (drag-and-drop + клавиатурный путь) и **TASK-020** (bump кэша). Все четыре выполнены. Два рантайм-гейта в headless Chrome (CDP): **112/112** (`.qa_tmp/wave9_gate.py`, TASK-018 + TSM-013) и **148/148** (`.qa_tmp/wave9b_gate.py`, TASK-019 + TASK-020). Гейт TASK-018 **перезапущен после** TASK-019 и TASK-020 — то есть 112 утверждений TASK-018 пересертифицированы на финальном состоянии кода, а не на снимке середины волны.

| # | Раздел | Было | Стало | Обоснование |
|---|---|---|---|---|
| 1 (**Р-48**) | `02 §4.5`/§15.7 (line 261, 450, 1574) против факта | атрибут `data-sec-del` | В коде — **`data-sec-delete`** (`targets.js:461-462, 690, 1322`); нормативным объявлен факт, `02` помечен как дефект имени | Имя атрибута — внутренний контракт, а не поведение: его не видит ни пользователь, ни сервер. Переименование четырёх мест зелёного кода (112/112) ради соответствия сокращению в спеке дало бы риск регрессии без выигрыша. Полное слово согласуется с соседями `data-sec-up`/`-down`/`-rename`/`-addtarget`, которые `02` тоже пишет полностью. Гейт Волны 9 проверяет удаление секции **поведением** (клик по `✕` → `confirmDialog` → `DELETE` → toast), а не именем атрибута |
| 2 (**Р-49**) | `02 §15.7`: «`#nsCount` получает `data-i18n-title`» | `title` счётчика задаётся **императивно** в `updateSectionNameCounter` (`targets.js:1030-1036`); `data-i18n-title` на `#nsCount` **нет** (`index.html:287, 296`) | `applyStaticI18n()` вызывает `t(key)` **без параметров** (`i18n.js:862-863`), а текст счётчика параметрический (`{n}/60`). Декларативный атрибут дал бы либо сырой шаблон `{n}`, либо потребовал бы правки общего механизма i18n ради одного узла — то есть регрессию на все вкладки |
| 3 (**Р-50**) | `03 §13.3 п.3`, AC-2 TASK-018: «клик вне → отменило» | Слушатель «клик вне» создаётся **только на время** режима переименования и снимается при выходе (`targets.js:976, 989`); `Esc` обрабатывается в `app.js:296` через `isSectionRenameActive()`/`cancelSectionRename()` | Постоянный слушатель на `document` проверял бы «активно ли переименование» на каждый клик в приложении — лишний горячий путь и лишний способ рассинхронизировать состояние. Локальный слушатель делает жизненный цикл явным. Порядок веток `Esc` в `app.js` сохранён: **первой** остаётся ветка `isChangelogOpen()` (AR-02) |
| 4 (**Р-51**) | Р-47 п.3: «если TASK-018 выводит файл за 1500 — извлечение становится блокирующим» | Триггер **СРАБОТАЛ**: после TASK-018 в `targets.js` было **1754** строки. Извлечение `targetsMass.js` (419 строк) выполнено **до** TASK-019, перенос **байт-в-байт**, архитектурный выбор разрешён **ADR TSM-013** | Р-47 п.3 требовал именно такого порядка. Перенос «байт-в-байт» важен: он позволяет отличить регрессию переноса от регрессии рефакторинга — гейт 112/112 перезапущен и остался зелёным, значит поведение не изменилось |
| 5 (**Р-52**) | §8.1 (состав `targetsDnd.js`), `02 §15.5.3`, карточка TASK-019 «Файлы» | `targetsDnd.js` без функций разметки; `index.html` — **MODIFY** ради sr-only подсказки | Разметка DnD-аффорданса вынесена в `targetsDnd.js`: `dragHandleHtml(socket)` (ручка + 14 классов `02 §5.1`) и `appendKbdHint(panel)` (sr-only подсказка `02 §6.3`). **`index.html` в TASK-019 не правился вовсе** | Три причины: (1) **связность** — оба узла суть DOM перетаскивания, их нормативные разделы описывают ровно этот модуль; (2) **лимит Р-47 п.3** — в `targets.js` было **1495** из **1500**, а ~10 строк разметки пробили бы лимит и потребовали бы нового извлечения; вынос оставил **1496**; (3) `.sr-only` **не требует** CSS-блока — утилиту генерирует вендорный Play CDN Tailwind (`02 §15.1` прим.1), что подтверждено в рантайме (`position:absolute`, `width:1px`, `height:1px`, `clip:rect(0px,0px,0px,0px)`, `overflow:hidden`, `white-space:nowrap`). Побочный выигрыш: риск AR-02 для TASK-019 сведён к нулю |
| 6 (**Р-53**) | `02 §15.7`: `attachDnD(table)` | **`attachDragHandlers(root, st)`**, `root = $("#targetsPanel")`; слушатели вешаются **один раз** на уровне модуля | `<table>` пересоздаётся при каждой перерисовке (`panel.innerHTML = ""`), панель — узел стабильный. Привязка к `<table>` означала бы перевешивание шести слушателей на каждый рендер и риск «двойных» обработчиков при пропущенной очистке. Второй параметр `st` — буквальное исполнение **Р-47 п.1** («`dragState` как параметр, не как глобал») |
| 7 (**Р-54**) | `03 §13.3` MN-п.8, карточка TASK-019 п.6 и AC-4 | «Tab → Enter „взять“ → ↑/↓ → Enter „положить“» (п.6 со ссылкой на **FR-D-12**) | `Enter`/`Space` на ручке — **мост фокуса** на `<select data-section>` той же строки; `Space` получает `preventDefault()`. Клавиатурной эмуляции drag **нет** | Три довода против эмуляции: (а) **FR-D-1** требует, чтобы ручка была достижима и operable с клавиатуры, а не чтобы drag воспроизводился стрелками; (б) `02 §5.1` прямо: «`Enter`/`Space` **НЕ выполняет перемещение** … переводит фокус на `<select>`»; (в) живой ключ словаря `targets.section.dragKbdHint` («Перемещение с клавиатуры: выберите секцию в поле „Секция“ в этой строке.») защищён тестом паритета `test_i18n_key_parity` и описывает именно мост. Ссылка п.6 на **FR-D-12** — **неверная**: FR-D-12 запрещает перетаскивание **заголовков секций**. Гейт проверяет решение **позитивно**: 0 запросов, 0 toast'ов, фокус на `<select>` той же строки, прокрутка не изменилась, ↑/↓ не меняют ни подсветку, ни `dragState` |

**Инцидент Н-10 (среда; требование ручной проверки — НЕ машинный дефект).** Карточка TASK-019 («Проверка готовности») и `03 §13.3` требуют прогнать **MN-п.4, п.5, п.6, п.8 «обязательно в Chrome И Firefox»**. **Firefox в среде исполнителя не установлен** (`which firefox` → пусто, `/Applications/Firefox.app` отсутствует), поэтому кросс-браузерная часть проверок **машинно невыполнима**. Что сделано вместо: (1) все четыре пункта проверены в **Chromium** (headless, CDP) — 148/148; (2) риск снят **архитектурно**, а не тестом: **TSM-004** гарантирует полноценный эквивалент `<select data-section>`, поэтому отказ DnD в Firefox не лишает пользователя функции; (3) специфичные для Gecko ветки в коде **отсутствуют** — ни одного `navigator.userAgent`, ни одного вендорного префикса, `dragleave` обрабатывается через стандартный `relatedTarget` (R2). **Передаётся QA (a11) и владельцу как ручная проверка:** MN-п.4 (призрак = строка), MN-п.5 (перерисовка во время drag из второй вкладки), MN-п.6 (`Esc` → подсветка исчезла, строка на месте), MN-п.8 (клавиатурный путь — в редакции **Р-54**, а не карточки). Особо: **R6** мотивирован в том числе тем, что Firefox «может продолжить drag „призрака“ несуществующего узла» — это единственное место, где поведение браузеров заведомо расходится, и проверить его без Firefox нельзя.

**Ограничение инструментария: синтетический `DragEvent` (критично для QA).** Гейт диспатчит `new DragEvent('dragstart', {dataTransfer: new DataTransfer()})`. Blink **не хранит** `effectAllowed`/`dropEffect` на сконструированном таким образом `DataTransfer`: сеттер молча игнорируется, геттер всегда возвращает `'none'`. Поэтому **R3** и шаг 2 `02 §5.3` проверены **шпионом за сеттером** в `DataTransfer.prototype` (`spiedAllowed == ["move"]`; `spiedEffect` содержит `"move"` над зоной и не растёт вне зон). Чтение `DataTransfer.prototype.effectAllowed` вне экземпляра бросает `TypeError: Illegal invocation`. Отдельно: `getData()`/`setData()` на синтетическом объекте работают штатно, поэтому **R1** и payload проверены напрямую. **Что НЕ проверено автоматикой и остаётся ручным:** вид «призрака» (R5 проверяет только доступность `setDragImage` и синхронность вызова), реальный курсор `move`/`no-drop` (R3), поведение при перетаскивании **извне окна** браузера (AC-37 проверен синтетическим `dragover` без `dragstart` — это ближайший эквивалент).

**Граница Р-19 подтверждена grep'ом и в рантайме.** Волна 9 добавила DnD. До TASK-019 в `targets.js` было **0** вхождений `draggable`/`dragstart`/`dragover`/`drop` (разметка `data-drag-handle` при этом уже была — TASK-017). После TASK-019: `draggable` присутствует **только** в `targetsDnd.js` (**3** вхождения: атрибут ручки + два комментария), в `targets.js`, `targetsMass.js` и `index.html` — **0**; `getData` в `targetsDnd.js` — **0** (R1 выполнен буквально, а не «по намерению»). Обратная граница тоже проверена: `targetsDnd.js` **не** импортирует `./targets.js` (§8.2), а `targetsMass.js` после извлечения по-прежнему его не импортирует.

**Три дефекта самого harness'а TASK-019, найденные первым прогоном (123/137).** Все три — в гейте, **ни одного в продукте**; зафиксированы, чтобы QA не повторил: (1) **«успешный drop» дал 0 PUT**, потому что цель бросали на `sel_td(A, 4)` — ячейку **того же** `<tbody>`, где она уже лежала; сработал **FR-D-6 no-op**, то есть продукт был прав, а цель бросали не туда (исправлено на `sel_head(ib)` — ячейку заголовка целевой группы). (2) **`window.__calls` растёт в момент инициации `fetch`, а не по завершении** — поэтому `wait_for(len(__calls) > base)` возвращал управление до коммита PUT, и `setting_of()` читал устаревшее значение; добавлен `wait_server(sock, expected)`, опрашивающий **API**, а не DOM. (3) **CSS-селектор не может содержать сырой апостроф** — проверка XSS-цели `xss't19.example.com` падала на `querySelector`; заменено перебором `[data-drag-handle]` со сравнением `getAttribute`. Дополнительно: у заголовка группы `tr.grp-head` **один** `<td colspan>`, поэтому `td:nth-child(2)` не существует — второй узел для R2 берётся из `tr.grp-empty`.

**AR-02 (Волна 9).** `git diff --numstat` по файлам владельца: `main.py` **47 / 2**, `settings.py` **25 / 2**, `index.html` **123 / 7**, `app.js` **72 / 2**, `state.js` **27 / 3**, `utils.js` **23 / 0**, `scenarios.js` **1 / 9**, `pyproject.toml` **1 / 1**; `services.py` в diff **отсутствует** (И-3). Содержательный критерий (Р-26/Р-32) выполнен **выгрузкой всех `-` строк**: в `app.js` их две (строка импорта из `targets.js` и строка `body: JSON.stringify({…})` в `createTargetFromConn`), в `index.html` — семь (`z-index: 100` → `110` у **`#confirmOverlay`** по AR-03, `#confirmBox .msg`, `<div class="flex items-center gap-3 mb-1">`, `<div id="targetsPanel" …>`, `<div id="toasts" …>`, `<div id="confirmOverlay">`, `app.js?v=11`). **Ни одна** не относится к changelog-фиче владельца. Это подтверждено и независимо: `git show HEAD:backend/static/index.html | grep changelogOverlay` **пуст** — вся changelog-фича владельца состоит из **добавленных** строк, поэтому удалить её строки задача физически не могла. Артефакты живы: 14 совпадений `changelogOverlay|versionBadge|changelogBox` в `index.html`, `CHANGELOG.md` и `modules/changelog.js` присутствуют как untracked-файлы владельца, первая ветка `Esc` (`isChangelogOpen()`) в `app.js` сохранена, оверлей журнала проверен в рантайме на конец обоих гейтов.

**Измерено оркестратором после Волны 9:** `TESTING=1 make test` → **373 passed**; `make test-js` → **53 tests / 53 pass / 0 fail** (новых node-тестов Волна 9 не добавила: `targetsDnd.js` и `targetsMass.js` — DOM-модули, §8.1); `make lint` → чисто (ruff `All checks passed!`, `39 files already formatted`, mypy `Success: no issues found in 17 source files`); `node --check` — все модули OK. Runtime-гейты: **112/112** (перезапуск после TASK-019/020) и **148/148**. Ключевые числа гейта TASK-019: ручка **20×20 px**, список из 14 классов совпал **дословно**, `sr-only` сгенерирован вендором (`clip:rect(0px,0px,0px,0px)`), подсказка **единственная** и **последняя** в `#targetsPanel`, ровно **один** `PUT /api/settings/<socket>` с телом `{"section_id": <id>}` на перемещение, ровно **один** toast, DnD-путь и `<select>`-путь дали **идентичные** запрос и текст. TASK-020: `app.js?v=13`, `transferSize = 17188`, `responseStatus = 200` — то есть загружен сетью, а не из кэша.

**Состояние среды на момент Волны 9.** Docker: все 5 контейнеров работают, `wsi-postgres` на 5432 штатно. Backend для гейтов — `uvicorn` на **8899** с `TESTING=1` (БД `app_test`). **Н-4 остаётся в силе:** `make test` очищает `app_test` через `conftest.CLEANUP_TABLES`, поэтому между сидированием и гейтом его запускать нельзя; в этой волне порядок соблюдался (сначала `make test`, затем сидирование и гейты). **Н-5** — Chrome запускается самим гейтом, что требует повышения прав. **Н-8** (диск) — в силе. **Наблюдение (не дефект):** `headers_middleware` уже отдаёт `Cache-Control: no-cache, no-store, must-revalidate` для `/` и `/static` (`main.py:150`), поэтому bump `?v=` — **страховка**, а не единственный механизм; править middleware карточка TASK-020 запрещает, и оно не правилось.

### 18.11 Итоговые размеры артефактов

| Файл | Было | После 2-го прохода | После 3…13-го проходов (§18.2…§18.13) | Причина |
|---|---|---|---|---|
| `03-architecture.md` | 1927 | 2269 (+342) | **2665** (+15, +8, +31, +21, +20, +40, +48, +50, +58, +89, +16) | **2-й проход:** §2.2 AR-02 (+31), §8.4.1/§8.4.2 (+66), §5.2/§10.1/§10.4 (+33), §11.2 AR-09 (+31), §13.2.1 AR-07 (+43), §13.3 п.19/п.20, §14.1 AWP-15, §17 (+94: сводка + §17.1 + §17.2), §18 (+~110). **3-й проход:** §8.4 (пояснение к `COLS` + блокквот BR-20), §13.3 MN-п.1 (перечислимый критерий), новый §18.2. **4-й проход:** §2.2 (`state.js`), §8.8 (`Esc`), §13.3 п.14, новый §18.3, прежний §18.3 → §18.4. **5-й проход (§18.4):** §8.1 (`KIND_ORDER` в нормативном наборе экспортов), новый §18.4, прежний §18.4 → §18.5. **6-й проход (§18.5):** §9.7 (4-параметрная `groupTargetsBySection`), §13.2 ND-п.20 (Р-29/Р-33), новый §18.5, прежний §18.5 → §18.6. **7-й проход (§18.6):** §6.2 и §6.4 (бюджет ретрая **8**, Р-34), §7 (имена тестов в строках И-2, И-6, И-9, И-10, И-12 — Р-37/Р-38), §8.1 (импорты `sections.js` — Р-36), §8.3 (писатель `state.sections` — Р-36), новый §18.6, прежний §18.6 → §18.7. **8-й проход (§18.7, точечный, по факту исполнения Волны 6):** §8.4 дерево DOM (строка `<th>` чекбокса «выбрать все» дополнена `scope=col` и `#tgtSelectAll` — Р-39), новый §18.7 (дефекты разметки Д-1…Д-6, Р-39, подтверждение границы Р-19, diff совместимости ячеек, рантайм-гейт 43/43, инциденты Н-4/Н-5/Н-6), прежний §18.7 → §18.8. **9-й проход (§18.8, точечный, по факту исполнения Волны 7):** §8.2 (строка глобала `targetsSortBy` — **не опубликован**, выбран `addEventListener` — Р-41), §8.3 (строка `state.targetsSort`: читатель `groupTargetsBySection` вместо `sortGroupItems`, жизненный цикл — литерал `defaultSort()` в `state.js` + `loadSort()` при каждом открытии вкладки — Р-40), новый §18.8 (подтверждение границы Р-19, отсутствие дублирования компараторов, обоснование приватного `renderTargetsFromState`, отсутствие правок i18n, рантайм-гейт 50/50, инцидент Н-7 о ложном FAIL клавиатурной активации), прежний §18.8 → §18.9. **10-й проход (§18.9, точечный, по факту исполнения Волны 8):** §13.3 MN-п.16 (критерий занятости mass panel приведён к фактической `setMassPanelBusy`: 4 кнопки `disabled` + `aria-busy` + текст `[data-mass-count]`; `.wti-pending` явно объявлен классом **строки**, а не кнопок), §15 (строка риска о росте `targets.js`: DnD пишется сразу в `targetsDnd.js`), §16 (строка **Д-1**: триггер **СРАБОТАЛ** 1252 > 1200, обновлённый триггер 1500 и четырёхпунктное направление — Р-47), новый §18.9 (Р-42…Р-47, граница Р-19 с доказательством через `DOMDebugger.getEventListeners`, инцидент Н-9, два дефекта harness'а, AR-02 numstat и содержательный критерий, измеренные счётчики), прежний §18.9 → §18.10. **11-й проход (§18.10, точечный, по факту исполнения Волны 9):** §8.1 (новая строка `modules/targetsDnd.js`, 13 модулей; строка `targets.js` дополнена импортом и реэкспортом `attachDragHandlers`; два абзаца — «почему DnD повторяет приём инъекции» и «почему разметка аффорданса тоже там» — Р-52), §8.2 (ребро `targets.js → targetsDnd.js` в графе, проверка ацикличности дополнена третьим модулем, две строки таблицы глобалов приведены к факту — `massAction` и `toggleSectionForm` **не опубликованы**, Р-42; итог «0 новых глобалов»), §8.5 (фактическая разметка ручки и 14 классов, R3 + шпион за сеттером, четыре уточнения нормативной последовательности `drop`, клавиатурный путь — Р-53/Р-54), §8.8 (механизм `focusKind` и порядок событий при DnD), §15 и §16 (числа Д-1: 1441 → **1496**, статус «ЗАКРЫТО ПОЛНОСТЬЮ»), новый §18.10 (Р-48…Р-54, инцидент **Н-10** об отсутствии Firefox, ограничение синтетического `DragEvent`, граница Р-19, три дефекта harness'а, AR-02 numstat и содержательный критерий, измеренные счётчики), прежний §18.10 → §18.11. **12-й проход (§18.12, Волна 10):** новый §18.12 — ФИНАЛЬНЫЙ ГЕЙТ ПОСТАВКИ по 12 пунктам (`development-order.md §2`, Р-14): таблица результатов с доказательствами, отдельная таблица фактической проверки инвариантов И-1…И-14 и UX И-1…И-9, пять подпунктов code review §13.0, разбор единственного незакрытого MN-п.14 с доказательной оценкой остаточного риска (`utils.js` = **23 / 0**, три обработчика закрытия побайтово идентичны `main`), инцидент **Н-11** (падение VM Docker / ENOSPC → порты 5432/5555/8888 закрыты, рантайм-верификация невозможна) с обоснованием решения **не** перезапускать Docker, указание QA (a12) и скан языковых вкраплений по 9 документам поставки. Ни один существующий раздел не переписан. **13-й проход (§18.13, после гейта):** новый §18.13 — версионирование поставки по политике оркестратора §34: запись `## [1.1.0]` в `CHANGELOG.md` (`+65 / −0`, обе прежние записи не тронуты), обоснование выбора **MINOR**, синхронизация `[project].version` в `pyproject.toml` (diff по-прежнему **1 / 1**, AR-02), проверка совпадения с регулярным выражением парсера версии из `main.py:269`, объяснение, почему `main.py` не правился (`_FALLBACK_VERSION` — страховочная константа), и повторный прогон `make lint` + `make test-js` по факту правки конфигурации ruff/mypy |
| `02-ux-ui-spec.md` | — (не измерялось) | — (не измерялось) | **2416** | Строка добавлена в 10-м проходе: раньше таблица вела учёт только по `03`/`04`/`05`, поэтому базовые значения для `02` неизвестны и **не додумываются** — измерен только текущий размер (было 2411 до правок Волны 8, +5). Ретро-правки по факту исполнения: §8.2 (`--wti-header-h` = `${h.offsetHeight}px` **без** `+8` + сноска о нормативе — Р-45), §6.4 (псевдокод `catch` заменён на i18n-классификацию `moveErrorKey` + 3 новых пункта про K8/K9 и возврат фокуса — Р-46), §3.4 (опечатка с CJK-вкраплением — Р-38), §15.7/§15.10 (4-параметрные сигнатуры — Р-27/Р-30) |
| `04-adr.md` | 829 | 870 (+41) | **1003** (+2, +119, +12) | TSM-012 переписан (+62/−38), TSM-001/TSM-002/TSM-009/TSM-010 точечно, сводная таблица + таблица результата прохода. **7-й проход:** TSM-010 §Решение п.2 (бюджет **8** + вывод достаточности `attempts ≥ K`, Р-34) и §Последствия (устранено самопротиворечие «1 попытка … может не спасти при трёх клиентах» против «Тест п.12 проверяет 5 одновременных созданий»). **Волна 9:** создан **TSM-013** (+119, инъекция `initTargetsMass(deps)` вместо цикла импортов), затем точечно: §Условие пересмотра (факт — ни одно из трёх условий не наступило) и §Статус (1441 → 1496, ссылка §18.11 → §18.10); добавлен **четвёртый реализационный проход** (+12) — таблица «почему Р-52/Р-53/Р-54 не требуют нового ADR» по TSM-011 |
| `05-traceability.md` | 508 | 516 (+8) | 516 (без изменений) | Точечные правки строк таблиц (FR-M-8, FR-M-16, BR-18, NFR-5, NFR-6, PD-14, PD-31, AC-24, AC-29, AC-43, §6.3, §7, §8, §9) — документ остаётся картой покрытия, не спецификацией |

**Сверено фактически:** `wc -l` от 2026-11-14 (после 13-го прохода) → `02` = **2416**, `03` = **2665**, `04` = **1003**, `05` = **516**, `development-tasks.md` = **1527**, `CHANGELOG.md` = **120**. Числа — результат измерения, а не оценки (учитывают и сами §18.2…§18.13, включая этот абзац: правка чисел внутри уже существующих строк не меняет количества строк, поэтому значение устойчиво). Предыдущий замер (после Волны 8): `03` = 2502, `02` = 2416, `04` = 872 → 991 (ADR TSM-013), `05` = 516. Прирост `03` в одиннадцатом проходе (+58) — это §8.1 (строка `targetsDnd.js` + два пояснительных абзаца), §8.2 (граф, ацикличность, две строки таблицы глобалов + итог), §8.5 (разметка ручки, R3, четыре уточнения реализации + клавиатурный путь), §8.8 (два абзаца про `focusKind` и порядок событий), §15/§16 (числа 1441 → 1496) и новый §18.10.

**Проверка на языковые вкрапления (обязательна после каждой правки документов).** После 11-го прохода скан повторён по всем 12 документам фичи и плана: поиск CJK-иероглифов (`[\u4e00-\u9fff\u3040-\u30ff]`) и поиск английских служебных слов внутри русских предложений. Результат: **0 реальных утечек**, 6 срабатываний — все известные и намеренные. После 10-го прохода выполнен автоматический скан всех 11 документов фичи и плана на CJK-иероглифы и на английские служебные слова внутри русских предложений. Результат: **0 реальных утечек**. Единственная найденная — `«а такой выбор belongs ADR»` в первой редакции §18.9 п.2(б) — исправлена на `«а такой выбор — предмет ADR»`. Остальные срабатывания эвристики — ложные: RFC-2119 (`MUST`/`SHOULD`/`MUST NOT`), цели `make test`/`make lint`/`make test-js`, SQL (`IS NULL`, `ON DELETE SET NULL`, `ORDER BY`), цитаты серверных и инструментальных сообщений (`is not a valid integer`, `8 files would be reformatted`) и **намеренные цитаты уже исправленных опечаток** (`加载` в `PLAN_REVIEW.md:305/307/690`, в `implementation-plan.md:285` (PR-14) и в Р-38 — это доказательство дефекта, а не сам дефект). Отдельно в 11-м проходе исправлена собственная утечка исполнителя в новом комментарии `targetsDnd.js`: `«§5.1 plus подсказка»` → `«§5.1 и sr-only подсказка»`.

---

### 18.12 ФИНАЛЬНЫЙ ГЕЙТ ПОСТАВКИ (двенадцатый проход, Волна 10, Р-14)

**Источник:** отдельный шаг оркестратора после сдачи TASK-021 и TASK-022 (`development-order.md §2` Волна 10, `§6` п.11, **Р-14**). Прогнан по всем **12** пунктам; каждый результат — измерение или ссылка на запись, а не оценка.
**Дата:** 2026-11-13/14. **Новых архитектурных решений не потребовалось**; ни один ADR не пересмотрен; граница Р-19 соблюдена (код не правился).

| # | Пункт гейта | Результат | Доказательство |
|---|---|---|---|
| 1 | `make test` | ✅ | `TESTING=1 make test` → **373 passed** (15.62 с). Плановые «30/30 pytest-кейсов фичи» — это `backend/tests/test_sections.py` (13 классов), входящий в эти 373; **весь** набор зелёный целиком (И-14) |
| 2 | `make test-js` | ✅ | **53 tests / 53 pass / 0 fail** (74 мс): `conflicts.test.mjs` 29 + `targetSorting.test.mjs` 12 + `targetsCore.test.mjs` 12. Плановые «22/22» — это ND-п.1…п.22; фактически поставлено **24** кейса фичи |
| 3 | `make lint` | ✅ | ruff check — «All checks passed!»; ruff format --check — «39 files already formatted»; mypy — «Success: no issues found in 17 source files» |
| 4 | 20/20 ручных проверок §13.3 | ⚠ **19/20** | См. разбор MN-п.14 ниже. Остальные 19 зафиксированы рантайм-гейтами Волн 6–9 (§18.7…§18.10) |
| 5 | BR-20 финально (PR-02) | ✅ | **Статически перепроверено сегодня:** `renderTargetsTable` — `hasSections = state.sections.length > 0`, `COLS = hasSections ? 8 : 7`, `sectionTh = hasSections ? <th>… : ""` (пустая строка), `dragHandle = hasSections ? dragHandleHtml(socket) : ""`. При 0 секций thead = `☐`(w-8) + kind + socket + url_match + Метод + Правил + status = **ровно 7**, `☐` первой. **Рантайм-запись Волны 6 (§18.7):** `thead th` = 7, тексты заголовков = `['', Тип, Название, URL содержит, Метод, Правил, Действия]`, один `<tbody>`, порядок `ORDER BY socket`, diff **содержимого ячеек** против `git show HEAD:…targets.js` |
| 6 | Инварианты И-1…И-14 (§7) + UX И-1…И-9 (`02 §16.4`) | ✅ | См. отдельную таблицу ниже — все проверены **сегодня** grep'ом/`git diff`, а не по памяти |
| 7 | AR-02 | ✅ | **11/11** артефактов changelog-фичи на месте (`#versionBadge`, `#changelogOverlay`, `#changelogBox`, `initChangelog`, `loadVersionBadge`, `closeChangelog`, `isChangelogOpen`, `_AUTH_EXEMPT_PREFIXES`, `GET /api/version`, `GET /api/changelog`, `modules/changelog.js`). Содержательный критерий (Р-26/Р-32): в `git diff` `index.html`/`app.js`/`main.py` — **0** удалённых строк, содержащих `version`/`changelog`/`AUTH_EXEMPT`. В `INTERFACE.md` правки владельца (строки «Индикатор соединения», «🌐 RU / 🌐 EN», «Значок версии») сохранены побайтово; `git show HEAD:INTERFACE.md \| grep versionBadge` пуст → работа владельца аддитивна |
| 8 | Покрытие 224/224, AC-1…AC-88 | ✅ | `05-traceability.md §6.1`: **ВСЕГО 224 / покрыто 224 / не покрыто 0**; AC **88 / 88 / 0**. §6.2: «Таких нет». Три оговорки §6.2 закрыты: п.1 (тексты `{names}`) — BA утвердил в `01 §11`, словарь **77×2** под замком `test_i18n_key_parity`; п.2 (FR-S-6/7) — TSM-009; п.3 (SHOULD-документы) — Planner включил все три, TASK-022 сдан |
| 9 | Документация 6 MUST + 3 SHOULD | ✅ | `git status`: изменены ровно **9** целевых файлов. `PRODUCT_OVERVIEW.md` и `backend/static/help.html` — **0** строк в `git status` (не тронуты, К-16/AR-08). `backend/INTERFACE.md` и `backend/static/INTERFACE.md` — **не существуют** (AR-08). Новых файлов в `docs/product/` не создано |
| 10 | Кэш статики `app.js?v=` | ✅ | HEAD → `?v=11`; в рабочем дереве владелец поднял до `?v=12`; TASK-020 → **`?v=13`** = **+1 от фактически найденного значения** (Р-16, критерий готовности AWP-06) |
| 11 | Code review §13.0 | ✅ | Все 5 подпунктов — см. ниже |
| 12 | Ни одной git-операции | ✅ | За всю поставку выполнялись только **читающие** команды: `git status`, `git diff`, `git show`, `git log`. Ни `add`/`commit`/`stash`/`checkout`/`reset`/`clean`/`push`. Вся незакоммиченная работа владельца в рабочем дереве сохранена |

**Пункт 6 — инварианты, проверенные фактически (12-й проход).**

| Инвариант | Как проверен | Факт |
|---|---|---|
| **И-1** PK `socket TEXT`, конвертер `{socket:path}` | grep | `settings.py` — **2** вхождения `socket:path` (сохранены); `sections.py` — `{section_id}` с `int`-аннотацией сигнатуры + нормативный порядок маршрутов (`PUT /reorder` раньше `PUT /{section_id}`) |
| **И-2** `crud.delete_setting` не меняется | `git diff` | **0** удалённых строк, содержащих `delete_setting` |
| **И-3** payload аддона инвариантен | `git status` | `backend/app/services.py` в diff **отсутствует** (0 строк) |
| **И-4** миграции append-only | `git diff database.py` | Всего **1** содержательная удалённая строка — **комментарий** «будущие фазы добавляют (2, …)», заменённый фактической записью `(2, "sections", …)`. `SCHEMA` и `_migrate()` не тронуты |
| **И-5** `conflicts.js` не меняется | `git status` | **0** строк (файл не изменён) |
| **И-6** i18n RU/EN, без конкатенации | pytest + grep | `test_i18n_key_parity` зелёный (77×2); grep `t("…") +` по `targetsMass.js`/`targetsDnd.js`/`targets.js` — **0** |
| **И-7** ноль npm-зависимостей, ноль сборщиков | `ls` | `package.json` в репозитории **отсутствует**; DnD — нативный HTML5 API |
| **И-8** `_AUTH_EXEMPT_PREFIXES` не расширяется | `git diff main.py` | **0** строк diff, содержащих `_AUTH_EXEMPT`; numstat `main.py` **47 / 2** |
| **И-9** черновики не теряются | рантайм | §18.8 «ЛОВУШКА 4 / FR-M-14»: ввод `/draft/alpha` пережил перерисовку; §18.9 — MN-п.12 |
| **И-10** 0 секций → идентично | рантайм + статика | пункт 5 этого гейта |
| **И-11** порядок секций не зависит от сортировки | рантайм | §18.8: `['Майнеры','Бета','Без секции']` не менялся ни при одном из 3 состояний ни на одной из 4 колонок (10 переключений) |
| **И-12** нет `Promise.all` в массовых путях | grep | Единственный `Promise.all` в `targets.js` — в `loadTargetsView` (3 запроса на открытие вкладки, TSM-006 — **сознательная** единая точка отказа); в `targetsMass.js`/`targetsDnd.js`/`sections.js`/`targetsCore.js` — **0**. Параллельность массовых операций — `allSettledLimited(…, 8)` |
| **И-13** `order_index` — перестановка `0..N-1` | pytest | `TestSectionOrderIndex` (3 кейса) зелёный |
| **И-14** существующие тесты не ломаются молча | `git status` | Ровно **два** теста обновлены осознанно (К-3): `test_migrations.py` (число миграций) и `test_db_guard.py` (`CLEANUP_TABLES`); ни один не удалён |
| **UX И-1…И-9** (`02 §16.4`) | grep по `index.html`/`app.js` | Стек слоёв: `#confirmOverlay` **110** → `#changelogOverlay` **100** → `#toasts` **50** → header `z-20` → `.mass-panel` **10**; `#targetsPanel .mass-panel { position: sticky; top: var(--wti-header-h, 68px) }`; `id="targetsPanel" class="space-y-4" aria-busy="false"` (**`space-y-4`, не `grid gap-4`** — условие работы sticky); `export function iconBtn` — ровно **1** на проект; `setHeaderVar`/`resize` в `app.js` — **3** вхождения |

**Пункт 11 — code review (§13.0), все 5 подпунктов.**

1. **Нет `Promise.all` в массовых путях** — см. И-12 (единственное вхождение — путь чтения вкладки).
2. **Нет новых `window`-глобалов** — grep `window\.[a-zA-Z_]* =` по пяти новым модулям (`targetsMass`, `targetsDnd`, `targetSorting`, `targetsCore`, `sections`) → **0**; Р-41/Р-42 подтверждают, что `targetsSortBy`, `massAction`, `toggleSectionForm` **не опубликованы**.
3. **Нет f-string в новом SQL** — в `routers/sections.py` f-строк **0**; в `crud.py` все **13** f-строк — существующие (строки 122…684, пути `rules`/`settings`/`messages`/фильтров), **ни одной** в диапазоне функций секций (~217–360); значения всегда связаны через `$n`.
4. **Нет конкатенации i18n-строк** — см. И-6.
5. **Нет одинарных кавычек в HTML-атрибутах вкладки «Цели»** — grep `='` по `targets.js`/`targetsMass.js`/`targetsDnd.js` → **0** (BR-19; дополнительно подтверждено рантаймом в §18.8: «0 одинарных кавычек в атрибутах»).

**Пункт 4 — разбор единственного незакрытого подпункта: MN-п.14.**

Карточка требует закрыть `confirmDialog` **всеми тремя существующими путями** (OK / Отмена / клик по фону) **на пяти вкладках** (Цели, Сценарии, Правила, Логи, Шаблоны) с возвратом фокуса на кнопку-инициатор и без прыжка прокрутки. Фактическое покрытие:

| Составляющая MN-п.14 | Статус | Где |
|---|---|---|
| Путь **OK** (`#confirmOk`) | ✅ выполнен в рантайме | Волны 8–9: `accept(cdp)` — десятки циклов на вкладке «Цели» (массовые действия, toggle, удаление секции) |
| Путь **Отмена** (`#confirmCancel`) | ✅ выполнен в рантайме | Волна 8, AC-70: «при отмене **0** сетевых запросов записи» + «сервер не изменился» (`cancel(cdp)`) |
| Путь **клик по фону** (`overlay.onclick`, `e.target === overlay`) | ❌ не выполнялся | Ни в одном гейте нет хелпера клика по подложке |
| Остальные **4 вкладки** (Сценарии, Правила, Логи, Шаблоны) | ❌ циклы не проводились | Гейты Волн 6–9 работали только с вкладкой «Цели» |
| **Возврат фокуса на инициатор** именно для `confirmDialog` | ❌ не ассертился | Все найденные ассерты фокуса — про элементы фичи (`<select>` строки, ручка `⠿`, `#btnNewSection`, `#btnNewTarget`), не про инициатор диалога |
| **Прокрутка не прыгает** | ❌ не ассертился | — |

Итого MN-п.14 закрыт на **2 из 3 путей** и **1 из 5 вкладок**. §18.3 (Волна 2) только **переопределил** проверку (убрал несуществующий путь `Esc`, добавил «Шаблоны»), но не фиксировал её прогон.

**Оценка остаточного риска — НИЗКАЯ, и это доказуемо, а не предположено.** `git diff --numstat backend/static/modules/utils.js` = **23 / 0**: файл изменён **чисто аддитивно**, ни одна строка не удалена. Значит все три обработчика закрытия (`okBtn.onclick = () => cleanup(true)`, `cancelBtn.onclick = () => cleanup(false)`, `overlay.onclick = (e) => { if (e.target === overlay) cleanup(false); }`) **побайтово идентичны** версии в `main`. Единственное поведенческое добавление — 4 строки: захват `const previouslyFocused = document.activeElement` до показа и `if (previouslyFocused && previouslyFocused.isConnected) previouslyFocused.focus()` внутри **общего** `cleanup(result)`. Функция не знает, какая вкладка её вызвала, поэтому расхождение поведения между вкладками структурно невозможно; единственное ветвление — `isConnected`, и она уже проверена в рантайме как AC-87 («`<select>` строки больше нет → фокус откатился на `#btnNewTarget`»). Требование «поведение диалога не изменилось» следует из **0 удалённых строк** + зелёных 373 pytest / 53 node + сотен циклов открытия-закрытия диалога в гейтах Волн 8–9 без единого `console.error`/`Runtime.exceptionThrown`.

**Распоряжение:** остаток MN-п.14 (путь «клик по фону», 4 вкладки, ассерты фокуса и прокрутки) передаётся QA/владельцу как **ручная проверка** — вместе с MN-п.4/5/6/8 в Firefox (**Н-10**). Это не блокирует поставку: проверка регрессионная по неизменённому коду, а все функциональные требования фичи закрыты.

**Инцидент Н-11 (среда; блокирует любую дальнейшую рантайм-верификацию).** Во время прогона 12-го прохода **виртуальная машина Docker упала** — предположительно из-за исчерпания диска (ENOSPC), что и предсказывал **Н-8**. Факты, измеренные оркестратором:

| Наблюдение | Значение |
|---|---|
| `nc -z 127.0.0.1` по портам | `5432` **CLOSED**, `5555` **CLOSED**, `8888` **CLOSED**, `8899` OPEN |
| `docker port wsi-backend` | команда **зависает** >50 с — демон Docker не отвечает |
| `docker ps` (за минуту до этого) | `wsi-postgres`, `wsi-backend`, `wsi-mitmproxy` — все `healthy` |
| Dev-backend uvicorn на `8899` (PID 45052) | жив, но на любой `/api/*` отвечает `{"detail":"internal server error"}` — нет связи с БД |
| Диск | было **100%** (1.4Gi свободно) → стало **99%** (2.6Gi) после падения VM |

Порядок событий подтверждает причину: пункты 1–3 гейта (`make test` **373 passed**, `make test-js`, `make lint`) прошли успешно **до** отказа, то есть PostgreSQL был доступен; сразу после этого порты 5432/5555 закрылись.

**Решение оркестратора: Docker НЕ перезапускался.** Обоснование: (а) перезапуск VM при 99% занятого диска с высокой вероятностью даст повторный ENOSPC-сбой — то есть риск ухудшить состояние машины владельца; (б) Н-8 с Волны 8 фиксирует **невыполненное действие владельца** по освобождению места, и до его выполнения любые попытки восстановления неустойчивы; (в) цена вопроса — один регрессионный подпункт по неизменённому коду, несоразмерная риску. Вместо этого пункт 4 зафиксирован как 19/20 с явным распоряжением по остатку.

**Указание QA (a12):** перед любой рантайм-проверкой убедиться, что `nc -z 127.0.0.1 5555` (или `${PG_PORT}`) открыт **и** `curl /api/sections` отвечает; при «internal server error» на всех эндпоинтах dev-backend'а сначала проверить живость PostgreSQL, и только затем заводить дефект продукта. Сообщения «все эндпоинты падают» и «UI не отрисовывается» при закрытом порте БД — **не дефекты продукта**.

**Проверка на языковые вкрапления (обязательна после каждой правки документов).** 12-й проход отредактировал **9** документов поставки (`INTERFACE.md`, 6 файлов `docs/product/`, `QA_SIMULATOR_ARCHITECTURE.md`, плюс `USER_JOURNEYS.md`/`USE_CASES.md`). Автоматический скан всех девяти: **CJK-иероглифов — 0**; срабатываний эвристики «английское служебное слово внутри русского предложения» — **26, все ложные**: термин `drag-and-drop`/`Drag-and-Drop` (13), цитаты кода (`if body is not None`, `for version, name, sql in MIGRATIONS`, `from engine.transformations import …`), серверные строки (`section name is invalid`), JSON (`{"name": "Auth"}`), а также **собственные конвенции файлов** — `### Relationships` / `**Has many** →` в `DOMAIN_MODEL.md` (строки 44–46, существовали до фичи) и английские заголовки секций ADR (`**Context:**`, `**Decision:**`) в `QA_SIMULATOR_ARCHITECTURE.md`, общие для ADR-001…ADR-007. Одна реальная утечка исполнителя («двум **competing** описаниям») была найдена и исправлена в этом же проходе → «двум конкурирующим описаниям».

**Итог 12-го прохода:** **11 из 12 пунктов гейта — ✅**, пункт 4 — ⚠ **19/20** с низким остаточным риском и явным распоряжением. Поставка считается технически готовой; два ручных хвоста (**Н-10** Firefox, **Н-11** среда + остаток MN-п.14) передаются владельцу вместе с невыполненным действием по **Н-8** (освободить диск).

### 18.13 Версионирование поставки (политика оркестратора §34, после гейта)

Версионирование выполняется **после** гейта, а не до: номер версии описывает поставленное поведение, поэтому он не вправе появляться раньше, чем это поведение проверено.

| Шаг | Факт | Как проверен |
|---|---|---|
| Запись в `CHANGELOG.md` | Новый `## [1.1.0] - 2026-11-14` **добавлен сверху**, `+65 / −0` | Собственное правило файла — «Never edit or delete existing entries — only add new ones on top». Diff чисто аддитивный (0 удалённых строк); `grep -n '^## \['` → `1.1.0`, `1.0.1`, `1.0.0` — обе прежние записи на месте и не изменены |
| Классификация semver | **MINOR**: `1.0.1 → 1.1.0` | Новое пользовательское поведение, обратно совместимое. Не PATCH (не исправление дефекта). Не MAJOR: ни один существующий контракт не сломан — поле `section_id` в `PUT /api/settings/{socket}` **опциональное и трёхсостояние** (не прислано → значение не меняется), payload `GET /api/internal/rules` побайтово прежний, миграция 002 только добавляет (`CREATE TABLE IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`), поэтому откат кода оставляет БД пригодной |
| Синхронизация `pyproject.toml` | `[project].version = "1.1.0"`, diff по-прежнему ровно **1 / 1** | AR-02 сохранён: в HEAD `1.0.0`, в рабочем дереве владельца было `1.0.1`, стало `1.1.0` — отличается **только строка версии**, числитель/знаменатель диффа не выросли |
| Совпадение источников правды | Бейдж в UI и `GET /api/version` покажут `1.1.0` | Версия парсится из CHANGELOG.md регулярным выражением `^##\s+\[?v?(\d+\.\d+\.\d+)\]?` (`main.py:269`). То же выражение прогнано по отредактированному файлу → `1.1.0`, заголовок совпадает со значением в `pyproject.toml` посимвольно |
| `main.py` НЕ правился | `_FALLBACK_VERSION = "0.0.0"` (`main.py:270`) — **страховочная константа** на случай отсутствия файла, а не зашитый номер версии | Файл остаётся на **47 / 2** (И-8, AR-02). Правка версии в двух местах создала бы второй источник правды, которого политика §34 прямо не требует |
| Перепроверка после правок | `make lint` чисто (`All checks passed!`, `39 files already formatted`, mypy `17 source files`), `make test-js` **53 / 53** | Прогнано по факту после изменения `pyproject.toml` — ruff и mypy читают его как конфигурацию, поэтому правка могла их сломать; не сломала |
| `make test` НЕ перезапускался | **373 passed** — замер пункта 1 гейта остаётся в силе | Правка затронула одну строку TOML и один Markdown-файл; ни то, ни другое не импортируется тестами. Перезапуск в условиях **Н-11** (PostgreSQL недоступен) дал бы ложный FAIL, а не новую информацию |

**Язык записи.** `CHANGELOG.md` ведётся **по-английски** — это собственная конвенция файла, заданная до фичи (записи `1.0.0` и `1.0.1` английские, русские названия элементов интерфейса в них процитированы в «ёлочках»). Новая запись следует той же конвенции, поэтому скан «русский текст без языковых вкраплений» (§18.12) к этому файлу **не применяется**: он адресован девяти документам поставки, а не журналу изменений.

---

*Конец документа `03-architecture.md`.*

