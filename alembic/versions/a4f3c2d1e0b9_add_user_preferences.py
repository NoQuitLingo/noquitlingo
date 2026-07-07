"""add user preferences

Revision ID: a4f3c2d1e0b9
Revises: f4b8c2d6e901
Create Date: 2026-07-07
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a4f3c2d1e0b9"
down_revision: Union[str, Sequence[str], None] = "f4b8c2d6e901"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "user_preferences",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.String(length=128), nullable=False),
        sa.Column("namespace", sa.String(length=64), nullable=False),
        sa.Column("schema_version", sa.Integer(), nullable=False),
        sa.Column("preferences_json", sa.JSON(), nullable=False),
        sa.Column("field_updated_at_json", sa.JSON(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "namespace",
            name="uq_user_preferences_user_namespace",
        ),
    )
    op.create_index(
        "ix_user_preferences_user_namespace",
        "user_preferences",
        ["user_id", "namespace"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_user_preferences_user_namespace", table_name="user_preferences")
    op.drop_table("user_preferences")
