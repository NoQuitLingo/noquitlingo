from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from app.db import local_schema
from app.db.pragmas import install_sqlite_pragmas
from tests.helpers.library_entries import assert_migrated_entries, seed_legacy_library
from tests.test_content_publication_migration import load_publication_migration
from tests.test_library_entry_migration import load_migration as load_entry_migration
from tests.test_managed_storage_migration import (
    load_migration as load_storage_migration,
)


def load_retirement_migration():
    path = (
        Path(__file__).parents[1]
        / "alembic/versions/c6f9a2b4d758_retire_preparatory_content_owner.py"
    )
    spec = spec_from_file_location("retire_content_owner_migration", path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def seed_pre_entry_schema(conn):
    metadata = seed_legacy_library(conn)
    conn.execute(
        sa.text(
            "CREATE INDEX idx_source_items_owner_source ON source_items (owner_user_id, source_db_id)"
        )
    )
    with Operations.context(MigrationContext.configure(conn)):
        load_storage_migration().upgrade()
    return metadata


def snapshot_without_old_owner(conn, metadata):
    return {
        table.name: conn.execute(
            sa.select(*(c for c in table.c if c.name != "owner_user_id")).order_by(
                table.c.id
            )
        ).all()
        for table in metadata.sorted_tables
    }


def exercise_owner_conversion(conn):
    metadata = seed_pre_entry_schema(conn)
    before = snapshot_without_old_owner(conn, metadata)
    with Operations.context(MigrationContext.configure(conn)):
        load_entry_migration().upgrade()
        load_publication_migration().upgrade()
        load_retirement_migration().upgrade()
    assert "owner_user_id" not in {
        column["name"] for column in sa.inspect(conn).get_columns("source_items")
    }
    assert_migrated_entries(conn)
    assert snapshot_without_old_owner(conn, metadata) == before
    entries = conn.execute(
        sa.text("SELECT * FROM library_entries ORDER BY user_id, source_item_id")
    ).all()
    with Operations.context(MigrationContext.configure(conn)):
        load_retirement_migration().downgrade()
    assert (
        conn.scalar(
            sa.text("SELECT count(*) FROM source_items WHERE owner_user_id IS NOT NULL")
        )
        == 0
    )
    assert (
        conn.execute(
            sa.text("SELECT * FROM library_entries ORDER BY user_id, source_item_id")
        ).all()
        == entries
    )
    assert snapshot_without_old_owner(conn, metadata) == before


def test_nonempty_owner_to_entry_conversion_retains_all_other_data(tmp_path):
    url = f"sqlite:///{tmp_path / 'conversion.db'}"
    engine = sa.create_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        with engine.begin() as conn:
            exercise_owner_conversion(conn)
    finally:
        engine.dispose()


@pytest.mark.parametrize("dialect", ["postgresql", "sqlite"])
def test_retirement_is_after_backfill_and_does_not_guess_one_owner(dialect):
    output = StringIO()
    context = MigrationContext.configure(
        dialect_name=dialect, opts={"as_sql": True, "output_buffer": output}
    )
    with Operations.context(context):
        load_retirement_migration().upgrade()
        load_retirement_migration().downgrade()
    sql = output.getvalue()
    assert "DROP COLUMN owner_user_id" in sql
    assert "ADD COLUMN owner_user_id" in sql
    assert "UPDATE " not in sql and "DELETE " not in sql
    assert load_retirement_migration().down_revision == "b5e8f1a3c647"


@pytest.mark.asyncio
@pytest.mark.parametrize("fail_after_drop", [False, True])
async def test_full_desktop_conversion_failure_rolls_back_ownership_and_reopens(
    tmp_path, fail_after_drop, monkeypatch
):
    # This historical miniature schema qualifies revision 14, not later domains.
    monkeypatch.setattr(
        local_schema, "LOCAL_SCHEMA_REVISIONS", local_schema.LOCAL_SCHEMA_REVISIONS[:14]
    )
    url = f"sqlite+aiosqlite:///{tmp_path / 'conversion.db'}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        async with engine.begin() as conn:
            metadata = await conn.run_sync(seed_pre_entry_schema)
            before = await conn.run_sync(
                lambda c: snapshot_without_old_owner(c, metadata)
            )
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
        if fail_after_drop:

            def fail(_conn, _cursor, statement, params, _context, _many):
                if (
                    "INSERT INTO local_schema_migrations" in statement
                    and params[0] == 14
                ):
                    raise RuntimeError("injected retirement ledger failure")

            sa.event.listen(engine.sync_engine, "before_cursor_execute", fail)
            try:
                with pytest.raises(RuntimeError, match="injected"):
                    await local_schema.ensure_local_sqlite_schema(engine)
            finally:
                sa.event.remove(engine.sync_engine, "before_cursor_execute", fail)
            await engine.dispose()
            async with engine.connect() as conn:
                assert "owner_user_id" in await conn.run_sync(
                    lambda c: {
                        col["name"] for col in sa.inspect(c).get_columns("source_items")
                    }
                )
                assert not await conn.run_sync(
                    lambda c: sa.inspect(c).has_table("library_entries")
                )
                assert (
                    await conn.scalar(
                        sa.text("SELECT max(revision) FROM local_schema_migrations")
                    )
                    == 11
                )
        await local_schema.ensure_local_sqlite_schema(engine)
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            await conn.run_sync(assert_migrated_entries)
            assert "owner_user_id" not in await conn.run_sync(
                lambda c: {
                    col["name"] for col in sa.inspect(c).get_columns("source_items")
                }
            )
            assert (
                await conn.run_sync(lambda c: snapshot_without_old_owner(c, metadata))
                == before
            )
            assert (
                await conn.execute(sa.text("PRAGMA foreign_key_check"))
            ).first() is None
    finally:
        await engine.dispose()
