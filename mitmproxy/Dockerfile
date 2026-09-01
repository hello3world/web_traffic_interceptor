FROM mitmproxy/mitmproxy:11

# Аддон не требует сторонних зависимостей (только стандартная библиотека Python),
# поэтому берём готовый официальный образ mitmproxy и не ставим ничего через pip.
# Это заодно обходит проблемы с TLS/сертификатами при доступе к pypi.org.
COPY addon.py /app/addon.py
# Rule engine (арх. §7): чистые функции матчинга/применения правил вынесены в
# пакет engine/ (TASK-02). mitmdump -s /app/addon.py делает каталог скрипта
# импортируемым, поэтому `import engine` в аддоне работает (приёмка — арх. §7.2 п.4).
COPY engine/ /app/engine/

# 8080 — HTTP/WS-прокси. CA-сертификаты официальный образ хранит в ~/.mitmproxy
# (/home/mitmproxy/.mitmproxy) — этот каталог монтируется как том mitm-certs.
EXPOSE 8080

# Healthcheck: проверяем, что прокси слушает порт 8080.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD python3 -c "import socket; s=socket.create_connection(('127.0.0.1',8080),timeout=3); s.close()" || exit 1

# Защита от открытого прокси (подробности — SECURITY.md, «Открытый прокси:
# предупреждение»). 0.0.0.0 внутри контейнера нужен для доступа из сети
# compose; безопасность опубликованного хост-порта обеспечивает флаг
# block_global: по умолчанию (он же встроенный дефолт mitmproxy) блокируются
# клиенты с публичными (глобальными) адресами.
#
# Взаимодействие с docker-compose.yml (TASK-005): compose переопределяет этот
# CMD той же командой + `--set block_global=${MITM_BLOCK_GLOBAL:-true}`
# (опт-аут для доверенной сети: MITM_BLOCK_GLOBAL=false). При запуске
# отдельным контейнером (см. README, «Вариант B») действует этот CMD, т.е.
# встроенный дефолт mitmproxy block_global=true. Entrypoint базового образа
# (docker-entrypoint.sh) делает сброс прав через gosu только когда первый
# аргумент — один из инструментов mitmproxy, поэтому команда начинается
# с mitmdump, без shell-обёрток.
CMD ["mitmdump", "-s", "/app/addon.py", "--listen-host", "0.0.0.0", "--listen-port", "8080"]
