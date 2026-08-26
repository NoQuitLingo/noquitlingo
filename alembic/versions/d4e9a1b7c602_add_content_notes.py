"""add versioned content notes

Revision ID: d4e9a1b7c602
Revises: c7a8e2f6b914
Create Date: 2026-08-02 00:00:00.000000
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = "d4e9a1b7c602"
down_revision: Union[str, Sequence[str], None] = "c7a8e2f6b914"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


_UNIT_INDEX = "idx_content_notes_user_unit_updated"
_ITEM_INDEX = "idx_content_notes_user_item_updated"


def upgrade() -> None:
    op.create_table(
        "content_notes",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("source_type", sa.Text(), nullable=False),
        sa.Column("source_id", sa.Text(), nullable=False),
        sa.Column("item_id", sa.Text(), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("quote", sa.Text(), nullable=True),
        sa.Column(
            "locator",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
        ),
        sa.Column("version", sa.Integer(), server_default="1", nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("deleted_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.CheckConstraint(
            "version >= 1",
            name="ck_content_notes_positive_version",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        _UNIT_INDEX,
        "content_notes",
        ["user_id", "source_type", "source_id", "updated_at"],
        unique=False,
    )
    op.create_index(
        _ITEM_INDEX,
        "content_notes",
        ["user_id", "source_type", "item_id", "updated_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(_ITEM_INDEX, table_name="content_notes")
    op.drop_index(_UNIT_INDEX, table_name="content_notes")
    op.drop_table("content_notes")
