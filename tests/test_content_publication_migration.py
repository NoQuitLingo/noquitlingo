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

TABLES = (
    "content_publications",
    "content_publication_resources",
    "content_publication_units",
)


def load_publication_migration():
    path = (
        Path(__file__).parents[1]
        / "alembic/versions/b5e8f1a3c647_add_content_publication_maps.py"
    )
    spec = spec_from_file_location("content_publication_migration", path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("dialect", ["postgresql", "sqlite"])
def test_typed_map_migration_has_partial_active_uniqueness_and_composite_resource_fk(
    dialect,
):
    output = StringIO()
    context = MigrationContext.configure(
        dialect_name=dialect, opts={"as_sql": True, "output_buffer": output}
    )
    with Operations.context(context):
        load_publication_migration().upgrade()
    sql = output.getvalue()
    assert "CREATE UNIQUE INDEX uq_content_publications_active_item" in sql
    assert "WHERE state = 'active'" in sql
    assert (
        "FOREIGN KEY(publication_id, resource_key) REFERENCES content_publication_resources (publication_id, resource_key)"
        in sql
    )
    assert not any(
        line.lstrip().startswith(("UPDATE ", "DELETE ", "DROP "))
        for line in sql.splitlines()
    )
    if dialect == "postgresql":
        assert "JSONB" in sql
        assert "TIMESTAMP WITH TIME ZONE" in sql
    assert load_publication_migration().down_revision == "a4d7e0f2b536"


@pytest.mark.asyncio
@pytest.mark.parametrize("fail_before_ledger", [False, True])
async def test_desktop_revision_thirteen_atomic_reopen_retains_entries_and_learning(
    tmp_path, fail_before_ledger, monkeypatch
):
    monkeypatch.setattr(
        local_schema, "LOCAL_SCHEMA_REVISIONS", local_schema.LOCAL_SCHEMA_REVISIONS[:13]
    )
    url = f"sqlite+aiosqlite:///{tmp_path / 'desktop.db'}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.begin() as conn:
            for table in reversed(TABLES):
                await conn.execute(sa.text(f"DROP TABLE {table}"))
            await conn.execute(
                sa.text("DELETE FROM local_schema_migrations WHERE revision >= 13")
            )
            await conn.execute(
                sa.text(
                    "INSERT INTO content_sources (id, source_id, source_type, title, detail_json, status) VALUES (17, 'builtin:reading:local', 'reading', 'Books', '{}', 'active')"
                )
            )
            await conn.execute(
                sa.text(
                    "INSERT INTO source_items (id, source_db_id, item_id, item_type, title, status, capabilities_json, detail_json, resources_json) VALUES (23, 17, 'stable', 'book', 'Retained', 'active', '{}', '{}', '{}')"
                )
            )
            await conn.execute(
                sa.text(
                    "INSERT INTO library_entries (user_id, source_item_id, status) VALUES ('alice', 23, 'active')"
                )
            )
            await conn.execute(
                sa.text(
                    "CREATE TABLE retained_learning (source_id TEXT, position INTEGER)"
                )
            )
            await conn.execute(
                sa.text("INSERT INTO retained_learning VALUES ('epub:stable@u8:0', 17)")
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
                assert not set(TABLES) & set(
                    await conn.run_sync(lambda c: sa.inspect(c).get_table_names())
                )
                assert (
                    await conn.scalar(
                        sa.text("SELECT max(revision) FROM local_schema_migrations")
                    )
                    == 12
                )
        await local_schema.ensure_local_sqlite_schema(engine)
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            assert (
                await conn.execute(
                    sa.text(
                        "SELECT user_id, source_item_id, status FROM library_entries"
                    )
                )
            ).one() == ("alice", 23, "active")
            assert (
                await conn.execute(sa.text("SELECT * FROM retained_learning"))
            ).one() == ("epub:stable@u8:0", 17)
            assert (
                await conn.execute(sa.text("PRAGMA foreign_key_check"))
            ).first() is None
    finally:
        await engine.dispose()
