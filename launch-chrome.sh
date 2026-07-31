#!/usr/bin/env bash
#
# Запуск Chrome через mitmproxy БЕЗ установки CA-сертификата в систему.
#
# Проблема «каждый раз приходится переустанавливать сертификат» и ошибки доступа
# к «Связке ключей» возникают из-за доверия CA в системном хранилище macOS.
# Здесь мы этого не делаем вообще: Chrome получает флаг
#   --ignore-certificate-errors-spki-list=<отпечаток ПУБЛИЧНОГО КЛЮЧА нашего CA>
# и принимает сертификаты, подписанные ИМЕННО нашим mitmproxy-CA (и никакими
# другими). Это безопаснее полного --ignore-certificate-errors и не требует
# ни sudo, ни «Связки ключей», ни повторной установки после перезагрузки.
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

if docker cp "${CONTAINER}:/home/mitmproxy/.mitmproxy/mitmproxy-ca-cert.pem" "$CA_PEM" >/dev/null 2>&1; then
  : # взяли CA прямо из контейнера — самый надёжный источник
elif [ -f "./mitmproxy-ca-cert.pem" ]; then
  cp "./mitmproxy-ca-cert.pem" "$CA_PEM"
else
  echo "✗ Не удалось получить CA: контейнер '${CONTAINER}' не запущен и нет ./mitmproxy-ca-cert.pem" >&2
  echo "  Запустите прокси:  docker compose up -d" >&2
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

echo "Прокси:   http://${PROXY_HOST}:${PROXY_PORT}"
echo "Профиль:  ${PROFILE_DIR}  (постоянный, переживает перезагрузку)"
echo "CA SPKI:  ${SPKI}"
echo ""
echo "Запускаю Chrome через прокси..."
echo "(предупреждение Chrome о флаге вверху окна — норма, игнорируйте)"

# Запускаем Chrome в фоне, подавляем его внутренний шум (updater, crashpad,
# GCM и пр. — это НЕ связано с прокси, это фоновые сервисы самого Chrome).
"$CHROME" \
  --proxy-server="http://${PROXY_HOST}:${PROXY_PORT}" \
  --ignore-certificate-errors-spki-list="${SPKI}" \
  --user-data-dir="${PROFILE_DIR}" \
  --no-first-run \
  --no-default-browser-check \
  ${START_URL:+"$START_URL"} \
  >/dev/null 2>&1 &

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
