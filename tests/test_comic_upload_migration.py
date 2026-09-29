"""Non-destructive Comic domain admission over nonempty relational upload state."""

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from app.db import local_schema
from app.db.pragmas import build_engine_pool_options, install_sqlite_pragmas
from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from tests.helpers.comic_upload_migration import (
    load_migration,
    schema_snapshot,
    seed_prior,
    snapshot,
)


_DOMAIN_ROWS = (
    ("content_upload_assets", "reading"),
    ("content_upload_sessions", "audio-receiving"),
)


def assert_kind_rejected(connection, kind):
    for table, row_id in _DOMAIN_ROWS:
        savepoint = connection.begin_nested()
        try:
            with pytest.raises(sa.exc.IntegrityError):
                connection.execute(
                    sa.text(f"UPDATE {table} SET content_kind=:kind WHERE id=:id"),
                    {"kind": kind, "id": row_id},
                )
        finally:
            savepoint.rollback()


def assert_comic_admitted(connection, metadata):
    savepoint = connection.begin_nested()
    try:
        # An overlapping EPUB is a different domain identity, not a Reading
        # reinterpretation. Existing claims/entries stay with the Reading asset.
        assets = metadata.tables["content_upload_assets"]
        values = dict(
            connection.execute(sa.select(assets).where(assets.c.id == "reading"))
            .mappings()
            .one()
        )
        values.update(
            id="comic",
            content_kind="comic",
            storage_rel_path=None,
            processing_id=None,
            source_item_id=None,
        )
        connection.execute(assets.insert().values(**values))
        connection.execute(
            sa.text(
                "UPDATE content_upload_sessions SET content_kind='comic', input_kind='file' WHERE id='audio-receiving'"
            )
        )
        assert (
            connection.scalar(
                sa.text("SELECT count(*) FROM content_upload_assets WHERE sha256=:sha"),
                {"sha": "a" * 64},
            )
            == 2
        )
        assert_kind_rejected(connection, "unknown")
    finally:
        savepoint.rollback()


def exercise_conversion(connection):
    metadata = seed_prior(connection)
    before = snapshot(connection, metadata)
    assert all(before.values()), "Every reference-bearing fixture must be nonempty"
    schema_before = schema_snapshot(connection, metadata)
    checks_before = schema_snapshot(connection, metadata, include_kind_checks=True)
    revision = load_migration()
    assert revision.down_revision == "e8b1c4d6f970"
    assert_kind_rejected(connection, "comic")
    assert_kind_rejected(connection, "unknown")

    with Operations.context(MigrationContext.configure(connection)):
        revision.upgrade()
    assert snapshot(connection, metadata) == before
    assert schema_snapshot(connection, metadata) == schema_before
    assert_comic_admitted(connection, metadata)

    # Each table independently blocks downgrade, even without a matching Comic
    # row in the other table. Refusal must precede both CHECK replacements.
    for table, row_id in _DOMAIN_ROWS:
        savepoint = connection.begin_nested()
        try:
            connection.execute(
                sa.text(f"UPDATE {table} SET content_kind='comic' WHERE id=:id"),
                {"id": row_id},
            )
            with_comic = snapshot(connection, metadata)
            comic_schema = schema_snapshot(
                connection, metadata, include_kind_checks=True
            )
            with Operations.context(MigrationContext.configure(connection)):
                with pytest.raises(RuntimeError, match="coordinated backup recovery"):
                    revision.downgrade()
                assert snapshot(connection, metadata) == with_comic
                assert (
                    schema_snapshot(connection, metadata, include_kind_checks=True)
                    == comic_schema
                )
                # A fresh Desktop baseline can already include the target CHECK.
                revision.upgrade()
            assert snapshot(connection, metadata) == with_comic
            assert (
                schema_snapshot(connection, metadata, include_kind_checks=True)
                == comic_schema
            )
        finally:
            savepoint.rollback()

    with Operations.context(MigrationContext.configure(connection)):
        revision.downgrade()
    assert snapshot(connection, metadata) == before
    assert (
        schema_snapshot(connection, metadata, include_kind_checks=True) == checks_before
    )
    assert_kind_rejected(connection, "comic")
    assert_kind_rejected(connection, "unknown")
    with Operations.context(MigrationContext.configure(connection)):
        revision.upgrade()
    assert snapshot(connection, metadata) == before
    assert schema_snapshot(connection, metadata) == schema_before
    assert_comic_admitted(connection, metadata)


def engine_for(path):
    url = f"sqlite+aiosqlite:///{path.as_posix()}"
    engine = create_async_engine(url, **build_engine_pool_options(url))
    install_sqlite_pragmas(engine, database_url=url)
    return engine


async def assert_sqlite_integrity(connection):
    assert await connection.scalar(sa.text("PRAGMA foreign_keys")) == 1
    assert await connection.scalar(sa.text("PRAGMA quick_check")) == "ok"
    assert (
        await connection.execute(sa.text("PRAGMA foreign_key_check"))
    ).first() is None


@pytest.mark.asyncio
async def test_nonempty_sqlite_comic_conversion_preserves_ids_children_offsets_and_checks(
    tmp_path,
):
    engine = engine_for(tmp_path / "comic.db")
    try:
        async with sqlite_schema_transaction(engine) as connection:
            await connection.run_sync(exercise_conversion)
        await engine.dispose()
        async with engine.connect() as connection:
            await assert_sqlite_integrity(connection)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["upgrade", "downgrade"])
async def test_comic_sqlite_conversion_refuses_business_connection(tmp_path, operation):
    engine = engine_for(tmp_path / "owner.db")
    try:
        async with sqlite_schema_transaction(engine) as connection:
            metadata = await connection.run_sync(seed_prior)
        async with engine.begin() as connection:
            before = await connection.run_sync(lambda c: snapshot(c, metadata))
            schema_before = await connection.run_sync(
                lambda c: schema_snapshot(c, metadata, include_kind_checks=True)
            )

            def unsafe_convert(conn):
                with Operations.context(MigrationContext.configure(conn)):
                    getattr(load_migration(), operation)()

            with pytest.raises(RuntimeError, match="exclusive SQLite schema owner"):
                await connection.run_sync(unsafe_convert)
            assert await connection.run_sync(lambda c: snapshot(c, metadata)) == before
            assert (
                await connection.run_sync(
                    lambda c: schema_snapshot(c, metadata, include_kind_checks=True)
                )
                == schema_before
            )
            await assert_sqlite_integrity(connection)
    finally:
        await engine.dispose()


async def ledger_history(connection):
    return (
        await connection.execute(
            sa.text(
                "SELECT revision, name, applied_at FROM local_schema_migrations ORDER BY revision"
            )
        )
    ).all()


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [None, "second-table", "ledger"])
async def test_desktop_17_nonempty_conversion_rollback_reopen_and_replay(
    tmp_path, failure, monkeypatch
):
    # This frozen upload-only fixture exercises revision 17, not later domains.
    # Revision 18 has its own nonempty transcript/reopen/rollback coverage.
    monkeypatch.setattr(
        local_schema, "LOCAL_SCHEMA_REVISIONS", local_schema.LOCAL_SCHEMA_REVISIONS[:17]
    )
    engine = engine_for(tmp_path / "desktop.db")
    try:
        async with sqlite_schema_transaction(engine) as connection:
            metadata = await connection.run_sync(seed_prior)
            before = await connection.run_sync(lambda c: snapshot(c, metadata))
            schema_before = await connection.run_sync(
                lambda c: schema_snapshot(c, metadata, include_kind_checks=True)
            )
            retained_schema = await connection.run_sync(
                lambda c: schema_snapshot(c, metadata)
            )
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
                    if n <= 16
                ],
            )
            history_before = await ledger_history(connection)

        if failure:

            def inject(_conn, _cursor, statement, parameters, _context, _many):
                if failure == "second-table":
                    reject = (
                        "CREATE TABLE _alembic_tmp_content_upload_sessions" in statement
                    )
                else:
                    reject = (
                        "INSERT INTO local_schema_migrations" in statement
                        and parameters[0] == 17
                    )
                if reject:
                    raise RuntimeError("injected Comic conversion failure")

            sa.event.listen(engine.sync_engine, "before_cursor_execute", inject)
            try:
                with pytest.raises(RuntimeError, match="injected Comic"):
                    await local_schema.ensure_local_sqlite_schema(engine)
            finally:
                sa.event.remove(engine.sync_engine, "before_cursor_execute", inject)
            await engine.dispose()
            async with engine.connect() as connection:
                assert await ledger_history(connection) == history_before
                assert (
                    await connection.run_sync(lambda c: snapshot(c, metadata)) == before
                )
                assert (
                    await connection.run_sync(
                        lambda c: schema_snapshot(c, metadata, include_kind_checks=True)
                    )
                    == schema_before
                )
                await connection.run_sync(lambda c: assert_kind_rejected(c, "comic"))
                await assert_sqlite_integrity(connection)

        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as connection:
            history_after = await ledger_history(connection)
            assert history_after[:16] == history_before
            assert history_after[-1][:2] == (17, "comic-upload-domain-v1")
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as connection:
            assert await ledger_history(connection) == history_after
            assert await connection.run_sync(lambda c: snapshot(c, metadata)) == before
            assert (
                await connection.run_sync(lambda c: schema_snapshot(c, metadata))
                == retained_schema
            )
            await connection.run_sync(lambda c: assert_comic_admitted(c, metadata))
            await assert_sqlite_integrity(connection)
    finally:
        await engine.dispose()
