# Модель домена — WebTraffic Interceptor

**Статус:** FACT | **Подтверждённость:** Confirmed (database.py, models.py)

---

## Обзор сущностей

```
┌─────────────┐       1:N        ┌─────────────┐
│   Target     │──────────────────│    Rule      │
│  (settings)  │                  │   (rules)    │
└─────────────┘                  └─────────────┘

┌─────────────┐                  ┌─────────────┐
│  Message     │                  │    Log       │
│ (messages)   │                  │   (logs)     │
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

### Relationships
- **Has many** → Rules (по `socket`)
- **Has many** → Logs (по `socket`)
- **Has many** → Messages (по `socket`, опционально)

### Lifecycle
```
Not Exists → Created (POST /api/settings)
           → Enabled (enabled=1)
           → Disabled (enabled=0, PUT)
           → Enabled (PUT)
           → Deleted (DELETE /api/settings/{socket}, каскадное удаление правил)
```

### Business Rules
- Имя уникально (PRIMARY KEY).
- При удалении все привязанные правила удаляются.
- При `enabled=false` аддон пропускает трафик этой цели.
- Для WS-целей `method` не используется (NULL).

---

## Rule (Правило подмены)

**Таблица:** `rules`  
**Назначение:** Конкретная подмена данных внутри перехваченного сообщения.

### Атрибуты

| Атрибут | Тип | Обязательный | Описание |
|---------|-----|:---:|----------|
| `id` | INTEGER (PK) | Авто | Уникальный ID |
| `socket` | TEXT | Да | Имя цели-владельца |
| `rule_type` | TEXT | Да | `set_key` / `replace_value` / `set_path` / `set_body` |
| `match_key` | TEXT | Нет | Имя ключа (set_key) или путь (set_path) |
| `match_value` | TEXT | Нет | Искомое значение (replace_value) |
| `new_value` | TEXT | Да | Новое значение (или JSON тела для set_body) |
| `value_type` | TEXT | Да | `string` / `number` / `boolean` / `json` |
| `direction` | TEXT | Да | `request` / `response` / `both` |
| `enabled` | INTEGER | Да | 1 = включено, 0 = выключено |
| `created_at` | TEXT | Авто | Дата создания |
| `match_count` | INTEGER | Авто | Количество срабатываний |
| `last_match_at` | TEXT | Нет | Время последнего срабатывания |

### Relationships
- **Belongs to** → Target (по `socket`)

### Lifecycle
```
Created (POST /api/rules)
  → Enabled (enabled=1)
  → Applied (аддон применяет к трафику, match_count++)
  → Disabled (enabled=0)
  → Edited (PUT /api/rules/{id})
  → Deleted (DELETE /api/rules/{id})
```

### Business Rules
- Тип `set_key` — рекурсивный поиск по имени ключа.
- Тип `replace_value` — поиск по значению.
- Тип `set_path` — точечная замена по пути.
- Тип `set_body` — полная замена тела (наивысший приоритет).
- `direction` определяет, к какому направлению применяется.
- Disabled-правила исключаются из обработки.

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
- **Generates** → Rules (set_path или set_body)

### Lifecycle
```
Created (POST /api/messages)
  → Parsed (JSON разбирается в плоскую карту)
  → Edited (изменение полей в UI)
  → Saved (PUT /api/messages/{id})
  → Rules Generated (POST /api/messages/{id}/generate-rules)
  → Deleted (DELETE /api/messages/{id})
```

### Business Rules
- `raw_json` и `edited_json` — оба валидные JSON-строки.
- `kind` определяется автоматически по типу цели.
- Генерация правил: сравнение raw и edited, создание set_path для изменённых (или всех) полей.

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
- При `changed_paths` инкрементируется `match_count` соответствующих правил.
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
       → Определение цели (url_match + kind + method)
       → Парсинг JSON
       → Применение правил (direction match)
       → Модификация (или пропуск)
       → Логирование
       → Отправка далее (клиенту или серверу)
```

---

## Взаимосвязи сущностей (ER-диаграмма)

```
Target (settings)                    Rule (rules)
┌───────────────┐                   ┌───────────────┐
│ socket (PK)   │─── 1:N ──────────│ socket (FK)   │
│ url_match     │                   │ id (PK)       │
│ kind          │                   │ rule_type     │
│ method        │                   │ direction     │
│ enabled       │                   │ enabled       │
└───────────────┘                   │ match_count   │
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

Message ──generates──→ Rule (set_path / set_body)
Target  ←───logs────── Log
Target  ←───rules───── Rule
```

---

## Концепция «Букет правил» (Internal Rules Bucket)

**Источник:** `main.py:308-353`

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
