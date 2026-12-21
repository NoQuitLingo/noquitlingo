"""Add the official client release catalog, independent of account data."""

from alembic import op
import sqlalchemy as sa

revision = "d683a42c901f"
down_revision = "b905df371e68"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "update_releases",
        sa.Column("tag", sa.String(96), primary_key=True),
        sa.Column("platform", sa.String(16), nullable=False),
        sa.Column("channel", sa.String(16), nullable=False),
        sa.Column("build", sa.Integer(), nullable=True),
        sa.Column("manifest", sa.JSON(), nullable=False),
        sa.Column("mirror", sa.String(64), nullable=False),
        sa.Column(
            "activated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("withdrawn_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("platform", "build", name="uq_update_platform_build"),
    )


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT 1 FROM update_releases LIMIT 1")):
        raise RuntimeError("Cannot discard published or withdrawn releases")
    op.drop_table("update_releases")
