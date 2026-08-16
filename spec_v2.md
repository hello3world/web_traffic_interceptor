Да. Я бы дал AI-агенту не просто список фич, а **единое техническое ТЗ + правила разработки**, чтобы агент сначала разобрал существующий код, а затем внедрял изменения поэтапно и не сломал текущий функционал.

Ниже спецификация, которую можно передать агенту как основной development task. Она основана на текущем описании проекта: FastAPI + PostgreSQL + mitmproxy addon + WebSocket live stream + web UI, с уже существующими targets/rules/messages/logs. 

# Спецификация: WebTraffic Interceptor → QA Traffic Simulator

## 1. Цель проекта

Развить текущий **WebTraffic Interceptor** из инструмента для ручной подмены HTTP/WebSocket JSON-трафика в полноценный QA-инструмент для:

* перехвата HTTP/WebSocket-трафика;
* изменения запросов и ответов;
* симуляции backend-состояний;
* симуляции сетевых ошибок;
* создания переиспользуемых QA-сценариев;
* записи и воспроизведения сценариев;
* управления сценариями через UI;
* последующей интеграции с Playwright/CLI/CI.

Текущая архитектура должна быть сохранена как основа:

```text
Browser
   ↓
mitmproxy
   ↓
addon.py
   ↓
Backend / FastAPI
   ↓
PostgreSQL
   ↓
Web UI
```

Текущий проект уже поддерживает HTTP и WebSocket interception, JSON transformation, правила, targets, logs и messages. 

---

# 2. Главный продуктовый результат

После реализации пользователь должен иметь возможность сделать следующее:

```text
1. Запустить WebTraffic Interceptor

2. Открыть тестируемое приложение

3. Увидеть реальные HTTP/WS запросы

4. Выбрать конкретный traffic event

5. Нажать "Create Scenario"

6. Изменить необходимые данные

7. Добавить network behavior

8. Сохранить сценарий

9. Активировать сценарий

10. Обновить приложение

11. Получить нужное backend/network состояние
```

Например:

```text
Scenario: Miner Offline

Target:
WebSocket /api/v1/miners

Rules:
status = "offline"
hashrate = 0
temperature = 0

Network:
delay = 1000ms

Result:
Frontend должен показать Offline.
```

---

# 3. Основные новые сущности

Необходимо ввести следующие концепции.

## 3.1 Project

Проект группирует targets, rules и scenarios.

```text
Project
 ├── Targets
 ├── Rules
 ├── Messages
 └── Scenarios
```

Пример:

```text
BixBit Dashboard
```

---

## 3.2 Target

Существующая сущность должна сохраниться.

Тип:

```text
HTTP
WS
```

Поля:

```text
id
project_id
name
kind
url_match
method
enabled
created_at
updated_at
```

Для WS:

```text
kind = ws
```

Для HTTP:

```text
kind = http
method = GET | POST | PUT | PATCH | DELETE | ANY
```

Текущий проект уже использует URL substring matching и HTTP method filtering. 

---

# 4. Scenario

Это главная новая сущность.

Scenario представляет собой набор правил, которые вместе моделируют конкретное состояние приложения.

Пример:

```text
Miner Offline
```

Структура:

```text
Scenario
 ├── metadata
 ├── conditions
 ├── transformations
 └── network actions
```

Поля:

```text
id
project_id
name
description
enabled
status
created_at
updated_at
```

Status:

```text
inactive
active
```

---

# 5. Scenario Rules

Scenario должен содержать набор transformation rules.

Поддержать существующие:

```text
set_key
replace
set_path
```

Текущая система уже поддерживает эти три типа правил. 

Но структура должна быть расширена.

```json
{
  "target": "/api/miners",
  "direction": "response",
  "rule_type": "set_path",
  "path": "miners[0].status",
  "value": "offline",
  "value_type": "string"
}
```

---

# 6. Новый Rule Engine

Необходимо вынести логику применения правил в отдельный независимый модуль.

Например:

```text
mitmproxy/
    addon.py
    rule_engine/
        __init__.py
        matcher.py
        transformer.py
        conditions.py
        network.py
```

`addon.py` не должен содержать всю бизнес-логику.

Архитектура:

```text
HTTP/WS Flow
      ↓
Target Matcher
      ↓
Scenario Matcher
      ↓
Rule Engine
      ↓
Transformation
      ↓
Network Simulation
      ↓
Modified Flow
```

---

# 7. Conditions

Добавить условия применения правил.

Минимально:

```text
URL contains
HTTP method
HTTP status
JSON path exists
JSON value equals
JSON value contains
```

Пример:

```json
{
  "condition": {
    "path": "miner.status",
    "operator": "equals",
    "value": "online"
  }
}
```

Поддержать операторы:

```text
equals
not_equals
contains
not_contains
exists
not_exists
greater_than
less_than
greater_or_equal
less_or_equal
```

---

# 8. Transformation Engine

Поддержать:

### set value

```text
miner.status = offline
```

### replace

```text
online → offline
```

### delete

```text
miner.temperature → DELETE
```

### add

```text
miner.error = "Connection lost"
```

### array manipulation

```text
items[0].status = offline
```

### complete response replacement

```json
{
  "status": "error",
  "message": "Backend unavailable"
}
```

---

# 9. Network Simulation

Это одна из ключевых новых возможностей.

Создать Network Action.

## Delay

```text
delay_ms = 3000
```

## Timeout

```text
timeout = true
```

## Drop

```text
drop = true
```

## HTTP status override

Поддержать:

```text
400
401
403
404
409
429
500
502
503
504
```

Пример:

```json
{
  "type": "http_error",
  "status": 503
}
```

---

# 10. WebSocket simulation

Для WS добавить:

```text
delay message
drop message
modify message
close connection
send message
```

Особенно важна возможность:

```text
Close WebSocket
```

с параметрами:

```text
close_code
close_reason
```

Например:

```text
1006
Connection lost
```

---

# 11. Stateful WebSocket scenarios

Добавить последовательность событий.

Например:

```text
Scenario: Miner lifecycle

Step 1
status = connecting

Step 2
status = online

Step 3
status = degraded

Step 4
status = offline

Step 5
close websocket
```

Структура:

```text
Scenario
   ↓
Sequence
   ↓
Step 1
Step 2
Step 3
...
```

Каждый step может иметь:

```text
delay
condition
transformations
network action
```

---

# 12. Capture mode

Добавить режим:

```text
CAPTURE
```

В UI:

```text
[ Start Capture ]
```

После запуска инструмент записывает:

```text
HTTP request
HTTP response
WS connection
WS message
WS close
```

Каждому event присвоить:

```text
timestamp
target
direction
url
method
headers
body
status
```

---

# 13. Create Scenario from Event

В Logs добавить:

```text
Create Scenario
```

После нажатия:

```text
Scenario name:
[ Miner Offline ]

Target:
[ Miner WebSocket ]

Source event:
[ selected event ]
```

После подтверждения открыть Scenario Editor.

---

# 14. Scenario Editor

Создать отдельную страницу:

```text
Scenarios
```

Карточка:

```text
┌───────────────────────────────┐
│ Miner Offline                 │
│ WebSocket /miners             │
│                               │
│ 4 transformations             │
│ 1 network action              │
│                               │
│ ● Active                      │
│                               │
│ [Edit] [Duplicate] [Export]  │
│ [Delete]                      │
└───────────────────────────────┘
```

---

# 15. Scenario Editor UX

Редактор должен иметь:

```text
General
Target
Conditions
Transformations
Network
Sequence
```

Например:

```text
Scenario
────────────────────────

Name
[ Miner Offline ]

Target
[ Miner WS ]

Conditions
[ + Add condition ]

Transformations
[ + Add transformation ]

Network
[ + Add network action ]

Sequence
[ + Add step ]

        [ Save ]
```

---

# 16. JSON visual editor

Текущий механизм «Разложить на поля» нужно сохранить и развить.

Сейчас пользователь может вставить JSON и получить paths вроде:

```text
value
items[0].value
user.name
```

а затем автоматически создать `set_path` rules. 

Новый editor должен позволять:

```text
JSON tree

▼ miner
   ▼ status
      online

   ▼ temperature
      65

   ▼ hashrate
      95
```

Клик:

```text
temperature
```

открывает:

```text
Current value: 65

New value:
[ 0 ]

Type:
number

[Apply]
```

---

# 17. Quick actions

Для каждого traffic event добавить:

```text
Mock response
Modify
Create rule
Create scenario
Copy JSON
Replay
Block
Delay
```

---

# 18. Mock Response

Добавить возможность полностью заменить ответ.

Пример:

```text
GET /api/dashboard
```

вместо реального backend response:

```json
{
  "status": "offline",
  "miners": []
}
```

Это должно работать без изменения backend.

---

# 19. Record & Replay

Добавить:

```text
Record
```

и:

```text
Replay
```

Replay должен позволять воспроизводить сохранённые события.

Минимальная версия:

```text
record traffic
↓
save recording
↓
convert recording to scenario
```

---

# 20. Import / Export

Добавить формат:

```text
.wsi.json
```

Пример:

```json
{
  "version": 1,
  "project": "BixBit",
  "scenario": {
    "name": "Miner Offline"
  },
  "targets": [],
  "rules": [],
  "network": []
}
```

Экспорт должен быть полностью независим от PostgreSQL.

---

# 21. Git-friendly configuration

Все scenarios должны иметь возможность храниться в Git.

Пример:

```text
qa-scenarios/
    miner-offline.wsi.json
    miner-online.wsi.json
    api-500.wsi.json
    empty-dashboard.wsi.json
```

---

# 22. CLI

Создать CLI:

```bash
wsi start
wsi stop
wsi status
```

Scenario:

```bash
wsi scenario list
wsi scenario activate "Miner Offline"
wsi scenario deactivate "Miner Offline"
wsi scenario export "Miner Offline"
wsi scenario import miner-offline.wsi.json
```

---

# 23. Playwright integration

Добавить возможность использовать API инструмента из тестов.

Например:

```python
client.activate_scenario("miner-offline")

page.goto(APP_URL)

expect(
    page.locator("[data-testid='miner-status']")
).to_have_text("Offline")
```

Минимальная интеграция может быть HTTP API, отдельный Python package пока не обязателен.

---

# 24. REST API

Добавить:

```text
GET    /api/scenarios
POST   /api/scenarios
GET    /api/scenarios/{id}
PUT    /api/scenarios/{id}
DELETE /api/scenarios/{id}

POST   /api/scenarios/{id}/activate
POST   /api/scenarios/{id}/deactivate

POST   /api/scenarios/{id}/duplicate

GET    /api/scenarios/{id}/export
POST   /api/scenarios/import
```

Network actions:

```text
POST /api/scenarios/{id}/network
PUT  /api/scenarios/{id}/network/{action_id}
DELETE ...
```

---

# 25. Database

Добавить минимум:

```text
projects
scenarios
scenario_rules
scenario_conditions
scenario_network_actions
scenario_steps
recordings
recording_events
```

При этом существующие:

```text
targets
rules
messages
logs
```

не удалять без необходимости.

Текущий проект уже централизует PostgreSQL в backend. 

---

# 26. Backward compatibility

Критически важно:

**существующий функционал не должен исчезнуть.**

Должны продолжить работать:

```text
HTTP interception
WS interception
set_key
replace
set_path
Messages
Targets
Logs
Live WebSocket stream
API
Docker Compose
Chrome launcher
Authentication
CORS
Retention
```

Особенно важно не ломать текущий `addon.py`.

---

# 27. UI Navigation

Предлагаемая структура:

```text
Dashboard

Traffic
 ├── Live
 ├── HTTP
 └── WebSocket

Scenarios
 ├── All
 ├── Active
 └── Recordings

Rules

Targets

Messages

Projects

Settings
```

---

# 28. Dashboard

Добавить overview:

```text
Traffic
────────────────────────

HTTP        1,284
WebSocket     482

Modified       73
Errors          12

Active scenarios
────────────────────────

● Miner Offline
● API 500
```

---

# 29. Search

Глобальный поиск:

```text
URL
target
scenario
JSON key
JSON value
HTTP method
status
```

Например:

```text
search: miner
```

возвращает:

```text
WS /miners
Scenario: Miner Offline
Rule: miner.status
```

---

# 30. Filtering

Для Logs:

```text
Type
[All | HTTP | WS]

Direction
[All | Request | Response]

Target
[All]

Scenario
[All]

Changed
[All | Changed | Unchanged]

Status
[All | 2xx | 4xx | 5xx]
```

---

# 31. Performance requirements

Нельзя допустить, чтобы UI или addon блокировали обработку traffic.

Требования:

```text
Rule lookup: O(1) / indexed cache
Scenario lookup: cached
DB operations: asynchronous/background where possible
Logs: batching where appropriate
```

Текущий addon уже использует TTL-кэш правил `RULES_TTL`, поэтому новый engine должен учитывать существующий механизм кэширования. 

---

# 32. Security

Сохранить существующие:

```text
API_TOKEN
INTERNAL_TOKEN
CORS
localhost proxy binding
security headers
```

Текущий проект уже имеет эти механизмы. 

Новые API endpoints должны использовать существующую auth middleware.

Нельзя:

* логировать секреты;
* сохранять Authorization headers в открытом виде;
* сохранять cookies без необходимости;
* экспортировать credentials.

В export добавить:

```text
redact_sensitive_data = true
```

---

# 33. Testing strategy

Для каждой новой функции обязательны тесты.

### Unit

```text
RuleMatcher
ConditionEvaluator
JSONTransformer
NetworkAction
ScenarioEngine
SequenceEngine
```

### Integration

```text
HTTP → Scenario → transformation
WS → Scenario → transformation
HTTP → network error
WS → close
Scenario activation
Scenario deactivation
```

### API

Все новые endpoints.

### E2E

Минимальный сценарий:

```text
Start services
↓
Activate scenario
↓
Open test application
↓
Generate request
↓
Verify modified response
```

В проекте уже есть pytest unit/integration/addon tests и CI pipeline, поэтому новые тесты должны быть встроены в существующую структуру, а не создавать отдельную тестовую систему. 

---

# 34. CI

Pipeline:

```text
lint
↓
typecheck
↓
unit tests
↓
integration tests
↓
build Docker
↓
E2E
```

Нельзя считать feature готовой, если:

```text
ruff fails
mypy fails
pytest fails
Docker build fails
```

---

# 35. Docker

Не менять основной способ запуска:

```bash
docker compose up -d --build
```

Существующие порты сохранить:

```text
UI     8888
Proxy  8887
```

И возможность override через environment variables должна остаться. 

---

# 36. Архитектурное ограничение

**Не превращать `addon.py` в монолит.**

Целевая структура:

```text
mitmproxy/
    addon.py

    engine/
        matcher.py
        scenarios.py
        rules.py
        conditions.py
        transformations.py
        network.py
        websocket.py

backend/
    app/
        routers/
            scenarios.py
            recordings.py

        services/
            scenario_service.py
            recording_service.py
            export_service.py

        repositories/
            scenario_repository.py

        models/
            scenario.py
```

Frontend:

```text
static/
    modules/
        scenarios/
        recordings/
        traffic/
        rules/
        targets/
        messages/
```

---

# 37. Порядок реализации

Я бы **не давал агенту сделать всё сразу**.

Разбить на фазы.

### Phase 1 — Refactoring

```text
Rule Engine
Scenario domain model
DB migrations
API foundation
```

Без изменения UX.

### Phase 2 — Scenario MVP

```text
Scenario CRUD
Activate/deactivate
Scenario rules
Scenario editor
```

### Phase 3 — Traffic UX

```text
Create scenario from log
JSON visual editor
Quick actions
```

### Phase 4 — Network Simulation

```text
delay
timeout
drop
HTTP errors
WS close
```

### Phase 5 — Stateful WS

```text
sequence
steps
timers
conditions
```

### Phase 6 — Record & Replay

```text
capture
recording
replay
convert recording → scenario
```

### Phase 7 — Automation

```text
CLI
Playwright API
CI integration
```

### Phase 8 — Product polish

```text
Dashboard
search
filters
projects
documentation
UX
```

---

# 38. Definition of Done

AI-agent не должен считать задачу завершённой просто потому, что код компилируется.

Feature считается готовой, если:

```text
[ ] Existing tests pass
[ ] New tests added
[ ] Ruff passes
[ ] Mypy passes
[ ] Docker build passes
[ ] API documented
[ ] UI implemented
[ ] Error handling implemented
[ ] Auth respected
[ ] No secrets leaked
[ ] Existing functionality works
[ ] README updated
```

---

# 39. Правила работы AI-агента

Я бы обязательно добавил агенту эти ограничения.

**Перед изменением кода:**

1. Изучить текущую архитектуру.
2. Найти существующие модели БД.
3. Найти текущий rule engine.
4. Найти addon lifecycle.
5. Найти API routers.
6. Найти frontend state management.
7. Найти существующие тесты.
8. Составить план изменений.
9. Не начинать реализацию до анализа зависимостей.

**Во время разработки:**

* не переписывать проект с нуля;
* не удалять существующие функции;
* не менять публичный API без необходимости;
* не дублировать существующую бизнес-логику;
* не помещать бизнес-логику в frontend;
* не помещать всю логику в `addon.py`;
* использовать существующие модели и сервисы;
* добавлять миграции для изменения БД;
* добавлять тесты вместе с функциональностью.

---

# 40. Очень важное правило для AI

Агент должен работать **итеративно**.

Не:

```text
"Implement the whole specification"
```

а:

```text
Analyze
↓
Plan
↓
Phase 1
↓
Test
↓
Review
↓
Phase 2
↓
Test
↓
Review
```

После каждой фазы агент должен предоставить:

```text
Implemented
Changed files
Database changes
API changes
Tests added
Tests passed
Known issues
Next phase
```

---

## Итоговая концепция

Я бы зафиксировал для AI-агента такую продуктовую модель:

```text
                  WebTraffic Interceptor
                           │
             ┌─────────────┴─────────────┐
             │                           │
          Traffic                    Scenarios
             │                           │
       ┌─────┴─────┐              ┌─────┴─────┐
       │           │              │           │
      HTTP         WS          Transform    Network
       │           │              │           │
       └─────┬─────┘              └─────┬─────┘
             │                          │
             └──────────┬───────────────┘
                        │
                    QA Simulator
                        │
              ┌─────────┼─────────┐
              │         │         │
           Manual    Playwright   CI
           Testing    Testing    Testing
```

То есть конечная идея продукта:

> **WebTraffic Interceptor — QA Traffic Simulator, который позволяет тестировщику симулировать backend-состояния, ошибки и сетевые проблемы на реальном frontend без изменения backend.**

Это уже значительно более сильный продукт, чем просто UI над mitmproxy. И самое главное — большая часть необходимого фундамента у тебя уже реализована: interception, JSON modification, targets, rules, messages, logs, API, Docker и CI. 
