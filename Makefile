# --------------------------------------------------------------------------
# WebTraffic Interceptor — Makefile
# --------------------------------------------------------------------------
# Основные команды для разработки и эксплуатации.
# Использование: make <target>
# --------------------------------------------------------------------------

.PHONY: up down build test test-js lint format typecheck logs browser browser-host proxy-host help ca-cert

# Бинарники предпочитаем из .venv (ruff ставится бинарником; mypy/pytest
# запускаем модулями через $(PY) — обёртки-шимы в .venv/bin могут иметь устаревший
# shebang после перемещения проекта). Фолбэк на PATH, если .venv не создано.
VENVBIN := $(CURDIR)/.venv/bin
PY   := $(if $(wildcard $(VENVBIN)/python),$(VENVBIN)/python,python3)
RUFF := $(if $(wildcard $(VENVBIN)/ruff),$(VENVBIN)/ruff,ruff)

help: ## Показать эту справку
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

up: ## Запустить контейнеры
	docker compose up -d

down: ## Остановить контейнеры (данные сохраняются)
	docker compose down

build: ## Пересобрать и запустить контейнеры
	docker compose up -d --build backend mitmproxy

browser: ## Запустить Chrome через прокси (ОСНОВНОЙ СПОСОБ)
	./launch-chrome.sh

# Прокси на хосте вместо контейнера: нужно, когда цели живут в подсети, которую
# Docker Desktop VM не маршрутизирует (например, UI майнера в другом VLAN).
# Backend и PostgreSQL остаются в Docker. Слушает ОТДЕЛЬНЫЙ порт (по умолчанию
# 8889), чтобы работать одновременно с контейнерным прокси (8887).
proxy-host: ## Запустить mitmproxy на хосте, порт 8889 (цели в подсети, недоступной из Docker)
	BACKEND_URL=http://127.0.0.1:$${UI_PORT:-8888} \
	$(PY) -c "from mitmproxy.tools.main import mitmdump; mitmdump()" \
		-s mitmproxy/addon.py --listen-host 127.0.0.1 --listen-port $${HOST_PROXY_PORT:-8889}

browser-host: ## Chrome через прокси на хосте (порт 8889) — для целей в подсети, недоступной из Docker
	PROXY_PORT=$${HOST_PROXY_PORT:-8889} WSI_CA_FILE=$$HOME/.mitmproxy/mitmproxy-ca-cert.pem \
	WSI_CHROME_PROFILE=$$HOME/.wsi-chrome-host ./launch-chrome.sh

logs: ## Логи контейнеров (follow)
	docker compose logs -f

db-shell: ## Подключиться к PostgreSQL
	docker compose exec postgres psql -U app -d app

cert: ## Показать информацию о CA-сертификате
	@echo "--- CA-сертификат mitmproxy ---"
	@docker compose exec mitmproxy openssl x509 -in /home/mitmproxy/.mitmproxy/mitmproxy-ca-cert.pem -noout -subject -dates -serial 2>/dev/null || echo "Контейнер не запущен. Сначала выполните: make up"

# ВАЖНО: извлечённый сертификат НЕ КОММИТИТЬ — он уникален для каждой машины
# и исключён из репозитория (.gitignore: *-ca-cert.pem).
# Требуется запущенный контейнер: сначала выполните `make up`.
ca-cert: ## Скопировать CA-сертификат из контейнера на хост
	docker cp wsi-mitmproxy:/home/mitmproxy/.mitmproxy/mitmproxy-ca-cert.pem ./mitmproxy-ca-cert.pem

test: ## Запустить тесты
	cd backend && $(PY) -m pytest tests/ -v

test-js: ## Запустить JS-тесты (node --test)
	node --test backend/static/modules/*.test.mjs

lint: ## Проверить код как в CI (ruff check + ruff format --check + mypy)
	$(RUFF) check backend/app/ backend/tests/ mitmproxy/
	$(RUFF) format --check backend/app/ backend/tests/ mitmproxy/
	$(PY) -m mypy backend/app/

format: ## Отформатировать код (ruff format)
	$(RUFF) format backend/app/ backend/tests/ mitmproxy/

typecheck: ## Проверка типов (mypy)
	$(PY) -m mypy backend/app/
