"""finalize shared wordbooks schema

Revision ID: d7a2c9e4b611
Revises: c4a8e2f6b901
Create Date: 2026-07-12 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "d7a2c9e4b611"
down_revision: Union[str, Sequence[str], None] = "c4a8e2f6b901"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _require_empty_tables() -> None:
    bind = op.get_bind()
    book_count = bind.execute(sa.text("SELECT COUNT(*) FROM user_wordbooks")).scalar()
    entry_count = bind.execute(sa.text("SELECT COUNT(*) FROM user_wordbook_entries")).scalar()
    if book_count or entry_count:
        raise RuntimeError(
            "Shared Wordbook migration requires empty user_wordbooks and "
            "user_wordbook_entries tables. Delete all environment Wordbook data first."
        )


def _create_final_tables() -> None:
    op.create_table(
        "user_wordbooks",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("comparison_name", sa.Text(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "comparison_name",
            name="uq_user_wordbooks_user_comparison_name",
        ),
    )
    op.create_index("ix_user_wordbooks_user_id", "user_wordbooks", ["user_id"])
    op.create_index(
        "idx_user_wordbooks_user_active", "user_wordbooks", ["user_id", "is_active"]
    )
    op.create_table(
        "user_wordbook_entries",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("book_id", sa.Integer(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("display_text", sa.Text(), nullable=False),
        sa.Column("comparison_value", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.CheckConstraint("kind IN ('word', 'phrase')", name="ck_user_wordbook_entries_kind"),
        sa.ForeignKeyConstraint(["book_id"], ["user_wordbooks.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "book_id",
            "comparison_value",
            name="uq_user_wordbook_entries_book_comparison_value",
        ),
    )
    op.create_index(
        "idx_user_wordbook_entries_book", "user_wordbook_entries", ["book_id"]
    )


def upgrade() -> None:
    _require_empty_tables()
    op.drop_table("user_wordbook_entries")
    op.drop_table("user_wordbooks")
    _create_final_tables()


def downgrade() -> None:
    _require_empty_tables()
    op.drop_table("user_wordbook_entries")
    op.drop_table("user_wordbooks")
    op.create_table(
        "user_wordbooks",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.Column("updated_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "name", name="uq_user_wordbooks_user_name"),
    )
    op.create_index("ix_user_wordbooks_user_id", "user_wordbooks", ["user_id"])
    op.create_index(
        "idx_user_wordbooks_user_active", "user_wordbooks", ["user_id", "is_active"]
    )
    op.create_table(
        "user_wordbook_entries",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("book_id", sa.Integer(), nullable=False),
        sa.Column("word", sa.Text(), nullable=False),
        sa.Column("created_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["book_id"], ["user_wordbooks.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id", "book_id", "word", name="uq_user_wordbook_entries_user_book_word"
        ),
    )
    op.create_index("ix_user_wordbook_entries_user_id", "user_wordbook_entries", ["user_id"])
    op.create_index("ix_user_wordbook_entries_book_id", "user_wordbook_entries", ["book_id"])
    op.create_index("idx_user_wordbook_entries_book", "user_wordbook_entries", ["book_id"])
    op.create_index(
        "idx_user_wordbook_entries_user_word",
        "user_wordbook_entries",
        ["user_id", "word"],
    )
