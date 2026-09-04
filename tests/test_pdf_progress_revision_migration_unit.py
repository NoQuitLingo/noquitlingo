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
        / "e2b7c9d4f601_bind_pdf_progress_to_revision.py"
    )
    spec = spec_from_file_location("bind_pdf_progress_to_revision", path)
    assert spec is not None and spec.loader is not None
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run_migration(connection: sa.Connection, operation) -> None:
    context = MigrationContext.configure(connection)
    with Operations.context(context):
        operation()


def test_pdf_progress_revision_migration_backfills_and_round_trips():
    migration = _load_migration()
    engine = sa.create_engine("sqlite://")
    metadata = sa.MetaData()
    progress = sa.Table(
        "content_progress",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("source_type", sa.Text, nullable=False),
        sa.Column("source_id", sa.Text, nullable=False),
    )
    source_items = sa.Table(
        "source_items",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("checksum", sa.Text),
        sa.Column("status", sa.Text, nullable=False, server_default="active"),
    )
    source_units = sa.Table(
        "source_item_units",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("source_item_id", sa.Integer, nullable=False),
        sa.Column("source_id", sa.Text, nullable=False),
        sa.Column("source_type", sa.Text, nullable=False),
        sa.Column("status", sa.Text, nullable=False, server_default="active"),
    )
    revision = "sha256:" + "A" * 64

    with engine.begin() as connection:
        metadata.create_all(connection)
        connection.execute(
            progress.insert(),
            [
                {
                    "id": 1,
                    "user_id": "user-1",
                    "source_type": "pdf",
                    "source_id": "pdf:book:0",
                },
                {
                    "id": 2,
                    "user_id": "user-1",
                    "source_type": "pdf",
                    "source_id": "pdf:orphan:0",
                },
                {
                    "id": 3,
                    "user_id": "user-1",
                    "source_type": "comic",
                    "source_id": "comic:book:0",
                },
                {
                    "id": 4,
                    "user_id": "user-1",
                    "source_type": "pdf",
                    "source_id": "pdf:ambiguous:0",
                },
                {
                    "id": 5,
                    "user_id": "user-1",
                    "source_type": "pdf",
                    "source_id": "pdf:malformed:0",
                },
            ],
        )
        connection.execute(
            source_items.insert(),
            [
                {"id": 7, "checksum": revision},
                {"id": 8, "checksum": "sha256:" + "b" * 64},
                {"id": 9, "checksum": "sha256:" + "c" * 64},
                {"id": 10, "checksum": "sha256:" + "g" * 64},
            ],
        )
        connection.execute(
            source_units.insert(),
            [
                {
                    "id": 8,
                    "source_item_id": 7,
                    "source_id": "pdf:book:0",
                    "source_type": "pdf",
                },
                {
                    "id": 9,
                    "source_item_id": 8,
                    "source_id": "pdf:ambiguous:0",
                    "source_type": "pdf",
                },
                {
                    "id": 10,
                    "source_item_id": 9,
                    "source_id": "pdf:ambiguous:0",
                    "source_type": "pdf",
                },
                {
                    "id": 11,
                    "source_item_id": 10,
                    "source_id": "pdf:malformed:0",
                    "source_type": "pdf",
                },
            ],
        )

        _run_migration(connection, migration.upgrade)

        upgraded_columns = {
            column["name"]
            for column in sa.inspect(connection).get_columns("content_progress")
        }
        rows = connection.execute(
            sa.text("SELECT id, document_revision FROM content_progress ORDER BY id")
        ).all()

        _run_migration(connection, migration.downgrade)
        downgraded_columns = {
            column["name"]
            for column in sa.inspect(connection).get_columns("content_progress")
        }
        remaining_ids = (
            connection.execute(sa.text("SELECT id FROM content_progress ORDER BY id"))
            .scalars()
            .all()
        )

    assert "document_revision" in upgraded_columns
    assert rows == [
        (1, revision.lower()),
        (2, None),
        (3, None),
        (4, None),
        (5, None),
    ]
    assert "document_revision" not in downgraded_columns
    assert remaining_ids == [1, 2, 3, 4, 5]
