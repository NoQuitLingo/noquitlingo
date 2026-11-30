"""Allow subtitle reveals, repeated returns and practice loops as Clip evidence."""

from alembic import op

from app.db.podcast_review_evidence_v2 import (
    downgrade_podcast_review_evidence_v2,
    upgrade_podcast_review_evidence_v2,
)

revision = "a6d47b1c0f29"
down_revision = "97b2365ef480"
branch_labels = None
depends_on = None


def upgrade():
    upgrade_podcast_review_evidence_v2(op.get_bind())


def downgrade():
    downgrade_podcast_review_evidence_v2(op.get_bind())
