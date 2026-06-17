import pytest
from fastapi import HTTPException

from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.index import content_index_query_service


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

    with pytest.raises(HTTPException) as exc_info:
        await content_index_query_service.resolve_indexed_epub_filename(
            db_session,
            user_id="user-a",
            item_reference="drm-book",
        )

    assert exc_info.value.status_code == 422
    assert exc_info.value.detail["message"] == "Local book conversion failed"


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

    with pytest.raises(HTTPException) as exc_info:
        await content_index_query_service.resolve_indexed_epub_filename(
            db_session,
            user_id="user-a",
            item_reference="failed-book",
        )

    assert exc_info.value.status_code == 422
    assert exc_info.value.detail["message"] == "Local book conversion failed"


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

    with pytest.raises(HTTPException) as exc_info:
        await content_index_query_service.list_indexed_units(
            db_session,
            user_id="user-a",
            source_type="epub",
            item_id="failed-book",
        )

    assert exc_info.value.status_code == 422
    assert exc_info.value.detail["message"] == "Local book conversion failed"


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

    resolved = await content_index_query_service.resolve_indexed_epub_filename(
        db_session,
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

    with pytest.raises(HTTPException) as exc_info:
        await content_index_query_service.list_indexed_units(
            db_session,
            user_id="user-a",
            source_type="epub",
            item_id="legacy-book",
        )

    assert exc_info.value.status_code == 404
    assert "not ready" in str(exc_info.value.detail).lower()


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

    with pytest.raises(HTTPException) as exc_info:
        await content_index_query_service.list_indexed_units(
            db_session,
            user_id="user-a",
            source_type="epub",
            item_id="huge-book",
        )

    assert exc_info.value.status_code == 404
    assert "not ready" in str(exc_info.value.detail).lower()
