"""Apply the lexical mastery clean cut.

Revision ID: a6d9e3f1b742
Revises: f2a7c9d1e4b6
Create Date: 2026-08-08 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a6d9e3f1b742"
down_revision: Union[str, Sequence[str], None] = "f2a7c9d1e4b6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "user_mastered_lexical_items",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("item_type", sa.Text(), nullable=False),
        sa.Column("canonical_text", sa.Text(), nullable=False),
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
        sa.CheckConstraint(
            "item_type IN ('word', 'phrase')",
            name="ck_mastered_lexical_item_type",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "item_type",
            "canonical_text",
            name="uq_mastered_lexical_item_identity",
        ),
    )
    op.create_index(
        "idx_mastered_lexical_items_user",
        "user_mastered_lexical_items",
        ["user_id"],
        unique=False,
    )

    op.add_column(
        "review_items",
        sa.Column(
            "enrollment_reasons",
            sa.JSON(),
            server_default=sa.text("'[\"legacy\"]'"),
            nullable=False,
        ),
    )
    op.alter_column(
        "review_items",
        "enrollment_reasons",
        server_default=None,
    )

    # Old proficiency rows are intentionally not copied into explicit mastery.
    op.drop_table("word_proficiency")


def downgrade() -> None:
    op.create_table(
        "word_proficiency",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("word", sa.Text(), nullable=False),
        sa.Column("exposure_count", sa.Integer(), nullable=False),
        sa.Column("huh_count", sa.Integer(), nullable=False),
        sa.Column("continue_count", sa.Integer(), nullable=False),
        sa.Column("difficulty_score", sa.Integer(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column(
            "first_seen_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "last_seen_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_proficiency_difficulty",
        "word_proficiency",
        ["difficulty_score"],
        unique=False,
    )
    op.create_index(
        "idx_proficiency_user_word",
        "word_proficiency",
        ["user_id", "word"],
        unique=False,
    )
    op.create_index(
        "ix_word_proficiency_word",
        "word_proficiency",
        ["word"],
        unique=False,
    )
    op.create_index(
        "idx_proficiency_user",
        "word_proficiency",
        ["user_id"],
        unique=False,
    )

    op.drop_column("review_items", "enrollment_reasons")
    op.drop_index(
        "idx_mastered_lexical_items_user",
        table_name="user_mastered_lexical_items",
    )
    op.drop_table("user_mastered_lexical_items")
