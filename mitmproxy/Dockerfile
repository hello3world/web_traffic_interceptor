FROM mitmproxy/mitmproxy:11

# Аддон не требует сторонних зависимостей (только стандартная библиотека Python),
# поэтому берём готовый официальный образ mitmproxy и не ставим ничего через pip.
# Это заодно обходит проблемы с TLS/сертификатами при доступе к pypi.org.
COPY addon.py /app/addon.py

# 8080 — HTTP/WS-прокси. CA-сертификаты официальный образ хранит в ~/.mitmproxy
# (/home/mitmproxy/.mitmproxy) — этот каталог монтируется как том mitm-certs.
EXPOSE 8080

CMD ["mitmdump", "-s", "/app/addon.py", "--listen-host", "0.0.0.0", "--listen-port", "8080"]
