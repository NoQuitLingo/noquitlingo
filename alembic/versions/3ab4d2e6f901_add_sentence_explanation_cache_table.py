"""add_context_explanation_cache_table

Revision ID: 3ab4d2e6f901
Revises: 9d5e2c7a1f33
Create Date: 2026-03-30 13:00:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "3ab4d2e6f901"
down_revision: Union[str, Sequence[str], None] = "9d5e2c7a1f33"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "context_explanation_cache",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("cache_key", sa.String(length=32), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("sentence_preview", sa.Text(), nullable=False),
        sa.Column("style", sa.String(length=32), nullable=False),
        sa.Column("model_signature", sa.String(length=128), nullable=False),
        sa.Column("prompt_version", sa.Integer(), nullable=False),
        sa.Column("explanation", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_context_explain_hash",
        "context_explanation_cache",
        ["cache_key"],
        unique=True,
    )
    op.create_index(
        op.f("ix_context_explanation_cache_cache_key"),
        "context_explanation_cache",
        ["cache_key"],
        unique=True,
    )
    op.create_index(
        "idx_context_explain_style_model_prompt",
        "context_explanation_cache",
        ["style", "model_signature", "prompt_version"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "idx_context_explain_style_model_prompt",
        table_name="context_explanation_cache",
    )
    op.drop_index(
        op.f("ix_context_explanation_cache_cache_key"),
        table_name="context_explanation_cache",
    )
    op.drop_index("idx_context_explain_hash", table_name="context_explanation_cache")
    op.drop_table("context_explanation_cache")
