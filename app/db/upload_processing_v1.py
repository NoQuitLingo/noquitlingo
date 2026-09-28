"""Frozen additive operation-identity conversion shared by Alembic/Desktop."""

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

_INDEX = "uq_content_upload_assets_processing_id"


def upgrade_upload_processing_v1(connection) -> None:
    op = Operations(MigrationContext.configure(connection))
    inspector = sa.inspect(connection)
    if "processing_id" not in {
        column["name"] for column in inspector.get_columns("content_upload_assets")
    }:
        op.add_column(
            "content_upload_assets",
            sa.Column("processing_id", sa.String(36), nullable=True),
        )
    if _INDEX not in {
        index["name"] for index in inspector.get_indexes("content_upload_assets")
    }:
        op.create_index(_INDEX, "content_upload_assets", ["processing_id"], unique=True)
    # Historical rows retain NULL. Attribution/status never invents a new intake
    # or grants recovery permission to a terminally failed upload.


def downgrade_upload_processing_v1(connection) -> None:
    if connection.scalar(
        sa.text(
            "SELECT count(*) FROM content_upload_assets WHERE processing_id IS NOT NULL"
        )
    ):
        raise RuntimeError(
            "Upload processing identities require coordinated backup recovery"
        )
    op = Operations(MigrationContext.configure(connection))
    op.drop_index(_INDEX, table_name="content_upload_assets")
    op.drop_column("content_upload_assets", "processing_id")
