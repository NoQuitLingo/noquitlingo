"""Drop article overview analysis tables.

Revision ID: dc1ff4b63625
Revises: 9f3c7a1d5e2b
Create Date: 2026-08-05 22:41:17.096841

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "dc1ff4b63625"
down_revision: Union[str, Sequence[str], None] = "9f3c7a1d5e2b"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Remove the retired bulk-analysis failure and overview caches."""
    op.drop_table("article_analysis_failures")
    op.drop_table("article_overview_cache")


def downgrade() -> None:
    """Restore the retired article overview analysis tables."""
    op.create_table(
        "article_overview_cache",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("title_hash", sa.String(length=32), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("summary_en", sa.Text(), nullable=False),
        sa.Column("summary_zh", sa.Text(), nullable=False),
        sa.Column("key_topics", sa.JSON(), nullable=False),
        sa.Column("difficulty_hint", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_overview_hash",
        "article_overview_cache",
        ["title_hash"],
        unique=True,
    )
    op.create_index(
        op.f("ix_article_overview_cache_title_hash"),
        "article_overview_cache",
        ["title_hash"],
        unique=True,
    )

    op.create_table(
        "article_analysis_failures",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("title_hash", sa.String(length=32), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("failure_count", sa.Integer(), nullable=False),
        sa.Column("last_error", sa.Text(), nullable=True),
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
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_analysis_failure_hash",
        "article_analysis_failures",
        ["title_hash"],
        unique=True,
    )
    op.create_index(
        op.f("ix_article_analysis_failures_title_hash"),
        "article_analysis_failures",
        ["title_hash"],
        unique=True,
    )
