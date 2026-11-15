# Модель домена — WebTraffic Interceptor

**Статус:** FACT | **Подтверждённость:** Confirmed (database.py, models.py)
**Версия модели:** 2.0.0 — standalone-правила удалены (миграция 003); подмена
живёт только внутри сценариев.

---

## Обзор сущностей

```
┌─────────────┐   1:N (CASCADE)  ┌─────────────┐  1:N (CASCADE) ┌────────────────┐
│   Target    │─────────────────│  Scenario   │───────────────│  ScenarioRule  │
│ (settings)  │                 │ (scenarios) │               │(scenario_rules)│
└─────────────┘                 └─────────────┘               └────────────────┘
        ▲ N:1 (опционально, ON DELETE SET NULL)
┌─────────────┐
│   Section   │
│ (sections)  │
└─────────────┘

┌─────────────┐                  ┌─────────────┐
│  Message    │                  │    Log      │
│ (messages)  │                  │   (logs)    │
└─────────────┘                  └─────────────┘
```

---

## Target (Цель трафика)

**Таблица:** `settings`  
**Назначение:** Именованная цель, определяющая какой трафик перехватывать.

### Атрибуты

| Атрибут | Тип | Обязательный | Описание |
|---------|-----|:---:|----------|
| `socket` | TEXT (PK) | Да | Уникальное имя цели (напр. «List») |
| `url_match` | TEXT | Да | Подстрока URL для матчинга |
| `enabled` | INTEGER | Да | 1 = включена, 0 = выключена |
| `kind` | TEXT | Да | `ws` или `http` |
| `method` | TEXT | Нет | HTTP-метод (для HTTP-целей), NULL = любой |
| `section_id` | INTEGER | Нет | FK → `sections.id`, `ON DELETE SET NULL`. NULL = цель вне групп («Без секции») |

### Relationships
- **Has many** → Scenarios (по `socket`, `ON DELETE CASCADE`)
- **Has many** → Logs (по `socket`)
- **Has many** → Messages (по `socket`, опционально)
- **Optionally belongs to** → Section (по `section_id`, N:1, может быть NULL)

### Lifecycle
```
Not Exists → Created (POST /api/settings, опционально сразу с section_id)
           → Enabled (enabled=1)
           → Disabled (enabled=0, PUT)
           → Enabled (PUT)
           → Assigned to Section (PUT /api/settings/{socket} с section_id)
           → Released from Section (PUT с section_id = null)
           → Deleted (DELETE /api/settings/{socket}, каскадное удаление сценариев
                      и их правил; 200, защита 409 отменена в 2.0.0)
```

### Business Rules
- Имя уникально (PRIMARY KEY).
- При удалении каскадно удаляются все сценарии цели и их правила. Подтверждение
  (одиночное и массовое) сообщает число удаляемых сценариев.
- Создание цели НЕ порождает базовый сценарий: он появляется при миграции 003
  для уже существующих целей либо при генерации правил без явного сценария.
- При `enabled=false` аддон пропускает трафик этой цели (мастер-рубильник
  перехвата; сценарии при этом не применяются).
- Для WS-целей `method` не используется (NULL).
- `section_id` — только группировка в UI: на матчинг трафика и на выдачу правил
  аддону (`GET /api/internal/rules`) не влияет.
- Удаление секции обнуляет `section_id` у её целей; сами цели и их сценарии
  сохраняются.
- `section_id`, ссылающийся на несуществующую секцию, отклоняется (422).

---

## Section (Секция целей)

**Таблица:** `sections`  
**Назначение:** Именованная группа целей — способ организовать список целей на
вкладке «Цели». **Чисто презентационная сущность**: не участвует в матчинге
трафика и не попадает в выдачу правил аддону.

Введена версионированной миграцией `002` (`database.py: MIGRATIONS`). Апгрейд
существующей БД идемпотентен: уже применённые версии не переигрываются
(`schema_migrations`), существующие цели остаются с `section_id = NULL`.

### Атрибуты

| Атрибут | Тип | Обязательный | Описание |
|---------|-----|:---:|----------|
| `id` | SERIAL (PK) | Авто | Уникальный ID |
| `name` | TEXT | Да | Имя секции, хранится уже нормализованным (без пробелов по краям) |
| `order_index` | INTEGER | Да | Позиция в списке групп; `UNIQUE`, серверный ручной порядок |
| `created_at` | TIMESTAMP | Авто | Дата создания (`NOW()`) |

Поля `updated_at` намеренно нет: у секции единственная мутация помимо порядка —
переименование, и история изменений не требуется.

### Ограничения целостности

| Ограничение | Выражение | Смысл |
|---|---|---|
| `uq_sections_name_lower` | `UNIQUE (lower(btrim(name)))` | Имя уникально без учёта регистра и пробелов по краям: «Auth», «auth» и « auth » — одно имя |
| `uq_sections_order` | `UNIQUE (order_index)` | Две секции не могут занимать одну позицию |
| `settings.section_id` | `REFERENCES sections(id) ON DELETE SET NULL` | Удаление секции освобождает цели, а не удаляет их |

### Relationships
- **Has many** → Target (по `settings.section_id`, может быть 0 целей)

### Lifecycle
```
Not Exists → Created (POST /api/sections, order_index = max+1)
           → Renamed (PUT /api/sections/{id}, привязка целей сохраняется)
           → Reordered (PUT /api/sections/reorder — полная перестановка id)
           → Deleted (DELETE /api/sections/{id}: цели освобождаются,
                      order_index остальных уплотняется до 0…N-1)
```

### Business Rules
- Имя: 1–60 кодовых точек после `strip()`, без управляющих символов C0/DEL.
- Дубликат имени (без учёта регистра и trim) — конфликт, 409.
- Новая секция всегда добавляется **в конец** списка.
- `order_index` всегда плотный (`0…N-1`): уплотняется при удалении и
  перенумеровывается при reorder.
- Перенумерация выполняется **двухфазно** (сначала все значения уводятся в
  отрицательную область), иначе `UNIQUE (order_index)` срабатывает на
  промежуточных шагах.
- `reorder` принимает только **точную перестановку** всех существующих `id`:
  чужой id, дубль или неполное покрытие — ошибка валидации (422), а не 404.
- Удаление секции возвращает число освобождённых целей (`released`) — клиент
  выбирает по нему текст уведомления.

### Виртуальная группа «Без секции»

**Это не сущность и не строка в БД.** Группа «Без секции» существует только в
клиентском представлении: она собирает все цели с `section_id = NULL`.

| Свойство | Значение |
|---|---|
| Идентификатор | `null` (в DOM — пустая строка `data-section-id=""`) |
| Позиция | Всегда **последняя**, после всех реальных секций |
| Переименование / удаление / перемещение | Невозможны — кнопок управления нет |
| Видимость | Только при наличии хотя бы одной реальной секции |

При нуле секций группировка не применяется вовсе: вкладка «Цели» показывает
плоскую таблицу из 7 колонок, как до появления секций (обратная совместимость).

---

## Scenario (Сценарий подмены)

**Таблица:** `scenarios`  
**Назначение:** ЕДИНСТВЕННЫЙ механизм подмены данных (2.0.0): именованный
переключаемый набор правил на одну цель. Standalone-правила (таблица `rules`,
вкладка «Правила», `/api/rules*`) удалены миграцией 003.

### Атрибуты

| Атрибут | Тип | Обязательный | Описание |
|---------|-----|:---:|----------|
| `id` | SERIAL (PK) | Авто | Уникальный ID; участвует в детерминизме мёржа |
| `name` | TEXT (UNIQUE) | Да | Имя сценария; дубликат → 409 |
| `description` | TEXT | Нет | Описание (по умолчанию `''`) |
| `socket` | TEXT (FK) | Да | Цель-владелец → `settings.socket`, `ON DELETE CASCADE` |
| `status` | TEXT | Да | `inactive` / `active`; новый сценарий всегда `inactive` |
| `is_base` | BOOLEAN | Да | TRUE = базовый сценарий цели (миграция 003, генерация по умолчанию) |
| `project_id` | INTEGER | Нет | Зарезервировано (решение C1), не используется |
| `created_at` / `updated_at` | TIMESTAMP | Авто | Метки времени |

Производное поле API: `rules_count` в `GET /api/scenarios` (число правил сценария).

### Relationships
- **Belongs to** → Target (по `socket`, N:1, каскадное удаление)
- **Has many** → ScenarioRule (по `scenario_id`, `ON DELETE CASCADE`)

### Lifecycle
```
Created (POST /api/scenarios, status=inactive)
  → Filled (PUT /api/scenarios/{id} — whole-document: метаданные + все правила)
  → Activated (POST /api/scenarios/{id}/activate, идемпотентно)
  → Applied (аддон мёржит правила активных сценариев в /api/internal/rules)
  → Deactivated (POST /api/scenarios/{id}/deactivate, идемпотентно)
  → Deleted (DELETE /api/scenarios/{id}; правила удаляются каскадом)
```

### Business Rules
- На цель может быть несколько сценариев, в том числе несколько активных.
- Базовый сценарий (`is_base=TRUE`) — один на цель, имя «Базовые правила · {цель}»,
  статус `active`. Создаётся миграцией 003 для каждой существующей цели и
  `crud.ensure_base_scenario()` при генерации правил без явного сценария.
- Порядок мёржа: базовые сценарии → пользовательские; внутри группы по `id`
  ПО УБЫВАНИЮ; правила по `order_index` ПО ВОЗРАСТАНИЮ. Меньший `id` выигрывает
  конфликт слота; пользовательский сценарий всегда поверх базового.
- `PUT` — полная замена набора правил (DELETE+INSERT). Счётчики
  `match_count`/`last_match_at` сохраняются у правил с тем же ключом идентичности
  `(rule_type, match_key, match_value, direction)`.
- Секции к сценариям не применяются (R-Q5): группируются только цели.

---

## ScenarioRule (Правило внутри сценария)

**Таблица:** `scenario_rules`  
**Назначение:** Конкретная подмена данных внутри перехваченного сообщения.
Отдельной сущности «правило цели» больше нет: правило всегда принадлежит
сценарию и редактируется в его редакторе.

### Атрибуты

| Атрибут | Тип | Обязательный | Описание |
|---------|-----|:---:|----------|
| `id` | SERIAL (PK) | Авто | Уникальный ID |
| `scenario_id` | INTEGER (FK) | Да | Сценарий-владелец, `ON DELETE CASCADE` |
| `rule_type` | TEXT | Да | `set_key` / `replace_value` / `set_path` / `set_body` |
| `match_key` | TEXT | Нет | Имя ключа (set_key) или путь (set_path) |
| `match_value` | TEXT | Нет | Искомое значение (replace_value) |
| `new_value` | TEXT | Да | Новое значение (или JSON тела для set_body) |
| `value_type` | TEXT | Да | `string` / `number` / `boolean` / `json` |
| `direction` | TEXT | Да | `request` / `response` / `both` |
| `enabled` | BOOLEAN | Да | TRUE = включено |
| `order_index` | INTEGER | Да | Порядок в редакторе и в мёрже (↑/↓) |
| `match_count` | INTEGER | Авто | Количество срабатываний (миграция 003) |
| `last_match_at` | TIMESTAMP | Нет | Время последнего срабатывания (миграция 003) |

### Relationships
- **Belongs to** → Scenario (по `scenario_id`); цель достигается через сценарий.

### Lifecycle
```
Created (черновик редактора сценария → PUT /api/scenarios/{id})
  → Enabled (enabled=TRUE)
  → Applied (аддон применяет к трафику, match_count++ по правилу атрибуции)
  → Disabled (enabled=FALSE)
  → Edited / Reordered (PUT /api/scenarios/{id}, order_index)
  → Deleted (поштучно в редакторе; каскадом при удалении сценария или цели)
```

### Business Rules
- Тип `set_key` — рекурсивный поиск по имени ключа.
- Тип `replace_value` — поиск по значению.
- Тип `set_path` — точечная замена по пути.
- Тип `set_body` — полная замена тела (наивысший приоритет).
- `direction` определяет, к какому направлению применяется.
- Disabled-правила и правила неактивных сценариев исключаются из обработки.
- Массовых действий над правилами внутри сценария НЕТ (R-Q6в): только поштучное
  вкл/выкл, удаление и reorder ↑/↓.
- Атрибуция `match_count`: инкремент получают enabled-правила ВСЕХ активных
  сценариев цели, у которых `set_path.match_key ∈ changed_paths` либо `set_body`
  при маркере `__body__`; `direction` игнорируется. `set_key` и `replace_value`
  путей не дают и счётчик не увеличивают (паритет с 1.x).

---

## Message (Шаблон / Сохранённое сообщение)

**Таблица:** `messages`  
**Назначение:** Сохранённый JSON-кадр для генерации правил подмены.

### Атрибуты

| Атрибут | Тип | Обязательный | Описание |
|---------|-----|:---:|----------|
| `id` | INTEGER (PK) | Авто | Уникальный ID |
| `name` | TEXT | Да | Имя шаблона |
| `socket` | TEXT | Нет | Имя цели (опционально) |
| `raw_json` | TEXT | Да | Исходный JSON (строка) |
| `edited_json` | TEXT | Да | Отредактированный JSON (строка) |
| `kind` | TEXT | Да | `websocket` / `http` |
| `direction` | TEXT | Да | `request` / `response` / `both` |
| `created_at` | TEXT | Авто | Дата создания |
| `updated_at` | TEXT | Авто | Дата обновления |

### Relationships
- **Optionally belongs to** → Target (по `socket`, может быть NULL)
- **Generates** → ScenarioRule (set_path или set_body) внутри сценария

### Lifecycle
```
Created (POST /api/messages)
  → Parsed (JSON разбирается в плоскую карту)
  → Edited (изменение полей в UI)
  → Saved (PUT /api/messages/{id})
  → Rules Generated (POST /api/messages/{id}/generate-rules?all=&scenario_id=&mode=)
  → Deleted (DELETE /api/messages/{id})
```

### Business Rules
- `raw_json` и `edited_json` — оба валидные JSON-строки.
- `kind` определяется автоматически по типу цели.
- Генерация правил: сравнение raw и edited, создание set_path для изменённых
  (`all=true` — всех) полей; `mode=body` — одно set_body из `edited_json`.
- Правила создаются ТОЛЬКО внутри сценария: `scenario_id` не задан → базовый
  сценарий цели сообщения (`ensure_base_scenario`); задан → сценарий той же цели
  (иначе 400). Две точки входа: вкладка «Шаблоны» и редактор сценария.
- Upsert внутри сценария: прежнее set_path с тем же путём и направлением (для
  body — set_body того же направления) удаляется, новое встаёт в конец
  (`order_index = MAX+1`). Счётчики сброшенных правил не переносятся.

---

## Log (Запись лога)

**Таблица:** `logs`  
**Назначение:** Запись о каждом перехвате трафика.

### Атрибуты

| Атрибут | Тип | Обязательный | Описание |
|---------|-----|:---:|----------|
| `id` | INTEGER (PK) | Авто | Уникальный ID |
| `ts` | TEXT | Авто | Временная метка (datetime('now')) |
| `socket` | TEXT | Да | Имя цели (или «не распознан») |
| `url` | TEXT | Нет | Полный URL соединения/запроса |
| `changed` | INTEGER | Да | 1 = данные изменены, 0 = без изменений |
| `before_json` | TEXT | Нет | Исходный JSON (строка) |
| `after_json` | TEXT | Нет | Изменённый JSON (только при changed=1) |
| `event` | TEXT | Да | `message` / `connect` / `disconnect` / `request` / `response` |
| `kind` | TEXT | Да | `ws` / `http` |

### Relationships
- **Belongs to** → Target (по `socket`, опционально — «не распознан» не имеет цели)

### Lifecycle
```
Created (POST /api/internal/logs от аддона)
  → Broadcast (через WebSocket live-стрим клиентам)
  → Displayed (в UI на вкладке «Трафик»)
  → Deleted (DELETE /api/logs — массовая очистка)
```

### Business Rules
- Создаётся аддоном при каждом перехвате (WS-кадр, HTTP-запрос/ответ, WS connect/disconnect).
- При `changed_paths` инкрементируется `match_count` правил сценариев: `set_path`
  с совпавшим путём и `set_body` при маркере `__body__`, во всех активных
  сценариях цели (BR-020). Само поле `changed_paths` в `logs` не хранится —
  это транзитные данные аддона, используемые только для атрибуции.
- Клиентский лимит: 500 записей в памяти UI.
- Бэкенд не ограничивает количество записей в SQLite (нет ретеншна).

---

## Traffic (Трафик — концептуальная сущность)

**Назначение:** Абстрактное описание потока данных, проходящего через прокси.

### Типы трафика

| Тип | Подтип | Направление |
|-----|--------|-------------|
| **WebSocket** | Текстовый кадр (JSON) | Сервер → клиент (только входящие) |
| **HTTP** | Запрос (JSON тело) | Клиент → сервер |
| **HTTP** | Ответ (JSON тело) | Сервер → клиент |

### Обработка трафика

```
Трафик → mitmproxy
       → Расшифровка (TLS)
       → Определение цели (url_match + kind + method, только enabled-цели)
       → Парсинг JSON
       → Применение правил активных сценариев цели (direction match)
       → Модификация (или пропуск)
       → Логирование (+ атрибуция match_count)
       → Отправка далее (клиенту или серверу)
```

---

## Взаимосвязи сущностей (ER-диаграмма)

```
Target (settings)               Scenario (scenarios)          ScenarioRule (scenario_rules)
┌───────────────┐              ┌───────────────┐             ┌────────────────┐
│ socket (PK)   │─── 1:N ─────│ socket (FK)   │─── 1:N ────│ scenario_id(FK)│
│ url_match     │   CASCADE    │ id (PK)       │   CASCADE   │ id (PK)        │
│ kind          │              │ name (uq)     │             │ rule_type      │
│ method        │              │ status        │             │ direction      │
│ enabled       │              │ is_base       │             │ enabled        │
│ section_id(FK)│              │ description   │             │ order_index    │
└───────┬───────┘              └───────────────┘             │ match_count    │
        │ N:1 (ON DELETE SET NULL)                           └────────────────┘
┌───────┴───────┐
│ Section       │
│ id (PK)       │
│ name (uq)     │
│ order_index(uq)│
└───────────────┘

Message (messages)                  Log (logs)
┌───────────────┐                   ┌───────────────┐
│ id (PK)       │                   │ id (PK)       │
│ socket (opt)──│── opt ────────────│ socket        │
│ name          │                   │ url           │
│ raw_json      │                   │ changed       │
│ edited_json   │                   │ before_json   │
│ kind          │                   │ after_json    │
│ direction     │                   │ event         │
└───────────────┘                   │ kind          │
                                    └───────────────┘

Message ──generates──→ ScenarioRule (set_path / set_body) внутри сценария
Target  ←───logs────── Log
Target  ←──scenarios── Scenario ←──rules── ScenarioRule
Target  ←───grouped by─ Section (опционально, 0..1; NULL = «Без секции»)
```

---

## Концепция «Букет правил» (Internal Rules Bucket)

**Источник:** `services.py` — `build_internal_rules(settings)` +
`apply_scenario_overrides(grouped, scenarios, scenario_rules)`; выдача —
`GET /api/internal/rules` (имя и формат контракта аддона в 2.0.0 не менялись).

Для каждой цели аддон получает структурированную сводку:

```json
{
  "TargetName": {
    "url_match": "/api/v1/...",
    "enabled": true,
    "kind": "http",
    "method": "POST",
    "request": {
      "set_keys": {"key": value},
      "replace_values": {"old": new},
      "set_paths": {"a.b[0]": value},
      "body": null
    },
    "response": {
      "set_keys": {},
      "replace_values": {},
      "set_paths": {},
      "body": {...}
    }
  }
}
```

- `request` — правила, применяемые к телу запроса.
- `response` — правила, применяемые к телу ответа.
- `body` (set_body) — полная замена, наивысший приоритет.
- Единственный источник правил — активные сценарии цели (`status='active'`,
  правила `enabled=TRUE`). Бакет создаётся для КАЖДОЙ цели из `settings`, даже
  без сценариев; бакетов для несуществующих целей больше нет — это единственное
  расхождение payload с 1.x (закреплено тестом эквивалентности).
- Порядок мёржа: базовые сценарии → пользовательские, внутри группы `id` DESC,
  правила `order_index` ASC (меньший `id` и больший `order_index` выигрывают).
- Сценарий без цели в `settings` — программная ошибка (`KeyError`, ARCH-010),
  а не повод создать catch-all бакет.
