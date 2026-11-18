from importlib.util import module_from_spec, spec_from_file_location
from io import StringIO
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
import sqlalchemy as sa


def load_migration():
    path = (
        Path(__file__).parents[1]
        / "alembic"
        / "versions"
        / "e2b5c8d0f314_add_source_item_ownership.py"
    )
    spec = spec_from_file_location("source_item_ownership_migration", path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_additive_alembic_upgrade_and_downgrade_retain_existing_rows(tmp_path):
    migration = load_migration()
    engine = sa.create_engine(f"sqlite:///{tmp_path / 'alembic.db'}")
    try:
        with engine.begin() as conn:
            conn.execute(
                sa.text(
                    "CREATE TABLE source_items (id INTEGER PRIMARY KEY, source_db_id INTEGER, item_id TEXT, detail_json TEXT)"
                )
            )
            conn.execute(
                sa.text(
                    "INSERT INTO source_items VALUES (17, 3, 'stable', '{\"revision\":\"kept\"}')"
                )
            )
            original = conn.execute(sa.text("SELECT * FROM source_items")).all()
            with Operations.context(MigrationContext.configure(conn)):
                migration.upgrade()
            assert (
                conn.execute(
                    sa.text("SELECT owner_user_id FROM source_items")
                ).scalar_one()
                is None
            )
            index = next(
                item
                for item in sa.inspect(conn).get_indexes("source_items")
                if item["name"] == "idx_source_items_owner_source"
            )
            assert index["column_names"] == ["owner_user_id", "source_db_id"]
            conn.execute(sa.text("UPDATE source_items SET owner_user_id='1'"))
            with Operations.context(MigrationContext.configure(conn)):
                migration.downgrade()
            assert conn.execute(sa.text("SELECT * FROM source_items")).all() == original
    finally:
        engine.dispose()


@pytest.mark.parametrize("dialect", ["postgresql", "sqlite"])
def test_migration_sql_is_additive_and_does_not_assign_an_account(dialect):
    buffer = StringIO()
    context = MigrationContext.configure(
        dialect_name=dialect, opts={"as_sql": True, "output_buffer": buffer}
    )
    with Operations.context(context):
        load_migration().upgrade()
    sql = buffer.getvalue()
    assert "ADD COLUMN owner_user_id TEXT" in sql
    assert "CREATE INDEX idx_source_items_owner_source" in sql
    assert "UPDATE " not in sql
    assert "DELETE " not in sql
    assert "DROP " not in sql
    assert load_migration().down_revision == "d1a4b7c9e203"
