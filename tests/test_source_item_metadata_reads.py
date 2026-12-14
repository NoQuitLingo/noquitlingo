"""Read-contract regressions: metadata never materializes content payloads."""

from dataclasses import FrozenInstanceError
from datetime import timedelta

import pytest
from sqlalchemy import event, inspect, select
from sqlalchemy.orm import defer, undefer
from sqlalchemy.orm.attributes import NO_VALUE

from app.api.routers.learning import review
from app.core.datetime_utils import utc_now
from app.models.orm import ContentSource, LibraryEntry, SourceItem, SourceItemUnit
from app.services.content.core.cover_resource_service import (
    build_list_cover_url,
    build_shelf_cover_resource,
)
from app.services.content.reading.instance_library_access import (
    is_instance_library_reading_book,
    is_managed_upload_reading_book,
    source_item_detail,
)
from app.services.content.subscription import (
    library_collection_intent_service,
    source_subscription_service,
    source_summary_service,
)
from app.services.content.core.source_item_reads import (
    source_item_summary_columns,
    source_item_summary_from_row,
)
from app.services.content.subscription.source_summary_service import (
    get_local_source_library,
)
from app.services.learning.reading_review_service import get_due_reading_queue
from tests.review_test_factory import (
    readable_review_source,
    reading_review_item,
    sentence_review_item,
)


@pytest.fixture
def metadata_sql(db_engine):
    """Observe actual executed projections, including accidentally labelled JSON."""
    queries = []
    payloads = (
        SourceItem.__table__.c.detail_json,
        SourceItem.__table__.c.resources_json,
        SourceItemUnit.__table__.c.detail_json,
    )

    def record(_conn, _cursor, statement, _parameters, context, _many):
        if not statement.lstrip().upper().startswith("SELECT"):
            return
        columns = getattr(context.compiled.statement, "selected_columns", ())
        raw_payloads = {
            f"{payload.table.name}.{payload.name}"
            for column in columns
            for payload in payloads
            if getattr(column, "element", column).compare(payload)
        }
        queries.append((statement.lower(), raw_payloads))

    event.listen(db_engine.sync_engine, "before_cursor_execute", record)
    try:
        yield queries
    finally:
        event.remove(db_engine.sync_engine, "before_cursor_execute", record)


@pytest.mark.asyncio
async def test_summary_mapping_is_frozen_unambiguous_and_catalog_only(
    db_session, metadata_sql
):
    _source, book, unit = await readable_review_source(
        db_session, source_id="epub:summary:0", user_id="u1"
    )
    book.title = "Summary Book"
    book.capabilities_json = {"reading": "native"}
    book.detail_json = {
        "source_format": "epub",
        "index_status": "indexed",
        "local_book_id": "local-summary",
        "library_folder_key": "Fiction",
        "storage_mode": "managed",
        "cover": {"large_asset_key": "prepared-cover"},
        "aliases": {"unused": "x" * 100_000},
    }
    book.resources_json = {"unused": "x" * 100_000}
    await db_session.flush()
    metadata_sql.clear()
    row = (
        (
            await db_session.execute(
                select(
                    SourceItemUnit.id,
                    SourceItemUnit.title,
                    *source_item_summary_columns(),
                )
                .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
                .where(SourceItemUnit.id == unit.id)
            )
        )
        .mappings()
        .one()
    )
    summary = source_item_summary_from_row(row)

    assert row["title"] == "Chapter"
    assert summary.id == book.id
    assert summary.item_id == "epub:summary:0"
    assert summary.title == "Summary Book"
    assert summary.source_format == "epub"
    assert summary.index_status == "indexed"
    assert summary.local_book_id == "local-summary"
    assert summary.library_folder_key == "Fiction"
    assert summary.capabilities_json == {"reading": "native"}
    assert summary.catalog_metadata["storage_mode"] == "managed"
    assert "aliases" not in summary.catalog_metadata
    assert not hasattr(summary, "detail_json")
    assert not hasattr(summary, "resources_json")
    assert summary.cover.image_url == (
        f"/api/content/delivery/cover/{book.id}/cover-large?v={'a' * 64}"
    )
    assert summary.cover_image_url is None  # No thumbnail or payload cover.
    assert build_shelf_cover_resource(summary, include_cover=True) == summary.cover
    with pytest.raises(FrozenInstanceError):
        summary.title = "Not mutable"
    assert len(metadata_sql) == 1
    assert metadata_sql[0][1] == set()
    assert "detail_json" not in metadata_sql[0][0]
    assert "resources_json" not in metadata_sql[0][0]


@pytest.mark.asyncio
@pytest.mark.parametrize("has_thumbnail", [True, False])
async def test_summary_list_cover_prioritizes_thumbnail_then_payload(
    db_session, has_thumbnail
):
    _source, book, _unit = await readable_review_source(
        db_session, source_id="epub:list-cover:0", user_id="u1"
    )
    cover = {"large_asset_key": "large"}
    if has_thumbnail:
        cover["thumbnail_asset_key"] = "thumb"
    book.cover_url = "/payload-cover.jpg"
    book.detail_json = {
        "source_format": "epub",
        "storage_mode": "managed",
        "cover": cover,
    }
    await db_session.flush()
    row = (
        (
            await db_session.execute(
                select(*source_item_summary_columns()).where(SourceItem.id == book.id)
            )
        )
        .mappings()
        .one()
    )
    summary = source_item_summary_from_row(row)
    assert summary.cover.image_url != "/payload-cover.jpg"
    assert summary.cover_image_url == (
        f"/api/content/delivery/cover/{book.id}/cover-thumb?v={'a' * 64}"
        if has_thumbnail
        else "/payload-cover.jpg"
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "field,value",
    [
        (field, value)
        for field in ("source_format", "local_book_id", "index_status")
        for value in (123, True)
    ],
)
async def test_catalog_types_do_not_promote_malformed_metadata_to_books(
    db_session, field, value
):
    source, book, _unit = await readable_review_source(
        db_session, source_id="epub:metadata-types:0", user_id="u1"
    )
    source.detail_json = {"provider": "builtin_local"}
    book.capabilities_json = {"reading": "native"}
    book.detail_json = {
        "source_format": "epub",
        "local_book_id": "local-book",
        "index_status": "indexed",
        field: value,
    }
    await db_session.flush()
    row = (
        (
            await db_session.execute(
                select(*source_item_summary_columns()).where(SourceItem.id == book.id)
            )
        )
        .mappings()
        .one()
    )
    summary = source_item_summary_from_row(row)
    assert isinstance(row[f"source_item__{field}"], str), "Stored Text loses JSON type"
    assert type(summary.catalog_metadata[field]) is type(value)
    assert summary.catalog_metadata[field] == value
    assert getattr(summary, field) is None
    is_book = field == "index_status"
    assert is_instance_library_reading_book(source, summary) is is_book
    assert bool(summary.open_targets) is is_book

    shelf = await get_local_source_library(
        db_session,
        user_id="u1",
        source_id=source.source_id,
        items_limit=1,
        include_collections=False,
    )
    assert shelf.sources[0].item_count == int(is_book)
    assert len(shelf.sources[0].items) == int(is_book)
    home = await source_summary_service._build_content_source_summary(
        db_session, user_id="u1", collection="reading"
    )
    assert home.collections["reading"].count == int(is_book)
    books = await library_collection_intent_service._load_visible_books(
        db_session, user_id="u1", source=source
    )
    ids = await library_collection_intent_service._load_visible_book_ids(
        db_session, user_id="u1", source=source
    )
    assert [item.item_id for item in books] == ([book.item_id] if is_book else [])
    assert ids == ({book.item_id} if is_book else set())


@pytest.mark.asyncio
async def test_summary_preserves_string_whitespace_before_policy_normalization(
    db_session,
):
    source, book, _unit = await readable_review_source(
        db_session, source_id="epub:metadata-strings:0", user_id="u1"
    )
    book.capabilities_json = {"reading": "native"}
    metadata = {
        "source_format": " ePuB ",
        "local_book_id": " local-book ",
        "index_status": " indexed ",
    }
    book.detail_json = metadata
    await db_session.flush()
    row = (
        (
            await db_session.execute(
                select(*source_item_summary_columns()).where(SourceItem.id == book.id)
            )
        )
        .mappings()
        .one()
    )
    summary = source_item_summary_from_row(row)
    for field, value in metadata.items():
        assert getattr(summary, field) == value
    assert is_instance_library_reading_book(source, summary)
    assert summary.open_targets["reading"].query == {"book_id": book.item_id}


@pytest.mark.asyncio
async def test_unloaded_helpers_use_catalog_without_fetching_payload(
    db_session, metadata_sql
):
    source, book, _unit = await readable_review_source(
        db_session, source_id="epub:unloaded-helpers:0", user_id="u1"
    )
    book.detail_json = {
        "source_format": "epub",
        "local_book_id": "local-helper",
        "storage_mode": "managed",
        "cover": {"thumbnail_asset_key": "thumb"},
        "ingest_origin": "user_upload",
        "upload_asset_sha256": "c" * 64,
    }
    await db_session.flush()
    book_id = book.id
    # Detach the seeded full payload so the actual metadata-only ORM read is tested.
    db_session.expunge(book)
    loaded = await db_session.scalar(
        select(SourceItem)
        .where(SourceItem.id == book_id)
        .options(defer(SourceItem.detail_json, raiseload=True))
    )
    metadata_sql.clear()
    assert inspect(loaded).attrs.detail_json.loaded_value is NO_VALUE
    assert source_item_detail(loaded)["local_book_id"] == "local-helper"
    assert is_instance_library_reading_book(source, loaded)
    assert build_list_cover_url(loaded) == (
        f"/api/content/delivery/cover/{book_id}/cover-thumb?v={'a' * 64}"
    )
    assert not is_managed_upload_reading_book(loaded), (
        "The catalog cannot prove upload provenance"
    )
    assert inspect(loaded).attrs.detail_json.loaded_value is NO_VALUE
    db_session.expire(loaded, ["catalog_metadata_json"])
    assert source_item_detail(loaded) == {}
    assert build_shelf_cover_resource(loaded, include_cover=True) is None
    assert inspect(loaded).attrs.detail_json.loaded_value is NO_VALUE
    assert metadata_sql == []


@pytest.mark.asyncio
async def test_present_detail_wins_over_catalog_including_assigned_none(
    db_session, metadata_sql
):
    source, book, _unit = await readable_review_source(
        db_session, source_id="epub:present-helpers:0", user_id="u1"
    )
    book.detail_json = {
        "source_format": "epub",
        "local_book_id": "local-helper",
        "storage_mode": "managed",
        "cover": {"thumbnail_asset_key": "thumb"},
        "ingest_origin": "user_upload",
        "upload_asset_sha256": "c" * 64,
    }
    await db_session.flush()
    book_id = book.id
    db_session.expunge(book)
    loaded = await db_session.scalar(
        select(SourceItem)
        .where(SourceItem.id == book_id)
        .options(undefer(SourceItem.detail_json))
    )
    metadata_sql.clear()
    assert is_managed_upload_reading_book(loaded)
    assert build_shelf_cover_resource(loaded, include_cover=True).thumbnail_url
    old_catalog = loaded.catalog_metadata_json
    loaded.detail_json = {"source_format": "plain_text"}
    assert source_item_detail(loaded) == {"source_format": "plain_text"}
    assert not is_instance_library_reading_book(source, loaded)
    assert build_shelf_cover_resource(loaded, include_cover=True) is None
    loaded.detail_json = None
    assert source_item_detail(loaded) == {}
    assert not is_instance_library_reading_book(source, loaded)
    assert build_shelf_cover_resource(loaded, include_cover=True) is None
    assert loaded.catalog_metadata_json == old_catalog
    assert old_catalog["local_book_id"] == "local-helper"
    assert metadata_sql == []


@pytest.mark.asyncio
async def test_sentence_and_reading_queue_metadata_stays_payload_free(
    db_session, metadata_sql
):
    source_id = "epub:queue:0"
    _source, book, unit = await readable_review_source(
        db_session, source_id=source_id, user_id="u1"
    )
    book.title = "Current Book Title"
    book.cover_url = "data:image/jpeg;base64,unused"
    book.detail_json = {
        "source_format": "epub",
        "storage_mode": "managed",
        "cover": {"thumbnail_asset_key": "thumb", "large_asset_key": "large"},
        "unrelated": "x" * 100_000,
    }
    book.resources_json = {"unrelated": "x" * 100_000}
    unit.detail_json = {"unrelated": "x" * 100_000}
    now = utc_now()
    sentence = sentence_review_item(
        user_id="u1",
        source_id=source_id,
        sentence_index=0,
        sentence_text="Retained evidence.",
        due_at=now - timedelta(days=1),
    )
    reading = reading_review_item(
        user_id="u1",
        unit_source_id=source_id,
        title="Saved Chapter",
        due_at=now - timedelta(days=1),
        metadata_json={"total_sentences": 12},
    )
    db_session.add_all([sentence, reading])
    await db_session.flush()
    metadata_sql.clear()

    sentence_queue = await review.get_review_queue(db=db_session, user_id="u1")
    reading_queue, due, total = await get_due_reading_queue(
        db=db_session, user_id="u1", now=now
    )
    large = f"/api/content/delivery/cover/{book.id}/cover-large?v={'a' * 64}"
    thumb = f"/api/content/delivery/cover/{book.id}/cover-thumb?v={'a' * 64}"
    assert sentence_queue.items[0].source_title == "Current Book Title"
    assert sentence_queue.items[0].chapter_title == "Chapter"
    assert sentence_queue.items[0].cover_url == large
    assert due == total == 1
    assert reading_queue[0].subtitle == "Current Book Title"
    assert reading_queue[0].metadata == {
        "source_title": "Current Book Title",
        "total_sentences": 12,
        "image_url": large,
        "thumbnail_url": thumb,
    }
    assert metadata_sql
    assert all(not raw for _sql, raw in metadata_sql)
    assert all(
        "detail_json" not in sql and "resources_json" not in sql
        for sql, _raw in metadata_sql
    )


@pytest.mark.asyncio
async def test_book_navigation_restricts_stale_study_mode_for_unsupported_language(
    db_session,
):
    source, book, _ = await readable_review_source(
        db_session, source_id="epub:viaje:0", user_id="u1"
    )
    source.detail_json = {"provider": "builtin_local"}
    book.detail_json = {
        "source_format": "epub",
        "local_book_id": "viaje",
        "index_status": "indexed",
        "content_language": "es-MX",
    }
    book.capabilities_json = {"reading": "native", "sentence_study": "native"}
    await db_session.flush()

    shelf = await get_local_source_library(
        db_session, user_id="u1", source_id=source.source_id, include_collections=False
    )
    [item] = shelf.sources[0].items
    assert item.mode_capabilities == {
        "reading": "native",
        "sentence_study": "unsupported",
    }
    assert set(item.open_targets) == {"reading"}

    target = await source_subscription_service.get_source_item_for_user_or_raise(
        db_session, "u1", book.id
    )
    with pytest.raises(ValueError, match="Unsupported mode"):
        source_subscription_service.build_open_payload(
            target, source_subscription_service.LearningMode.SENTENCE_STUDY
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("search_query", [None, "target"])
async def test_shelf_profile_retains_resources_folder_state_and_open_targets(
    db_session, metadata_sql, search_query
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Books",
        status="active",
        detail_json={"provider": "builtin_local"},
    )
    db_session.add(source)
    await db_session.flush()
    book = SourceItem(
        source_db_id=source.id,
        item_id="target",
        title="Target Book",
        item_type="book",
        status="active",
        summary="Shelf summary",
        checksum="source-revision",
        active_epub_artifact_key="b" * 64,
        capabilities_json={"reading": "native", "sentence_study": "native"},
        resources_json={"parse_report": {"url": "/report", "size_bytes": 42}},
        detail_json={
            "local_book_id": "local-target",
            "source_format": "epub",
            "epub_filename": "target.epub",
            "storage_mode": "managed",
            "index_status": "indexed",
            "index_error": "retained diagnostic",
            "indexed_units": 7,
            "published_at": "2024-01-02",
            "library_root_kind": "books",
            "library_folder_key": "Fiction/Series",
            "library_rel_path": "Fiction/Series/target.epub",
            "original_parent_dirs": ["Fiction", "Series"],
            "cover": {"large_asset_key": "large", "thumbnail_asset_key": "thumb"},
            "alias_graph": "x" * 100_000,
        },
    )
    db_session.add(book)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id="u1", source_item_id=book.id))
    await db_session.flush()
    metadata_sql.clear()
    result = await get_local_source_library(
        db_session,
        user_id="u1",
        source_id=source.source_id,
        search_query=search_query,
        items_limit=1,
        include_collections=False,
    )
    shelf = result.sources[0]
    [item] = shelf.items
    assert shelf.item_count == 1
    assert item.item_id == "target"
    assert item.summary == "Shelf summary"
    assert item.content_revision == "b" * 64
    assert item.resources == {"parse_report": {"url": "/report", "size_bytes": 42}}
    assert item.library_folder.model_dump() == {
        "root_kind": "books",
        "folder_key": "Fiction/Series",
        "rel_path": "Fiction/Series/target.epub",
        "parent_dirs": ["Fiction", "Series"],
    }
    assert (item.index_status, item.index_error, item.indexed_units) == (
        "indexed",
        "retained diagnostic",
        7,
    )
    assert item.source_format == "epub"
    assert item.published_at == "2024-01-02"
    assert item.cover.image_url == (
        f"/api/content/delivery/cover/{book.id}/cover-large?v={'b' * 64}"
    )
    assert set(item.open_targets) == {"reading", "sentence_study"}
    assert item.open_targets["reading"].path == "/reading"
    assert item.open_targets["reading"].query == {"book_id": "target.epub"}
    assert item.open_targets["reading"].document_revision == "b" * 64
    assert metadata_sql
    assert all(raw <= {"source_items.resources_json"} for _sql, raw in metadata_sql), (
        "Shelf may explicitly select resources, never full item/unit detail"
    )
    assert any("source_items.resources_json" in raw for _sql, raw in metadata_sql)
