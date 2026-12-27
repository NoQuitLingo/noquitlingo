"""Exclusive startup schema conversion, never a business-session transaction.

SQLite cannot replace a referenced table with foreign_keys enabled: DROP TABLE
can cascade into otherwise valid children. Disable enforcement only on the held
migration connection *before* BEGIN, check all references before COMMIT, and
restore/verify enforcement before the connection can return to the pool.
"""

import asyncio
from contextlib import asynccontextmanager

from sqlalchemy import text


def _foreign_keys(connection, enabled: bool) -> None:
    cursor = connection.connection.dbapi_connection.cursor()
    try:
        cursor.execute(f"PRAGMA foreign_keys={'ON' if enabled else 'OFF'}")
        cursor.execute("PRAGMA foreign_keys")
        if cursor.fetchone()[0] != int(enabled):
            raise RuntimeError(
                "SQLite migration foreign-key policy could not be applied"
            )
    finally:
        cursor.close()


@asynccontextmanager
async def sqlite_schema_transaction(engine):
    if engine.dialect.name != "sqlite":
        raise ValueError("SQLite schema transaction requires SQLite")
    if not engine.get_execution_options().get("noquitlingo_sqlite_transaction_control"):
        raise RuntimeError("SQLite schema conversion requires explicit transactions")
    async with engine.connect() as connection:
        try:
            await connection.run_sync(_foreign_keys, False)
            async with connection.begin():
                yield connection
                if (await connection.execute(text("PRAGMA foreign_key_check"))).first():
                    raise RuntimeError(
                        "SQLite schema migration failed foreign key validation"
                    )
        finally:

            async def restore():
                try:
                    if connection.in_transaction():
                        await connection.rollback()
                    await connection.run_sync(_foreign_keys, True)
                except BaseException:
                    await connection.invalidate()
                    raise

            # Repeated shutdown cancellation must not return an unenforced
            # connection to the business pool while restoration is still running.
            task = asyncio.create_task(restore())
            cancelled = False
            while not task.done():
                try:
                    await asyncio.shield(task)
                except asyncio.CancelledError:
                    cancelled = True
            task.result()
            if cancelled:
                raise asyncio.CancelledError
