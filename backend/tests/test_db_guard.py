"""
Юнит-тесты защиты изоляции тестовой БД (TASK-002).

Проверяют логику защиты из conftest на мокированных DSN, без обращения
к реальной базе: требование TESTING=1, суффикс ``_test`` имени базы,
дефолтный DSN на ``app_test``, маркер-проверка перед очисткой таблиц.
"""

from unittest.mock import AsyncMock

import pytest

from tests import conftest as guard


# --------------------------------------------------------------------------
# Вспомогательные объекты
# --------------------------------------------------------------------------
class FakeConn:
    """Фейковое подключение вместо asyncpg.Connection."""

    def __init__(self, marker_exists: bool):
        self.marker_exists = marker_exists
        self.executed: list[str] = []

    async def fetchval(self, query, *args):
        assert guard.TEST_MARKER_TABLE in query or any(
            guard.TEST_MARKER_TABLE in str(a) for a in args
        ), "проверка маркера должна запрашивать маркер-таблицу"
        return self.marker_exists

    async def execute(self, query, *args):
        self.executed.append(query)


# --------------------------------------------------------------------------
# 1. Флаг TESTING=1
# --------------------------------------------------------------------------
class TestTestingFlag:
    def test_testing_enabled_truthy_values(self):
        assert guard.testing_enabled({"TESTING": "1"})
        assert guard.testing_enabled({"TESTING": "true"})
        assert not guard.testing_enabled({"TESTING": "0"})
        assert not guard.testing_enabled({"TESTING": ""})
        assert not guard.testing_enabled({})

    def test_without_testing_session_aborts(self, monkeypatch):
        monkeypatch.delenv("TESTING", raising=False)
        with pytest.raises(pytest.UsageError, match="TESTING=1"):
            guard.pytest_configure(config=None)

    def test_error_message_contains_ready_command(self, monkeypatch):
        """Сообщение об ошибке содержит готовую команду для копирования."""
        monkeypatch.delenv("TESTING", raising=False)
        with pytest.raises(pytest.UsageError) as excinfo:
            guard.pytest_configure(config=None)
        assert "TESTING=1 pytest" in str(excinfo.value)

    def test_without_testing_bootstrap_not_called(self, monkeypatch):
        """Без TESTING=1 подготовка БД не запускается (нулевые обращения)."""
        monkeypatch.delenv("TESTING", raising=False)
        bootstrap = AsyncMock()
        monkeypatch.setattr(guard, "_bootstrap_test_database", bootstrap)
        with pytest.raises(pytest.UsageError):
            guard.pytest_configure(config=None)
        bootstrap.assert_not_awaited()


# --------------------------------------------------------------------------
# 2. DSN и имя базы: дефолт на app_test, отказ для не-*_test баз
# --------------------------------------------------------------------------
class TestDsnGuards:
    def test_default_dsn_points_to_app_test(self):
        assert guard.database_name_from_dsn(
            guard.resolve_test_dsn({})) == "app_test"

    def test_explicit_dsn_used_when_set(self):
        env = {"DATABASE_URL": "postgresql://u:p@host:5432/custom_test"}
        assert guard.resolve_test_dsn(env) == env["DATABASE_URL"]

    def test_empty_dsn_falls_back_to_default(self):
        assert guard.resolve_test_dsn(
            {"DATABASE_URL": ""}) == guard.DEFAULT_TEST_DSN

    @pytest.mark.parametrize(
        ("dsn", "expected"),
        [
            ("postgresql://app:app_secret@localhost:5432/app_test", "app_test"),
            ("postgresql://app:app_secret@localhost:5432/app", "app"),
            ("postgresql://localhost/db_test?ssl=require", "db_test"),
            ("postgres://u:p@h:5432/my-db_test", "my-db_test"),
        ],
    )
    def test_database_name_from_dsn(self, dsn, expected):
        assert guard.database_name_from_dsn(dsn) == expected

    def test_dsn_without_database_rejected(self):
        with pytest.raises(ValueError, match="имени базы"):
            guard.database_name_from_dsn(
                "postgresql://app:app_secret@localhost:5432")

    def test_is_test_database_name(self):
        assert guard.is_test_database_name("app_test")
        assert not guard.is_test_database_name("app")
        assert not guard.is_test_database_name("test")  # нет именно суффикса
        assert not guard.is_test_database_name("app_testdb")

    def test_dsn_with_database_replaces_name_keeping_query(self):
        dsn = "postgresql://app:app_secret@localhost:5432/app_test?ssl=disable"
        assert guard.dsn_with_database(dsn, "postgres") == (
            "postgresql://app:app_secret@localhost:5432/postgres?ssl=disable"
        )

    def test_production_db_rejected_even_with_testing(self, monkeypatch):
        """TESTING=1 не спасает базу без суффикса ``_test``."""
        monkeypatch.setenv("TESTING", "1")
        monkeypatch.setenv(
            "DATABASE_URL", "postgresql://app:app_secret@localhost:5432/app")
        bootstrap = AsyncMock()
        monkeypatch.setattr(guard, "_bootstrap_test_database", bootstrap)
        with pytest.raises(pytest.UsageError, match="_test"):
            guard.pytest_configure(config=None)
        bootstrap.assert_not_awaited()

    def test_dsn_without_db_name_rejected(self, monkeypatch):
        monkeypatch.setenv("TESTING", "1")
        monkeypatch.setenv(
            "DATABASE_URL", "postgresql://app:app_secret@localhost:5432")
        with pytest.raises(pytest.UsageError, match="имени базы"):
            guard.pytest_configure(config=None)

    def test_safe_dsn_allowed_and_bootstrap_called(self, monkeypatch):
        monkeypatch.setenv("TESTING", "1")
        dsn = "postgresql://app:app_secret@localhost:5432/app_test"
        monkeypatch.setenv("DATABASE_URL", dsn)
        bootstrap = AsyncMock()
        monkeypatch.setattr(guard, "_bootstrap_test_database", bootstrap)
        guard.pytest_configure(config=None)
        bootstrap.assert_awaited_once_with(dsn)


# --------------------------------------------------------------------------
# 3. Маркер-проверка перед очисткой таблиц
# --------------------------------------------------------------------------
class TestCleanupGuard:
    pytestmark = pytest.mark.asyncio

    async def test_cleanup_refused_without_marker(self):
        """Маркер отсутствует → отказ, ни одного DELETE."""
        conn = FakeConn(marker_exists=False)
        with pytest.raises(RuntimeError, match=guard.TEST_MARKER_TABLE):
            await guard._wipe_tables(conn)
        assert conn.executed == []

    async def test_cleanup_runs_with_marker(self):
        """Маркер на месте → DELETE по всем таблицам из списка."""
        conn = FakeConn(marker_exists=True)
        await guard._wipe_tables(conn)
        assert conn.executed == [
            f"DELETE FROM {t}" for t in guard.CLEANUP_TABLES]

    async def test_cleanup_allowed_for_suite_created_db(self):
        """База, созданная самим набором, очищается даже без маркера."""
        conn = FakeConn(marker_exists=False)
        await guard._wipe_tables(conn, suite_created_db=True)
        assert len(conn.executed) == len(guard.CLEANUP_TABLES)

    async def test_cleanup_order_children_before_parents(self):
        """Порядок очистки учитывает FK: дети раньше родителей.

        ОБНОВЛЕНО при консолидации подмены (миграция 003): таблица ``rules``
        удалена из БД и из списка очистки. ОБНОВЛЕНО при группировке сценариев
        (миграция 005): добавлена ``scenario_sections`` ПОСЛЕ ``scenarios``:
        scenarios.section_id — FK на scenario_sections.id, значит scenarios
        дочь, а scenario_sections родитель. Нормативный состав — 7 таблиц,
        ``sections`` стоит ПОСЛЕ ``settings``: settings.section_id — FK на
        sections.id. Проверка состава через точный кортеж сохранена
        (порядок нормативен).
        """
        order = {t: i for i, t in enumerate(guard.CLEANUP_TABLES)}
        assert order["scenario_rules"] < order["scenarios"]
        assert order["scenarios"] < order["settings"]
        assert order["settings"] < order["sections"]
        assert order["scenarios"] < order["scenario_sections"]
        assert guard.CLEANUP_TABLES == (
            "scenario_rules",
            "scenarios",
            "logs",
            "settings",
            "sections",
            "scenario_sections",
            "messages",
        )
