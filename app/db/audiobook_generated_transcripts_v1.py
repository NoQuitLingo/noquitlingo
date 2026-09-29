"""Frozen exact-recording generation evidence; no inferred historical reuse."""

import sqlalchemy as sa

_TABLE = "audiobook_generated_transcripts"


def upgrade_audiobook_generated_transcripts_v1(connection):
    metadata = sa.MetaData()
    # Resolve the existing document FK without importing the evolving runtime ORM.
    sa.Table("audiobook_transcript_documents", metadata, autoload_with=connection)
    sa.Table(
        _TABLE,
        metadata,
        sa.Column("audio_sha256", sa.String(64), primary_key=True),
        sa.Column("audio_size", sa.BigInteger, primary_key=True),
        sa.Column("coverage_kind", sa.String(24), primary_key=True),
        sa.Column("language", sa.String(35), primary_key=True),
        sa.Column("generation_profile", sa.String(64), primary_key=True),
        sa.Column(
            "document_id",
            sa.String(64),
            sa.ForeignKey("audiobook_transcript_documents.id", ondelete="RESTRICT"),
            primary_key=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.CheckConstraint("length(audio_sha256) = 64", name="ck_agt_audio_digest"),
        sa.CheckConstraint("audio_size > 0", name="ck_agt_audio_size"),
        sa.CheckConstraint("coverage_kind = 'whole_recording'", name="ck_agt_coverage"),
        sa.CheckConstraint("length(language) BETWEEN 1 AND 35", name="ck_agt_language"),
        sa.CheckConstraint("length(generation_profile) = 64", name="ck_agt_profile"),
    ).create(connection, checkfirst=True)


def downgrade_audiobook_generated_transcripts_v1(connection):
    if connection.scalar(sa.text(f"SELECT count(*) FROM {_TABLE}")):
        raise RuntimeError(
            "Retain generated transcript evidence through coordinated backup recovery"
        )
    sa.Table(_TABLE, sa.MetaData(), autoload_with=connection).drop(connection)
