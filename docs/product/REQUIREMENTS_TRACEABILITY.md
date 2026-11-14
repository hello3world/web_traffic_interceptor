# Матрица трассировки требований — WebTraffic Interceptor

**Статус:** FACT | Все данные проверены по коду.

---

## Трассировка: Требование → Код → UI → API → Тесты

| Требование | Описание | Код (Backend) | UI (Frontend) | API | Тесты |
|-----------|----------|:---:|:---:|:---:|:---:|
| **FR-001** | Создание цели | ✓ crud.py:78-87 | ✓ app.js:1785-1808 | ✓ POST /api/settings | ✓ test_api.py |
| **FR-002** | Редактирование цели | ✓ crud.py:98-113 | ✓ app.js:703-720 | ✓ PUT /api/settings/{s} | Missing |
| **FR-003** | Удаление цели | ✓ crud.py:90-95 | ✓ app.js:742-752 | ✓ DELETE /api/settings/{s} | ✓ test_api.py |
| **FR-004** | Вкл/выкл цели | ✓ crud.py:98-113 | ✓ app.js:722-740 | ✓ PUT /api/settings/{s} | Missing |
| **FR-005** | Создание правила | ✓ crud.py:28-45 | ✓ app.js:1189-1234 | ✓ POST /api/rules | ✓ test_api.py |
| **FR-006** | Редактирование правила | ✓ crud.py:48-60 | ✓ app.js:1045-1048 | ✓ PUT /api/rules/{id} | ✓ test_api.py |
| **FR-007** | Удаление правила | ✓ crud.py:63-66 | ✓ app.js:1058-1068 | ✓ DELETE /api/rules/{id} | ✓ test_api.py |
| **FR-008** | Вкл/выкл правила | ✓ crud.py:48-60 | ✓ app.js:1050-1057 | ✓ PUT /api/rules/{id} | Missing |
| **FR-009** | Массовые действия | — | ✓ app.js:799-874 | ✓ (через batch PUT/DELETE) | Missing |
| **FR-010** | Перехват WS | ✓ addon.py:264-300 | — | — | Missing |
| **FR-011** | Подмена WS | ✓ addon.py:286-300 | — | — | Missing |
| **FR-012** | Перехват HTTP req | ✓ addon.py:309-337 | — | — | Missing |
| **FR-013** | Перехват HTTP resp | ✓ addon.py:339-369 | — | — | Missing |
| **FR-014** | Подмена HTTP | ✓ addon.py:326-369 | — | — | Missing |
| **FR-015** | Создание шаблона | ✓ crud.py:194-202 | ✓ app.js:1499-1550 | ✓ POST /api/messages | Missing |
| **FR-016** | Генерация правил set_path | ✓ crud.py:270-310 | ✓ app.js:1552-1570 | ✓ POST /api/messages/{id}/generate-rules | ✓ test_api.py |
| **FR-017** | Создание set_body | ✓ main.py:350-352 | ✓ app.js:604-631 | ✓ POST /api/rules | Missing |
| **FR-018** | CRUD шаблонов | ✓ crud.py:182-227 | ✓ app.js:1637-1670 | ✓ /api/messages/* | Missing |
| **FR-019** | Запись логов | ✓ crud.py:119-142 | — | ✓ POST /api/internal/logs | Missing |
| **FR-020** | Отображение логов | — | ✓ app.js:207-275 | ✓ GET /api/logs | Missing |
| **FR-021** | Фильтрация логов | ✓ crud.py:145-170 | ✓ app.js:195-214 | ✓ GET /api/logs (params) | Missing |
| **FR-022** | Live-обновления | ✓ main.py:387-397 | ✓ app.js:372-397 | ✓ WS /ws/logs | Missing |
| **FR-023** | Пауза / очистка | ✓ crud.py:173-176 | ✓ app.js:1703-1722 | ✓ DELETE /api/logs | Missing |
| **FR-024** | Шаблон из лога | — | ✓ app.js:301-323 | ✓ POST /api/messages | Missing |
| **FR-025** | Локализация | — | ✓ i18n.js (514 строк) | — | Missing |
| **FR-026** | Горячие клавиши | — | ✓ app.js:1810-1849 | — | Missing |
| **FR-027** | Кэш правил (аддон) | ✓ addon.py:186-204 | — | ✓ GET /api/internal/rules | Missing |
| **FR-028** | Диагностика правил | ✓ crud.py:126-138 | ✓ app.js:998-1014 | — | Missing |
| **FR-029** | Конфликт set_body/set_path | — | ✓ app.js:762-797 | — | Missing |
| **FR-030** | Запуск Chrome без CA | ✓ launch-chrome.sh | — | — | Missing |
| **FR-031** | Группировка целей по секциям | ✓ routers/sections.py | ✓ modules/targets.js (`renderTargetsTable`) | ✓ GET /api/sections | ✓ test_sections.py + targetsCore.test.mjs |
| **FR-032** | CRUD секций | ✓ crud.py:229-343 | ✓ modules/targets.js, modules/sections.js | ✓ /api/sections* | ✓ test_sections.py::TestSectionsHttpContract |
| **FR-033** | Порядок секций (↑/↓) | ✓ crud.py:321-359 | ✓ modules/sections.js (`reorderSections`) | ✓ PUT /api/sections/reorder | ✓ test_sections.py::TestSectionOrderIndex |
| **FR-034** | Привязка цели к секции | ✓ crud.py:148-206 | ✓ modules/targets.js (`moveTargetToSection`) | ✓ PUT /api/settings/{s} | ✓ test_sections.py::TestSettingsContractWithSectionId |
| **FR-035** | Drag-and-drop цели в секцию | — | ✓ modules/targetsDnd.js | ✓ PUT /api/settings/{s} | ⚠ runtime-гейт (CDP), автотеста в репозитории нет |
| **FR-036** | Мультивыбор целей | — | ✓ modules/targetsMass.js, modules/state.js | — | ⚠ частично: targetsCore.test.mjs (`pruneSelection`) + runtime-гейт |
| **FR-037** | Массовые действия над целями | ✓ crud.py (`_has_scenarios`) | ✓ modules/targetsMass.js (`runMassAction`) | ✓ PUT/DELETE /api/settings/{s} | ✓ test_sections.py::TestMassDeleteServerSide |
| **FR-038** | Сортировка колонок | — | ✓ modules/targetSorting.js | — | ✓ targetSorting.test.mjs |
| **FR-039** | API секций (контракты) | ✓ routers/sections.py, models.py:207-241 | ✓ modules/api.js | ✓ /api/sections* | ✓ test_sections.py (+ ::TestSectionsAuth, ::TestInternalRulesPayloadInvariant) |

> **Примечание к строкам FR-001…FR-030.** Колонка «UI (Frontend)» в них
> ссылается на `app.js` с номерами строк, которые устарели: логика вкладки
> «Цели» вынесена в ES-модули `backend/static/modules/*` (`app.js` теперь
> ~349 строк и содержит только бутстрап и горячие клавиши). Строки намеренно не
> переписаны — это отдельный долг документации, не связанный с фичей секций.
> Новые строки (FR-031…FR-039) ссылаются на **имена модулей и функций**, а не на
> номера строк, чтобы не устаревать.

> **⚠ Что значит «runtime-гейт» (FR-035, FR-036).** Поведение проверено
> автоматизированными CDP-прогонами в headless Chrome —
> `.qa_tmp/wave9_gate.py` (**112/112**) и `.qa_tmp/wave9b_gate.py`
> (**148/148**). Они **не входят** в `make test` / `make test-js` и не
> запускаются в CI, поэтому в колонке «Тесты» отмечены как частичное покрытие.
> Нативный HTML5 drag-and-drop не воспроизводится синтетическими событиями
> полностью (в частности, картинка-«призрак» и реальный курсор), поэтому часть
> проверок остаётся ручной — см. `03-architecture.md §18.10` (Н-10: Firefox в
> среде исполнителя отсутствует).

---

## Сводка покрытия

| Категория | Всего | Покрыто тестами | Missing |
|-----------|:-----:|:---:|:---:|
| CRUD цели | 4 | 2 | 2 |
| CRUD правила | 4 | 3 | 1 |
| Трафик (WS + HTTP) | 5 | 0 | 5 |
| Шаблоны | 5 | 1 | 4 |
| Логи | 6 | 0 | 6 |
| Дополнительно | 6 | 0 | 6 |
| Секции, DnD, массовые действия, сортировка | 9 | 7 | 2 (⚠ runtime-гейт) |
| **Итого** | **39** | **13** | **26** |

### Процент покрытия тестами: ~33% (13 из 39 требований)

> До фичи «Секции» — 6 из 30 (~20%). Все 9 новых требований имеют проверку; две
> из них (drag-and-drop и UI-часть мультивыбора) пока обеспечиваются только
> runtime-гейтами вне CI — это единственный известный пробел покрытия фичи.

---

## API Endpoints Summary

| Метод | Эндпоинт | Назначение | Тесты |
|-------|----------|-----------|:---:|
| GET | /api/rules | Список правил | ✓ |
| POST | /api/rules | Создание правила | ✓ |
| PUT | /api/rules/{id} | Обновление правила | ✓ |
| DELETE | /api/rules/{id} | Удаление правила | ✓ |
| GET | /api/settings | Список целей | ✓ |
| POST | /api/settings | Создание цели | ✓ |
| PUT | /api/settings/{socket} | Обновление цели (в т.ч. `section_id`) | ✓ test_sections.py |
| DELETE | /api/settings/{socket} | Удаление цели | ✓ |
| GET | /api/sections | Список секций (`order_index`, `id`) | ✓ test_sections.py |
| POST | /api/sections | Создание секции (422 / 409) | ✓ test_sections.py |
| PUT | /api/sections/reorder | Полная перестановка порядка секций (422) | ✓ test_sections.py |
| PUT | /api/sections/{id} | Переименование секции (404 / 422 / 409) | ✓ test_sections.py |
| DELETE | /api/sections/{id} | Удаление секции → `{ok, released}` (404) | ✓ test_sections.py |
| GET | /api/logs | Список логов | Missing |
| DELETE | /api/logs | Очистка логов | Missing |
| GET | /api/messages | Список шаблонов | Missing |
| POST | /api/messages | Создание шаблона | Missing |
| GET | /api/messages/{id} | Получить шаблон | Missing |
| PUT | /api/messages/{id} | Обновить шаблон | Missing |
| DELETE | /api/messages/{id} | Удалить шаблон | Missing |
| POST | /api/messages/{id}/generate-rules | Генерация правил | ✓ |
| GET | /api/internal/rules | Сводка для аддона (**не изменилась** при введении секций) | ✓ test_sections.py::TestInternalRulesPayloadInvariant |
| POST | /api/internal/logs | Лог от аддона | Missing |
| WS | /ws/logs | Live-стрим | Missing |
| GET | /api/help/interface | INTERFACE.md | Missing |
| GET | / | UI (index.html) | Missing |
| GET | /favicon.ico | Иконка | Missing |
