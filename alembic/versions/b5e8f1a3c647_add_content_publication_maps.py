"""Add immutable typed resource and exact-unit delivery maps.

Revision ID: b5e8f1a3c647
Revises: a4d7e0f2b536
"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "b5e8f1a3c647"
down_revision = "a4d7e0f2b536"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "content_publications",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column(
            "source_item_id",
            sa.Integer,
            sa.ForeignKey("source_items.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("operation_key", sa.String(200), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("revision", sa.String(128), nullable=False),
        sa.Column("format_version", sa.Integer, nullable=False),
        sa.Column("build_fingerprint", sa.String(64), nullable=False),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column("activated_at", sa.DateTime(timezone=True)),
        sa.Column("retired_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint(
            "kind IN ('epub', 'pdf', 'comic', 'audiobook')",
            name="ck_content_publications_kind",
        ),
        sa.CheckConstraint(
            "state IN ('prepared', 'active', 'retired')",
            name="ck_content_publications_state",
        ),
        sa.CheckConstraint("format_version = 1", name="ck_content_publications_format"),
        sa.CheckConstraint(
            "length(fingerprint) = 64 AND length(build_fingerprint) = 64",
            name="ck_content_publications_fingerprints",
        ),
        sa.UniqueConstraint("operation_key", name="uq_content_publications_operation"),
    )
    op.create_index(
        "idx_content_publications_item",
        "content_publications",
        ["source_item_id", "state"],
    )
    op.create_index(
        "uq_content_publications_active_item",
        "content_publications",
        ["source_item_id"],
        unique=True,
        sqlite_where=sa.text("state = 'active'"),
        postgresql_where=sa.text("state = 'active'"),
    )
    op.create_table(
        "content_publication_resources",
        sa.Column(
            "publication_id",
            sa.String(32),
            sa.ForeignKey("content_publications.id", ondelete="RESTRICT"),
            primary_key=True,
        ),
        sa.Column("resource_key", sa.String(160), primary_key=True),
        sa.Column("role", sa.String(32), nullable=False),
        sa.Column(
            "object_id",
            sa.String(32),
            sa.ForeignKey("managed_objects.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("media_type", sa.String(120), nullable=False),
        sa.Column(
            "delivery_json",
            sa.JSON().with_variant(postgresql.JSONB(), "postgresql"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "role IN ('source', 'render_input', 'canonical', 'member_map', 'resource_manifest', 'package', 'parse_report', 'chapter', 'image', 'cover', 'audio', 'subtitle')",
            name="ck_content_publication_resources_role",
        ),
    )
    op.create_index(
        "idx_content_publication_resources_object",
        "content_publication_resources",
        ["object_id"],
    )
    op.create_table(
        "content_publication_units",
        sa.Column(
            "publication_id",
            sa.String(32),
            sa.ForeignKey("content_publications.id", ondelete="RESTRICT"),
            primary_key=True,
        ),
        sa.Column("source_id", sa.Text, primary_key=True),
        sa.Column("unit_index", sa.Integer, nullable=False),
        sa.Column("resource_key", sa.String(160), nullable=False),
        sa.ForeignKeyConstraint(
            ["publication_id", "resource_key"],
            [
                "content_publication_resources.publication_id",
                "content_publication_resources.resource_key",
            ],
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint(
            "publication_id", "unit_index", name="uq_content_publication_units_index"
        ),
        sa.CheckConstraint(
            "unit_index >= 0", name="ck_content_publication_units_index"
        ),
    )
    op.create_index(
        "idx_content_publication_units_source",
        "content_publication_units",
        ["source_id"],
    )


def downgrade() -> None:
    # Object receipts and content/learning IDs remain, but maps are required for
    # serving migrated content: coordinated restore is needed after cutover.
    op.drop_table("content_publication_units")
    op.drop_table("content_publication_resources")
    op.drop_table("content_publications")
