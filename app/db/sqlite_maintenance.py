"""Bounded local-business SQLite maintenance; no SQL, paths or user IDs in logs."""

from __future__ import annotations

import asyncio
from dataclasses import asdict, dataclass
import logging
from pathlib import Path
import sqlite3
from threading import Event, Lock
import time

from sqlalchemy import event

logger = logging.getLogger(__name__)
_STARTED = "noquitlingo_sqlite_writer_started"


@dataclass
class SqliteMetrics:
    busy_count: int = 0
    locked_count: int = 0
    write_transaction_count: int = 0
    write_transaction_max_ms: float = 0
    checkpoint_count: int = 0
    checkpoint_max_ms: float = 0
    checkpoint_busy_count: int = 0
    wal_frames: int = 0
    checkpointed_frames: int = 0
    wal_bytes: int = 0
    optimize_count: int = 0
    maintenance_failure_count: int = 0


class SqliteMaintenance:
    def __init__(self) -> None:
        self._metrics = SqliteMetrics()
        self._lock = Lock()

    def snapshot(self) -> dict:
        with self._lock:
            return asdict(self._metrics)

    def record_busy(self, error: BaseException) -> None:
        code = getattr(error, "sqlite_errorcode", None)
        if not isinstance(code, int):
            return
        with self._lock:
            if code & 0xFF == sqlite3.SQLITE_BUSY:
                self._metrics.busy_count += 1
            elif code & 0xFF == sqlite3.SQLITE_LOCKED:
                self._metrics.locked_count += 1

    def finish_write(self, connection) -> None:
        started = connection.info.pop(_STARTED, None)
        if started is None:
            return
        elapsed = max(0, time.perf_counter() - started) * 1000
        with self._lock:
            self._metrics.write_transaction_count += 1
            self._metrics.write_transaction_max_ms = max(
                self._metrics.write_transaction_max_ms, elapsed
            )

    def maintain(self, connection, *, optimize: bool = False, control=None) -> str:
        """Use the idle pooled connection, outside SQLAlchemy's explicit BEGIN.

        PASSIVE never waits for other readers/writers. A zero temporary busy
        timeout also makes optional optimize yield to foreground work.
        """
        if connection.in_transaction():
            raise RuntimeError("SQLite maintenance requires an idle connection")
        cursor = connection.connection.dbapi_connection.cursor()
        try:
            cursor.execute("PRAGMA busy_timeout")
            previous_timeout = int(cursor.fetchone()[0])
            cursor.execute("PRAGMA busy_timeout=0")
            try:
                cursor.execute("PRAGMA journal_mode")
                journal = str(cursor.fetchone()[0]).lower()
                if journal == "wal":
                    started = time.perf_counter()
                    cursor.execute("PRAGMA wal_checkpoint(PASSIVE)")
                    busy, frames, checkpointed = cursor.fetchone()
                    elapsed = (time.perf_counter() - started) * 1000
                    with self._lock:
                        self._metrics.checkpoint_count += 1
                        self._metrics.checkpoint_max_ms = max(
                            self._metrics.checkpoint_max_ms, elapsed
                        )
                        self._metrics.checkpoint_busy_count += int(bool(busy))
                        self._metrics.wal_frames = max(0, int(frames))
                        self._metrics.checkpointed_frames = max(0, int(checkpointed))
                if optimize:
                    # Bounded on older fixed backport branches as well as >=3.46.
                    cursor.execute("PRAGMA analysis_limit=1000")
                    cursor.execute("PRAGMA optimize=0x10002")
                    cursor.fetchall()
                    with self._lock:
                        self._metrics.optimize_count += 1
            finally:
                # The deadline applies to maintenance, not restoration. The
                # progress callback must permit cleanup PRAGMAs to complete.
                if control is not None:
                    control.cleaning = True
                cursor.execute(f"PRAGMA busy_timeout={previous_timeout}")
            cursor.execute("PRAGMA database_list")
            main_path = next(
                (row[2] for row in cursor.fetchall() if row[1] == "main"), ""
            )
            return str(main_path)
        finally:
            cursor.close()

    def record_wal_bytes(self, size: int) -> None:
        with self._lock:
            self._metrics.wal_bytes = size

    def record_failure(self) -> None:
        with self._lock:
            self._metrics.maintenance_failure_count += 1


def install_sqlite_maintenance_metrics(engine) -> SqliteMaintenance:
    sync_engine = getattr(engine, "sync_engine", engine)
    existing = getattr(sync_engine, "_noquitlingo_sqlite_maintenance", None)
    if existing is not None:
        return existing
    owner = SqliteMaintenance()
    sync_engine._noquitlingo_sqlite_maintenance = owner

    @event.listens_for(sync_engine, "begin")
    def begin(connection):
        if (
            connection.get_execution_options().get(
                "noquitlingo_sqlite_begin_mode", "IMMEDIATE"
            )
            == "IMMEDIATE"
        ):
            connection.info[_STARTED] = time.perf_counter()

    event.listen(sync_engine, "commit", owner.finish_write)
    event.listen(sync_engine, "rollback", owner.finish_write)

    @event.listens_for(sync_engine, "handle_error")
    def error(context):
        owner.record_busy(context.original_exception)

    return owner


class _MaintenanceControl:
    """Cancellation signal shared with SQLite's worker-thread VM callback."""

    def __init__(self, budget_seconds: float):
        self.deadline = time.monotonic() + budget_seconds
        self.stopped = Event()
        self.cleaning = False
        self.driver = None

    def progress(self) -> int:
        if self.cleaning:
            return 0
        if time.monotonic() >= self.deadline:
            self.stopped.set()
        return int(self.stopped.is_set())

    async def interrupt(self) -> None:
        self.stopped.set()
        # aiosqlite.interrupt calls sqlite3_interrupt directly, not through its
        # busy worker queue. Never race native close or interrupt restoration.
        if self.driver is not None and not self.cleaning:
            await self.driver.interrupt()


def _wal_size(main_path: str) -> int:
    try:
        return Path(f"{main_path}-wal").stat().st_size if main_path else 0
    except FileNotFoundError:
        return 0


async def _maintenance_operation(engine, owner, control, *, optimize):
    async with engine.connect() as connection:
        driver = (await connection.get_raw_connection()).driver_connection
        control.driver = driver
        failed = False
        try:
            await driver.set_progress_handler(control.progress, 1000)
            if control.progress():
                raise TimeoutError("SQLite maintenance interrupted")
            main_path = await connection.run_sync(
                lambda sync: owner.maintain(sync, optimize=optimize, control=control)
            )
        except BaseException:
            failed = True
            raise
        finally:
            control.cleaning = True
            control.driver = None
            try:
                # This worker-queued call also drains any preceding SQLite
                # operation. No abandoned worker may return to the pool.
                await driver.set_progress_handler(None, 0)
            except BaseException:
                failed = True
                raise
            finally:
                if failed or control.stopped.is_set():
                    # Restore failures and interrupted operations always retire
                    # their physical connection, even if cleanup succeeded.
                    await connection.invalidate()
    # Filesystem metadata can block on slow disks; it owns no pooled connection
    # and does not run on the event loop.
    owner.record_wal_bytes(await asyncio.to_thread(_wal_size, main_path))


async def run_sqlite_maintenance_pass(
    engine, owner, *, optimize: bool = False, budget_seconds: float = 5
) -> None:
    """Interrupt the VM at the deadline, drain cleanup, then release ownership.

    The operation task is never cancelled: cancellation of an aiosqlite Future
    does not cancel native SQL. Shielding preserves its restore/retire sequence,
    including repeated cancellation during app shutdown. Native filesystem/OS
    waits are not forcibly interruptible, so five seconds is an interruption
    deadline, not a promise that driver cleanup has finished by then.
    """
    control = _MaintenanceControl(budget_seconds)
    operation = asyncio.create_task(
        _maintenance_operation(engine, owner, control, optimize=optimize)
    )
    try:
        await asyncio.wait_for(asyncio.shield(operation), timeout=budget_seconds)
    except (asyncio.CancelledError, TimeoutError):
        try:
            await control.interrupt()
        except Exception:
            # The VM progress deadline remains installed if the explicit
            # interrupt fails. Still drain/retire before propagating the stop.
            owner.record_failure()
        finally:
            # A second lifespan cancellation must not abandon cleanup. Drain
            # the task without replacing the caller's cancellation/timeout.
            while not operation.done():
                try:
                    await asyncio.shield(operation)
                except asyncio.CancelledError:
                    continue
                except Exception:
                    break
            if not operation.cancelled():
                operation.exception()
        raise
    except Exception as error:
        if control.stopped.is_set():
            raise TimeoutError("SQLite maintenance interrupted") from error
        raise


async def run_sqlite_maintenance(engine, *, interval_seconds: float = 300) -> None:
    """App lifespan owns cancellation; one idle pass per five minutes, no retries.

    This task is installed only for the business file DB, never PostgreSQL or
    the immutable dictionary/read-cache stores. Optimize runs at startup/daily.
    """
    owner = install_sqlite_maintenance_metrics(engine)
    last_optimize = float("-inf")
    while True:
        pool = engine.sync_engine.pool
        if getattr(pool, "checkedout", lambda: 0)() == 0:
            try:
                optimize = time.monotonic() - last_optimize >= 86400
                await run_sqlite_maintenance_pass(engine, owner, optimize=optimize)
                if optimize:
                    last_optimize = time.monotonic()
            except Exception as error:
                owner.record_busy(getattr(error, "orig", error))
                owner.record_failure()
            logger.info(
                "SQLite maintenance",
                extra={
                    "event": "database.sqlite.maintenance",
                    "diagnostic_fields": owner.snapshot(),
                },
            )
        await asyncio.sleep(interval_seconds)
