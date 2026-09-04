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
        / "d8f4a6c2e901_add_pdf_annotation_page_origin.py"
    )
    spec = spec_from_file_location("add_pdf_annotation_page_origin", path)
    assert spec is not None and spec.loader is not None
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run_migration(connection: sa.Connection, operation) -> None:
    context = MigrationContext.configure(connection)
    with Operations.context(context):
        operation()


def test_pdf_annotation_page_origin_migration_round_trip():
    migration = _load_migration()
    engine = sa.create_engine("sqlite://")
    metadata = sa.MetaData()
    sa.Table(
        "content_annotations",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("page_width", sa.Float),
        sa.Column("page_height", sa.Float),
    )
    with engine.begin() as connection:
        metadata.create_all(connection)
        _run_migration(connection, migration.upgrade)
        upgraded_columns = {
            column["name"]
            for column in sa.inspect(connection).get_columns("content_annotations")
        }
        _run_migration(connection, migration.downgrade)
        downgraded_columns = {
            column["name"]
            for column in sa.inspect(connection).get_columns("content_annotations")
        }

    assert {"page_x", "page_y", "page_user_unit"} <= upgraded_columns
    assert not {"page_x", "page_y", "page_user_unit"} & downgraded_columns
