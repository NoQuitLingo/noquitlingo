import pytest
from fastapi import HTTPException

from sqlalchemy import select
from app.models.orm import ContentSource, LibraryEntry, SourceItem, SourceItemUnit
from app.services.content.index import content_index_query_service
from app.services.content.reading.epub_unit_migration import (
    EPUB_REFERENCE_MIGRATION_POLICY_VERSION,
)
from app.services.content.subscription import source_subscription_service
from tests.helpers.session_factories import borrowed_session_factory


async def _grant(db, item_id: str):
    item = await db.scalar(select(SourceItem.id).where(SourceItem.item_id == item_id))
    db.add(LibraryEntry(user_id="user-a", source_item_id=item, status="active"))
    await db.flush()


@pytest.mark.asyncio
async def test_resolve_indexed_epub_artifact_key_uses_database_active_pointer(
    db_session,
):
    source = ContentSource(
        source_id=content_index_query_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="local-book",
        title="Local Book",
        item_type="book",
        status="active",
        active_epub_artifact_key="a" * 64,
        detail_json={
            "indexed_epub_book_id": "stable-book",
            "local_book_id": "local-book",
            "source_format": "epub",
        },
    )
    db_session.add(item)
    await db_session.flush()

    await _grant(db_session, "local-book")
    assert (
        await content_index_query_service.resolve_indexed_epub_artifact_key(
            db_session,
            user_id="user-a",
            item_reference="stable-book",
        )
        == "a" * 64
    )

    item.active_epub_artifact_key = None
    await db_session.flush()
    assert (
        await content_index_query_service.resolve_indexed_epub_artifact_key(
            db_session,
            user_id="user-a",
            item_reference="local-book",
        )
        is None
    )


@pytest.mark.asyncio
async def test_resolve_current_epub_migration_blocker_is_terminal(db_session):
    source = ContentSource(
        source_id=content_index_query_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="blocked-book",
        title="Blocked Book",
        item_type="book",
        status="active",
        active_epub_artifact_key=None,
        detail_json={
            "indexed_epub_book_id": "stable-blocked-book",
            "local_book_id": "blocked-book",
            "source_format": "epub",
            "index_status": "migration_blocked",
            "index_error": "EPUB reference migration cannot commit",
            "epub_reference_migration_policy_version": EPUB_REFERENCE_MIGRATION_POLICY_VERSION,
        },
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:stable-blocked-book@u5:0",
            source_type="epub",
            unit_index=0,
            title="Legacy chapter",
            progress_unit="sentence",
            progress_total=10,
            status="active",
            indexed_generation=1,
            capabilities_json={},
            detail_json={},
        )
    )
    await db_session.flush()

    await _grant(db_session, "blocked-book")
    blocker = await content_index_query_service.resolve_indexed_epub_migration_blocker(
        db_session,
        user_id="user-a",
        item_reference="stable-blocked-book",
    )

    assert blocker == {
        "code": "epub_migration_blocked",
        "message": "This book's learning positions could not be migrated safely.",
        "item_id": "blocked-book",
        "index_status": "migration_blocked",
        "error": "EPUB reference migration cannot commit",
    }
    with pytest.raises(HTTPException) as exc_info:
        await content_index_query_service.list_indexed_units(
            db_session,
            user_id="user-a",
            source_type="epub",
            item_id="stable-blocked-book",
        )
    assert exc_info.value.status_code == 422
    assert exc_info.value.code == "epub.migration.blocked"
    assert exc_info.value.safe_params == {
        "index_status": "migration_blocked",
        "policy_version": None,
    }

    detail = dict(item.detail_json)
    detail["epub_reference_migration_policy_version"] = 2
    item.detail_json = detail
    await db_session.flush()

    assert (
        await content_index_query_service.resolve_indexed_epub_migration_blocker(
            db_session,
            user_id="user-a",
            item_reference="stable-blocked-book",
        )
        is None
    )
    stale_payload = await content_index_query_service.list_indexed_units(
        db_session,
        user_id="user-a",
        source_type="epub",
        item_id="stable-blocked-book",
    )
    assert [unit["source_id"] for unit in stale_payload["units"]] == [
        "epub:stable-blocked-book@u5:0"
    ]


@pytest.mark.asyncio
async def test_active_artifact_keeps_local_book_readable_during_failed_rebuild(
    db_session,
    monkeypatch,
):
    source = ContentSource(
        source_id=content_index_query_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="local-book",
        title="Local Book",
        item_type="book",
        status="active",
        active_epub_artifact_key="a" * 64,
        detail_json={
            "local_book_id": "library-record",
            "indexed_epub_book_id": "stable-book",
            "book_id": "legacy-book-id",
            "source_format": "epub",
            "epub_filename": "local-cache/local-book.epub",
            "filename": "legacy-filename.epub",
            "index_status": "failed",
            "index_error": "new candidate failed",
        },
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:stable-book@u7:0",
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=3,
            status="active",
            indexed_generation=1,
            capabilities_json={},
            detail_json={},
        )
    )
    await db_session.flush()

    await _grant(db_session, "local-book")

    async def _materialize(*_args, **_kwargs):
        return "local-cache/local-book.epub"

    monkeypatch.setattr(
        source_subscription_service,
        "materialize_local_book_epub_in_sessions",
        _materialize,
    )

    from app.services.content_providers.epub_provider import EpubProvider

    def _forbid_resolution(*_args, **_kwargs):
        raise AssertionError(
            "database-owned local-book ids must not scan provider files"
        )

    monkeypatch.setattr(EpubProvider, "resolve_filename", _forbid_resolution)

    assert (
        await content_index_query_service.resolve_indexed_epub_filename(
            borrowed_session_factory(db_session),
            user_id="user-a",
            item_reference="local-book",
        )
        == "local-cache/local-book.epub"
    )
    for item_reference in (
        "local-book",
        "library-record",
        "stable-book",
        "legacy-book-id",
        "local-cache/local-book.epub",
        "legacy-filename.epub",
    ):
        assert (
            await source_subscription_service.resolve_user_accessible_epub_filename(
                borrowed_session_factory(db_session),
                user_id="user-a",
                item_reference=item_reference,
            )
            == "local-cache/local-book.epub"
        )

    assert (
        await source_subscription_service.resolve_user_accessible_epub_filename(
            borrowed_session_factory(db_session),
            user_id="user-a",
            item_reference="unmatched-book-alias",
            source_id="epub:stable-book@u7:0",
        )
        == "local-cache/local-book.epub"
    )


@pytest.mark.asyncio
async def test_resolve_indexed_epub_filename_blocks_failed_local_book_with_cache(
    db_session,
):
    source = ContentSource(
        source_id=content_index_query_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=source.id,
            item_id="drm-book",
            title="DRM Book",
            item_type="book",
            status="active",
            detail_json={
                "local_book_id": "drm-book",
                "source_format": "azw3",
                "epub_filename": "local-cache/drm-book.epub",
                "index_status": "failed",
                "index_error": "ebook-convert failed: DRMError",
            },
        )
    )
    await db_session.flush()

    await _grant(db_session, "drm-book")
    with pytest.raises(HTTPException) as exc_info:
        await content_index_query_service.resolve_indexed_epub_filename(
            borrowed_session_factory(db_session),
            user_id="user-a",
            item_reference="drm-book",
        )

    assert exc_info.value.status_code == 422
    assert exc_info.value.code == "content.local.book.conversion.failed"


@pytest.mark.asyncio
async def test_resolve_indexed_epub_filename_blocks_failed_local_book_without_error(
    db_session,
):
    source = ContentSource(
        source_id=content_index_query_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=source.id,
            item_id="failed-book",
            title="Failed Book",
            item_type="book",
            status="active",
            detail_json={
                "local_book_id": "failed-book",
                "source_format": "azw3",
                "epub_filename": "local-cache/failed-book.epub",
                "index_status": "failed",
            },
        )
    )
    await db_session.flush()

    await _grant(db_session, "failed-book")
    with pytest.raises(HTTPException) as exc_info:
        await content_index_query_service.resolve_indexed_epub_filename(
            borrowed_session_factory(db_session),
            user_id="user-a",
            item_reference="failed-book",
        )

    assert exc_info.value.status_code == 422
    assert exc_info.value.code == "content.local.book.conversion.failed"


@pytest.mark.asyncio
async def test_list_indexed_units_blocks_failed_local_book_with_stale_units(
    db_session,
):
    source = ContentSource(
        source_id=content_index_query_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="failed-book",
        title="Failed Book",
        item_type="book",
        status="active",
        detail_json={
            "local_book_id": "failed-book",
            "source_format": "azw3",
            "epub_filename": "local-cache/failed-book.epub",
            "index_status": "failed",
        },
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:failed-book:0",
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=10,
            status="active",
            indexed_generation=1,
            capabilities_json={},
            detail_json={},
        )
    )
    await db_session.flush()

    await _grant(db_session, "failed-book")
    with pytest.raises(HTTPException) as exc_info:
        await content_index_query_service.list_indexed_units(
            db_session,
            user_id="user-a",
            source_type="epub",
            item_id="failed-book",
        )

    assert exc_info.value.status_code == 422
    assert exc_info.value.code == "content.local.book.conversion.failed"


@pytest.mark.asyncio
async def test_resolve_indexed_epub_filename_rejects_unverifiable_local_cache(
    db_session,
):
    source = ContentSource(
        source_id=content_index_query_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=source.id,
            item_id="legacy-book",
            title="Legacy Book",
            item_type="book",
            status="active",
            detail_json={"epub_filename": "local-cache/legacy-book.epub"},
        )
    )
    await db_session.flush()

    await _grant(db_session, "legacy-book")
    resolved = await content_index_query_service.resolve_indexed_epub_filename(
        borrowed_session_factory(db_session),
        user_id="user-a",
        item_reference="legacy-book",
    )

    assert resolved is None


@pytest.mark.asyncio
async def test_list_indexed_units_rejects_unverifiable_local_cache_with_stale_units(
    db_session,
):
    source = ContentSource(
        source_id=content_index_query_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="legacy-book",
        title="Legacy Book",
        item_type="book",
        status="active",
        detail_json={"epub_filename": "local-cache/legacy-book.epub"},
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:legacy-book:0",
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=10,
            status="active",
            indexed_generation=1,
            capabilities_json={},
            detail_json={},
        )
    )
    await db_session.flush()

    await _grant(db_session, "legacy-book")
    with pytest.raises(HTTPException) as exc_info:
        await content_index_query_service.list_indexed_units(
            db_session,
            user_id="user-a",
            source_type="epub",
            item_id="legacy-book",
        )

    assert exc_info.value.status_code == 404
    assert exc_info.value.detail == "Indexed content item not found"


@pytest.mark.asyncio
async def test_list_indexed_units_blocks_too_large_local_book_with_stale_units(
    db_session,
):
    source = ContentSource(
        source_id=content_index_query_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="huge-book",
        title="Huge Book",
        item_type="book",
        status="active",
        detail_json={
            "local_book_id": "huge-book",
            "source_format": "epub",
            "epub_filename": "local-cache/huge-book.epub",
            "index_status": "too_many_units",
        },
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:huge-book:0",
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=10,
            status="active",
            indexed_generation=1,
            capabilities_json={},
            detail_json={},
        )
    )
    await db_session.flush()

    await _grant(db_session, "huge-book")
    with pytest.raises(HTTPException) as exc_info:
        await content_index_query_service.list_indexed_units(
            db_session,
            user_id="user-a",
            source_type="epub",
            item_id="huge-book",
        )

    assert exc_info.value.status_code == 404
    assert "not ready" in str(exc_info.value.detail).lower()


@pytest.mark.asyncio
@pytest.mark.parametrize("tree", [False, True])
async def test_resolve_indexed_pdf_resource_uses_exact_item_lookup(
    db_session,
    monkeypatch,
    tree,
):
    revision = "sha256:" + "a" * 64
    policy = {
        "version": 2 if tree else 1,
        "mode": "verified_tree_direct" if tree else "verified_flat_direct",
        "page_count": 12,
    }
    if tree:
        policy["root"] = {
            "ref": [2, 0],
            "count": 12,
            "kids": [
                {
                    "ref": [3, 0],
                    "count": 12,
                    "kids": [
                        {"ref": [index + 4, 0], "count": 1} for index in range(12)
                    ],
                }
            ],
        }
    source = ContentSource(
        source_id=content_index_query_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local PDF Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="local-book-0123456789abcdef",
        title="Indexed PDF",
        item_type="book",
        checksum=revision,
        status="active",
        detail_json={
            "filename": "indexed.pdf",
            "local_book_id": "local-book-0123456789abcdef",
            "source_format": "pdf",
            "index_status": "indexed",
            "indexed_pdf_item_id": "local-book-0123456789abcdef",
            "indexed_pdf_revision": revision,
        },
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="pdf:local-book-0123456789abcdef:0",
            source_type="pdf",
            unit_index=0,
            title="Indexed PDF",
            progress_unit="page",
            progress_total=12,
            status="active",
            indexed_generation=1,
            capabilities_json={},
            detail_json={
                "document_revision": revision,
                "language_revision": revision,
                "content_language": "es",
                "page_count": 12,
                "pdf_load_policy": policy,
            },
        )
    )
    await db_session.flush()

    await _grant(db_session, item.item_id)
    alias_resource = await content_index_query_service.resolve_indexed_pdf_resource(
        db_session,
        user_id="user-a",
        item_reference="indexed.pdf",
    )
    assert alias_resource is not None
    assert alias_resource.document_revision == revision

    async def _forbid_full_catalog_scan(*_args, **_kwargs):
        raise AssertionError("exact PDF ids must not materialize the full library")

    monkeypatch.setattr(
        content_index_query_service,
        "_indexed_pdf_items",
        _forbid_full_catalog_scan,
    )

    resource = await content_index_query_service.resolve_indexed_pdf_resource(
        db_session,
        user_id="user-a",
        item_reference=item.item_id,
    )

    assert resource is not None
    assert resource.filename == "indexed.pdf"
    assert resource.document_revision == revision
    assert resource.content_language == "es"
    assert resource.page_count == 12
    assert resource.pdf_load_policy == policy
