"""Additive upload-generation identity; never infer a fresh intake from history."""

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from app.db import local_schema
from app.db.pragmas import install_sqlite_pragmas
from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from app.db.upload_identity_v1 import upgrade_upload_identity_v1
from tests.test_upload_identity_migration import seed_legacy, snapshot


def migration():
    spec = spec_from_file_location(
        "upload_processing_migration",
        Path(__file__).parents[1]
        / "alembic/versions/e8b1c4d6f970_upload_processing_identity.py",
    )
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def seed_prior(connection):
    metadata = seed_legacy(connection)
    upgrade_upload_identity_v1(connection)
    return metadata


def exercise_conversion(connection):
    metadata = seed_prior(connection)
    before = snapshot(connection, metadata)
    with Operations.context(MigrationContext.configure(connection)):
        migration().upgrade()
    assert snapshot(connection, metadata) == before
    assert (
        connection.scalar(
            sa.text(
                "SELECT count(*) FROM content_upload_assets WHERE processing_id IS NOT NULL"
            )
        )
        == 0
    )
    operation = "188cd6d3-6c27-465b-9b96-e630d31b8d50"
    connection.execute(
        sa.text(
            "UPDATE content_upload_assets SET processing_id=:operation WHERE id='reading'"
        ),
        {"operation": operation},
    )
    # Use a separate savepoint so PostgreSQL can continue the conversion test.
    savepoint = connection.begin_nested()
    try:
        with pytest.raises(sa.exc.IntegrityError):
            connection.execute(
                sa.text(
                    "UPDATE content_upload_assets SET processing_id=:operation WHERE id='audio'"
                ),
                {"operation": operation},
            )
    finally:
        savepoint.rollback()
    with Operations.context(MigrationContext.configure(connection)):
        with pytest.raises(RuntimeError, match="coordinated backup"):
            migration().downgrade()
    connection.execute(sa.text("UPDATE content_upload_assets SET processing_id=NULL"))
    with Operations.context(MigrationContext.configure(connection)):
        migration().downgrade()
        migration().upgrade()
        migration().upgrade()  # Desktop may have created the current table first.
    assert snapshot(connection, metadata) == before


@pytest.mark.asyncio
async def test_nonempty_sqlite_processing_conversion(tmp_path):
    url = f"sqlite+aiosqlite:///{tmp_path / 'processing.db'}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        async with sqlite_schema_transaction(engine) as connection:
            await connection.run_sync(exercise_conversion)
        async with engine.connect() as connection:
            assert await connection.scalar(sa.text("PRAGMA foreign_keys")) == 1
            assert (
                await connection.execute(sa.text("PRAGMA foreign_key_check"))
            ).first() is None
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("fail", [False, True])
async def test_desktop_processing_conversion_reopen_rollback_and_replay(
    tmp_path, fail, monkeypatch
):
    # Pin the historical conversion; its minimal fixture predates the complete
    # upload CHECK/session schema exercised by the dedicated Comic conversion.
    monkeypatch.setattr(
        local_schema, "LOCAL_SCHEMA_REVISIONS", local_schema.LOCAL_SCHEMA_REVISIONS[:16]
    )
    url = f"sqlite+aiosqlite:///{tmp_path / 'desktop.db'}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        async with sqlite_schema_transaction(engine) as connection:
            metadata = await connection.run_sync(seed_prior)
            before = await connection.run_sync(lambda c: snapshot(c, metadata))
            await connection.execute(
                sa.text(
                    "CREATE TABLE local_schema_migrations (revision INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)"
                )
            )
            await connection.execute(
                sa.text(
                    "INSERT INTO local_schema_migrations VALUES (:revision, :name, '2026-09-01')"
                ),
                [
                    dict(revision=n, name=name)
                    for n, name in local_schema.LOCAL_SCHEMA_REVISIONS
                    if n <= 15
                ],
            )
        if fail:

            def inject(_conn, _cursor, statement, parameters, _context, _many):
                if (
                    "INSERT INTO local_schema_migrations" in statement
                    and parameters[0] == 16
                ):
                    raise RuntimeError("injected ledger failure")

            sa.event.listen(engine.sync_engine, "before_cursor_execute", inject)
            try:
                with pytest.raises(RuntimeError, match="injected"):
                    await local_schema.ensure_local_sqlite_schema(engine)
            finally:
                sa.event.remove(engine.sync_engine, "before_cursor_execute", inject)
            async with engine.connect() as connection:
                assert (
                    await connection.scalar(
                        sa.text("SELECT max(revision) FROM local_schema_migrations")
                    )
                    == 15
                )
                assert "processing_id" not in await connection.run_sync(
                    lambda c: {
                        column["name"]
                        for column in sa.inspect(c).get_columns("content_upload_assets")
                    }
                )
                assert (
                    await connection.run_sync(lambda c: snapshot(c, metadata)) == before
                )
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as connection:
            assert (
                await connection.scalar(
                    sa.text("SELECT max(revision) FROM local_schema_migrations")
                )
                == local_schema.LOCAL_SCHEMA_REVISIONS[-1][0]
            )
            assert await connection.run_sync(lambda c: snapshot(c, metadata)) == before
            assert await connection.scalar(sa.text("PRAGMA foreign_keys")) == 1
    finally:
        await engine.dispose()
