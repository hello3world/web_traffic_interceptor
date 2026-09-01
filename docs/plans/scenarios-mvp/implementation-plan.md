# План реализации MVP «Сценарии» — Implementation Plan

**Статус документа:** READY FOR DEVELOPER
**Дата:** 2026-08-16
**Автор роли:** Planner
**Каталог плана:** `docs/plans/scenarios-mvp/`
**Состав плана:** настоящий обзор, `epics.md`, `development-tasks.md`, `dependencies.md`, `development-order.md` (единственный авторитетный источник порядка выполнения)

---

## MODE / SCOPE / DECISION

```text
MODE:             PLANNING (декомпозиция утверждённой архитектуры на задачи Developer)
SCOPE:            MVP первой поставки QA Traffic Simulator: сущность Scenario
                  (CRUD + activate/deactivate), вынос rule engine из addon.py
                  в mitmproxy/engine/, доставка активных сценариев аддону через
                  мёрж в /api/internal/rules, UI-вкладка «Сценарии»,
                  versioned-миграции БД.
DECISION:         План построен строго на утверждённой архитектуре
                  (docs/architecture/QA_SIMULATOR_ARCHITECTURE.md, статус
                  READY FOR PLANNER, все findings architecture review закрыты).
                  Никаких новых архитектурных решений план не вводит.
NEXT STEP:        Developer выполняет задачи в порядке development-order.md.
```

---

## 1. Цель плана

Превратить утверждённую архитектуру MVP трансформации
**WebTraffic Interceptor → QA Traffic Simulator** в исполнимую последовательность
задач, каждую из которых Developer-агент выполняет за один подход без продуктовых
и архитектурных решений.

Результат поставки: core-loop «создать сценарий → активировать → получить
изменённое состояние трафика → деактивировать» работает end-to-end, при этом
весь существующий функционал сохранён (FR-M6).

## 2. Scope MVP (что входит)

| Блок | Содержание | Источник |
|---|---|---|
| Доменная модель | таблицы `scenarios`, `scenario_rules`, `schema_migrations`; versioned-runner миграций в `init_db()` | FR-M1, арх. §4–5, ADR-005 |
| Rule engine | `mitmproxy/engine/` (matcher/rules/transformations + заглушки conditions/network/scenarios), тонкий `addon.py` с реэкспортами, Docker-образ с движком | FR-M2, арх. §7, ADR-003 |
| Backend сценариев | Pydantic-модели, CRUD в `crud.py`, `routers/scenarios.py`, `apply_scenario_overrides` в `services.py`, мёрж в `internal.py`, 409 при удалении цели со сценариями | FR-M3/FR-M4, арх. §6, §8, ADR-001/002/004/006 |
| UI | вкладка «Сценарии»: список + модал-редактор + тумблер activate/deactivate по UX-спеке | FR-M5, `docs/product/QA_SIMULATOR_UX_SPEC.md` |
| Сквозной gate | 162+N тестов, ruff/ruff format/mypy, Docker build, README (раздел Scenarios), dogfood «Miner Offline» | FR-M6, бриф §3 |

## 3. Что НЕ входит в план (вне MVP, не планировать)

Conditions (Phase 3), network simulation (Phase 4), WS close/sequences (Phase 4/5),
create scenario from log / quick actions (Phase 3), JSON tree editor, record/replay
(Phase 6), import/export `.wsi.json` и Duplicate, CLI (Phase 7), Projects/Dashboard/
поиск (Phase 8). Заделы под них (пустые модули-заглушки `engine/conditions.py`,
`engine/network.py`, `engine/scenarios.py`; опциональный prefill-параметр
конструктора модала) выполняются ровно в объёме, указанном в архитектуре/UX-спеке,
без функционального наполнения.

## 4. Входные документы

1. `docs/architecture/QA_SIMULATOR_ARCHITECTURE.md` — утверждённая архитектура: §18 (AWP-01…AWP-04 + сквозной gate), §4–8 (модель данных, миграции, доставка, движок, REST API), §9 (ADR-001…006), §14 (совместимость с тестами), Приложение A (словарь контрактов).
2. `docs/product/QA_SIMULATOR_PRODUCT_BRIEF.md` — FR-M1…FR-M6 (§5.2), out-of-scope (§5.4), dogfood-сценарий «Miner Offline» (§3, fit-критерий).
3. `docs/product/QA_SIMULATOR_UX_SPEC.md` — спецификация UI: §2 (навигация), §4 (экран S1 список), §5 (экран S2 редактор), §6 (экран S3 toggle), §9 (i18n-ключи), §12.1 (DoD Developer), §12.2 (QA-чек-лист).
4. Верифицированный код: `backend/app/{database,crud,services,models}.py`, `backend/app/routers/{internal,settings}.py`, `backend/tests/conftest.py`, `mitmproxy/addon.py`, `mitmproxy/Dockerfile`, `backend/static/*`, `Makefile`.

## 5. Жёсткие ограничения (действуют для каждой задачи)

1. **Backward compatibility:** 162 регрессионных теста проходят **без правок**;
   поведение аддона и контракт `/api/internal/rules` не меняются при отсутствии
   активных сценариев (payload побайтово идентичен текущему).
2. **Логика переносится 1-в-1** — никаких «попутных улучшений» семантики при
   выносе движка; `build_internal_rules` не изменяется.
3. **stdlib-only** в `mitmproxy/engine/` (бинарный образ mitmproxy, бриф §9.3).
4. **CI не меняется** (ruff check + ruff format + mypy только `backend/app/` + pytest;
   mypy на `mitmproxy/` не запускается — арх. §14.5/ARCH-003).
5. Существующие `SCHEMA`/`_migrate()` в `database.py` **заморожены** (не редактировать);
   новые изменения схемы — только версиями 001+ (ADR-005).
6. Порты/контейнеры Docker Compose не менять; новых внешних зависимостей нет.

## 6. Фазирование

| Фаза | Содержание | Задачи | Критерий выхода |
|---|---|---|---|
| **A. Фундамент** | Миграции БД + вынос rule engine | TASK-01 → TASK-02 → TASK-03 | миграции идемпотентны; движок вынесен, 162 теста зелёные, контейнер mitmproxy применяет правила |
| **B. Backend сценариев** | Модели/CRUD → REST API → delivery-мёрж | TASK-04 → TASK-05 → TASK-06 | API сценариев работает (200/404/409/422), активный сценарий виден в `/api/internal/rules` |
| **C. UI** | Список → редактор | TASK-07 → TASK-08 | вкладка «Сценарии» по UX-спеке, чек-листы UX §12 |
| **D. Gate поставки** | Регрессия + README + dogfood | TASK-09 | критерий готовности §7 выполнен |

Порядок внутри фаз и между фазами зафиксирован в `development-order.md`.
Технически допустимый параллелизм (TASK-02/03 независимы от TASK-01) указан в
`dependencies.md`; при последовательном выполнении одним Developer-агентом
используется единая авторитетная последовательность.

## 7. Критерий готовности поставки (TASK-09, FR-M6)

1. **Тесты:** 162 существующих + все новые тесты зелёные (`cd backend && python -m pytest tests/ -v`); новых тестов не меньше функционального объёма изменений (engine, миграции, мёрж, API, integration).
2. **Качество кода:** `ruff check backend/app/ backend/tests/ mitmproxy/` — 0 замечаний; `ruff format` применён; `mypy backend/app/` — 0 ошибок. Команды CI не меняются.
3. **Docker:** `docker compose up -d --build` собирает и поднимает все контейнеры; на существующей базе миграции применяются без потери данных (`targets/rules/logs/messages`).
4. **Dogfood-сценарий «Miner Offline»** (gate поставки, бриф §3): через UI создать сценарий (цель WS, правила `set_path miners[0].status=offline`, `set_key hashrate=0`) → сохранить → активировать → в течение 2–3 с тестируемое приложение показывает ожидаемое состояние, в логах WSI `changed=true` → деактивировать → исходное поведение вернулось.
5. **README** обновлён: раздел Scenarios + задокументировано поведение «`set_body` активного сценария вытесняет standalone-правила того же направления; при deactivate standalone-поведение возвращается» (арх. §6.4/ARCH-011), а также правило детерминизма конфликтов (меньший id сценария выигрывает на уровне слота).
6. **Регрессия §26 spec:** все существующие вкладки UI, interception, 4 типа правил, targets, messages, logs, live stream, API, auth, CORS, retention, порты 8888/8887 работают без изменений.

## 8. Первый vertical slice и контрольные точки

Максимально ранние проверяемые срезы:

| Контрольная точка | После задачи | Что проверяется |
|---|---|---|
| VS-0 | TASK-01 | повторный `init_db()` идемпотентен; новые таблицы созданы; легаси-данные целы; все 162 теста зелёные с обновлённым `fresh_db` |
| VS-1 | TASK-02 | rule engine вынесен: 162 теста зелёные **без правок**, `addon.py` не содержит определений функций применения |
| VS-2 | TASK-03 | контейнер mitmproxy стартует с движком и применяет правила (приёмка AWP-02 завершена) |
| VS-3 | TASK-06 | **первый полный backend-срез ценности:** `POST /api/scenarios` → `POST /api/scenarios/{id}/activate` → `GET /api/internal/rules` содержит правила сценария → аддон применяет их тем же пайплайном движка; после deactivate payload возвращается. Проверяется curl-сценарием на поднятом docker compose без ожидания UI |
| VS-4 | TASK-08 | полный UI-цикл dogfood «Miner Offline» (чек-лист UX §12.2, п.1) доступен вручную |
| GATE | TASK-09 | формальный критерий поставки (§7) |

## 9. Трассируемость (кратко)

| Требование | Задачи | Эпик |
|---|---|---|
| FR-M1 (модель данных, миграции) | TASK-01 | EPIC-01 |
| FR-M2 (rule engine, 162 теста, unit-тесты движка) | TASK-02, TASK-03 | EPIC-02 |
| FR-M3 (CRUD API, auth, валидация) | TASK-04, TASK-05 | EPIC-03 |
| FR-M4 (доставка аддону, детерминизм, TTL) | TASK-06 | EPIC-03 |
| FR-M5 (UI список/редактор/toggle) | TASK-07, TASK-08 | EPIC-04 |
| FR-M6 (backward compatibility gate) | TASK-09 (+ DoD каждой задачи) | EPIC-GATE |
| ADR-004 / UX §10.4 (409 при удалении цели) | TASK-04 | EPIC-03 |
| UX §12.1/§12.2 (DoD и QA-чек-лист UI) | TASK-07, TASK-08 | EPIC-04 |

Детальная трассируемость каждой задачи — в `development-tasks.md`.

## 10. Риски плана (из арх. §16) и их закрытие задачами

| Риск | Задача-митигация |
|---|---|
| R1 рефакторинг addon.py сломает тесты | TASK-02: реэкспорты, перенос 1-в-1, прогон 162 тестов в DoD |
| R2 мёрж изменит payload без сценариев | TASK-06: интеграционный тест «сценариев нет → payload идентичен» |
| R4 миграция 001 на «живой» базе | TASK-01: аддитивный DDL, `IF NOT EXISTS`, транзакции; приёмка в TASK-09 на docker compose с данными |
| R5 импорт `engine/` в контейнере | TASK-03: `COPY engine/` + приёмочный запуск контейнера |
| R6 конфликты очистки fresh_db | TASK-01: порядок очистки с учётом FK (дети раньше родителей) |
| R7 TTL-задержка воспринята как «не работает» | TASK-07/08: тост активации с подсказкой 2–3 с и переходный бейдж (UX §6.1) |

## 11. Открытые вопросы

Неоднозначностей, блокирующих планирование, в утверждённой архитектуре не выявлено
(все U1–U3 закрыты ADR, все findings architecture review закрыты). Зафиксированы
уточнения, не требующие новых архитектурных решений и не блокирующие старт:

1. **Структура UI-модуля: файл vs каталог.** UX-спека §10.5 допускает
   `modules/scenarios.js` либо `modules/scenarios/` при декомпозиции (риск R6 брифа).
   *Рекомендация в рамках существующих конвенций:* реализовать единым файлом
   `backend/static/modules/scenarios.js` (по образцу `rules.js` — тоже один файл
   сопоставимого объёма); на подкаталог переходить только если файл станет
   неуправляемым — это не продуктовое решение, а внутренняя организация кода.
2. **Место проверки 401 для `/api/scenarios/*`.** Существующие тесты auth
   (`test_phase0.py`) покрывают middleware паттерном monkeypatch `main.API_TOKEN`.
   *Рекомендация:* в TASK-05 добавить проверку 401 для сценарных маршрутов тем же
   паттерном — переиспользование существующего механизма, нового решения не требуется.
3. **Порядок очистки `fresh_db`** — не вопрос, а зафиксированное архитектурой
   (§14.2) обязательное изменение conftest в TASK-01:
   `scenario_rules → scenarios → rules → logs → settings → messages`.

Продуктовое допущение арх. §6.4 (приоритет «сценарий vs standalone») реализуется
строго как рабочее допущение (сценарий перезаписывает standalone в том же слоте)
и эскалируется BA после dogfood; план его не пересматривает.

## 12. Передача в работу

- **Единственный авторитетный источник порядка выполнения** — `development-order.md`.
- Формат и acceptance criteria каждой задачи — `development-tasks.md`.
- Граф зависимостей — `dependencies.md`.
- Эпики соответствуют архитектурным work packages AWP-01…AWP-04 + сквозной gate (арх. §18).
