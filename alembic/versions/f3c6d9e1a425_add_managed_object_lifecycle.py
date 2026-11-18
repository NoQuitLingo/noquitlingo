"""Add immutable managed-file publication and liveness journals.

Revision ID: f3c6d9e1a425
Revises: e2b5c8d0f314
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "f3c6d9e1a425"
down_revision = "e2b5c8d0f314"
branch_labels = None
depends_on = None


def _json():
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def _timestamps():
    return [
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    ]


def upgrade() -> None:
    op.create_table(
        "managed_objects",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("dedupe_key", sa.String(64), nullable=True),
        sa.Column("backend", sa.String(16), nullable=False),
        sa.Column("intent_json", _json(), nullable=False),
        sa.Column("receipt_json", _json(), nullable=True),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("error_code", sa.String(80), nullable=True),
        sa.Column("retire_after", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        *_timestamps(),
        sa.CheckConstraint(
            "backend IN ('local', 's3')", name="ck_managed_objects_backend"
        ),
        sa.CheckConstraint(
            "state IN ('pending', 'ready', 'failed', 'retired', 'deleting', 'deleted')",
            name="ck_managed_objects_state",
        ),
        sa.CheckConstraint(
            "size_bytes >= 0 AND length(sha256) = 64",
            name="ck_managed_objects_identity",
        ),
        sa.UniqueConstraint("dedupe_key", name="uq_managed_objects_dedupe"),
    )
    op.create_index(
        "idx_managed_objects_retirement", "managed_objects", ["state", "retire_after"]
    )
    op.create_table(
        "managed_object_publications",
        sa.Column("operation_key", sa.String(200), primary_key=True),
        sa.Column(
            "object_id",
            sa.String(32),
            sa.ForeignKey("managed_objects.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("content_type", sa.String(120), nullable=False),
        sa.Column("state", sa.String(16), nullable=False),
        *_timestamps(),
        sa.CheckConstraint(
            "state IN ('pending', 'ready', 'failed', 'released')",
            name="ck_managed_object_publications_state",
        ),
    )
    op.create_index(
        "idx_managed_object_publications_object",
        "managed_object_publications",
        ["object_id", "state"],
    )
    op.create_table(
        "managed_object_references",
        sa.Column("owner_kind", sa.String(32), primary_key=True),
        sa.Column("owner_id", sa.String(120), primary_key=True),
        sa.Column("role", sa.String(120), primary_key=True),
        sa.Column(
            "object_id",
            sa.String(32),
            sa.ForeignKey("managed_objects.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.CheckConstraint(
            "owner_kind IN ('content_publication', 'user_avatar', 'podcast_review_audio', 'generated_image')",
            name="ck_managed_object_references_owner",
        ),
    )
    op.create_index(
        "idx_managed_object_references_object",
        "managed_object_references",
        ["object_id"],
    )


def downgrade() -> None:
    # This destroys internal receipt/recovery evidence. Production downgrade
    # requires coordinated DB+object recovery, not merely changing a default.
    op.drop_table("managed_object_references")
    op.drop_table("managed_object_publications")
    op.drop_table("managed_objects")
