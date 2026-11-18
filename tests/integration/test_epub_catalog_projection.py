"""Real PostgreSQL/SQLite catalog projection, JSON types and live admission."""

# ruff: noqa: F811 -- pytest injects imported fixture names

from datetime import datetime, timezone
import json

import pytest
import pytest_asyncio
import sqlalchemy as sa
from sqlalchemy import event, update

from app.db.source_item_catalog_v1 import (
    downgrade_source_item_catalog_v1,
    upgrade_source_item_catalog_v1,
)
from app.db.source_item_catalog_v2 import (
    downgrade_source_item_catalog_v2,
    upgrade_source_item_catalog_v2,
)
from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from app.models.orm import ContentSource, LibraryEntry, SourceItem, SourceItemUnit
from app.services.content.index.content_index_query_service import (
    list_indexed_epub_catalog,
    list_indexed_units,
)
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def catalog_database(library_database):
    engine, sessions = library_database
    async with engine.begin() as conn:
        for table in (
            ContentSource.__table__,
            SourceItem.__table__,
            SourceItemUnit.__table__,
            LibraryEntry.__table__,
        ):
            await conn.run_sync(table.create)
    async with sessions() as db:
        source = ContentSource(
            source_id="builtin:reading:local",
            source_type="reading",
            title="Books",
            status="active",
        )
        db.add(source)
        await db.commit()
        source_id = source.id
    return engine, sessions, source_id


@pytest.mark.asyncio
async def test_catalog_keeps_typed_metadata_covers_and_tied_order_without_large_json(
    catalog_database,
):
    engine, sessions, source_id = catalog_database
    timestamp = datetime(2026, 11, 1, tzinfo=timezone.utc)
    async with sessions() as db:
        older = SourceItem(
            source_db_id=source_id,
            item_id="older",
            item_type="book",
            title="Older",
            updated_at=timestamp,
            detail_json={
                "local_book_id": " older ",
                "source_format": " EPUB ",
                "epub_filename": " renamed.epub ",
                "filename": "fallback.epub",
            },
        )
        newer = SourceItem(
            source_db_id=source_id,
            item_id="newer",
            item_type="book",
            title="新しい Book",
            summary="Summary",
            size_bytes=1234,
            cover_url="https://example.test/cover.jpg",
            active_epub_artifact_key="a" * 64,
            updated_at=timestamp,
            detail_json={
                "local_book_id": "newer",
                "source_format": "epub",
                "filename": "newer.epub",
                "indexed_epub_book_id": "stable-newer",
                "index_status": "indexed",
                "author": {"names": ["作者", "Author"], "active": True},
                "lang": ["en", None, 4],
                "storage_mode": "managed",
                "document_revision": "revision",
                "cover": {"thumbnail_asset_key": "thumb.webp", "version": "v1"},
                "epub_parse_quality_status": None,
                "epub_parse_warning_count": False,
                "epub_unit_aliases": {"unused": "x" * 1024**2},
            },
        )
        db.add_all([older, newer])
        await db.flush()
        db.add_all(
            LibraryEntry(user_id="alice", source_item_id=item.id, status="active")
            for item in (older, newer)
        )
        db.add_all(
            SourceItemUnit(
                source_item_id=newer.id,
                source_id=f"epub:newer@u8:{index}",
                source_type="epub",
                unit_index=index,
                title=f"Chapter {index}",
                progress_unit="sentence",
                status=status,
            )
            for index, status in enumerate(("active", "active", "inactive"))
        )
        await db.commit()
        newer_id = newer.id

    statements = []

    def trace(_conn, _cursor, sql, _params, context, _many):
        if context.compiled is None:
            return
        statements.append(sql)
        assert not any(
            column is SourceItem.__table__.c.detail_json
            for column in context.compiled.statement.selected_columns
        )

    def forbid_hydration(_session, instance):
        assert not isinstance(instance, (SourceItem, ContentSource))

    async with sessions() as db:
        event.listen(engine.sync_engine, "before_cursor_execute", trace)
        event.listen(db.sync_session, "loaded_as_persistent", forbid_hydration)
        try:
            catalog = await list_indexed_epub_catalog(db, "alice")
        finally:
            event.remove(engine.sync_engine, "before_cursor_execute", trace)
            event.remove(db.sync_session, "loaded_as_persistent", forbid_hydration)

    assert catalog == [
        {
            "id": "newer",
            "filename": "newer.epub",
            "title": "新しい Book",
            "cover_url": "https://example.test/cover.jpg",
            "thumbnail_url": f"/api/content/delivery/cover/{newer_id}/cover-thumb?v={'a' * 64}",
            "summary": "Summary",
            "size_bytes": 1234,
            "article_count": 2,
            "author": {"names": ["作者", "Author"], "active": True},
            "lang": ["en", None, 4],
            "source_format": "epub",
            "indexed_epub_book_id": "stable-newer",
            "index_status": "indexed",
            "epub_parse_quality_status": None,
            "epub_parse_warning_count": False,
        },
        {
            "id": "older",
            "filename": "renamed.epub",
            "title": "Older",
            "cover_url": None,
            "thumbnail_url": None,
            "summary": None,
            "size_bytes": None,
            "article_count": 0,
            "author": None,
            "lang": None,
            "source_format": " EPUB ",
            "indexed_epub_book_id": None,
            "index_status": None,
            "epub_parse_quality_status": None,
            "epub_parse_warning_count": None,
        },
    ]
    assert catalog[0]["epub_parse_warning_count"] is False
    # The actual read must use the stored small projection on both databases,
    # keeping the cold alias graph out of SQL evaluation and Python hydration.
    assert len(statements) == 2
    assert "source_item_units" in statements[1]
    assert "source_items.catalog_metadata_json" in statements[0]
    assert "source_items.detail_json" not in statements[0]


@pytest.mark.asyncio
async def test_single_book_uses_canonical_identity_and_lightweight_unit_sql(
    catalog_database,
):
    engine, sessions, source_id = catalog_database
    async with sessions() as db:
        target = SourceItem(
            source_db_id=source_id,
            item_id="canonical",
            item_type="book",
            title="Target",
            active_epub_artifact_key="a" * 64,
            detail_json={
                "local_book_id": "canonical",
                "source_format": "epub",
                "filename": "target.epub",
                "book_id": "legacy-target",
                "toc": [{"title": "Part", "href": "part.xhtml"}],
                "epub_unit_aliases": {"unused": "x" * 100_000},
            },
        )
        collision = SourceItem(
            source_db_id=source_id,
            item_id="other",
            item_type="book",
            title="Alias collision",
            detail_json={
                "local_book_id": "other",
                "source_format": "epub",
                "filename": "canonical",
            },
        )
        db.add_all([target, collision])
        await db.flush()
        db.add_all(
            LibraryEntry(user_id="alice", source_item_id=item.id, status="active")
            for item in (target, collision)
        )
        db.add(
            SourceItemUnit(
                source_item_id=target.id,
                source_id="epub:target@u8:0",
                source_type="epub",
                unit_index=0,
                title="Chapter",
                preview="Preview",
                progress_unit="sentence",
                progress_total=3,
                detail_json={
                    "sentence_count": 3,
                    "document_spans": [{"body": "x" * 100_000}],
                },
            )
        )
        await db.commit()

    projections = []

    def trace(_conn, _cursor, _sql, _params, context, _many):
        if context.compiled is not None:
            columns = list(context.compiled.statement.selected_columns)
            projections.extend(columns)
            assert not any(
                column is SourceItem.__table__.c.detail_json
                or column is SourceItemUnit.__table__.c.detail_json
                for column in columns
            )

    def no_orm(_session, instance):
        assert not isinstance(instance, (SourceItem, SourceItemUnit, ContentSource))

    async with sessions() as db:
        event.listen(engine.sync_engine, "before_cursor_execute", trace)
        event.listen(db.sync_session, "loaded_as_persistent", no_orm)
        try:
            for reference in ("canonical", "legacy-target", "target.epub"):
                payload = await list_indexed_units(
                    db, "alice", "epub", reference, lightweight=True, limit=1
                )
                assert payload["item_id"] == "canonical"
                assert payload["toc"] == [{"title": "Part", "href": "part.xhtml"}]
                assert payload["total_units"] == 1
                assert payload["units"] == [
                    {
                        "index": 0,
                        "title": "Chapter",
                        "preview": "Preview",
                        "source_id": "epub:target@u8:0",
                        "source_type": "epub",
                        "sentence_count": 3,
                        "progress_total": 3,
                        "content_profile": None,
                        "progress_unit": "sentence",
                        "capabilities": {},
                    }
                ]
        finally:
            event.remove(engine.sync_engine, "before_cursor_execute", trace)
            event.remove(db.sync_session, "loaded_as_persistent", no_orm)
    assert projections


@pytest.mark.asyncio
async def test_catalog_skips_legacy_metadata_shapes_and_observes_withdrawal(
    catalog_database,
):
    _engine, sessions, source_id = catalog_database
    invalid_details = [
        None,
        [],
        [{"local_book_id": "nested", "source_format": "epub"}],
        "legacy",
        True,
        42,
        {},
        {"local_book_id": None, "source_format": "epub"},
        {"local_book_id": 42, "source_format": "epub"},
        {"local_book_id": " ", "source_format": "epub"},
        {"local_book_id": "book", "source_format": False},
    ]
    async with sessions() as db:
        valid = SourceItem(
            source_db_id=source_id,
            item_id="valid",
            title="Valid",
            item_type="book",
            detail_json={"local_book_id": "valid", "source_format": "epub"},
        )
        malformed = [
            SourceItem(
                source_db_id=source_id,
                item_id=f"legacy-{index}",
                title="Legacy",
                item_type="book",
                detail_json=detail,
            )
            for index, detail in enumerate(invalid_details)
        ]
        db.add_all([valid, *malformed])
        await db.flush()
        db.add_all(
            LibraryEntry(user_id="alice", source_item_id=item.id, status="active")
            for item in [valid, *malformed]
        )
        await db.commit()
        valid_id = valid.id

    async with sessions() as db:
        assert [
            item["id"] for item in await list_indexed_epub_catalog(db, "alice")
        ] == ["valid"]
        assert await list_indexed_epub_catalog(db, "bob") == []
        await db.execute(
            update(LibraryEntry)
            .where(LibraryEntry.source_item_id == valid_id)
            .values(
                status="removed",
                removed_at=datetime(2026, 11, 1, tzinfo=timezone.utc),
            )
        )
        await db.commit()
        assert await list_indexed_epub_catalog(db, "alice") == []


@pytest.mark.asyncio
async def test_catalog_projection_tracks_orm_core_and_sql_writes(catalog_database):
    engine, sessions, source_id = catalog_database
    expected = {
        "epub_filename": '书 "quoted" \\ file.epub',
        "filename": None,
        "local_book_id": "stable",
        "source_format": "epub",
        "indexed_epub_book_id": None,
        "index_status": None,
        "author": {"active": True, "names": ["作者", None]},
        "lang": ["en", False],
        "cover": {"width": 2**60, "has_image": False},
        "storage_mode": None,
        "document_revision": None,
        "epub_parse_quality_status": None,
        "epub_parse_warning_count": 2**60,
        "book_id": 321,
        "indexed_pdf_item_id": ["legacy", False],
        "text_hash": "stable-text-hash",
    }
    detail = {**expected, "unused_aliases": {"cold": "x" * 100_000}}
    for writer in ("orm", "core", "sql"):
        async with sessions() as db:
            values = {
                "source_db_id": source_id,
                "item_id": writer,
                "item_type": "book",
                "title": "Book",
                "detail_json": detail,
            }
            if writer == "orm":
                item = SourceItem(**values)
                db.add(item)
                await db.flush()
                item_id = item.id
            elif writer == "core":
                item_id = await db.scalar(
                    SourceItem.__table__.insert()
                    .values(**values)
                    .returning(SourceItem.id)
                )
            else:
                item_id = await db.scalar(
                    sa.text(
                        "INSERT INTO source_items (source_db_id, item_id, item_type, title, "
                        "detail_json, status, capabilities_json, resources_json) "
                        "VALUES (:source_db_id, :item_id, :item_type, :title, "
                        ":detail_json, 'active', '{}', '{}') RETURNING id"
                    ),
                    {**values, "detail_json": json.dumps(detail)},
                )
            assert (
                await db.scalar(
                    sa.select(SourceItem.catalog_metadata_json).where(
                        SourceItem.id == item_id
                    )
                )
                == expected
            )
            if writer == "orm":
                item.detail_json = {"author": False}
            elif writer == "core":
                await db.execute(
                    SourceItem.__table__.update()
                    .where(SourceItem.id == item_id)
                    .values(detail_json={"author": False})
                )
            else:
                await db.execute(
                    sa.text("UPDATE source_items SET detail_json=:detail WHERE id=:id"),
                    {"detail": '{"author":false}', "id": item_id},
                )
            await db.flush()
            projected = await db.scalar(
                sa.select(SourceItem.catalog_metadata_json).where(
                    SourceItem.id == item_id
                )
            )
            assert projected == {
                key: False if key == "author" else None for key in expected
            }
            assert projected["author"] is False
            await db.commit()
    # Generated writes do not require any application refresh or second UPDATE.
    async with engine.connect() as conn:
        assert (
            await conn.scalar(sa.select(sa.func.count()).select_from(SourceItem)) == 3
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("catalog_version", [1, 2])
async def test_catalog_migration_preserves_existing_generated_columns_and_children(
    catalog_database,
    catalog_version,
):
    engine, sessions, source_id = catalog_database
    async with engine.begin() as conn:
        await conn.run_sync(
            lambda c: SourceItemUnit.__table__.create(c, checkfirst=True)
        )
    async with sessions() as db:
        item = SourceItem(
            id=51,
            source_db_id=source_id,
            item_id="retained",
            title="Retained",
            item_type="book",
            detail_json={
                "source_format": "epub",
                "index_status": "indexed",
                "local_book_id": "retained",
                "library_folder_key": "shelf",
                "owner_user_id": "alice",
                "author": {"name": "作者", "active": True},
                "book_id": "legacy-book",
                "indexed_pdf_item_id": False,
                "text_hash": ["retained", 3],
                "epub_unit_aliases": {"old": "x" * 100_000},
            },
        )
        db.add(item)
        await db.flush()
        db.add_all(
            [
                LibraryEntry(user_id="alice", source_item_id=51, status="active"),
                SourceItemUnit(
                    id=61,
                    source_item_id=51,
                    source_id="epub:retained:0",
                    source_type="epub",
                    unit_index=0,
                    title="Chapter",
                    progress_unit="sentence",
                ),
            ]
        )
        await db.commit()
    old_columns = [
        c for c in SourceItem.__table__.columns if c.name != "catalog_metadata_json"
    ]
    async with engine.begin() as conn:
        # Physically restore revision 32, including its five generated columns.
        await conn.run_sync(downgrade_source_item_catalog_v1)
        original = (await conn.execute(sa.select(*old_columns))).all()
        children = (await conn.execute(sa.select(SourceItemUnit.__table__))).all()
        membership = (await conn.execute(sa.select(LibraryEntry.__table__))).all()
        indexes = await conn.run_sync(
            lambda c: sa.inspect(c).get_indexes("source_items")
        )
        constraints = await conn.run_sync(
            lambda c: sa.inspect(c).get_unique_constraints("source_items")
        )
    transaction = (
        sqlite_schema_transaction(engine)
        if engine.dialect.name == "sqlite"
        else engine.begin()
    )
    async with transaction as conn:
        await conn.run_sync(upgrade_source_item_catalog_v1)
        await conn.run_sync(upgrade_source_item_catalog_v1)
        if catalog_version == 2:
            await conn.run_sync(upgrade_source_item_catalog_v2)
            await conn.run_sync(upgrade_source_item_catalog_v2)
        assert (await conn.execute(sa.select(*old_columns))).all() == original
        assert (
            await conn.execute(sa.select(SourceItemUnit.__table__))
        ).all() == children
        assert (
            await conn.execute(sa.select(LibraryEntry.__table__))
        ).all() == membership
        assert (
            await conn.run_sync(lambda c: sa.inspect(c).get_indexes("source_items"))
            == indexes
        )
        assert (
            await conn.run_sync(
                lambda c: sa.inspect(c).get_unique_constraints("source_items")
            )
            == constraints
        )
        columns = await conn.run_sync(
            lambda c: sa.inspect(c).get_columns("source_items")
        )
        assert sum(bool(c.get("computed", {}).get("persisted")) for c in columns) == 6
        projected = await conn.scalar(sa.select(SourceItem.catalog_metadata_json))
        assert projected["author"] == {"name": "作者", "active": True}
        assert "epub_unit_aliases" not in projected
        if catalog_version == 2:
            assert projected["book_id"] == "legacy-book"
            assert projected["indexed_pdf_item_id"] is False
            assert projected["text_hash"] == ["retained", 3]
            await conn.run_sync(downgrade_source_item_catalog_v2)
            assert "book_id" not in await conn.scalar(
                sa.select(SourceItem.catalog_metadata_json)
            )
        await conn.run_sync(downgrade_source_item_catalog_v1)
        assert (await conn.execute(sa.select(*old_columns))).all() == original
        await conn.run_sync(upgrade_source_item_catalog_v1)
        if catalog_version == 2:
            await conn.run_sync(upgrade_source_item_catalog_v2)
        assert (
            await conn.scalar(sa.select(SourceItem.catalog_metadata_json)) == projected
        )
