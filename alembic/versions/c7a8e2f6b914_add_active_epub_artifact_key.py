"""add active EPUB parsed artifact pointer

Revision ID: c7a8e2f6b914
Revises: b8d5f1a2c3e4
Create Date: 2026-08-01 06:30:00.000000
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "c7a8e2f6b914"
down_revision: Union[str, Sequence[str], None] = "b8d5f1a2c3e4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


_INDEX_NAME = "idx_source_items_active_epub_artifact"


def upgrade() -> None:
    # Existing EPUBs are intentionally left NULL. The reading indexer treats a
    # missing pointer as stale, builds and persists a candidate, then activates
    # it in the same transaction as unit replacement and reference migration.
    op.add_column(
        "source_items",
        sa.Column("active_epub_artifact_key", sa.Text(), nullable=True),
    )
    op.create_index(
        _INDEX_NAME,
        "source_items",
        ["active_epub_artifact_key"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(_INDEX_NAME, table_name="source_items")
    op.drop_column("source_items", "active_epub_artifact_key")
