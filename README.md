# WebTraffic Interceptor

<!-- TODO: добавить скриншот/гифку перед публикацией -->

**Scenario-driven traffic modification for QA teams.** An open-source
[mitmproxy](https://mitmproxy.org/) add-on with a web interface: intercept
HTTP and WebSocket traffic between your browser (or any HTTP client) and the
backend, and rewrite JSON payloads on the fly — through a UI, with
declarative rules, no Python knowledge required.

Force the rare states your backend never returns: an error payload, an empty
list, an `offline` entity, a changed number in a WebSocket stream — and watch
how your frontend reacts.

## Key features

- 🔀 Intercepts HTTP requests/responses and WebSocket frames (JSON bodies)
- ✏️ Rewrite rules: `set_key`, `replace_value`, `set_path`, `set_body` —
  for the request, the response, or both (HTTP)
- 🎭 **Scenarios** — named rule sets you activate/deactivate with one action
- 🖥️ Web UI: live traffic log, target/rule editors, RU/EN interface toggle
- 🚀 One-command Docker Compose setup; `DEMO=1` gives you a modified request
  in ~2 minutes with zero configuration
- 🔒 Local-first: the UI, API and proxy are bound to `127.0.0.1` by default
- 📴 Frontend assets are bundled locally — the interface works offline

**Contents:** [Quick Start](#quick-start) · [Features](#features) ·
[Security Notes](#security-notes) · [Platform Support](#platform-support) ·
[Full Russian documentation](#содержание)

---

## Quick Start

Prerequisites: Docker + Docker Compose; `git`, `make`, `curl` for the
commands below.

```bash
# 1. Clone the repository
git clone https://github.com/hello3world/web_traffic_interceptor.git
cd web_traffic_interceptor

# 2. Start the stack (builds two small images on first run)
docker compose up -d --build

# 3. Open the web UI
open http://127.0.0.1:8888   # macOS; on Linux: xdg-open http://127.0.0.1:8888

# 4. (Only if you need HTTPS/WSS interception) extract the CA certificate
make ca-cert

# 5. First intercepted request — demo mode, zero configuration
DEMO=1 docker compose up -d
curl -x http://127.0.0.1:8887 http://backend:8000/api/demo/payload
```

The last command returns the demo payload with `"status": "modified ✨"` —
the value was rewritten by the demo rule while passing through the proxy, and
the request appears in the web UI (**Traffic** tab) with a "changed" marker.
Yes, the `backend` hostname works from your terminal: when a request goes
through a proxy, the name is resolved by the proxy inside the Docker network,
not by your machine — no `/etc/hosts` edits needed.

> ⚠️ **Rewrites only happen for configured targets.** The proxy sees
> everything: unmatched WebSocket connections are logged as 🔌
> connect/disconnect events, and unmatched HTTP requests/responses with a JSON
> body are logged with the "не распознан" ("not recognized") badge. Both are
> visible in the **Traffic** tab and can be filtered by type
> (All / WS / HTTP). Rewrite rules, however, apply only to *targets* you
> created in the UI (**+ New target**). If the log is empty — check that your
> traffic actually goes through the proxy, or use `DEMO=1`, which creates the
> `[DEMO] Demo endpoint` target automatically.

Notes:

- If a default port is taken (e.g. your own PostgreSQL on `5432`), persist an
  override in a `.env` file (see `.env.example`), e.g. `PG_PORT=5436`
  (`UI_PORT` and `PROXY_PORT` work the same way).
- To route a browser through the proxy, use `./launch-chrome.sh`
  (macOS/Linux) or `launch-chrome.ps1` (Windows, PowerShell) — they start
  Chrome with the proxy preconfigured and trust the CA automatically. Any
  other HTTP client works too: point it at the proxy `127.0.0.1:8887`.
- Plain HTTP needs no certificate. For HTTPS/WSS you must trust the
  certificate from step 4 (see
  [CA certificate management](#управление-ca-сертификатом)) — or just use
  `./launch-chrome.sh`, which does it for you.
- The demo target and rule are marked `[DEMO]` — delete them anytime from the
  UI.

---

## Features

| Area | What you get |
|---|---|
| Interception | HTTP requests/responses + WebSocket (incoming text frames); JSON bodies; gzip/br handled transparently |
| Rewrite rules | `set_key` (by key name), `replace_value` (by value), `set_path` (exact JSON path), `set_body` (whole body) |
| Directions | HTTP: request, response or both; WebSocket: server → client frames |
| Scenarios | Named rule sets per target; one-click activate/deactivate; applied within ~2–3 s, no restarts |
| Web UI | Live log stream, targets/rules editors, message-based rule builder, RU/EN toggle |
| Setup | Docker Compose, one command; demo mode via `DEMO=1` |
| HTTPS/WSS | Own local CA per machine (`make ca-cert`); `./launch-chrome.sh` for zero-setup browser trust |
| Storage | PostgreSQL; captured traffic is stored in plaintext — see [Security Notes](#security-notes) |

---

## Security Notes

The defaults are safe for single-user local use. Read [SECURITY.md](SECURITY.md)
before changing any of them.

- **UI/API are bound to `127.0.0.1` by default.** Publishing them to your LAN
  is an explicit opt-in (`UI_BIND=0.0.0.0`) and **requires** `API_TOKEN` —
  [interface exposure](SECURITY.md#сетевая-экспозиция-интерфейса-безопасный-дефолт-и-осознанный-опт-ин).
- **The proxy is bound to `127.0.0.1`.** If you republish port `8887` (e.g.
  for mobile testing), you create an unauthenticated proxy on your network.
  `MITM_BLOCK_GLOBAL=true` (default) blocks clients from *public* IPs only —
  devices from private LAN ranges are **not** blocked —
  [open proxy warning + mobile testing checklist](SECURITY.md#открытый-прокси-предупреждение).
- **Captured traffic is stored in plaintext** in PostgreSQL (full JSON bodies,
  including cookies/tokens of matched targets) —
  [data storage](SECURITY.md#хранение-данных-открытый-текст-в-postgresql).
- **The CA certificate is unique per machine** — never commit it —
  [CA lifecycle](SECURITY.md#жизненный-цикл-ca-сертификата).
- Vulnerability reports: [SECURITY.md](SECURITY.md#сообщение-об-уязвимостях).

---

## Platform Support

| Platform | Status | Notes |
|---|---|---|
| macOS | ✅ Verified | Full path tested, incl. `./launch-chrome.sh` and CA trust |
| Linux | ✅ Verified | Full path tested; `./launch-chrome.sh` auto-detects Chrome/Chromium |
| Windows | 🟡 Script included, unverified | Containers run via Docker Desktop + WSL2; `.\launch-chrome.ps1` (PowerShell) mirrors `launch-chrome.sh`. Not tested on a live machine yet — feedback welcome! See [Запуск на Windows](#запуск-на-windows) |

---

## 🇷🇺 Полная документация на русском

Ниже — полное руководство на русском языке: как это работает, установка,
полный сценарий использования, цели и типы правил, сценарии, диагностика
проблем, управление CA-сертификатом, переменные окружения и безопасность.

> **Аддон к mitmproxy** + веб-интерфейс для управления им.
>
> 📦 GitHub: https://github.com/hello3world/web_traffic_interceptor

Инструмент для перехвата веб-трафика — **WebSocket-кадров** и **обычных HTTP-запросов/ответов**
(backend → frontend и обратно) — и подмены в них JSON-данных «на лету». Правила подмены
и просмотр логов — через веб-интерфейс, настройки хранятся в PostgreSQL, всё поднимается
одной командой через Docker Compose.

**Зачем:** тестировать веб-интерфейс, зависящий от данных с бэкенда, без доступа к
самому бэкенду. Например: подставить в ответ API нужный статус или значение,
эмулировать редкое состояние (ошибка, лимит, пустой список), увести сущность в
`offline`, подменить число в WebSocket-потоке — и увидеть, как на это реагирует UI.

Ядро проекта — **аддон к [mitmproxy](https://mitmproxy.org/)** ([mitmproxy/addon.py](mitmproxy/addon.py)):
именно он перехватывает и правит трафик. Веб-интерфейс и backend — это удобная «обвязка»
для задания правил и просмотра логов.

### Что такое mitmproxy

**[mitmproxy](https://mitmproxy.org/)** (сокр. от *man-in-the-middle proxy*) — это свободный
прокси-сервер с открытым исходным кодом для перехвата, просмотра и модификации HTTP/HTTPS-
и WebSocket-трафика «на лету». Браузер (или любое приложение) ходит в сеть через mitmproxy,
а тот выступает «человеком посередине»: чтобы читать зашифрованный HTTPS/WSS-трафик, он
на лету подписывает сертификаты сайтов своим собственным корневым CA (поэтому этот CA нужно
доверить — но при запуске через `./launch-chrome.sh` это делается автоматически).

Главная его особенность для нас — **расширяемость через аддоны на Python**: mitmproxy
вызывает у аддона хуки на события трафика (`request` / `response` для HTTP,
`websocket_message` для кадров WS), а внутри хука можно как угодно менять тело запроса/ответа.
Именно на этом механизме и построен наш инструмент.

> Ниже — полная инструкция «с нуля»: как поднять, как направить трафик, как
> установить и **правильно** доверить сертификат (самый частый источник проблем),
> как найти реальные цели (WS-сокеты и HTTP-эндпоинты) и поля, как настроить
> подмену.

---

## Содержание

1. [Как это работает](#как-это-работает)
2. [Требования](#требования)
3. [Установка и запуск](#установка-и-запуск)
4. [Полный сценарий использования](#полный-сценарий-использования) ← главное
5. [Цели: WebSocket и HTTP](#цели-websocket-и-http)
6. [Типы правил](#типы-правил)
7. [Сценарии](#сценарии)
8. [Вкладка «Шаблоны»](#вкладка-сообщения)
9. [Диагностика проблем](#диагностика-проблем)
10. [Управление CA-сертификатом](#управление-ca-сертификатом)
11. [Другие способы запуска mitmproxy](#другие-способы-запуска-mitmproxy)
12. [Переменные окружения](#переменные-окружения)
13. [Безопасность](#безопасность)
14. [Разработка](#разработка)
15. [Структура проекта](#структура-проекта)
16. [Лицензия](#лицензия)

---

## Как это работает

```
                         ┌──────────────────────────┐
   браузер (наш UI) ◀───▶│  backend (FastAPI)         │
   ws://…/ws/logs         │  - REST API правил/логов  │
                         │  - WebSocket live-стрим    │
                         │  - PostgreSQL (владелец БД)  │
                         └──────────▲─────────────────┘
                                    │ HTTP (правила / логи)
                         ┌──────────┴─────────────────┐
   тестируемый сайт ────▶│  mitmproxy + аддон           │────▶ бэкенд сайта
   (через proxy :8887)   │  - расшифровывает WSS/HTTPS  │
                         │  - подменяет JSON (WS + HTTP)│
                         │    по правилам               │
                         └──────────────────────────────┘
```

- **Ваш браузер** ходит на тестируемый сайт **через mitmproxy** (порт `8887`).
- **mitmproxy + аддон** ([mitmproxy/addon.py](mitmproxy/addon.py)) расшифровывает
  WSS/HTTPS, узнаёт нужные «цели» (WebSocket-соединения или HTTP-эндпоинты) по
  подстроке URL, подменяет JSON по вашим правилам и отправляет запись перехвата
  в backend.
- **backend** — единственный владелец PostgreSQL, отдаёт наш UI и REST API, транслирует
  логи в браузер в реальном времени.

**Что именно правится:**

- **WebSocket:** только **входящие** кадры (сервер → клиент) и только текстовые (JSON).
- **HTTP:** тело **запроса** (клиент → сервер) и/или **ответа** (сервер → клиент),
  только JSON. Направление (запрос / ответ / оба) задаётся у каждого правила.

Когда браузер открывает WebSocket-соединение, оно начинается с обычного HTTP-запроса
(так называемое «рукопожатие», handshake). Такой служебный запрос аддон не трогает
как HTTP — он понимает, что это начало WebSocket, и дальше работает с кадрами WS.
Так что HTTP-правила не срабатывают на WebSocket-соединения, а WS-правила — на обычный HTTP.

Правила, которые вы меняете в веб-интерфейсе, начинают действовать автоматически в течение
пары секунд — перезапускать mitmproxy или что-либо ещё не нужно.

---

## Требования

- **Docker** и **Docker Compose** (Docker Desktop на macOS/Windows или Docker Engine на Linux).
- **Google Chrome** (или Firefox) — браузер, который направим через прокси.
- macOS / Linux / Windows. Примеры команд даны для **macOS** и **Linux**;
  для Windows см. раздел [Запуск на Windows](#запуск-на-windows).

---

## Установка и запуск

```bash
# 1. Поднять контейнеры
docker compose up -d --build
# или: make up

# 2. Запустить браузер через прокси (ОСНОВНОЙ СПОСОБ)
./launch-chrome.sh https://example.com
# или: make browser

# 3. Открыть веб-интерфейс инструмента
open http://localhost:8888
```

**Это всё. Вручную сертификат устанавливать НЕ нужно.**

> 🚀 Хотите увидеть работу за 2 минуты без настройки? Запустите с `DEMO=1`:
> `DEMO=1 docker compose up -d --build`, затем выполните
> `curl -x http://127.0.0.1:8887 http://backend:8000/api/demo/payload` —
> запрос появится в интерфейсе уже изменённым (демо-цель создастся сама).
> Команда выполняется прямо на хосте: имя `backend` при запросе через прокси
> резолвит сам прокси внутри сети Docker, поэтому править `/etc/hosts` не нужно.

Скрипт `launch-chrome.sh` один раз добавляет наш CA-сертификат в доверенные
**текущего пользователя** (связка ключей «Вход» на macOS) и запускает Chrome
без спецфлагов — доверие переживает перезагрузку. Если добавить доверие не
получилось, скрипт использует фолбэк: флаг `--ignore-certificate-errors-spki-list`,
который говорит браузеру доверять **только** нашему CA-сертификату. В обоих
случаях это работает как Charles Proxy: один раз настроил и забыл навсегда.

Проверьте, что контейнеры живы:

```bash
docker compose ps
# wsi-postgres    Up (healthy)
# wsi-backend     Up (healthy)
# wsi-mitmproxy   Up (healthy)
```

- **Наш веб-интерфейс:** <http://localhost:8888>
- **HTTP/WS-прокси:** `127.0.0.1:8887`

> Порты хоста можно переопределить: `UI_PORT=9000 PROXY_PORT=9090 docker compose up -d`.
> Внутри контейнеров сервисы всегда слушают 8000 и 8080 — меняются только хост-порты.

### Запуск на Windows

Для нативного Windows есть аналог `launch-chrome.sh` — скрипт
[`launch-chrome.ps1`](launch-chrome.ps1) (PowerShell 5.1+, входит в состав
Windows 10/11). Контейнеры поднимаются так же (`docker compose up -d --build`
на Docker Desktop с WSL2), затем:

```powershell
# из папки проекта
cd путь\к\репозиторию
.\launch-chrome.ps1 https://example.com
```

Если система не разрешает запуск скриптов:

```powershell
powershell -ExecutionPolicy Bypass -File .\launch-chrome.ps1 https://example.com
```

Скрипт повторяет логику `launch-chrome.sh`: достаёт актуальный CA из контейнера,
вычисляет отпечаток публичного ключа (SPKI) и запускает Chrome с флагом
`--ignore-certificate-errors-spki-list` — **ставить сертификат в систему не нужно**.
Отпечаток считается через `openssl`, если он доступен (есть вместе с Git for
Windows), либо средствами .NET в **PowerShell 7** (`pwsh`); если ни то ни другое не
найдено — скрипт подскажет, что установить. Переменные окружения те же: `PROXY_PORT`,
`MITM_CONTAINER`, `WSI_CHROME_PROFILE`, `CHROME`.

> ⚠️ Скрипт пока **не проверен на живом стенде** авторами (см.
> [матрицу платформ](#platform-support)). Если что-то пошло не так — откройте
> issue, либо воспользуйтесь ручным способом: запустите Chrome с флагом
> `--proxy-server="http://127.0.0.1:8887"` и импортируйте `mitmproxy-ca-cert.pem`
> в «Доверенные корневые центры сертификации» (`certlm.msc`).

---

## Полный сценарий использования

Это основной раздел. Пройдите шаги по порядку — в конце вы увидите подменённые
данные в тестируемом сайте.

### Шаг 1. Поднимите инструмент

```bash
docker compose up -d --build
docker compose logs -f mitmproxy   # полезно держать открытым — тут видно весь трафик
```

Разбор команды `docker compose logs -f mitmproxy`:

- **`logs`** — показать вывод (логи) контейнера.
- **`-f`** (`--follow`) — не просто вывести то, что уже накопилось, а остаться
  «приклеенным» к логам и показывать новые строки в реальном времени по мере их появления
  (как `tail -f`). Выйти — Ctrl+C (сам контейнер при этом не остановится).
- **`mitmproxy`** — имя сервиса, чьи логи показываем (без него были бы логи всех сервисов).

Зачем это нужно: в этом окне видно, как через прокси идёт трафик и какие кадры/запросы
перехватываются, — удобно для диагностики (напр. ошибок с сертификатом). Окно можно
держать открытым в отдельной вкладке терминала.

### Шаг 2. Запустите браузер через прокси

Смысл: заставить браузер ходить не напрямую, а через mitmproxy `127.0.0.1:8887` —
тогда перехватчик увидит и сможет менять весь трафик — и WebSocket, и HTTP.

```bash
./launch-chrome.sh                       # пустое окно через прокси
./launch-chrome.sh https://example.com   # сразу открыть сайт
# или через Make:
make browser
# на Windows: .\launch-chrome.ps1 https://example.com
```

**Как это работает:**

1. Скрипт берёт CA-сертификат прямо из контейнера
2. Один раз добавляет его в доверенные текущего пользователя (связка ключей)
3. Запускает Chrome через прокси без спецфлагов — без баннеров и предупреждений.
   Если доверие добавить не удалось — фолбэк: флаг `--ignore-certificate-errors-spki-list`
   с отпечатком публичного ключа (доверяется **только** наш mitmproxy-CA)
4. Профиль Chrome лежит в `~/.wsi-chrome` (постоянный, переживает перезагрузку)

**Результат:** вручную сертификат ставить не нужно, доверие сохраняется после
перезагрузки и между запусками. Один раз запустил — работает всегда (как Charles Proxy).

> ⚠️ **Важно:** ВСЕГДА запускайте браузер через `./launch-chrome.sh` или `make browser`.
> Если запустить обычный Chrome — он не пойдёт через прокси и не будет доверять
> нашему CA. Это главная причина проблем «сегодня работает, завтра — нет».

**Альтернатива — ручной запуск** (нужна установка сертификата, см. ниже):

```bash
# macOS
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --proxy-server="http://127.0.0.1:8887" \
  --user-data-dir="~/.wsi-chrome"
```

> ⚠️ **Не выставляйте прокси `8887` в системных настройках macOS на весь компьютер** —
> это ломает сетевые операции других программ (в т.ч. сборку Docker). Отдельное
> окно браузера безопаснее.

### Шаг 3. (Только для ручного запуска) Установите и ДОВЕРЬТЕ CA-сертификат

> ⚡ Если вы запускаете браузер через **`./launch-chrome.sh`** или **`make browser`** —
> этот шаг **не нужен**. Пропустите его.
>
> Шаг 3 нужен **только** если вы запускаете Chrome вручную без флага
> `--ignore-certificate-errors-spki-list`, или используете Firefox/Safari.

Без доверенного сертификата браузер режет все HTTPS/WSS через прокси с ошибкой
`ERR_CERT_AUTHORITY_INVALID` (`net_error -202`).

**3.1. Извлеките актуальный сертификат из контейнера:**

```bash
docker cp wsi-mitmproxy:/home/mitmproxy/.mitmproxy/mitmproxy-ca-cert.pem ./mitmproxy-ca-cert.pem
```

> Альтернатива: при активном прокси открыть в браузере <http://mitm.it> и скачать
> сертификат оттуда. Но извлечение из контейнера надёжнее — вы точно берёте тот CA,
> которым mitmproxy подписывает *сейчас*.

**3.2. Добавьте его как доверенный корневой:**

- **macOS (надёжный способ, одной командой):**
  ```bash
  sudo security add-trusted-cert -d -r trustRoot \
    -k /Library/Keychains/System.keychain \
    "$(pwd)/mitmproxy-ca-cert.pem"
  ```
  > Через двойной клик по файлу тоже можно, но тогда **обязательно** откройте
  > сертификат в «Связке ключей» → раздел **«Доверие»** → «Всегда доверять».
  > Просто добавить в связку **недостаточно** — Chrome не будет ему доверять.

- **Firefox** (у него своё хранилище): Настройки → Приватность и защита →
  Сертификаты → «Просмотр сертификатов» → «Центры сертификации» → «Импортировать»
  → выбрать файл → отметить «Доверять при идентификации веб-сайтов».

**3.3. Полностью закройте и заново откройте браузер через прокси** (команда из
Шага 2). Chrome читает доверие к сертификату только при старте.

**3.4. Проверьте, что доверие проставилось** (отпечатки должны совпасть):

```bash
# отпечаток сертификата, которым подписывает mitmproxy
openssl x509 -in mitmproxy-ca-cert.pem -noout -fingerprint -sha256

# отпечаток того, что установлено и доверено в системе
security find-certificate -c mitmproxy -Z /Library/Keychains/System.keychain | grep SHA-256
```
Если строки после `SHA-256` совпали — всё готово. Если нет — см.
[Диагностику](#диагностика-проблем) (проблема устаревшего сертификата).

### Шаг 4. Найдите реальные цели сайта (WS и HTTP)

Аддон логирует **все** проходящие WS-соединения, даже незнакомые — как события
🔌 с бейджем «не распознан». Нераспознанные HTTP-запросы и ответы (тело
которых парсится как JSON) тоже попадают в логи с тем же бейджем. Так удобно
узнавать реальные URL сокетов и эндпоинтов.

1. В браузере через прокси откройте тестируемый сайт и походите по нему
   (откройте страницы, где обновляются данные в реальном времени).
2. Откройте наш UI <http://localhost:8888> → вкладка **Логи**.
3. Смотрите события 🔌 «соединение открыто» — там будут реальные URL сокетов.

> **Правила применяются только к настроенным целям.** Незнакомый трафик —
> и WS-соединения, и HTTP-запросы/ответы с JSON-телом — виден в логах с
> бейджем «не распознан», но подмены к нему не применяются: правил для него
> нет. Чтобы подменять значения, создайте цель с подходящим `url_match`
> (Шаг 5). Нужные HTTP-эндпоинты также можно заранее посмотреть во вкладке
> **Network** в DevTools браузера.

**Пример** (что можно увидеть в логах):

| URL соединения | Что это |
|---|---|
| `…/api/v1/list-ws` | список сущностей |
| `…/api/v1/ws` | детальные данные одной сущности |
| `…/api/v1/dashboard-ws` | сводка / дашборд |
| `…/connection/websocket` | общий канал (напр. pub/sub-шина) |

> **Важно:** сокет может открываться внутри **Web Worker**. Тогда его **не видно**
> во вкладке Network в DevTools, но mitmproxy его всё равно перехватывает — здесь
> наш инструмент честнее DevTools.

**Что такое Web Worker.** Это фоновый поток JavaScript, который браузер запускает
отдельно от основного кода страницы, чтобы тяжёлые задачи (напр. постоянный обмен
данными по WebSocket) не тормозили интерфейс. Сайты часто открывают WebSocket-
соединение именно внутри такого потока. Важный нюанс: сетевые запросы из Web Worker
обычно **не показываются** во вкладке Network обычных DevTools, поэтому такой сокет легко
не заметить. mitmproxy же работает на уровне сети, а не браузера, и видит такой трафик.

### Шаг 5. Настройте `url_match` под реальные пути

В UI → вкладка **Правила**. Целей по умолчанию нет — вы создаёте свои кнопкой
**«+ Новая цель»** (см. [Цели: WebSocket и HTTP](#цели-websocket-и-http)). У каждой цели
задаётся подстрока URL, по которой соединение/запрос считается «этой» целью.

Создайте цели под подстроки из Шага 4. Пример:

| Цель | Тип | URL содержит |
|---|---|---|
| List | WS | `/list-ws` |
| Detail | WS | `/ws` |
| Dashboard | WS | `/dashboard-ws` |

> Имена целей произвольные — называйте их как удобно. Подставляйте URL-подстроки
> **своего** проекта — значения в таблице выше лишь пример.

То же самое можно сделать через API (создание цели):

```bash
curl -X POST "http://localhost:8888/api/settings" \
  -H 'Content-Type: application/json' \
  -d '{"socket":"List","url_match":"/list-ws","kind":"ws","enabled":true}'
```

После настройки в логах эти соединения будут распознаваться с цветным бейджем
(а не «не распознан»).

### Шаг 6. Узнайте реальные имена полей и создайте правило

Имя ключа в правиле должно **точно** совпадать с ключом в JSON. Чтобы узнать
реальную структуру — кликните в логах по любому сообщению нужного сокета и
посмотрите сырой JSON.

**Пример.** Допустим, в кадре приходит такой объект:

```json
{
  "status": "online",
  "value": 85,
  "items": [
    { "index": 0, "value": 85, "label": "A" },
    { "index": 1, "value": 81, "label": "B" }
  ],
  "maxValue": 120
}
```

Ключ должен совпадать буквально: правило для `val` ничего не изменит, если в JSON
ключ называется `value` — легко ошибиться.

Создаём правило `value → 999` (через UI или API):

```bash
curl -X POST "http://localhost:8888/api/rules" -H 'Content-Type: application/json' -d '{
  "socket": "List",
  "rule_type": "set_key",
  "match_key": "value",
  "new_value": "999",
  "value_type": "number",
  "enabled": true
}'
```

`set_key` меняет **все** вхождения ключа `value` рекурсивно — и на верхнем
уровне, и в каждом `items[].value`. Соседние ключи (`maxValue`) не затрагиваются —
совпадение по точному имени.

### Шаг 7. Проверьте подмену

1. Если данные стримятся (обновляются) — в браузере значение обновится само
   (в примере: `value` станет `999`).
2. В нашем UI на вкладке **Логи** у изменённых кадров появится флаг **«✎ изменено»**;
   по клику видно JSON до и после. Логи можно фильтровать по **цели** и по **типу
   трафика** (Все типы / WebSocket / HTTP).
3. Проверка через API:
   ```bash
   curl -s "http://localhost:8888/api/logs?limit=20" | python3 -m json.tool
   ```
   У изменённых записей `"changed": true` и заполнен `after_json`.

Готово — цепочка «перехват → расшифровка → распознавание → подмена» замкнулась.

### Шаг 8 (опционально). Перехват обычного HTTP-запроса/ответа

Принцип тот же, что и для WS: перехватываем JSON-тело, подменяем и отправляем
дальше. Отличие — есть **направление** (запрос/ответ) и HTTP-цели нужно создать явно.

1. Узнайте путь эндпоинта (DevTools → **Network**), напр. `POST /api/v1/settings`.
2. Создайте **HTTP-цель** (кнопка **«+ Новая цель»**): тип `HTTP`,
   `url_match` = `/api/v1/settings`, метод `POST` (или «любой»).
3. Добавьте правило и выберите **направление**: `запрос` (править тело,
   которое уходит на сервер), `ответ` (править тело, которое приходит клиенту)
   или `запрос+ответ`.
4. Повторите действие в браузере и проверьте логи (фильтр типа → **HTTP**): у события
   будет метка `запрос`/`ответ` и, если тело изменилось — флаг **«✎ изменено»**.

Через API та же цель и правило:

```bash
# 1) HTTP-цель
curl -X POST "http://localhost:8888/api/settings" -H 'Content-Type: application/json' -d '{
  "socket": "Settings API", "url_match": "/api/v1/settings", "kind": "http",
  "method": "POST", "enabled": true
}'
# 2) правило на тело ответа (direction=response)
curl -X POST "http://localhost:8888/api/rules" -H 'Content-Type: application/json' -d '{
  "socket": "Settings API", "rule_type": "set_key", "match_key": "status",
  "new_value": "ok", "value_type": "string", "direction": "response", "enabled": true
}'
```

---

## Цели: WebSocket и HTTP

На вкладке **Правила** правила группируются по **целям**. Цель — это именованный
поток трафика с типом **WS** (WebSocket-соединение) или **HTTP** (HTTP-эндпоинт).

Кнопка **«+ Новая цель»** добавляет цель:

- **Название** — произвольное имя (напр. `List`, `Settings API`).
- **Тип** — `WS` или `HTTP`.
- **URL содержит** — подстрока, по которой соединение/запрос считается «этой» целью.
- **Метод** (только HTTP) — ограничить цель одним HTTP-методом (`GET`/`POST`/…)
  или оставить «любой».

Каждую цель можно включить/выключить или удалить (вместе со всеми её правилами). Цель
можно создать и через API:

```bash
curl -X POST "http://localhost:8888/api/settings" -H 'Content-Type: application/json' -d '{
  "socket": "Settings API", "url_match": "/api/v1/settings", "kind": "http",
  "method": "POST", "enabled": true
}'
```

---

## Типы правил

Задаются на вкладке **Правила** для каждой цели:

- **set_key** — найти ключ по имени и выставить ему значение.
  Пример: `value` → `999`, тип `number`. Меняет все вхождения ключа рекурсивно.
- **replace** — заменить конкретное значение на другое.
  Пример: `online` → `offline`, тип `string`. Меняет значения, равные заданному.
- **set_path** — заменить значение по **точному пути** в JSON.
  Пример: `items[0].value` → `999`, тип `number`. Меняет ровно один лист,
  не затрагивая другие вхождения того же ключа. Обычно такие правила создаются
  автоматически на вкладке **Сообщения** (см. ниже), а не вручную.

Типы значения (`value_type`): `number`, `string`, `boolean`, `json`. Правила
включаются/выключаются тумблером и удаляются; изменения применяются на лету.

**Направление (только для HTTP-целей).** У каждого HTTP-правила есть поле
**направление**: `запрос` (правится тело исходящего запроса), `ответ` (тело ответа
сервера) или `запрос+ответ` (оба). Для WS-целей поле не показывается — правятся
только входящие кадры (сервер → клиент).

---

## Сценарии

**Сценарий** — именованный набор правил подмены для одной цели, который можно
включить или выключить одним действием. Обычные (standalone) правила на вкладке
**Правила** действуют всегда, пока включены; сценарий позволяет быстро включить
заранее подготовленное состояние (например, «увести сущность в offline»),
проверить реакцию UI и так же быстро вернуть исходное поведение.

### Создание и редактирование (UI)

Вкладка **Сценарии** (вторая после «Трафик»):

- **«+ Новый сценарий»** (кнопка в тулбаре или в пустом списке) открывает
  модальный редактор с тремя секциями:
  - **Общие** — имя (обязательное и уникальное) и описание;
  - **Цель** — выбор из существующих целей (WS/HTTP); сценарий привязан к одной
    цели, все его правила применяются именно к ней;
  - **Правила преобразования** — черновик: правила добавляются той же формой,
    что и на вкладке «Правила» (те же типы правил, типы значения, направление
    для HTTP-целей), включаются/выключаются чекбоксом, переупорядочиваются
    стрелками ↑/↓, правятся и удаляются. Порядок правил в списке значим
    (см. «Детерминизм» ниже).
- Сохранение отправляет **весь документ целиком** (создание или полная замена
  метаданных и правил). При дубле имени появляется инлайн-ошибка под полем
  «Имя», черновик при этом не теряется.
- Клик по строке списка или кнопка **✎** открывает редактор существующего
  сценария. Правка **не меняет статус**: активный сценарий после сохранения
  остаётся активным.
- У несохранённого редактора работает защита от случайного закрытия (индикатор
  и подтверждение), **Ctrl+Enter** сохраняет, **Esc** закрывает с подтверждением.

### Активация и деактивация

- Тумблер в строке списка (и в шапке редактора) включает/выключает сценарий:
  у активного правила применяются к трафику, у неактивного — нет. Активная
  строка выделяется в списке.
- Применение **не мгновенное**: аддон перечитывает правила из backend по кэшу
  с TTL (по умолчанию ~2 с, переменная `RULES_TTL`), поэтому фактическая
  задержка — **2–3 секунды**. Это ожидаемое поведение — UI подскажет подсказкой;
  перезапускать контейнеры не нужно.
- Активация/деактивация идемпотентны (повторный вызов не ошибка) и доступны
  через API (см. ниже).

### Взаимодействие с обычными правилами (важно)

Правила активных сценариев добавляются к standalone-правилам цели (вкладка
**Правила**) и **перезаписывают их при конфликте в одном «слоте»** (одинаковый
тип и ключ подмены):

- правило **любого активного сценария** перезаписывает standalone-правило в том
  же слоте;
- **`set_body` активного сценария вытесняет все standalone-правила той же цели
  и направления** — тело заменяется целиком, и точечные подмены фактически
  отключаются;
- после **деактивации** сценария standalone-поведение **возвращается**: обычные
  правила хранятся в БД независимо и продолжают работать как прежде.

### Детерминизм при нескольких активных сценариях

Несколько активных сценариев на одной цели применяются вместе, конфликты
разрешаются детерминированно:

- на уровне слота выигрывает сценарий с **меньшим id** (созданный раньше);
- внутри сценария выигрывает правило, стоящее в списке **позже** (больший
  порядок);
- выключенные (`enabled=false`) правила сценария не применяются; сценарий без
  включённых правил на трафик не влияет.

При двух и более активных сценариях UI показывает информационный баннер.

> ⚠️ Если **цель сценария выключена** на вкладке «Цели», правила активного
> сценария к трафику не применяются — цель должна быть включена.

### Удаление сценария и защита целей

- Сценарий удаляется кнопкой **✕** с подтверждением; его правила удаляются
  вместе с ним.
- **Цель, у которой есть сценарии, удалить нельзя**: `DELETE /api/settings/{socket}`
  вернёт **409** `{"detail": "target has scenarios"}` при наличии **любого**
  сценария на цели (активного или неактивного). Сначала удалите сценарии цели.

### API сценариев (curl-примеры)

Все операции доступны через REST (префикс `/api/scenarios`); аутентификация
общая — `API_TOKEN` (заголовок `Authorization: Bearer …`, если токен задан).

```bash
# Список сценариев (без правил, с количеством rules_count)
curl -s "http://localhost:8888/api/scenarios" | python3 -m json.tool

# Создать сценарий (создаётся всегда неактивным;
# порядок массива rules задаёт порядок правил, 0-based)
curl -X POST "http://localhost:8888/api/scenarios" -H 'Content-Type: application/json' -d '{
  "name": "Miner Offline",
  "description": "Эмуляция офлайна для проверки UI",
  "socket": "List",
  "rules": [
    { "rule_type": "replace_value", "match_value": "online",
      "new_value": "offline", "value_type": "string", "enabled": true }
  ]
}'

# Детали сценария с правилами
curl -s "http://localhost:8888/api/scenarios/1" | python3 -m json.tool

# Обновить (весь документ целиком: метаданные + полная замена правил;
# статус НЕ меняется)
curl -X PUT "http://localhost:8888/api/scenarios/1" -H 'Content-Type: application/json' -d '{
  "name": "Miner Offline",
  "socket": "List",
  "rules": [
    { "rule_type": "set_key", "match_key": "status",
      "new_value": "offline", "value_type": "string" }
  ]
}'

# Активировать / деактивировать (идемпотентно)
curl -X POST "http://localhost:8888/api/scenarios/1/activate"
curl -X POST "http://localhost:8888/api/scenarios/1/deactivate"

# Удалить сценарий (правила удаляются каскадно)
curl -X DELETE "http://localhost:8888/api/scenarios/1"
```

Нюансы:

- Правила в документе задаются **без поля `socket`** — цель берётся из сценария.
- Те же типы и поля, что у standalone-правил: `rule_type` = `set_key` /
  `replace_value` / `set_path` / `set_body`; `value_type` = `number` / `string` /
  `boolean` / `json`; `direction` = `request` / `response` / `both` (актуально
  для HTTP-целей).
- Ошибки: **404** — сценария нет; **409** — дубль имени; **422** — пустое имя,
  несуществующая цель или некорректные поля; **401** — неверный или отсутствующий
  `API_TOKEN` (если аутентификация включена).

---

## Вкладка «Сообщения»

Чтобы не набирать правила вручную, можно вставить **сырое сообщение** из сокета,
отредактировать нужные поля и одной кнопкой сгенерировать правила подмены.

**Как пользоваться:**

1. Откройте вкладку **Сообщения**.
2. Вставьте сырой JSON-кадр (например, скопированный из **Логи**) в текстовое поле,
   укажите **название** и **цель**. Тип (WebSocket / HTTP) подтянется автоматически
   от цели и сохранится меткой в сообщении; для HTTP можно выбрать **направление**
   (запрос / ответ / оба) — с ним же создадутся правила.
3. Нажмите **«Разложить на поля»** — JSON разбирается в плоский список полей
   с путями вида `value`, `items[0].value`, `user.name`.
4. Отредактируйте значения нужных полей. Изменённые подсвечиваются, снизу видно
   счётчик изменённых полей.
5. Сохраните:
   - **💾 Сохранить** — просто сохранить сообщение в БД (CRUD);
   - **⚙ Сохранить и создать правила** — сохранить и сгенерировать правила
     `set_path` из разницы между исходным и отредактированным кадром.

Для каждого изменённого листа создаётся (или обновляется) правило `set_path`
на выбранной цели. Неизменённые поля правил не создают. Тип значения
(`number` / `boolean` / `string`) определяется автоматически.

**Сохранённые сообщения** (правый столбец) показывают метку типа (**WS**/**HTTP**) и,
для HTTP, направление, и поддерживают CRUD:

- **Открыть** — загрузить сообщение обратно в редактор для правки;
- **⚙ Правила** — перегенерировать правила из сохранённого сообщения;
- **✕** — удалить сообщение.

Сообщения хранятся в PostgreSQL (таблица `messages`), правила — в таблице `rules`.

---

## Диагностика проблем

| Симптом | Причина и решение |
|---|---|
| В браузере ошибки, API не грузится; в логах mitmproxy `Client TLS handshake failed … does not trust the proxy's certificate`; в консоли Chrome `net_error -202` / `ERR_CERT_AUTHORITY_INVALID` | CA-сертификат **не доверен**. Если вы запускали через `./launch-chrome.sh` — закройте браузер и запустите снова. Если вручную — пройдите [Шаг 3](#шаг-3-только-для-ручного-запуска-установите-и-доверьте-ca-сертификат) полностью, включая доверие (`add-trusted-cert -r trustRoot`) и **перезапуск браузера**. |
| Сертификат установили, но ошибка `-202` осталась | **Устаревший сертификат.** CA пересоздался (например, `docker compose down -v`), а в системе остался старый. Сравните отпечатки ([Проверка](#проверка-что-сертификат-доверен-macos)). Если не совпадают — удалите старый и поставьте свежий. |
| `handshake failed` только для `googleapis.com`, `gvt1.com`, `gstatic.com` | **Норма, игнорируйте.** У доменов Google встроенный certificate pinning — mitmproxy их принципиально не расшифрует. На тестируемый сайт это не влияет. |
| В логах пусто | Трафик не идёт через прокси. Проверьте, что браузер запущен с `--proxy-server` (Шаг 2), и что открыт именно тестируемый сайт. |
| `ERR_PROXY_CONNECTION_FAILED` | Контейнер `mitmproxy` не запущен или порт занят. `docker compose ps`; при конфликте порта — `PROXY_PORT=9090 docker compose up -d`. |
| Соединение 🔌 есть, но помечено «не распознан» | `url_match` не совпал с URL сокета. Впишите реальную подстроку (Шаг 5). |
| Кадры идут, но все «без изменений» (`changed=0`) | Имя ключа/значение в правиле не совпадает с реальным JSON. Посмотрите сырой кадр в логах и поправьте `match_key` (Шаг 6). |
| HTTP-запрос идёт, но его нет в логах | Для HTTP логируются только запросы, совпавшие с HTTP-целью. Проверьте, что есть цель с типом `HTTP`, подходящим `url_match` и методом (или «любой»). Несовпавший HTTP-трафик не логируется намеренно. |
| HTTP-цель есть, но тело не меняется | Проверьте **направление** правила: тело запроса правится только при `запрос`/`запрос+ответ`, тело ответа — при `ответ`/`запрос+ответ`. Также тело должно быть валидным JSON. |
| WS-соединение не видно в DevTools | Оно открыто в Web Worker. Смотрите не DevTools, а наши **Логи** — mitmproxy его видит. |
| `address already in use` на 8887 | Порт занят (напр. старым `mitmdump`). Освободите: `kill -9 $(lsof -ti tcp:8887)` — или запустите на другом порту: `PROXY_PORT=9090 docker compose up -d`. |

---

## Управление CA-сертификатом

### Рекомендуемый способ (скрипт делает всё сам)

**При запуске через `./launch-chrome.sh` или `make browser` вручную сертификат устанавливать не нужно.**

Скрипт один раз добавляет наш CA в доверенные текущего пользователя (связка
ключей «Вход», без sudo) и запускает Chrome без спецфлагов. Доверие переживает
перезагрузку — работает как Charles Proxy: один раз настроил, работает всегда.

### Когда сертификат НУЖНО установить вручную

Только если вы:
- Запускаете Chrome вручную без флага `--ignore-certificate-errors-spki-list`
- Используете Firefox, Safari или другой браузер
- Направляете через прокси мобильное приложение

### Извлечение сертификата

Актуальный сертификат всегда можно достать из контейнера:

```bash
docker cp wsi-mitmproxy:/home/mitmproxy/.mitmproxy/mitmproxy-ca-cert.pem ./mitmproxy-ca-cert.pem
# или через make:
make ca-cert
```

### Установка и доверие (macOS)

```bash
# Удалить старый (устаревший) сертификат перед переустановкой:
security delete-certificate -c mitmproxy ~/Library/Keychains/login.keychain-db 2>/dev/null
sudo security delete-certificate -c mitmproxy /Library/Keychains/System.keychain 2>/dev/null

# Установить и доверить актуальный:
sudo security add-trusted-cert -d -r trustRoot \
  -k /Library/Keychains/System.keychain \
  "$(pwd)/mitmproxy-ca-cert.pem"
```

### Проверка, что сертификат доверен (macOS)

```bash
# Отпечаток сертификата, которым подписывает mitmproxy:
openssl x509 -in mitmproxy-ca-cert.pem -noout -fingerprint -sha256

# Отпечаток того, что установлено в системе:
security find-certificate -c mitmproxy -Z /Library/Keychains/System.keychain | grep SHA-256
# Отпечатки должны совпасть
```

После любых изменений сертификата **перезапустите браузер**.

### Почему сертификат может «протухнуть»

CA хранится в Docker-томе `mitm-certs` и **переживает** обычные перезапуски:

| Команда | Что происходит с сертификатом |
|---------|-------------------------------|
| `docker compose down` | ✅ Сертификат сохраняется |
| `docker compose up -d` | ✅ Сертификат тот же |
| `docker compose up -d --build` | ✅ Сертификат тот же |
| `make down` / `make up` | ✅ Сертификат сохраняется |
| `docker compose down -v` | ❌ **Сертификат удаляется!** Том удалён, при следующем запуске создастся новый CA |
| `docker volume rm websocket_innersepter_mitm-certs` | ❌ **Сертификат удаляется!** |

> ⚠️ **Главное правило:** никогда не используйте `docker compose down -v` если хотите сохранить сертификат.
> Обычный `docker compose down` или `make down` — безопасны.

---

## Другие способы запуска mitmproxy

По умолчанию используется **Вариант A** (в составе Compose). Остальные — на случай
особых сценариев.

### Вариант A. В составе Docker Compose (основной)

```bash
docker compose up -d --build          # backend + mitmproxy
docker compose up -d mitmproxy         # только прокси (backend уже поднят)
docker compose restart mitmproxy       # перезапуск
docker compose logs -f mitmproxy       # логи
PROXY_PORT=9090 docker compose up -d    # на другом хост-порту
```

### Вариант B. Отдельным контейнером (без Compose)

```bash
docker build -t wsi-mitmproxy ./mitmproxy
docker run --rm -p 8887:8080 --user root \
  -e BACKEND_URL="http://host.docker.internal:8888" \
  wsi-mitmproxy
```

> `host.docker.internal` — чтобы контейнер видел backend на хосте (macOS/Windows).
> Если backend тоже в Docker — используйте Вариант A.
> По умолчанию такой прокси блокирует клиентов с публичными адресами
> (`block_global`); риски опубликованного порта и опт-аут — в
> [SECURITY.md](SECURITY.md#открытый-прокси-предупреждение).

### Вариант C. Локально, без Docker

Нужен запущенный backend. Аддон не требует внешних зависимостей (только stdlib
Python), поэтому работает с любой установкой mitmproxy.

```bash
# brew install mitmproxy   — или —   pip install mitmproxy
export BACKEND_URL="http://localhost:8888"
mitmdump -s mitmproxy/addon.py --listen-port 8887
```

При локальном запуске сертификат лежит в `~/.mitmproxy/mitmproxy-ca-cert.pem`.

---

## Переменные окружения

Все переменные можно задать через файл `.env` (скопируйте `.env.example`) или
передать при запуске: `API_TOKEN=secret123 docker compose up -d`.

| Сервис    | Переменная       | По умолчанию              | Назначение                                   |
|-----------|------------------|---------------------------|-----------------------------------------------|
| compose   | `UI_PORT`        | `8888`                    | хост-порт веб-интерфейса (→ 8000)              |
| compose   | `UI_BIND`        | `127.0.0.1`               | адрес привязки веб-интерфейса на хосте; `0.0.0.0` — доступ из локальной сети (обязателен `API_TOKEN`) |
| compose   | `PROXY_PORT`     | `8887`                    | хост-порт прокси (→ 8080)                     |
| compose   | `PG_PORT`        | `5432`                    | хост-порт PostgreSQL (→ 5432)                 |
| backend   | `DATABASE_URL`   | `postgresql://app:app_secret@postgres:5432/app` | подключение к PostgreSQL      |
| backend   | `API_TOKEN`      | *(пусто)*                 | Bearer-токен для аутентификации UI → API. Пусто = без auth |
| backend   | `INTERNAL_TOKEN` | *(пусто)*                 | токен для внутреннего API (аддон → backend). Должен совпадать в обоих контейнерах |
| backend   | `CORS_ORIGINS`   | `http://localhost:8888`  | разрешённые CORS origins (через запятую)       |
| backend   | `MAX_LOGS`       | `50000`                   | максимальное количество строк в таблице логов. 0 = отключить retention |
| backend   | `DEMO`           | `0`                       | демо-режим первого запуска: `1` — идемпотентный сид демо-цели + правила (см. «Установка и запуск») |
| mitmproxy | `BACKEND_URL`    | `http://backend:8000`     | адрес backend для правил и логов               |
| mitmproxy | `RULES_TTL`      | `2.0`                     | TTL кэша правил в аддоне (сек)                 |
| mitmproxy | `INTERNAL_TOKEN` | *(пусто)*                 | токен для авторизации на backend (должен совпадать с backend) |
| mitmproxy | `MITM_BLOCK_GLOBAL` | `true`                    | защита от открытого прокси (`block_global`): блокировать клиентов с публичными адресами (клиенты из частных диапазонов НЕ блокируются); опт-аут для доверенной сети — `false` (см. [SECURITY.md](SECURITY.md)) |

> `UI_PORT` / `PROXY_PORT` меняют только хост-порты; внутри контейнеров сервисы
> слушают 8000 и 8080, поэтому `BACKEND_URL` менять не нужно.

> Генерация токенов: `openssl rand -hex 32`

---

## Безопасность

По умолчанию веб-интерфейс и API публикуются только на `127.0.0.1` — они
недоступны из сети, и инструмент работает **без аутентификации**, что удобно
для локальной разработки на своей машине. Доступ из локальной сети — явный
опт-ин, и при нём защита обязательна:

1. **Публикация интерфейса** — по умолчанию `UI_BIND=127.0.0.1` (порт только на
   `127.0.0.1`). Чтобы открыть доступ из локальной сети, задайте `UI_BIND=0.0.0.0`
   — в этом режиме **необходимо** включить аутентификацию (`API_TOKEN`), иначе
   любой в сети получит полный доступ к перехваченному трафику и управлению
   правилами. Эндпоинт `/api/config` отдаёт токен только аутентифицированным
   клиентам.
2. **Аутентификация API** — задайте `API_TOKEN` и `INTERNAL_TOKEN` в `.env`.
   UI автоматически передаёт токен в заголовке `Authorization: Bearer …`.
   Аддон mitmproxy использует `INTERNAL_TOKEN` для внутренних запросов.
3. **CORS** — задайте `CORS_ORIGINS` с адресом вашего UI (по умолчанию `http://localhost:8888`).
4. **Прокси привязан к localhost + защита от открытого прокси** — по умолчанию
   порт прокси `8887` слушает только `127.0.0.1` и недоступен из сети.
   Дополнительно прокси блокирует клиентов с публичными (глобальными)
   IP-адресами (`MITM_BLOCK_GLOBAL=true`, опция mitmproxy `block_global`).
   Честное ограничение: блокируются только публичные адреса — клиенты из
   частных диапазонов (ваша локальная сеть) не блокируются даже с флагом по
   умолчанию (см. [SECURITY.md](SECURITY.md#открытый-прокси-предупреждение)).
   Не перепривязывайте порт на `0.0.0.0` «для мобильного тестирования» без
   прочтения [SECURITY.md](SECURITY.md#открытый-прокси-предупреждение) —
   это создаёт неаутентифицированный прокси в вашей сети.
5. **Retention логов** — при `MAX_LOGS=50000` (по умолчанию) старые записи
   удаляются при старте, предотвращая бесконечный рост базы.
6. **HTTP-заголовки безопасности** — все ответы включают `X-Content-Type-Options`,
   `X-Frame-Options`, `Referrer-Policy`.
7. **Эндпоинт здоровья** — `GET /api/health` возвращает `{"status": "ok"}`
   (используется Docker healthcheck, не требует авторизации).

---

## Разработка

Для повседневной разработки используйте **Makefile**:

```bash
make help          # показать все команды
make up            # запустить контейнеры
make down          # остановить (данные сохраняются)
make build         # пересобрать и запустить
make browser       # запустить Chrome через прокси (ОСНОВНОЙ СПОСОБ)
make logs          # логи контейнеров (follow)
make db-shell      # подключиться к PostgreSQL
make cert          # показать информацию о CA-сертификате
make ca-cert       # скопировать CA-сертификат из контейнера на хост (не коммитить!)
make test          # запустить тесты (pytest)
make lint          # проверить код (ruff check + mypy)
make format        # отформатировать код (ruff format)
make typecheck     # проверка типов (mypy)
```

### Инструменты качества кода

- **ruff** — linter + formatter (конфигурация в `pyproject.toml`)
- **mypy** — проверка типов (strict mode для нового кода)
- **pytest** — тесты (unit + integration + addon)
- **GitHub Actions** — CI pipeline: lint → typecheck → test на push/PR
- **pre-commit** — хуки перед коммитом (`.pre-commit-config.yaml`)

### Тесты

Запуск защищён от случайного наведения на боевую базу: обязателен `TESTING=1`
и база с суффиксом `_test` (по умолчанию `app_test`, создаётся набором
автоматически; нужен запущенный композный PostgreSQL):

```bash
TESTING=1 DATABASE_URL=postgresql://app:app_secret@localhost:5432/app_test pytest
# или:
TESTING=1 DATABASE_URL=postgresql://app:app_secret@localhost:5432/app_test make test
```

Если PostgreSQL опубликован на нестандартном порте (`PG_PORT`), укажите его в
`DATABASE_URL`. Подробности защиты — в [CONTRIBUTING.md](CONTRIBUTING.md).

Тестовые файлы: `backend/tests/test_api.py`, `test_phase0.py`, `test_phase1.py`,
`test_addon.py`, `test_integration.py`.

---

## Структура проекта

```
docker-compose.yml              # три сервиса + тома (pg-data, mitm-certs)
.env.example                    # шаблон переменных окружения
Makefile                        # команды для разработки
pyproject.toml                  # конфигурация ruff + mypy
.github/workflows/ci.yml        # GitHub Actions CI/CD
backend/
  Dockerfile
  requirements.txt
  app/
    main.py                     # FastAPI: фабрика, lifespan, middleware
    routers/
      rules.py                  # /api/rules
      settings.py               # /api/settings
      logs.py                   # /api/logs
      messages.py               # /api/messages
      internal.py               # /api/internal/*
    ws.py                       # ConnectionManager (WebSocket-стрим)
    services.py                 # группировка правил, приведение значений
    database.py                 # PostgreSQL: схема, пул, миграции, retention
    crud.py                     # SQL-запросы
    models.py                   # Pydantic-схемы
  tests/
    test_api.py                 # базовые API-тесты
    test_phase0.py              # тесты безопасности (auth, CORS, retention)
    test_phase1.py              # тесты фундамента (health, pool, index)
    test_addon.py               # unit-тесты аддона (правила, пути, кэш)
    test_integration.py         # интеграционные тесты (full flow)
  static/
    index.html                  # UI (локальные ресурсы, работает офлайн)
    app.js                      # ES module: точка входа (~250 строк)
    modules/
      api.js                    # fetch-обёртка с auth
      state.js                  # глобальное состояние
      traffic.js                # логи, WS-соединение, traffic rail
      rules.js                  # CRUD правил, формы, bulk-действия
      targets.js                # CRUD целей, таблица
      templates.js              # редактор шаблонов, CRUD сообщений
      utils.js                  # утилиты: DOM, JSON, подсветка
      i18n.js                   # локализация RU/EN
    i18n.js                     # (legacy, оставлен для совместимости)
    vendor/                     # локальные версии фронтенд-библиотек (офлайн, без CDN)
mitmproxy/
  Dockerfile
  requirements.txt
  addon.py                      # аддон: перехват WS и HTTP, подмена, общение с backend
```

---

## Примечания

- Это **аддон к mitmproxy**: вся логика перехвата живёт в [mitmproxy/addon.py](mitmproxy/addon.py);
  его можно запустить и без нашего Compose — с любой установкой mitmproxy
  (см. [Вариант C](#вариант-c-локально-без-docker)).
- Целевая версия mitmproxy — современная (API `flow.websocket.messages`,
  хуки `websocket_start` / `websocket_message` / `websocket_end`, а также `request` /
  `response` для HTTP).
- Подмена работает для **текстовых (JSON)** тел: WS-кадры и HTTP-запросы/ответы.
  Бинарные форматы (напр. protobuf) и проприетарные сжатые дельта-протоколы
  текущий аддон не разбирает.
- Сжатые HTTP-ответы (gzip/br) аддон читает и перекодирует прозрачно через
  `flow.response.text` — правила работают по распакованному JSON.
- Инструмент предназначен для тестирования систем, к которым у вас есть доступ.

---

## Лицензия

Проект распространяется как **open source** под лицензией **MIT** — его можно
свободно использовать, копировать, изменять и распространять, в том числе в коммерческих
проектах. Единственное условие — сохранять текст лицензии и указание авторства.

Полный текст — в файле [LICENSE](LICENSE).

> ⚠️ **Используйте ответственно.** Инструмент предназначен для отладки и
> тестирования собственных или авторизованных веб-приложений. Перехват чужого
> трафика без разрешения может нарушать закон.

