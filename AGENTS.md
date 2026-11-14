# AGENTS.md

QA-симулятор трафика: **mitmproxy**-аддон перехватывает HTTP/HTTPS/WebSocket,
**FastAPI** отдаёт Web UI и REST API, **PostgreSQL 16** хранит правила/цели/логи,
фронтенд — ванильные **ES-модули без сборки**.

Это НЕ Telegram-бот и не AI-продукт. Не проектируй «channel adapters»,
«mobile expansion» и прочие абстракции, которых здесь нет.

## Карта кода

| Путь | Что там |
| --- | --- |
| `backend/app/main.py` | FastAPI app, middleware, `/api/version`, `/api/changelog` |
| `backend/app/routers/` | `rules`, `sections`, `scenarios`, `messages`, `logs`, `settings`, `demo`, `internal` |
| `backend/app/crud.py`, `models.py`, `services.py`, `ws.py` | доступ к БД, pydantic-модели, бизнес-логика, WS-раздача на фронт |
| `backend/app/database.py` | **глобальный** asyncpg-пул |
| `backend/static/index.html`, `app.js` | разметка и точка входа UI |
| `backend/static/modules/*.js` | ES-модули: `api`, `state`, `targets*`, `rules`, `sections`, `scenarios`, `traffic`, `templates`, `conflicts`, `i18n`, `changelog`, `utils` |
| `mitmproxy/addon.py` | точка входа аддона |
| `mitmproxy/engine/` | `matcher`, `conditions`, `rules`, `transformations`, `scenarios`, `network` |
| `backend/tests/` | pytest |

Правило изменения: UI-логика живёт в `backend/static/modules/`, серверная — в
`backend/app/`, логика перехвата — в `mitmproxy/engine/`. Не дублируй одно в другое.

## Команды

```bash
make test        # pytest (backend/tests)
make test-js     # node --test backend/static/modules/*.test.mjs
make lint        # ruff check + ruff format --check + mypy  == CI
make format      # ruff format
make up / down / build / logs
make browser     # Chrome через прокси — основной способ ручной проверки
```

Перед сдачей задачи минимум: `make lint` + `make test` (+ `make test-js`,
если трогал фронтенд).

## Обязательные ограничения

- **pytest event loop — session-scoped** (`asyncio_default_fixture_loop_scope = session`).
  Пул asyncpg глобальный и привязан к своему loop; при loop-per-test повторный
  `init_db()` падает с «Event loop is closed». Не меняй это в `backend/pytest.ini`.
- **ruff**: line-length 100, py312, двойные кавычки. В `**/tests/**` игнорируются
  `S101/S105/S106`; в `**/mitmproxy/**` — `T201/S310` (print и urllib там штатные).
- **`.qa_tmp/` и `.qoder/` в .gitignore.** `.qa_tmp/` — черновики и скрипты
  проверки; никогда не коммить и не считай их частью продукта.
- Миграции БД и обратная совместимость: проверь `backend/tests/test_migrations.py`.

## Версионирование

`CHANGELOG.md` в корне — единственный источник правды. Формат заголовка:
`## [MAJOR.MINOR.PATCH] - YYYY-MM-DD`. Новую запись **добавляй сверху**, старые не
переписывай. Держи `[project].version` в `pyproject.toml` в синхроне — одно число
на весь проект. UI берёт их через `GET /api/version` и `GET /api/changelog`.

MAJOR — ломающее изменение, MINOR — новая обратно совместимая фича,
PATCH — фикс или мелкое улучшение.

## Политика документации — жёсткий лимит

`docs/` уже весит ~2.5 МБ. Документация не является целью задачи.

- Обычная фича/фикс: **ноль** новых файлов. Достаточно кода, тестов и записи в `CHANGELOG.md`.
- Если решение правда нужно зафиксировать: **один** файл `docs/features/<slug>.md`,
  до ~80 строк, по схеме «проблема → решение → как проверить».
- Многотомные досье (`docs/product/*`, `docs/plans/<x>/` из 6 файлов, epics,
  traceability-матрицы) — только по явному запросу владельца для стратегической работы.
- **Никогда не читай `docs/` целиком.** Ищи точечно: `grep -rn "<термин>" docs/`.
- Не создавай отчёты о своей работе отдельными файлами — итог возвращается в чат.

## Экономия контекста

- Не перечитывай большие файлы целиком; сначала `grep`, потом точечный диапазон.
- Не порождай агента ради одного факта — ищи сам.
- Один проход = одна законченная правка. Не переделывай то, что уже прошло проверки.
