from __future__ import annotations

from sqlalchemy import event

from app.db.capabilities import dialect_name_from_url


def build_engine_connect_args(database_url: str) -> dict:
    dialect = dialect_name_from_url(database_url)
    if dialect == "postgresql" and database_url.startswith("postgresql+asyncpg://"):
        return {"server_settings": {"timezone": "UTC"}}
    if dialect == "sqlite":
        return {"check_same_thread": False}
    return {}


def is_sqlite_memory_url(database_url: str) -> bool:
    normalized = (database_url or "").lower()
    return ":memory:" in normalized or "mode=memory" in normalized


def install_sqlite_pragmas(
    engine,
    *,
    database_url: str,
    busy_timeout_ms: int = 5000,
) -> None:
    if dialect_name_from_url(database_url) != "sqlite":
        return

    sync_engine = getattr(engine, "sync_engine", engine)
    enable_wal = not is_sqlite_memory_url(database_url)

    @event.listens_for(sync_engine, "connect")
    def _set_sqlite_pragmas(dbapi_connection, _connection_record) -> None:
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute(f"PRAGMA busy_timeout={int(busy_timeout_ms)}")
            if enable_wal:
                cursor.execute("PRAGMA journal_mode=WAL")
        finally:
            cursor.close()
