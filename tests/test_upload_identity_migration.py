"""Non-empty relational conversion: byte hashes never collapse domain identities."""

import asyncio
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


def migration():
    spec = spec_from_file_location(
        "upload_identity_migration",
        Path(__file__).parents[1]
        / "alembic/versions/d7a0b3c5e869_private_upload_intent_and_domain_identity.py",
    )
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def seed_legacy(conn):
    metadata = sa.MetaData()
    items = sa.Table(
        "source_items", metadata, sa.Column("id", sa.Integer, primary_key=True)
    )
    assets = sa.Table(
        "content_upload_assets",
        metadata,
        sa.Column("id", sa.Text, primary_key=True),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("content_kind", sa.String(16), nullable=False),
        sa.Column("format", sa.String(32), nullable=False),
        sa.Column(
            "source_item_id", sa.Integer, sa.ForeignKey(items.c.id, ondelete="SET NULL")
        ),
        sa.Column("storage_rel_path", sa.Text),
        sa.UniqueConstraint("sha256", name="uq_content_upload_assets_sha256"),
        sa.UniqueConstraint(
            "storage_rel_path", name="uq_content_upload_assets_storage_path"
        ),
    )
    claims = sa.Table(
        "content_upload_claims",
        metadata,
        sa.Column("id", sa.Text, primary_key=True),
        sa.Column(
            "asset_id",
            sa.Text,
            sa.ForeignKey(assets.c.id, ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("original_filename", sa.Text, nullable=False),
        sa.UniqueConstraint(
            "user_id", "asset_id", name="uq_content_upload_claims_user_asset"
        ),
    )
    sessions = sa.Table(
        "content_upload_sessions",
        metadata,
        sa.Column("id", sa.Text, primary_key=True),
        sa.Column("claim_id", sa.Text, sa.ForeignKey(claims.c.id, ondelete="SET NULL")),
        sa.Column("status", sa.Text, nullable=False),
    )
    entries = sa.Table(
        "library_entries",
        metadata,
        sa.Column("user_id", sa.Text, primary_key=True),
        sa.Column(
            "source_item_id", sa.Integer, sa.ForeignKey(items.c.id), primary_key=True
        ),
        sa.Column("status", sa.Text, nullable=False),
    )
    metadata.create_all(conn)
    conn.execute(items.insert(), [{"id": 1}, {"id": 2}])
    conn.execute(
        assets.insert(),
        [
            dict(
                id="reading",
                sha256="a" * 64,
                content_kind="reading",
                format="epub",
                source_item_id=1,
                storage_rel_path="books/a",
            ),
            dict(
                id="audio",
                sha256="b" * 64,
                content_kind="audiobook",
                format="audiobook",
                source_item_id=2,
                storage_rel_path="audio/b",
            ),
        ],
    )
    conn.execute(
        claims.insert(),
        [
            dict(
                id="a",
                asset_id="reading",
                user_id="alice",
                original_filename="Alice.epub",
            ),
            dict(
                id="b", asset_id="reading", user_id="bob", original_filename="Bob.epub"
            ),
            dict(
                id="c", asset_id="audio", user_id="alice", original_filename="Alice.zip"
            ),
        ],
    )
    conn.execute(sessions.insert(), [dict(id="session", claim_id="c", status="linked")])
    conn.execute(
        entries.insert(),
        [
            dict(user_id="alice", source_item_id=1, status="removed"),
            dict(user_id="bob", source_item_id=1, status="active"),
        ],
    )
    return metadata


def snapshot(conn, metadata):
    return {
        table.name: conn.execute(sa.select(table).order_by(*table.primary_key)).all()
        for table in metadata.sorted_tables
    }


def exercise_conversion(conn):
    metadata = seed_legacy(conn)
    before = snapshot(conn, metadata)
    with Operations.context(MigrationContext.configure(conn)):
        migration().upgrade()
    assert snapshot(conn, metadata) == before
    assert (
        conn.scalar(
            sa.text(
                "SELECT count(*) FROM content_upload_claims WHERE inclusion_pending"
            )
        )
        == 0
    )
    # Exact-format and domain identities remain distinct even for identical bytes.
    conn.execute(
        sa.text(
            "INSERT INTO content_upload_assets (id, sha256, content_kind, format) VALUES (:id, :sha, :kind, :format)"
        ),
        dict(id="other-domain", sha="a" * 64, kind="audiobook", format="audiobook"),
    )
    with Operations.context(MigrationContext.configure(conn)):
        with pytest.raises(RuntimeError, match="coordinated backup"):
            migration().downgrade()
    assert "inclusion_pending" in {
        c["name"] for c in sa.inspect(conn).get_columns("content_upload_claims")
    }
    conn.execute(sa.text("DELETE FROM content_upload_assets WHERE id='other-domain'"))
    with Operations.context(MigrationContext.configure(conn)):
        migration().downgrade()
        migration().upgrade()
    assert snapshot(conn, metadata) == before
    return metadata, before


@pytest.mark.asyncio
async def test_nonempty_sqlite_domain_conversion_preserves_children(tmp_path):
    url = f"sqlite+aiosqlite:///{tmp_path / 'conversion.db'}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        async with sqlite_schema_transaction(engine) as conn:
            await conn.run_sync(exercise_conversion)
        async with engine.connect() as conn:
            assert await conn.scalar(sa.text("PRAGMA foreign_keys")) == 1
            assert (
                await conn.execute(sa.text("PRAGMA foreign_key_check"))
            ).first() is None
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("fail", [False, True])
async def test_desktop_identity_conversion_rollback_reopen_and_replay(
    tmp_path, fail, monkeypatch
):
    # This intentionally minimal historical fixture ends at ledger 15. The
    # Comic conversion has its own complete nonempty ledger-16 fixture.
    monkeypatch.setattr(
        local_schema, "LOCAL_SCHEMA_REVISIONS", local_schema.LOCAL_SCHEMA_REVISIONS[:15]
    )
    url = f"sqlite+aiosqlite:///{tmp_path / 'desktop.db'}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        async with engine.begin() as conn:
            metadata = await conn.run_sync(seed_legacy)
            before = await conn.run_sync(lambda c: snapshot(c, metadata))
            await conn.execute(
                sa.text(
                    "CREATE TABLE local_schema_migrations (revision INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)"
                )
            )
            await conn.execute(
                sa.text(
                    "INSERT INTO local_schema_migrations VALUES (:revision, :name, '2026-09-01')"
                ),
                [
                    dict(revision=n, name=name)
                    for n, name in local_schema.LOCAL_SCHEMA_REVISIONS
                    if n <= 14
                ],
            )
        if fail:

            def inject(_conn, _cursor, statement, parameters, _context, _many):
                if (
                    "INSERT INTO local_schema_migrations" in statement
                    and parameters[0] == 15
                ):
                    raise RuntimeError("injected ledger failure")

            sa.event.listen(engine.sync_engine, "before_cursor_execute", inject)
            try:
                with pytest.raises(RuntimeError, match="injected"):
                    await local_schema.ensure_local_sqlite_schema(engine)
            finally:
                sa.event.remove(engine.sync_engine, "before_cursor_execute", inject)
            async with engine.connect() as conn:
                assert await conn.scalar(sa.text("PRAGMA foreign_keys")) == 1
                assert await conn.run_sync(lambda c: snapshot(c, metadata)) == before
                assert (
                    await conn.scalar(
                        sa.text("SELECT max(revision) FROM local_schema_migrations")
                    )
                    == 14
                )
                assert "inclusion_pending" not in await conn.run_sync(
                    lambda c: {
                        col["name"]
                        for col in sa.inspect(c).get_columns("content_upload_claims")
                    }
                )
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            assert await conn.run_sync(lambda c: snapshot(c, metadata)) == before
            assert await conn.scalar(sa.text("PRAGMA foreign_keys")) == 1
            assert (
                await conn.scalar(
                    sa.text("SELECT max(revision) FROM local_schema_migrations")
                )
                == local_schema.LOCAL_SCHEMA_REVISIONS[-1][0]
            )
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_schema_owner_rolls_back_invalid_references_and_cancellation(tmp_path):
    url = f"sqlite+aiosqlite:///{tmp_path / 'guards.db'}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(seed_legacy)
        with pytest.raises(RuntimeError, match="foreign key validation"):
            async with sqlite_schema_transaction(engine) as conn:
                await conn.execute(
                    sa.text(
                        "UPDATE content_upload_claims SET asset_id='missing' WHERE id='a'"
                    )
                )
        entered = asyncio.Event()

        async def cancelled_conversion():
            async with sqlite_schema_transaction(engine) as conn:
                await conn.execute(
                    sa.text("DELETE FROM content_upload_assets WHERE id='reading'")
                )
                entered.set()
                await asyncio.Event().wait()

        task = asyncio.create_task(cancelled_conversion())
        await entered.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        async with engine.connect() as conn:
            assert await conn.scalar(sa.text("PRAGMA foreign_keys")) == 1
            assert (
                await conn.scalar(sa.text("SELECT count(*) FROM content_upload_claims"))
                == 3
            )
            assert (
                await conn.execute(sa.text("PRAGMA foreign_key_check"))
            ).first() is None
    finally:
        await engine.dispose()
