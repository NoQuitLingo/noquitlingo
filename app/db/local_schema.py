from __future__ import annotations

import logging
from datetime import timezone

from sqlalchemy import text

from app.core.datetime_utils import utc_now
from app.db.capabilities import dialect_name_from_url

logger = logging.getLogger(__name__)

LOCAL_SCHEMA_MARKER_TABLE = "local_schema_metadata"
DEFAULT_LOCAL_SCHEMA_MARKER = "desktop-local-sqlite-v2"


def is_desktop_local_sqlite_database(
    *,
    database_url: str,
    local_database_path: str,
) -> bool:
    return (
        bool(local_database_path.strip())
        and dialect_name_from_url(database_url) == "sqlite"
    )


async def ensure_local_sqlite_schema(
    engine,
    *,
    schema_marker: str = DEFAULT_LOCAL_SCHEMA_MARKER,
) -> None:
    from app.core.db import Base
    import app.models.orm  # noqa: F401

    marker = (schema_marker or DEFAULT_LOCAL_SCHEMA_MARKER).strip()
    timestamp = utc_now().astimezone(timezone.utc).isoformat()

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.execute(
            text(
                f"""
                CREATE TABLE IF NOT EXISTS {LOCAL_SCHEMA_MARKER_TABLE} (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
        )
        await conn.execute(
            text(
                f"""
                INSERT INTO {LOCAL_SCHEMA_MARKER_TABLE} (key, value, updated_at)
                VALUES (:key, :value, :updated_at)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at = excluded.updated_at
                """
            ),
            {
                "key": "schema_marker",
                "value": marker,
                "updated_at": timestamp,
            },
        )
    logger.info("Ensured desktop local SQLite schema: marker=%s", marker)
