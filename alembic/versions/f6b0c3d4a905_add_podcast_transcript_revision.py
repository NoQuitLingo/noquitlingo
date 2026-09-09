"""add published podcast transcript revision

Revision ID: f6b0c3d4a905
Revises: e5a9b2d3f804
Create Date: 2026-09-07
"""

from alembic import op
import sqlalchemy as sa

revision = "f6b0c3d4a905"
down_revision = "e5a9b2d3f804"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "podcast_episodes",
        sa.Column(
            "transcript_revision",
            sa.String(64),
            nullable=False,
            server_default="missing",
        ),
    )
    # Stamp existing published content without transporting or rewriting JSON.
    # Legacy content gets a per-resource baseline, not a fabricated timestamp.
    if op.get_bind().dialect.name == "sqlite":
        has_segments = """CASE WHEN json_valid(transcript_segments) THEN
          CASE WHEN json_type(transcript_segments) = 'array'
            THEN json_array_length(transcript_segments) > 0 ELSE 0 END
          ELSE 0 END"""
    else:
        has_segments = """CASE WHEN jsonb_typeof(transcript_segments::jsonb) = 'array'
          THEN jsonb_array_length(transcript_segments::jsonb) > 0 ELSE FALSE END"""
    op.execute(
        sa.text(
            f"UPDATE podcast_episodes SET transcript_revision = 'legacy' WHERE {has_segments}"
        )
    )


def downgrade() -> None:
    op.drop_column("podcast_episodes", "transcript_revision")
