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

# block_global=false — разрешаем клиентам подключаться с публичных IP.
# По умолчанию mitmproxy блокирует такие соединения (защита от open proxy);
# при доступе через удалённый/облачный хост клиент приходит с публичного IP.
CMD ["mitmdump", "-s", "/app/addon.py", "--listen-host", "0.0.0.0", "--listen-port", "8080", "--set", "block_global=false"]
