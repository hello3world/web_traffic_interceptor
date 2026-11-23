#!/usr/bin/env bash
#
# Запуск Chrome через mitmproxy без ручной возни с сертификатами.
#
# Скрипт ОДИН РАЗ добавляет CA mitmproxy в доверенные текущего пользователя:
#   macOS — в связку ключей «Вход» (login keychain, без sudo);
#   Linux — в NSS-базу Chrome (~/.pki/nssdb, нужен certutil из пакета
#           libnss3-tools).
# После этого Chrome запускается БЕЗ спецфлагов и не показывает баннер
# «unsupported command-line flag». Доверие переживает перезагрузку — ничего
# переустанавливать не нужно.
#
# Фолбэк: если добавить доверие не удалось (нет прав/инструментов), скрипт,
# как раньше, передаёт Chrome флаг
#   --ignore-certificate-errors-spki-list=<отпечаток ПУБЛИЧНОГО КЛЮЧА нашего CA>
# (безопаснее полного --ignore-certificate-errors: доверяется ИМЕННО наш CA).
#
# Отпечаток вычисляется на лету из актуального CA работающего контейнера,
# поэтому даже если CA когда-нибудь пересоздастся — скрипт подхватит его сам.
#
# Использование:
#   ./launch-chrome.sh                       # пустое окно через прокси
#   ./launch-chrome.sh https://example.com   # сразу открыть сайт
#
# Переменные окружения (необязательно):
#   PROXY_PORT           порт прокси на хосте (по умолчанию 8887)
#   MITM_CONTAINER       имя контейнера mitmproxy (по умолчанию wsi-mitmproxy)
#   WSI_CA_FILE          путь к CA-сертификату (явный выбор; по умолчанию —
#                        из контейнера, затем ~/.mitmproxy, затем ./mitmproxy-ca-cert.pem)
#   WSI_CHROME_PROFILE   каталог профиля Chrome (по умолчанию ~/.wsi-chrome)
#   CHROME               путь к бинарнику Chrome (если автоопределение не сработало)

set -euo pipefail

PROXY_HOST="127.0.0.1"
PROXY_PORT="${PROXY_PORT:-8887}"
CONTAINER="${MITM_CONTAINER:-wsi-mitmproxy}"
PROFILE_DIR="${WSI_CHROME_PROFILE:-$HOME/.wsi-chrome}"
START_URL="${1:-}"

# --- 1. Получаем актуальный CA-сертификат ----------------------------------
CA_PEM="$(mktemp)"
cleanup() { rm -f "$CA_PEM"; }
trap cleanup EXIT

if [ -n "${WSI_CA_FILE:-}" ]; then
  cp "$WSI_CA_FILE" "$CA_PEM"   # явный выбор CA (например, ~/.mitmproxy для make proxy-host)
elif docker cp "${CONTAINER}:/home/mitmproxy/.mitmproxy/mitmproxy-ca-cert.pem" "$CA_PEM" >/dev/null 2>&1; then
  : # взяли CA прямо из контейнера — самый надёжный источник
elif [ -f "$HOME/.mitmproxy/mitmproxy-ca-cert.pem" ]; then
  # контейнер не запущен: возможно, прокси работает на хосте (make proxy-host)
  cp "$HOME/.mitmproxy/mitmproxy-ca-cert.pem" "$CA_PEM"
elif [ -f "./mitmproxy-ca-cert.pem" ]; then
  cp "./mitmproxy-ca-cert.pem" "$CA_PEM"
else
  echo "✗ Не удалось получить CA: контейнер '${CONTAINER}' не запущен, нет ~/.mitmproxy/mitmproxy-ca-cert.pem и ./mitmproxy-ca-cert.pem" >&2
  echo "  Запустите прокси:  docker compose up -d   (или make proxy-host)" >&2
  exit 1
fi

# --- 2. Вычисляем SPKI SHA-256 (base64) — то, что понимает Chrome ----------
SPKI="$(
  openssl x509 -in "$CA_PEM" -pubkey -noout \
    | openssl pkey -pubin -outform der 2>/dev/null \
    | openssl dgst -sha256 -binary \
    | openssl enc -base64
)"

if [ -z "$SPKI" ]; then
  echo "✗ Не удалось вычислить отпечаток публичного ключа CA" >&2
  exit 1
fi

# --- 3. Находим Chrome ------------------------------------------------------
if [ -z "${CHROME:-}" ]; then
  case "$(uname -s)" in
    Darwin)
      CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
      ;;
    Linux)
      CHROME="$(command -v google-chrome || command -v google-chrome-stable || command -v chromium || command -v chromium-browser || true)"
      ;;
  esac
fi

if [ -z "${CHROME:-}" ] || [ ! -x "$CHROME" ]; then
  echo "✗ Google Chrome не найден. Укажите путь: CHROME=/path/to/chrome ./launch-chrome.sh" >&2
  exit 1
fi

mkdir -p "$PROFILE_DIR"

# --- 4. Доверие к CA — чтобы Chrome не показывал баннер о спецфлаге --------
# Chrome всегда показывает «You are using an unsupported command-line flag»
# для --ignore-certificate-errors-spki-list, поэтому сначала пробуем сделать
# наш CA доверенным (одноразово, только для текущего пользователя) и запустить
# Chrome вообще без спецфлагов.
USE_SPKI_FLAG=1

if [ "$(uname -s)" = "Darwin" ]; then
  LOGIN_KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"
  WANT_FP="$(openssl x509 -in "$CA_PEM" -noout -fingerprint -sha1 | cut -d= -f2 | tr -d ':')"
  HAVE_FP="$(security find-certificate -a -Z "$LOGIN_KEYCHAIN" 2>/dev/null \
      | awk '/^SHA-1/ {print $NF}' || true)"
  if printf '%s\n' "$HAVE_FP" | grep -qxF "$WANT_FP"; then
    USE_SPKI_FLAG=0  # этот CA уже в связке ключей (добавлен ранее)
  else
    echo "Добавляю CA mitmproxy в связку ключей (одноразово;"
    echo "macOS может один раз спросить пароль пользователя)..."
    if security add-trusted-cert -r trustRoot -p ssl \
        -k "$LOGIN_KEYCHAIN" "$CA_PEM" >/dev/null 2>&1 \
      && security find-certificate -a -Z "$LOGIN_KEYCHAIN" 2>/dev/null \
        | awk '/^SHA-1/ {print $NF}' | grep -qxF "$WANT_FP"; then
      USE_SPKI_FLAG=0
    fi
  fi
else
  # Linux: Chrome читает доверенные сертификаты из общей NSS-базы ~/.pki/nssdb
  if command -v certutil >/dev/null 2>&1; then
    mkdir -p "$HOME/.pki/nssdb"
    certutil -d sql:"$HOME/.pki/nssdb" -D -n "mitmproxy-wsi" >/dev/null 2>&1 || true
    if certutil -d sql:"$HOME/.pki/nssdb" -A -n "mitmproxy-wsi" -t "C,," \
        -i "$CA_PEM" >/dev/null 2>&1; then
      USE_SPKI_FLAG=0
    fi
  fi
fi

echo "Прокси:   http://${PROXY_HOST}:${PROXY_PORT}"
echo "Профиль:  ${PROFILE_DIR}  (постоянный, переживает перезагрузку)"
if [ "$USE_SPKI_FLAG" -eq 0 ]; then
  echo "CA:       добавлен в доверенные (специальный флаг Chrome не нужен)"
else
  echo "CA SPKI:  ${SPKI}"
  echo "Внимание: добавить доверие к CA не удалось — Chrome запустится со"
  echo "спецфлагом и покажет баннер 'unsupported command-line flag'. Это норма."
fi
echo ""
echo "Запускаю Chrome через прокси..."

# Запускаем Chrome в фоне, подавляем его внутренний шум (updater, crashpad,
# GCM и пр. — это НЕ связано с прокси, это фоновые сервисы самого Chrome).
CHROME_ARGS=(
  --proxy-server="http://${PROXY_HOST}:${PROXY_PORT}"
  --user-data-dir="${PROFILE_DIR}"
  --no-first-run
  --no-default-browser-check
)
if [ "$USE_SPKI_FLAG" -eq 1 ]; then
  CHROME_ARGS+=(--ignore-certificate-errors-spki-list="${SPKI}")
fi
if [ -n "$START_URL" ]; then
  CHROME_ARGS+=("$START_URL")
fi
"$CHROME" "${CHROME_ARGS[@]}" >/dev/null 2>&1 &

CHROME_PID=$!
echo "Chrome запущен (PID: ${CHROME_PID}). Терминал можно закрыть."

# Если указан URL — прогреваем соединение (Cloudflare/WAF может отклонить
# первый пакет запросов от нового клиента; один тихий запрос решает проблему).
if [ -n "$START_URL" ]; then
  DOMAIN=$(echo "$START_URL" | sed -E 's|https?://([^/]+).*|\1|')
  curl -s --proxy "http://${PROXY_HOST}:${PROXY_PORT}" \
    --cacert "$CA_PEM" \
    -o /dev/null \
    "https://${DOMAIN}/" 2>/dev/null || true
fi
