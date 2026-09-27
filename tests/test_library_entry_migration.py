from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from app.db import local_schema
from app.db.library_entries_v1 import BACKFILL_LIBRARY_ENTRIES_V1
from app.db.pragmas import install_sqlite_pragmas
from tests.helpers.library_entries import (
    assert_migrated_entries,
    retained_snapshot,
    seed_legacy_library,
)


def load_migration():
    path = (
        Path(__file__).parents[1]
        / "alembic/versions/a4d7e0f2b536_add_private_library_entries.py"
    )
    spec = spec_from_file_location("library_entries_migration", path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_nonempty_upgrade_preserves_ids_history_claims_and_private_owners(tmp_path):
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'upgrade.db'}")
    install_sqlite_pragmas(engine, database_url=str(engine.url))
    try:
        with engine.begin() as conn:
            metadata = seed_legacy_library(conn)
            before = retained_snapshot(conn, metadata)
            with Operations.context(MigrationContext.configure(conn)):
                load_migration().upgrade()
            assert_migrated_entries(conn)
            assert retained_snapshot(conn, metadata) == before
            # Conversion replay is harmless and cannot revive a later removal.
            conn.execute(
                sa.text(
                    "UPDATE library_entries SET status='removed', removed_at=updated_at WHERE user_id='bob' AND source_item_id=14"
                )
            )
            entries = conn.execute(
                sa.text(
                    "SELECT * FROM library_entries ORDER BY user_id, source_item_id"
                )
            ).all()
            conn.execute(sa.text(BACKFILL_LIBRARY_ENTRIES_V1))
            assert (
                conn.execute(
                    sa.text(
                        "SELECT * FROM library_entries ORDER BY user_id, source_item_id"
                    )
                ).all()
                == entries
            )
            with Operations.context(MigrationContext.configure(conn)):
                load_migration().downgrade()
            assert retained_snapshot(conn, metadata) == before
    finally:
        engine.dispose()


@pytest.mark.parametrize("dialect", ["postgresql", "sqlite"])
def test_frozen_migration_sql_is_aware_and_never_selects_an_implicit_owner(dialect):
    output = StringIO()
    context = MigrationContext.configure(
        dialect_name=dialect, opts={"as_sql": True, "output_buffer": output}
    )
    with Operations.context(context):
        load_migration().upgrade()
    sql = output.getvalue()
    assert "INSERT INTO library_entries" in sql
    assert "content_upload_claims" in sql
    assert "CREATE INDEX idx_library_entries_item_status" in sql
    assert not any(
        line.lstrip().startswith(("UPDATE ", "DELETE ", "DROP "))
        for line in sql.splitlines()
    )
    assert "users" not in sql
    if dialect == "postgresql":
        assert "TIMESTAMP WITH TIME ZONE" in sql
    assert load_migration().down_revision == "f3c6d9e1a425"


@pytest.mark.asyncio
@pytest.mark.parametrize("fail_before_ledger", [False, True])
async def test_desktop_revision_twelve_nonempty_failure_reopen_and_replay(
    tmp_path, fail_before_ledger, monkeypatch
):
    # This fixture asserts the historical revision-12 shape. Later retirement
    # is covered by the full conversion test, not folded into this snapshot.
    monkeypatch.setattr(
        local_schema, "LOCAL_SCHEMA_REVISIONS", local_schema.LOCAL_SCHEMA_REVISIONS[:12]
    )
    url = f"sqlite+aiosqlite:///{tmp_path / 'desktop.db'}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        async with engine.begin() as conn:
            metadata = await conn.run_sync(seed_legacy_library)
            before = await conn.run_sync(lambda c: retained_snapshot(c, metadata))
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
                    {"revision": number, "name": name}
                    for number, name in local_schema.LOCAL_SCHEMA_REVISIONS
                    if number <= 11
                ],
            )
        if fail_before_ledger:

            def fail(_conn, _cursor, statement, _params, _context, _many):
                if "INSERT INTO local_schema_migrations" in statement:
                    raise RuntimeError("injected ledger failure")

            sa.event.listen(engine.sync_engine, "before_cursor_execute", fail)
            try:
                with pytest.raises(RuntimeError, match="injected"):
                    await local_schema.ensure_local_sqlite_schema(engine)
            finally:
                sa.event.remove(engine.sync_engine, "before_cursor_execute", fail)
            await engine.dispose()
            async with engine.connect() as conn:
                assert not await conn.run_sync(
                    lambda c: sa.inspect(c).has_table("library_entries")
                )
                assert (
                    await conn.scalar(
                        sa.text("SELECT max(revision) FROM local_schema_migrations")
                    )
                    == 11
                )
                assert (
                    await conn.run_sync(lambda c: retained_snapshot(c, metadata))
                    == before
                )
        await local_schema.ensure_local_sqlite_schema(engine)
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            await conn.run_sync(assert_migrated_entries)
            assert (
                await conn.run_sync(lambda c: retained_snapshot(c, metadata)) == before
            )
            assert (
                await conn.execute(sa.text("PRAGMA foreign_key_check"))
            ).first() is None
    finally:
        await engine.dispose()
