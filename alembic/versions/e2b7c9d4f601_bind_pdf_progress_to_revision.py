"""Bind PDF progress to the indexed document revision.

Revision ID: e2b7c9d4f601
Revises: d8f4a6c2e901
Create Date: 2026-08-28 05:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "e2b7c9d4f601"
down_revision: Union[str, Sequence[str], None] = "d8f4a6c2e901"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _normalize_revision(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = value.strip().lower()
    digest = normalized.removeprefix("sha256:")
    if (
        not normalized.startswith("sha256:")
        or len(digest) != 64
        or any(char not in "0123456789abcdef" for char in digest)
    ):
        return None
    return normalized


def _unique_active_revision(connection, source_id: str) -> str | None:
    revisions = (
        connection.execute(
            sa.text(
                """
            SELECT DISTINCT source_items.checksum
            FROM source_item_units
            JOIN source_items
              ON source_items.id = source_item_units.source_item_id
            WHERE source_item_units.source_id = :source_id
              AND source_item_units.source_type = 'pdf'
              AND source_item_units.status = 'active'
              AND source_items.status = 'active'
            """
            ),
            {"source_id": source_id},
        )
        .scalars()
        .all()
    )
    normalized_values = [_normalize_revision(value) for value in revisions]
    if not normalized_values or any(value is None for value in normalized_values):
        return None
    normalized = {value for value in normalized_values if value is not None}
    return next(iter(normalized)) if len(normalized) == 1 else None


def _backfill_pdf_progress_revisions() -> None:
    connection = op.get_bind()
    metadata = sa.MetaData()
    progress = sa.Table("content_progress", metadata, autoload_with=connection)
    source_ids = (
        connection.execute(
            sa.select(progress.c.source_id)
            .where(
                progress.c.source_type == "pdf",
                progress.c.document_revision.is_(None),
            )
            .distinct()
        )
        .scalars()
        .all()
    )
    for source_id in source_ids:
        revision = _unique_active_revision(connection, source_id)
        if revision is None:
            continue
        connection.execute(
            sa.update(progress)
            .where(
                progress.c.source_type == "pdf",
                progress.c.source_id == source_id,
                progress.c.document_revision.is_(None),
            )
            .values(document_revision=revision)
        )


def upgrade() -> None:
    with op.batch_alter_table("content_progress") as batch_op:
        batch_op.add_column(sa.Column("document_revision", sa.Text(), nullable=True))

    # Existing PDF progress refers to the active indexed file at migration
    # time. Backfill only an unambiguous, syntactically valid checksum. Orphaned
    # or malformed mappings remain NULL and are excluded by revision-aware reads.
    _backfill_pdf_progress_revisions()


def downgrade() -> None:
    with op.batch_alter_table("content_progress") as batch_op:
        batch_op.drop_column("document_revision")
