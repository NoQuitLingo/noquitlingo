from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations


def _load_migration():
    path = (
        Path(__file__).parents[1]
        / "alembic"
        / "versions"
        / "b7e4c2d9f1a3_remove_remote_reading_downloads.py"
    )
    spec = spec_from_file_location("remove_remote_reading_downloads", path)
    assert spec is not None and spec.loader is not None
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _create_parent_schema(connection: sa.Connection) -> None:
    metadata = sa.MetaData()
    sa.Table(
        "content_sources",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("source_id", sa.Text, nullable=False),
        sa.Column("source_type", sa.Text, nullable=False),
    )
    sa.Table(
        "source_items",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("source_db_id", sa.Integer, nullable=False),
    )
    sa.Table(
        "source_item_units",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("source_item_id", sa.Integer, nullable=False),
    )
    sa.Table(
        "user_library_collections",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("source_db_id", sa.Integer),
        sa.Column("source_id", sa.Text, nullable=False),
    )
    sa.Table(
        "library_collection_intents",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("source_db_id", sa.Integer),
        sa.Column("source_id", sa.Text, nullable=False),
    )
    sa.Table(
        "library_collection_generation_states",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("source_id", sa.Text, nullable=False),
    )
    sa.Table(
        "download_records",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
    )
    metadata.create_all(connection)


def _run_migration(connection: sa.Connection, operation) -> None:
    context = MigrationContext.configure(connection)
    with Operations.context(context):
        operation()


def test_upgrade_deletes_only_remote_reading_graph_and_drops_download_table():
    migration = _load_migration()
    engine = sa.create_engine("sqlite://")
    with engine.begin() as connection:
        _create_parent_schema(connection)
        connection.execute(
            sa.text(
                """
                INSERT INTO content_sources (id, source_id, source_type) VALUES
                    (1, 'builtin:reading:local', 'reading'),
                    (2, 'reading:legacy', 'reading'),
                    (3, 'builtin:visual-reading:local', 'visual-reading')
                """
            )
        )
        connection.execute(
            sa.text(
                """
                INSERT INTO source_items (id, source_db_id) VALUES
                    (11, 1), (22, 2), (33, 3)
                """
            )
        )
        connection.execute(
            sa.text(
                """
                INSERT INTO source_item_units (id, source_item_id) VALUES
                    (111, 11), (222, 22), (333, 33)
                """
            )
        )
        for table in ("user_library_collections", "library_collection_intents"):
            connection.execute(
                sa.text(
                    f"""
                    INSERT INTO {table} (id, source_db_id, source_id) VALUES
                        (1, 1, 'builtin:reading:local'),
                        (2, 2, 'reading:legacy'),
                        (3, 3, 'builtin:visual-reading:local')
                    """
                )
            )
        connection.execute(
            sa.text(
                """
                INSERT INTO library_collection_generation_states (id, source_id) VALUES
                    (1, 'builtin:reading:local'),
                    (2, 'reading:legacy'),
                    (3, 'builtin:visual-reading:local')
                """
            )
        )
        connection.execute(sa.text("INSERT INTO download_records (id) VALUES (1)"))

        _run_migration(connection, migration.upgrade)

        assert "download_records" not in sa.inspect(connection).get_table_names()
        assert connection.execute(
            sa.text("SELECT source_id FROM content_sources ORDER BY id")
        ).scalars().all() == [
            "builtin:reading:local",
            "builtin:visual-reading:local",
        ]
        assert connection.execute(
            sa.text("SELECT id FROM source_items ORDER BY id")
        ).scalars().all() == [11, 33]
        assert connection.execute(
            sa.text("SELECT id FROM source_item_units ORDER BY id")
        ).scalars().all() == [111, 333]
        for table in (
            "user_library_collections",
            "library_collection_intents",
            "library_collection_generation_states",
        ):
            assert connection.execute(
                sa.text(f"SELECT id FROM {table} ORDER BY id")
            ).scalars().all() == [1, 3]


def test_downgrade_recreates_empty_download_table_without_restoring_data():
    migration = _load_migration()
    engine = sa.create_engine("sqlite://")
    with engine.begin() as connection:
        _create_parent_schema(connection)
        _run_migration(connection, migration.upgrade)
        _run_migration(connection, migration.downgrade)

        inspector = sa.inspect(connection)
        assert "download_records" in inspector.get_table_names()
        assert (
            connection.execute(
                sa.text("SELECT COUNT(*) FROM download_records")
            ).scalar_one()
            == 0
        )
        assert {
            column["name"] for column in inspector.get_columns("download_records")
        } >= {
            "id",
            "user_id",
            "source_db_id",
            "item_db_id",
            "status",
            "created_at",
            "updated_at",
        }
