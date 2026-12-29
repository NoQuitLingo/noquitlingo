"""Drop the retired client release catalog. Downgrade restores only its schema."""

from alembic import op
import sqlalchemy as sa

revision = "fb7372d7a737"
down_revision = "e8412d9af5c7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_table("update_releases")


def downgrade() -> None:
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
