"""Frozen normalized-transcript substrate, shared by Alembic and Desktop.

This preserves legacy publication IDs, revisions, paths and times. It does not
read files, infer a user's transcript choice, or migrate subtitle semantics.
The separate domain conversion must populate normalized documents explicitly.
"""

from alembic.migration import MigrationContext
from alembic.operations import Operations
import sqlalchemy as sa

_DOCUMENTS = "audiobook_transcript_documents"
_PUBLICATIONS = "audiobook_prepared_transcripts"
_SELECTIONS = "audiobook_transcript_selections"
_SCOPE = ["id", "book_id", "track_id", "source_revision", "language"]


def _require_schema_owner(connection):
    if connection.dialect.name == "sqlite" and connection.scalar(
        sa.text("PRAGMA foreign_keys")
    ):
        raise RuntimeError(
            "Audiobook transcript conversion requires the exclusive SQLite schema owner"
        )


def _document_table(metadata):
    return sa.Table(
        _DOCUMENTS,
        metadata,
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("format_version", sa.Integer, nullable=False),
        sa.Column("content_json", sa.Text, nullable=False),
        sa.Column("segment_count", sa.Integer, nullable=False),
        sa.Column("size_bytes", sa.Integer, nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.CheckConstraint("length(id) = 64", name="ck_atd_digest"),
        sa.CheckConstraint("format_version = 1", name="ck_atd_format"),
        sa.CheckConstraint("segment_count >= 0", name="ck_atd_segments"),
        sa.CheckConstraint("size_bytes > 0", name="ck_atd_size"),
    )


def _selection_table(metadata):
    return sa.Table(
        _SELECTIONS,
        metadata,
        sa.Column("user_id", sa.Text, primary_key=True),
        sa.Column("book_id", sa.String(255), primary_key=True),
        sa.Column("track_id", sa.String(80), primary_key=True),
        sa.Column("source_revision", sa.String(64), primary_key=True),
        sa.Column("publication_id", sa.Text, nullable=False),
        sa.Column("language", sa.String(35), nullable=False),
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
        sa.ForeignKeyConstraint(
            ["publication_id", *_SCOPE[1:]],
            [f"{_PUBLICATIONS}.{name}" for name in _SCOPE],
            name="fk_ats_publication_scope",
            ondelete="RESTRICT",
        ),
    )


def upgrade_audiobook_transcripts_v1(connection):
    _require_schema_owner(connection)
    metadata = sa.MetaData()
    _document_table(metadata).create(connection, checkfirst=True)
    inspector = sa.inspect(connection)
    columns = {
        column["name"]: column for column in inspector.get_columns(_PUBLICATIONS)
    }
    uniques = {
        constraint["name"]
        for constraint in inspector.get_unique_constraints(_PUBLICATIONS)
    }
    checks = {
        constraint["name"]
        for constraint in inspector.get_check_constraints(_PUBLICATIONS)
    }
    foreign_keys = {
        constraint["name"] for constraint in inspector.get_foreign_keys(_PUBLICATIONS)
    }
    op = Operations(MigrationContext.configure(connection))
    # Fresh Desktop baselines already use current tables; existing stores need
    # this one explicit replacement. Never derive conversion from today's ORM.
    needs_change = (
        "document_id" not in columns
        or not columns["storage_key"]["nullable"]
        or getattr(columns["book_id"]["type"], "length", None) != 255
        or "uq_apt_selection_scope" not in uniques
        or "ck_apt_content_authority" not in checks
        or "fk_apt_document" not in foreign_keys
    )
    if needs_change:
        with op.batch_alter_table(_PUBLICATIONS) as batch:
            if "document_id" not in columns:
                batch.add_column(sa.Column("document_id", sa.String(64), nullable=True))
            if not columns["storage_key"]["nullable"]:
                batch.alter_column(
                    "storage_key", existing_type=sa.Text(), nullable=True
                )
            if getattr(columns["book_id"]["type"], "length", None) != 255:
                batch.alter_column(
                    "book_id",
                    existing_type=sa.String(80),
                    type_=sa.String(255),
                    existing_nullable=False,
                )
            if "uq_apt_selection_scope" not in uniques:
                batch.create_unique_constraint("uq_apt_selection_scope", _SCOPE)
            if "ck_apt_content_authority" not in checks:
                batch.create_check_constraint(
                    "ck_apt_content_authority",
                    "document_id IS NOT NULL OR storage_key IS NOT NULL",
                )
            if "fk_apt_document" not in foreign_keys:
                batch.create_foreign_key(
                    "fk_apt_document",
                    _DOCUMENTS,
                    ["document_id"],
                    ["id"],
                    ondelete="RESTRICT",
                )
    sa.Table(_PUBLICATIONS, metadata, autoload_with=connection)
    _selection_table(metadata).create(connection, checkfirst=True)


def downgrade_audiobook_transcripts_v1(connection):
    _require_schema_owner(connection)
    # All refusals precede DDL. A structural downgrade cannot erase a user's
    # stable choice, normalized text, or identities the old schema cannot hold.
    if (
        connection.scalar(sa.text(f"SELECT count(*) FROM {_SELECTIONS}"))
        or connection.scalar(sa.text(f"SELECT count(*) FROM {_DOCUMENTS}"))
        or connection.scalar(
            sa.text(
                f"SELECT count(*) FROM {_PUBLICATIONS} WHERE document_id IS NOT NULL OR storage_key IS NULL OR length(book_id) > 80"
            )
        )
    ):
        raise RuntimeError(
            "Normalized audiobook transcripts require coordinated backup recovery"
        )
    op = Operations(MigrationContext.configure(connection))
    op.drop_table(_SELECTIONS)
    with op.batch_alter_table(_PUBLICATIONS) as batch:
        batch.drop_constraint("fk_apt_document", type_="foreignkey")
        batch.drop_constraint("ck_apt_content_authority", type_="check")
        batch.drop_constraint("uq_apt_selection_scope", type_="unique")
        batch.drop_column("document_id")
        batch.alter_column("storage_key", existing_type=sa.Text(), nullable=False)
        batch.alter_column(
            "book_id",
            existing_type=sa.String(255),
            type_=sa.String(80),
            existing_nullable=False,
        )
    op.drop_table(_DOCUMENTS)
