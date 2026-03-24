"""add_user_wordbooks_tables

Revision ID: 8d1f4c7b2e90
Revises: 7b8e6c4d2a10
Create Date: 2026-03-24 16:35:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "8d1f4c7b2e90"
down_revision: Union[str, Sequence[str], None] = "7b8e6c4d2a10"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "user_wordbooks",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "name", name="uq_user_wordbooks_user_name"),
    )
    op.create_index(
        "ix_user_wordbooks_user_id",
        "user_wordbooks",
        ["user_id"],
        unique=False,
    )
    op.create_index(
        "idx_user_wordbooks_user_active",
        "user_wordbooks",
        ["user_id", "is_active"],
        unique=False,
    )

    op.create_table(
        "user_wordbook_entries",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("book_id", sa.Integer(), nullable=False),
        sa.Column("word", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["book_id"], ["user_wordbooks.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "book_id",
            "word",
            name="uq_user_wordbook_entries_user_book_word",
        ),
    )
    op.create_index(
        "ix_user_wordbook_entries_user_id",
        "user_wordbook_entries",
        ["user_id"],
        unique=False,
    )
    op.create_index(
        "ix_user_wordbook_entries_book_id",
        "user_wordbook_entries",
        ["book_id"],
        unique=False,
    )
    op.create_index(
        "idx_user_wordbook_entries_book",
        "user_wordbook_entries",
        ["book_id"],
        unique=False,
    )
    op.create_index(
        "idx_user_wordbook_entries_user_word",
        "user_wordbook_entries",
        ["user_id", "word"],
        unique=False,
    )

    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "user_reading_wordbook_settings" in inspector.get_table_names():
        rows = bind.execute(
            sa.text("SELECT user_id, words FROM user_reading_wordbook_settings")
        ).mappings()
        for row in rows:
            user_id = row.get("user_id")
            words = row.get("words") or []
            if not user_id or not isinstance(words, list):
                continue

            bind.execute(
                sa.text(
                    "INSERT INTO user_wordbooks (user_id, name, is_active) "
                    "VALUES (:user_id, :name, :is_active)"
                ),
                {
                    "user_id": user_id,
                    "name": "Legacy Imported",
                    "is_active": True,
                },
            )
            book_id = bind.execute(
                sa.text(
                    "SELECT id FROM user_wordbooks "
                    "WHERE user_id=:user_id AND name=:name"
                ),
                {"user_id": user_id, "name": "Legacy Imported"},
            ).scalar()

            if not book_id:
                continue

            seen = set()
            for raw in words:
                if not isinstance(raw, str):
                    continue
                normalized = "".join(
                    ch for ch in raw.lower().strip() if ch.isalpha() or ch in "'-"
                )
                if len(normalized) < 2 or normalized in seen:
                    continue
                seen.add(normalized)
                bind.execute(
                    sa.text(
                        "INSERT INTO user_wordbook_entries (user_id, book_id, word) "
                        "VALUES (:user_id, :book_id, :word)"
                    ),
                    {
                        "user_id": user_id,
                        "book_id": int(book_id),
                        "word": normalized,
                    },
                )


def downgrade() -> None:
    op.drop_index(
        "idx_user_wordbook_entries_user_word", table_name="user_wordbook_entries"
    )
    op.drop_index("idx_user_wordbook_entries_book", table_name="user_wordbook_entries")
    op.drop_index(
        "ix_user_wordbook_entries_book_id", table_name="user_wordbook_entries"
    )
    op.drop_index(
        "ix_user_wordbook_entries_user_id", table_name="user_wordbook_entries"
    )
    op.drop_table("user_wordbook_entries")

    op.drop_index("idx_user_wordbooks_user_active", table_name="user_wordbooks")
    op.drop_index("ix_user_wordbooks_user_id", table_name="user_wordbooks")
    op.drop_table("user_wordbooks")
