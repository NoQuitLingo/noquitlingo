"""Nonempty e8b1c4d6f970 uploads plus retained index/membership/learning references.

The affected upload tables come from historical migrations, not today's ORM.
Unchanged neighboring tables only need their reference-bearing fixture columns.
"""

from datetime import UTC, datetime, timedelta
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
import sqlalchemy as sa


T0 = datetime(2026, 9, 1, tzinfo=UTC)
T1 = T0 + timedelta(days=1)
MIGRATION = "f9c2d5e7a081_add_comic_upload_domain.py"
KIND_CHECKS = {
    "ck_content_upload_assets_content_kind",
    "ck_content_upload_sessions_content_kind",
}


def load_migration(filename=MIGRATION):
    spec = spec_from_file_location(
        Path(filename).stem,
        Path(__file__).parents[2] / "alembic/versions" / filename,
    )
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def seed_prior(connection):
    metadata = sa.MetaData()
    items = sa.Table(
        "source_items",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("item_id", sa.Text, nullable=False, unique=True),
        sa.Column("status", sa.Text, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    units = sa.Table(
        "source_item_units",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column(
            "source_item_id", sa.Integer, sa.ForeignKey(items.c.id, ondelete="CASCADE")
        ),
        sa.Column("source_id", sa.Text, nullable=False, unique=True),
    )
    entries = sa.Table(
        "library_entries",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column(
            "source_item_id", sa.Integer, sa.ForeignKey(items.c.id, ondelete="CASCADE")
        ),
        sa.Column("status", sa.Text, nullable=False),
        sa.Column("removed_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("user_id", "source_item_id"),
    )
    progress = sa.Table(
        "content_progress_cursors",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("source_id", sa.Text, nullable=False),
        sa.Column("locator", sa.JSON, nullable=False),
        sa.Column("last_activity_at", sa.DateTime(timezone=True), nullable=False),
    )
    metadata.create_all(connection)
    with Operations.context(MigrationContext.configure(connection)):
        for filename in (
            "b8e1f4c6a920_add_content_upload_assets.py",
            "c9d2e5f7a031_add_audiobook_upload_sessions.py",
            "d7a0b3c5e869_private_upload_intent_and_domain_identity.py",
            "e8b1c4d6f970_upload_processing_identity.py",
        ):
            load_migration(filename).upgrade()
    metadata.reflect(connection)
    assets = metadata.tables["content_upload_assets"]
    claims = metadata.tables["content_upload_claims"]
    sessions = metadata.tables["content_upload_sessions"]
    files = metadata.tables["content_upload_session_files"]
    connection.execute(
        items.insert(),
        [
            dict(
                id=11,
                item_id="stable-reading",
                status="active",
                created_at=T0,
                updated_at=T1,
            ),
            dict(
                id=22,
                item_id="stable-audio",
                status="inactive",
                created_at=T0,
                updated_at=T1,
            ),
        ],
    )
    connection.execute(
        units.insert(),
        [
            dict(id=101, source_item_id=11, source_id="epub:stable-reading@u8:0"),
            dict(id=202, source_item_id=22, source_id="audiobook:stable-audio:0"),
        ],
    )
    connection.execute(
        assets.insert(),
        [
            dict(
                id="reading",
                sha256="a" * 64,
                content_kind="reading",
                format="epub",
                media_type="application/epub+zip",
                size_bytes=100,
                status="ready",
                storage_rel_path="retained/reading",
                source_item_id=11,
                processing_id="188cd6d3-6c27-465b-9b96-e630d31b8d50",
                created_at=T0,
                updated_at=T1,
            ),
            dict(
                id="audio",
                sha256="b" * 64,
                content_kind="audiobook",
                format="audiobook",
                media_type="application/zip",
                size_bytes=30,
                status="removed",
                storage_rel_path="retained/audio",
                source_item_id=22,
                processing_id=None,
                created_at=T0,
                updated_at=T1,
            ),
        ],
    )
    connection.execute(
        claims.insert(),
        [
            dict(
                id="reading-alice",
                asset_id="reading",
                user_id="alice",
                original_filename="private.epub",
                inclusion_pending=False,
                created_at=T0,
                updated_at=T1,
            ),
            dict(
                id="reading-bob",
                asset_id="reading",
                user_id="bob",
                original_filename="other.epub",
                inclusion_pending=True,
                created_at=T0,
                updated_at=T1,
            ),
            dict(
                id="audio-alice",
                asset_id="audio",
                user_id="alice",
                original_filename="private.zip",
                inclusion_pending=False,
                created_at=T0,
                updated_at=T1,
            ),
        ],
    )
    connection.execute(
        sessions.insert(),
        [
            dict(
                id="reading-linked",
                user_id="alice",
                content_kind="reading",
                input_kind="file",
                original_name="private.epub",
                status="linked",
                total_size_bytes=100,
                received_size_bytes=100,
                file_count=1,
                claim_id="reading-alice",
                expires_at=T1,
                created_at=T0,
                updated_at=T1,
            ),
            dict(
                id="audio-linked",
                user_id="alice",
                content_kind="audiobook",
                input_kind="folder",
                original_name="private folder",
                status="linked",
                total_size_bytes=30,
                received_size_bytes=30,
                file_count=2,
                claim_id="audio-alice",
                expires_at=T1,
                created_at=T0,
                updated_at=T1,
            ),
            dict(
                id="audio-receiving",
                user_id="bob",
                content_kind="audiobook",
                input_kind="zip",
                original_name="private.zip",
                status="receiving",
                total_size_bytes=64,
                received_size_bytes=7,
                file_count=1,
                claim_id=None,
                expires_at=T1,
                created_at=T0,
                updated_at=T1,
            ),
        ],
    )
    connection.execute(
        files.insert(),
        [
            dict(
                id="reading-file",
                session_id="reading-linked",
                ordinal=0,
                relative_path="private.epub",
                size_bytes=100,
                received_size_bytes=100,
                created_at=T0,
                updated_at=T1,
            ),
            dict(
                id="audio-file-1",
                session_id="audio-linked",
                ordinal=0,
                relative_path="Disc 1/01.mp3",
                size_bytes=10,
                received_size_bytes=10,
                created_at=T0,
                updated_at=T1,
            ),
            dict(
                id="audio-file-2",
                session_id="audio-linked",
                ordinal=1,
                relative_path="Disc 2/02.mp3",
                size_bytes=20,
                received_size_bytes=20,
                created_at=T0,
                updated_at=T1,
            ),
            dict(
                id="partial-file",
                session_id="audio-receiving",
                ordinal=0,
                relative_path="private.zip",
                size_bytes=64,
                received_size_bytes=7,
                created_at=T0,
                updated_at=T1,
            ),
        ],
    )
    connection.execute(
        entries.insert(),
        [
            dict(
                id=301,
                user_id="alice",
                source_item_id=11,
                status="removed",
                removed_at=T1,
                created_at=T0,
                updated_at=T1,
            ),
            dict(
                id=302,
                user_id="bob",
                source_item_id=11,
                status="active",
                removed_at=None,
                created_at=T0,
                updated_at=T0,
            ),
            dict(
                id=303,
                user_id="alice",
                source_item_id=22,
                status="removed",
                removed_at=T1,
                created_at=T0,
                updated_at=T1,
            ),
        ],
    )
    connection.execute(
        progress.insert(),
        [
            dict(
                id=401,
                user_id="alice",
                source_id="epub:stable-reading@u8:0",
                locator={"sentence_index": 17},
                last_activity_at=T0,
            ),
            dict(
                id=402,
                user_id="alice",
                source_id="audiobook:stable-audio:0",
                locator={"position_seconds": 42},
                last_activity_at=T1,
            ),
        ],
    )
    return metadata


def snapshot(connection, metadata):
    return {
        table.name: connection.execute(
            sa.select(table).order_by(*table.primary_key)
        ).all()
        for table in metadata.sorted_tables
    }


def schema_snapshot(connection, metadata, *, include_kind_checks=False):
    inspector = sa.inspect(connection)
    result = {}
    for table in metadata.sorted_tables:
        result[table.name] = {
            "columns": [
                (c["name"], str(c["type"]), c["nullable"], c["default"])
                for c in inspector.get_columns(table.name)
            ],
            "primary_key": inspector.get_pk_constraint(table.name),
            "indexes": sorted(
                inspector.get_indexes(table.name), key=lambda c: c["name"]
            ),
            "foreign_keys": sorted(
                inspector.get_foreign_keys(table.name), key=lambda c: c["name"] or ""
            ),
            "unique": sorted(
                inspector.get_unique_constraints(table.name),
                key=lambda c: c["name"] or "",
            ),
            "checks": sorted(
                [
                    c
                    for c in inspector.get_check_constraints(table.name)
                    if include_kind_checks or c["name"] not in KIND_CHECKS
                ],
                key=lambda c: c["name"],
            ),
        }
    return result
