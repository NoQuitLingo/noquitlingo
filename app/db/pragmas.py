from __future__ import annotations

import logging

from sqlalchemy import event
from sqlalchemy import text

from app.db.capabilities import dialect_name_from_url
from app.db.sqlite_runtime import is_wal_reset_fixed

logger = logging.getLogger(__name__)
_TRANSACTION_CONTROL = "noquitlingo_sqlite_transaction_control"
_BEGIN_MODE = "noquitlingo_sqlite_begin_mode"


def build_engine_connect_args(database_url: str) -> dict:
    dialect = dialect_name_from_url(database_url)
    if dialect == "postgresql" and database_url.startswith("postgresql+asyncpg://"):
        return {"server_settings": {"timezone": "UTC"}}
    if dialect == "sqlite":
        return {"check_same_thread": False}
    return {}


def is_sqlite_memory_url(database_url: str) -> bool:
    from sqlalchemy.engine import make_url

    url = make_url(database_url)
    return url.database in (None, "", ":memory:") or url.query.get("mode") == "memory"


def build_engine_pool_options(database_url: str) -> dict:
    """Serialize local business transactions without changing the remote pool."""
    if dialect_name_from_url(database_url) == "sqlite" and not is_sqlite_memory_url(
        database_url
    ):
        return {"pool_size": 1, "max_overflow": 0, "pool_timeout": 5}
    return {}


async def begin_sqlite_write(session) -> None:
    """Acquire the writer before a command reads state, with one physical BEGIN."""
    if session.in_transaction():
        raise RuntimeError("SQLite writer must start before the command transaction")
    bind = session.get_bind()
    if bind.get_execution_options().get(_TRANSACTION_CONTROL):
        await session.connection(execution_options={_BEGIN_MODE: "IMMEDIATE"})
    else:
        # Legacy/custom engines (including externally managed service fixtures).
        await session.execute(text("BEGIN IMMEDIATE"))


def install_sqlite_pragmas(
    engine,
    *,
    database_url: str,
    busy_timeout_ms: int = 5000,
) -> None:
    if dialect_name_from_url(database_url) != "sqlite":
        return

    sync_engine = getattr(engine, "sync_engine", engine)
    if sync_engine.get_execution_options().get(_TRANSACTION_CONTROL):
        return
    file_database = not is_sqlite_memory_url(database_url)
    sync_engine.update_execution_options(**{_TRANSACTION_CONTROL: True})

    @event.listens_for(sync_engine, "connect")
    def _set_sqlite_pragmas(dbapi_connection, _connection_record) -> None:
        # SQLAlchemy's begin event, not sqlite3's legacy implicit DML behavior,
        # owns SELECT, DDL and SAVEPOINT transactions on sync and async drivers.
        dbapi_connection.isolation_level = None
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("SELECT sqlite_version()")
            version = str(cursor.fetchone()[0])
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute(f"PRAGMA busy_timeout={int(busy_timeout_ms)}")
            cursor.execute("PRAGMA synchronous=FULL")
            if file_database:
                journal = "wal" if is_wal_reset_fixed(version) else "delete"
                cursor.execute(f"PRAGMA journal_mode={journal}")
                if str(cursor.fetchone()[0]).lower() != journal:
                    raise RuntimeError("SQLite journal policy could not be applied")
                if journal != "wal":
                    logger.warning(
                        "SQLite %s lacks WAL-reset fix; using DELETE journal. "
                        "This interpreter is not eligible for desktop release.",
                        version,
                    )
            for pragma, expected in (
                ("foreign_keys", 1),
                ("busy_timeout", int(busy_timeout_ms)),
                ("synchronous", 2),
            ):
                cursor.execute(f"PRAGMA {pragma}")
                if cursor.fetchone()[0] != expected:
                    raise RuntimeError(f"SQLite {pragma} policy could not be applied")
            _connection_record.info["sqlite_runtime"] = {
                "version": version,
                "journal_mode": journal if file_database else "memory",
                "foreign_keys": True,
                "synchronous": "FULL",
                "busy_timeout_ms": int(busy_timeout_ms),
            }
        finally:
            cursor.close()

    @event.listens_for(sync_engine, "begin")
    def _begin_sqlite_transaction(connection) -> None:
        mode = connection.get_execution_options().get(
            _BEGIN_MODE, "IMMEDIATE" if file_database else "DEFERRED"
        )
        if mode not in ("IMMEDIATE", "DEFERRED"):
            raise ValueError("Unsupported SQLite transaction mode")
        connection.exec_driver_sql(f"BEGIN {mode}")

    if file_database:
        from app.db.sqlite_maintenance import install_sqlite_maintenance_metrics

        install_sqlite_maintenance_metrics(engine)
