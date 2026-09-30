"""Synthetic multi-owner inventory shared by SQLite and PostgreSQL rehearsals."""

from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.db import Base
from app.models.auth.user_orm import User
from app.models.content.content_orm import (
    ContentSource,
    SourceItem,
    SourceItemUnit,
    UserLibraryCollection,
)
from app.models.content.content_upload_orm import ContentUploadAsset, ContentUploadClaim
from app.models.learning.learning_orm import ContentProgressCursor

TABLES = (
    "managed_objects",
    "users",
    "content_sources",
    "source_items",
    "library_entries",
    "source_item_units",
    "content_upload_assets",
    "content_upload_claims",
    "content_progress_cursors",
    "user_library_collections",
)
ELIGIBLE_IDS = {11, 12, 21, 31}


async def seed_inventory(engine):
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda sync: Base.metadata.create_all(
                sync, tables=[Base.metadata.tables[name] for name in TABLES]
            )
        )
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with sessions() as db:
        db.add_all(
            [
                User(
                    id=1,
                    email="one@example.invalid",
                    hashed_password="fixture",
                    role="admin",
                ),
                User(id=2, email="two@example.invalid", hashed_password="fixture"),
                User(
                    id=3,
                    email="disabled@example.invalid",
                    hashed_password="fixture",
                    is_active=False,
                ),
            ]
        )
        db.add_all(
            [
                ContentSource(
                    id=1,
                    source_id="builtin:reading:local",
                    source_type="reading",
                    title="Reading",
                ),
                ContentSource(
                    id=2,
                    source_id="builtin:audiobook:local",
                    source_type="audiobook",
                    title="Audio",
                ),
                ContentSource(
                    id=3,
                    source_id="builtin:visual-reading:local",
                    source_type="visual-reading",
                    title="Comics",
                ),
                ContentSource(
                    id=4,
                    source_id="audiobook:rss:fixture",
                    source_type="audiobook",
                    title="RSS",
                ),
            ]
        )
        await db.flush()
        fixtures = [
            (
                11,
                1,
                "legacy-epub",
                "book",
                {"source_format": "epub", "local_book_id": "legacy-epub"},
            ),
            (12, 1, "legacy-pdf", "book", {"source_format": "pdf"}),
            (13, 1, "upload-provenance", "book", {"ingest_origin": "user_upload"}),
            (14, 1, "asset-linked", "book", {}),
            (
                15,
                1,
                "reserved-upload-path",
                "book",
                {"library_rel_path": "managed-uploads/aa/a/file.epub"},
            ),
            (
                16,
                1,
                "private-text",
                "book",
                {"source_format": "plain_text", "owner_user_id": "2"},
            ),
            (17, 1, "unexpected-kind", "unknown", {}),
            (21, 2, "operator-audio", "audiobook_book", {"book_id": "operator-audio"}),
            (22, 2, "managed-fixture", "audiobook_book", {}),
            (
                31,
                3,
                "operator-comic",
                "comic_book",
                {"document_revision": "revision-1"},
            ),
            (41, 4, "rss-book", "audiobook_book", {}),
        ]
        for item_id, source, identity, kind, detail in fixtures:
            db.add(
                SourceItem(
                    id=item_id,
                    source_db_id=source,
                    item_id=identity,
                    title="Private fixture title",
                    item_type=kind,
                    detail_json=detail,
                    checksum="exact-revision",
                    status="inactive" if item_id == 12 else "active",
                )
            )
        await db.flush()
        db.add(
            ContentUploadAsset(
                id="asset",
                sha256="a" * 64,
                format="epub",
                media_type="application/epub+zip",
                size_bytes=123,
                status="ready",
                source_item_id=14,
            )
        )
        await db.flush()
        db.add(
            ContentUploadClaim(
                id="claim",
                asset_id="asset",
                user_id="2",
                original_filename="private.epub",
            )
        )
        db.add(
            SourceItemUnit(
                id=111,
                source_item_id=11,
                source_id="epub:legacy-epub:0",
                source_type="epub",
                unit_index=0,
                title="Retained chapter",
                progress_unit="sentence",
                progress_total=50,
            )
        )
        for user_id in ("1", "2"):
            db.add(
                ContentProgressCursor(
                    user_id=user_id,
                    source_type="epub",
                    content_id="legacy-epub",
                    position_seconds=42.5,
                    locator={"sentence_index": 15},
                )
            )
            db.add(
                UserLibraryCollection(
                    user_id=user_id,
                    source_db_id=1,
                    source_id="builtin:reading:local",
                    collection_key="kept",
                    title="Retained",
                    match_rules_json={"item_ids": ["legacy-epub"]},
                )
            )
        await db.commit()
    return sessions


async def snapshot(engine, *, include_ownership=False):
    result = {}
    async with engine.connect() as conn:
        for table in TABLES:
            if table == "library_entries" and not include_ownership:
                continue
            order = "user_id, source_item_id" if table == "library_entries" else "id"
            rows = [
                dict(row)
                for row in (
                    await conn.execute(
                        text(f'SELECT * FROM "{table}" ORDER BY {order}')
                    )
                ).mappings()
            ]
            if table == "source_items" and not include_ownership:
                for row in rows:
                    row.pop("owner_user_id", None)  # historical revision-10 fixtures
            result[table] = rows
    return result
