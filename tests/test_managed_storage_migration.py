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


TABLES = ("managed_objects", "managed_object_publications", "managed_object_references")


def load_migration():
    path = (
        Path(__file__).parents[1]
        / "alembic/versions/f3c6d9e1a425_add_managed_object_lifecycle.py"
    )
    spec = spec_from_file_location("managed_object_migration", path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_additive_migration_and_downgrade_do_not_touch_existing_content(tmp_path):
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'migration.db'}")
    try:
        with engine.begin() as conn:
            conn.execute(
                sa.text("CREATE TABLE retained (id INTEGER PRIMARY KEY, body TEXT)")
            )
            conn.execute(
                sa.text("INSERT INTO retained VALUES (3, 'private retained content')")
            )
            with Operations.context(MigrationContext.configure(conn)):
                load_migration().upgrade()
            assert set(TABLES) <= set(sa.inspect(conn).get_table_names())
            assert (
                conn.scalar(sa.text("SELECT body FROM retained"))
                == "private retained content"
            )
            constraints = sa.inspect(conn).get_unique_constraints("managed_objects")
            assert any(c["column_names"] == ["dedupe_key"] for c in constraints)
            with Operations.context(MigrationContext.configure(conn)):
                load_migration().downgrade()
            assert sa.inspect(conn).get_table_names() == ["retained"]
            assert (
                conn.scalar(sa.text("SELECT body FROM retained"))
                == "private retained content"
            )
    finally:
        engine.dispose()


@pytest.mark.parametrize("dialect", ["postgresql", "sqlite"])
def test_migration_has_aware_instants_and_no_automatic_data_move(dialect):
    output = StringIO()
    context = MigrationContext.configure(
        dialect_name=dialect, opts={"as_sql": True, "output_buffer": output}
    )
    with Operations.context(context):
        load_migration().upgrade()
    sql = output.getvalue()
    assert not any(
        line.lstrip().startswith(("UPDATE ", "DELETE ", "DROP "))
        for line in sql.splitlines()
    )
    if dialect == "postgresql":
        assert "TIMESTAMP WITH TIME ZONE" in sql
        assert "JSONB" in sql
    assert load_migration().down_revision == "e2b5c8d0f314"


@pytest.mark.asyncio
@pytest.mark.parametrize("fail_before_ledger", [False, True])
async def test_desktop_revision_eleven_rolls_back_reopens_and_retains_content(
    tmp_path, fail_before_ledger, monkeypatch
):
    monkeypatch.setattr(
        local_schema, "LOCAL_SCHEMA_REVISIONS", local_schema.LOCAL_SCHEMA_REVISIONS[:11]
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
                sa.text("DELETE FROM local_schema_migrations WHERE revision>=11")
            )
            await conn.execute(
                sa.text("CREATE TABLE retained (id INTEGER PRIMARY KEY, value TEXT)")
            )
            await conn.execute(sa.text("INSERT INTO retained VALUES (7, 'kept')"))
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
                names = set(
                    (
                        await conn.execute(
                            sa.text("SELECT name FROM sqlite_master WHERE type='table'")
                        )
                    ).scalars()
                )
                assert not set(TABLES) & names
                assert (
                    await conn.scalar(
                        sa.text("SELECT max(revision) FROM local_schema_migrations")
                    )
                    == 10
                )
        await local_schema.ensure_local_sqlite_schema(engine)
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            assert (
                await conn.scalar(sa.text("SELECT value FROM retained WHERE id=7"))
                == "kept"
            )
            assert (
                await conn.scalar(
                    sa.text("SELECT max(revision) FROM local_schema_migrations")
                )
                == local_schema.LOCAL_SCHEMA_REVISIONS[-1][0]
            )
            assert (
                await conn.execute(sa.text("PRAGMA foreign_key_check"))
            ).first() is None
    finally:
        await engine.dispose()
