"""Frozen operation-owned transcript transport scratch, not text authority."""

import sqlalchemy as sa

_TABLE = "audiobook_transcript_staging_parts"


def upgrade_audiobook_transcript_staging_v1(connection):
    sa.Table(
        _TABLE,
        sa.MetaData(),
        sa.Column("operation_key", sa.String(120), primary_key=True),
        sa.Column("document_id", sa.String(64), primary_key=True),
        sa.Column("part_index", sa.Integer, primary_key=True),
        sa.Column("content_text", sa.Text, nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.CheckConstraint(
            "length(operation_key) BETWEEN 1 AND 120", name="ck_atsp_operation"
        ),
        sa.CheckConstraint("length(document_id) = 64", name="ck_atsp_digest"),
        sa.CheckConstraint("part_index >= 0", name="ck_atsp_index"),
        sa.CheckConstraint(
            "length(content_text) BETWEEN 1 AND 65536", name="ck_atsp_content"
        ),
    ).create(connection, checkfirst=True)


def downgrade_audiobook_transcript_staging_v1(connection):
    if connection.scalar(sa.text(f"SELECT count(*) FROM {_TABLE}")):
        raise RuntimeError("Reconcile pending transcript preparation before downgrade")
    sa.Table(_TABLE, sa.MetaData(), autoload_with=connection).drop(connection)
