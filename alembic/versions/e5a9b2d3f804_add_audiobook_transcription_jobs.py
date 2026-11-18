"""add audiobook transcription task state

Revision ID: e5a9b2d3f804
Revises: d4f8a1c2e703
Create Date: 2026-09-07
"""

from alembic import op
import sqlalchemy as sa

revision = "e5a9b2d3f804"
down_revision = "d4f8a1c2e703"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "audiobook_transcription_jobs",
        sa.Column("id", sa.Text(), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("book_id", sa.Text(), nullable=False),
        sa.Column("track_index", sa.Integer(), nullable=False),
        sa.Column("resource_key", sa.String(64), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("error_code", sa.String(40), nullable=True),
        sa.Column("created_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.Column("updated_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.Column("completed_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status IN ('queued', 'running', 'completed', 'failed')",
            name="ck_atj_status",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_atj_resource_created",
        "audiobook_transcription_jobs",
        ["resource_key", "created_at"],
    )
    op.create_index(
        "idx_atj_status_updated",
        "audiobook_transcription_jobs",
        ["status", "updated_at"],
    )
    op.create_index(
        "uq_atj_active_resource",
        "audiobook_transcription_jobs",
        ["resource_key"],
        unique=True,
        postgresql_where=sa.text("status IN ('queued', 'running')"),
        sqlite_where=sa.text("status IN ('queued', 'running')"),
    )


def downgrade() -> None:
    op.drop_index("uq_atj_active_resource", table_name="audiobook_transcription_jobs")
    op.drop_index("idx_atj_status_updated", table_name="audiobook_transcription_jobs")
    op.drop_index("idx_atj_resource_created", table_name="audiobook_transcription_jobs")
    op.drop_table("audiobook_transcription_jobs")
