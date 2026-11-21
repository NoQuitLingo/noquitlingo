"""Keep publisher RSS duration separate from playback duration."""

from alembic import op
import sqlalchemy as sa

revision = "97b2365ef480"
down_revision = "cdf277be7890"
branch_labels = None
depends_on = None


def upgrade():
    # Legacy durations may have come from a client. Do not backfill them.
    op.add_column("podcast_episodes", sa.Column("rss_duration_seconds", sa.Integer()))


def downgrade():
    op.drop_column("podcast_episodes", "rss_duration_seconds")
