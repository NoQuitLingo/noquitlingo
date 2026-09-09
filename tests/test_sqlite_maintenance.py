import asyncio
from contextlib import closing
import json
import logging
import sqlite3
import threading
import time

import aiosqlite
import pytest
from sqlalchemy import create_engine, event, text
from sqlalchemy.dialects.sqlite.aiosqlite import AsyncAdapt_aiosqlite_cursor
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import create_async_engine
from app.services.core.observability import StructuredJsonFormatter

from app.db.pragmas import install_sqlite_pragmas
from app.db.sqlite_backup import backup_sqlite_database
from app.db.sqlite_runtime import is_wal_reset_fixed
from app.db.sqlite_maintenance import (
    SqliteMaintenance,
    install_sqlite_maintenance_metrics,
    run_sqlite_maintenance,
    run_sqlite_maintenance_pass,
)


def test_business_writer_metrics_and_busy_are_measured_without_query_data(tmp_path):
    path = tmp_path / "private-user.sqlite"
    url = f"sqlite:///{path.as_posix()}"
    engine = create_engine(url)
    install_sqlite_pragmas(engine, database_url=url, busy_timeout_ms=1)
    owner = install_sqlite_maintenance_metrics(engine)
    assert install_sqlite_maintenance_metrics(engine) is owner
    try:
        with engine.begin() as connection:
            connection.execute(text("CREATE TABLE secret (id INTEGER)"))
            connection.execute(text("INSERT INTO secret VALUES (7)"))
        with engine.connect() as connection:
            connection.execute(text("INSERT INTO secret VALUES (8)"))
            connection.rollback()
        with sqlite3.connect(path) as competing:
            competing.execute("BEGIN IMMEDIATE")
            with pytest.raises(OperationalError):
                with engine.begin():
                    pass
            competing.rollback()
        before = owner.snapshot()
        assert before["busy_count"] == 1
        assert before["write_transaction_count"] == 2
        assert before["write_transaction_max_ms"] >= 0
        with engine.connect() as connection:
            owner.maintain(connection, optimize=True)
            assert not connection.in_transaction()
            assert connection.exec_driver_sql("PRAGMA busy_timeout").scalar() == 1
            assert (
                connection.exec_driver_sql("SELECT COUNT(*) FROM secret").scalar() == 1
            )
            with pytest.raises(RuntimeError, match="idle"):
                owner.maintain(connection)
        snapshot = owner.snapshot()
        assert snapshot["optimize_count"] == 1
        assert "secret" not in json.dumps(snapshot)
        assert "private-user" not in json.dumps(snapshot)
        assert snapshot["wal_bytes"] >= 0
    finally:
        engine.dispose()


def test_passive_checkpoint_records_frames_and_restores_busy_timeout():
    statements = []

    class Cursor:
        def execute(self, statement):
            statements.append(statement)

        def fetchone(self):
            return {
                "PRAGMA busy_timeout": (5000,),
                "PRAGMA journal_mode": ("wal",),
                "PRAGMA wal_checkpoint(PASSIVE)": (0, 9, 4),
            }[statements[-1]]

        def fetchall(self):
            return []

        def close(self):
            pass

    class Raw:
        def cursor(self):
            return Cursor()

    class Wrapped:
        dbapi_connection = Raw()

    class Connection:
        connection = Wrapped()

        def in_transaction(self):
            return False

    owner = SqliteMaintenance()
    owner.maintain(Connection())
    snapshot = owner.snapshot()
    assert snapshot["checkpoint_count"] == 1
    assert snapshot["wal_frames"] == 9
    assert snapshot["checkpointed_frames"] == 4
    assert "PRAGMA busy_timeout=5000" in statements
    assert not any(
        "TRUNCATE" in statement or "FULL" in statement for statement in statements
    )


@pytest.mark.asyncio
async def test_async_maintenance_uses_idle_connection_and_cancels_cleanly(
    tmp_path, caplog
):
    caplog.set_level(logging.INFO, logger="app.db.sqlite_maintenance")
    url = f"sqlite+aiosqlite:///{(tmp_path / 'business.sqlite').as_posix()}"
    engine = create_async_engine(url, pool_size=1, max_overflow=0)
    install_sqlite_pragmas(engine, database_url=url)
    owner = install_sqlite_maintenance_metrics(engine)
    task = None
    try:
        async with engine.connect():
            task = asyncio.create_task(
                run_sqlite_maintenance(engine, interval_seconds=0.01)
            )
            await asyncio.sleep(0.02)
            assert owner.snapshot()["optimize_count"] == 0
        # The optimize counter changes before connection cleanup/WAL stat and
        # the completion log. Cancelling on that counter alone can legitimately
        # prevent the record below from ever being emitted.
        record = None
        async with asyncio.timeout(3):
            while record is None:
                record = next(
                    (
                        entry
                        for entry in caplog.records
                        if getattr(entry, "event", None)
                        == "database.sqlite.maintenance"
                    ),
                    None,
                )
                if record is None:
                    await asyncio.sleep(0.01)
        assert owner.snapshot()["optimize_count"] == 1
        assert owner.snapshot()["maintenance_failure_count"] == 0
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert engine.sync_engine.pool.checkedout() == 0
        logged = json.loads(StructuredJsonFormatter().format(record))
        assert logged["fields"]["optimize_count"] == 1
        assert str(tmp_path) not in json.dumps(logged)
    finally:
        if task and not task.done():
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        await engine.dispose()


@pytest.mark.parametrize(
    ("code", "busy", "locked"),
    [
        (sqlite3.SQLITE_BUSY, 1, 0),
        (sqlite3.SQLITE_BUSY_SNAPSHOT, 1, 0),
        (sqlite3.SQLITE_LOCKED, 0, 1),
        (sqlite3.SQLITE_LOCKED_SHAREDCACHE, 0, 1),
        (sqlite3.SQLITE_INTERRUPT, 0, 0),
    ],
)
def test_busy_and_locked_codes_are_distinct_and_include_extended_codes(
    code, busy, locked
):
    owner = SqliteMaintenance()
    error = sqlite3.OperationalError("not logged")
    error.sqlite_errorcode = code
    owner.record_busy(error)
    assert owner.snapshot()["busy_count"] == busy
    assert owner.snapshot()["locked_count"] == locked


_LONG_SQL = """
WITH RECURSIVE counter(value) AS (
  VALUES(0) UNION ALL SELECT value + 1 FROM counter WHERE value < 1000000000
) SELECT sum(value) FROM counter
"""


async def _observed_engine(tmp_path):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'maintenance.sqlite').as_posix()}"
    engine = create_async_engine(url, pool_size=1, max_overflow=0)
    install_sqlite_pragmas(engine, database_url=url, busy_timeout_ms=1234)
    statements = []
    closed = []
    async with engine.connect() as connection:
        driver = (await connection.get_raw_connection()).driver_connection
        await driver.set_trace_callback(statements.append)

    @event.listens_for(engine.sync_engine, "close")
    def on_close(dbapi_connection, _record):
        closed.append(dbapi_connection.driver_connection)

    return engine, driver, statements, closed


def _replace_optimize_with_long_sql(monkeypatch):
    execute = AsyncAdapt_aiosqlite_cursor.execute

    def replacement(cursor, statement, parameters=None):
        if statement == "PRAGMA optimize=0x10002":
            statement = _LONG_SQL
        return execute(cursor, statement, parameters)

    monkeypatch.setattr(AsyncAdapt_aiosqlite_cursor, "execute", replacement)


async def _wait_for_long_sql(statements):
    # The real driver's trace callback, not a sleeping UDF, proves SQLite has
    # started the recursive VM before cancellation is sent.
    async with asyncio.timeout(2):
        while _LONG_SQL not in statements:
            await asyncio.sleep(0.001)


@pytest.mark.asyncio
@pytest.mark.parametrize("stop", ["cancel", "deadline", "progress-deadline"])
async def test_running_native_sql_is_interrupted_restored_and_connection_retired(
    tmp_path, monkeypatch, stop
):
    engine, old_driver, statements, closed = await _observed_engine(tmp_path)
    _replace_optimize_with_long_sql(monkeypatch)
    if stop == "progress-deadline":

        async def no_explicit_interrupt(_driver):
            # The worker VM deadline must also stop SQL if explicit interrupt
            # arrives just before a statement begins (when it is a no-op).
            pass

        monkeypatch.setattr(aiosqlite.Connection, "interrupt", no_explicit_interrupt)
    owner = install_sqlite_maintenance_metrics(engine)
    task = asyncio.create_task(
        run_sqlite_maintenance_pass(
            engine,
            owner,
            optimize=True,
            budget_seconds=5 if stop == "cancel" else 0.2,
        )
    )
    try:
        await _wait_for_long_sql(statements)
        started = time.monotonic()
        if stop == "cancel":
            task.cancel()
        with pytest.raises(
            asyncio.CancelledError if stop == "cancel" else TimeoutError
        ):
            await asyncio.wait_for(task, 2)
        assert time.monotonic() - started < 2
        assert "PRAGMA busy_timeout=0" in statements
        assert "PRAGMA busy_timeout=1234" in statements
        assert closed == [old_driver]
        assert engine.sync_engine.pool.checkedout() == 0
        # close() queues the worker stop sentinel after the native close. Allow
        # the thread to consume it; don't confuse that scheduling gap with a leak.
        await asyncio.to_thread(old_driver.join, 1)
        assert not old_driver.is_alive()
        async with engine.connect() as connection:
            new_driver = (await connection.get_raw_connection()).driver_connection
            assert new_driver is not old_driver
            assert (
                await connection.exec_driver_sql("PRAGMA busy_timeout")
            ).scalar() == 1234
            assert (await connection.exec_driver_sql("SELECT 1")).scalar() == 1
    finally:
        if not task.done():
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        await engine.dispose()


@pytest.mark.asyncio
async def test_repeated_shutdown_cancellation_does_not_abandon_driver_cleanup(
    tmp_path, monkeypatch
):
    engine, old_driver, statements, closed = await _observed_engine(tmp_path)
    _replace_optimize_with_long_sql(monkeypatch)
    cleaning = asyncio.Event()
    release_cleanup = asyncio.Event()
    set_progress = aiosqlite.Connection.set_progress_handler

    async def delayed_cleanup(driver, handler, interval):
        if driver is old_driver and handler is None:
            cleaning.set()
            await release_cleanup.wait()
        return await set_progress(driver, handler, interval)

    monkeypatch.setattr(aiosqlite.Connection, "set_progress_handler", delayed_cleanup)
    task = asyncio.create_task(
        run_sqlite_maintenance_pass(
            engine, install_sqlite_maintenance_metrics(engine), optimize=True
        )
    )
    try:
        await _wait_for_long_sql(statements)
        task.cancel()
        await asyncio.wait_for(cleaning.wait(), 2)
        task.cancel()  # The lifespan's second cancellation while it awaits drain.
        await asyncio.sleep(0)
        assert not task.done()
        assert engine.sync_engine.pool.checkedout() == 1
        assert closed == []
        release_cleanup.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, 2)
        assert closed == [old_driver]
        assert engine.sync_engine.pool.checkedout() == 0
    finally:
        release_cleanup.set()
        if not task.done():
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["timeout-restore", "progress-cleanup"])
async def test_cleanup_failure_discards_instead_of_reusing_altered_connection(
    tmp_path, monkeypatch, failure
):
    engine, old_driver, _, closed = await _observed_engine(tmp_path)
    if failure == "timeout-restore":
        execute = AsyncAdapt_aiosqlite_cursor.execute

        def fail_restore(cursor, statement, parameters=None):
            if statement == "PRAGMA busy_timeout=1234":
                raise sqlite3.OperationalError("fixture restore failure")
            return execute(cursor, statement, parameters)

        monkeypatch.setattr(AsyncAdapt_aiosqlite_cursor, "execute", fail_restore)
    else:
        set_progress = aiosqlite.Connection.set_progress_handler

        async def fail_cleanup(driver, handler, interval):
            if driver is old_driver and handler is None:
                raise sqlite3.OperationalError("fixture cleanup failure")
            return await set_progress(driver, handler, interval)

        monkeypatch.setattr(aiosqlite.Connection, "set_progress_handler", fail_cleanup)
    try:
        with pytest.raises(sqlite3.OperationalError):
            await run_sqlite_maintenance_pass(
                engine, install_sqlite_maintenance_metrics(engine)
            )
        assert closed == [old_driver]
        assert engine.sync_engine.pool.checkedout() == 0
        monkeypatch.undo()
        async with engine.connect() as connection:
            assert (
                await connection.get_raw_connection()
            ).driver_connection is not old_driver
            assert (
                await connection.exec_driver_sql("PRAGMA busy_timeout")
            ).scalar() == 1234
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_wal_stat_is_off_event_loop_and_after_connection_return(
    tmp_path, monkeypatch
):
    from app.db import sqlite_maintenance as module

    engine, _, _, _ = await _observed_engine(tmp_path)
    loop_thread = threading.get_ident()
    observed = []

    def stat(_path):
        observed.append((threading.get_ident(), engine.sync_engine.pool.checkedout()))
        return 123

    monkeypatch.setattr(module, "_wal_size", stat)
    owner = install_sqlite_maintenance_metrics(engine)
    try:
        await run_sqlite_maintenance_pass(engine, owner)
        assert observed[0][0] != loop_thread
        assert observed[0][1] == 0
        assert owner.snapshot()["wal_bytes"] == 123
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_real_checkpoint_and_online_snapshot_follow_runtime_journal_policy(
    tmp_path,
):
    """Run unchanged under the developer fallback and fixed private release DLL."""
    source = tmp_path / "live.sqlite"
    snapshot_path = tmp_path / "snapshot.sqlite"
    url = f"sqlite+aiosqlite:///{source.as_posix()}"
    engine = create_async_engine(url, pool_size=1, max_overflow=0)
    install_sqlite_pragmas(engine, database_url=url)
    owner = install_sqlite_maintenance_metrics(engine)
    wal = is_wal_reset_fixed(sqlite3.sqlite_version)
    reader = None
    try:
        async with engine.begin() as connection:
            await connection.exec_driver_sql("CREATE TABLE notes (body TEXT NOT NULL)")
            await connection.exec_driver_sql(
                "INSERT INTO notes VALUES ('before reader')"
            )
        if wal:
            # Keep an older read snapshot so the first PASSIVE checkpoint is
            # genuinely partial, rather than just returning a fabricated tuple.
            reader = sqlite3.connect(source, isolation_level=None)
            reader.execute("BEGIN")
            assert reader.execute("SELECT count(*) FROM notes").fetchone() == (1,)
        async with engine.begin() as connection:
            await connection.exec_driver_sql(
                "INSERT INTO notes VALUES ('after reader')"
            )
        await run_sqlite_maintenance_pass(engine, owner)
        partial = owner.snapshot()
        assert partial["checkpoint_count"] == int(wal)
        if wal:
            assert partial["wal_frames"] > partial["checkpointed_frames"] > 0
            assert partial["wal_bytes"] > 0
            assert partial["checkpoint_busy_count"] == 0
            assert reader.execute("SELECT count(*) FROM notes").fetchone() == (1,)
        else:
            assert partial["wal_bytes"] == 0
        await asyncio.to_thread(backup_sqlite_database, source, snapshot_path)
        if reader is not None:
            reader.rollback()
            reader.close()
            reader = None
        await run_sqlite_maintenance_pass(engine, owner)
        complete = owner.snapshot()
        if wal:
            assert complete["checkpoint_count"] == 2
            assert complete["wal_frames"] == complete["checkpointed_frames"] > 0
        # The standalone recovery file includes both committed rows despite the
        # old reader/WAL state, and no SQLite side file is needed to reopen it.
        with closing(sqlite3.connect(snapshot_path)) as restored:
            assert restored.execute(
                "SELECT body FROM notes ORDER BY rowid"
            ).fetchall() == [
                ("before reader",),
                ("after reader",),
            ]
            assert restored.execute("PRAGMA quick_check").fetchone() == ("ok",)
            assert restored.execute("PRAGMA foreign_key_check").fetchall() == []
            assert restored.execute("PRAGMA journal_mode").fetchone() == ("delete",)
        assert not snapshot_path.with_name("snapshot.sqlite-wal").exists()
        assert owner.snapshot()["maintenance_failure_count"] == 0
    finally:
        if reader is not None:
            reader.close()
        await engine.dispose()
