from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import event, select

from app.models.content.continue_schemas import ContinueVisibilityCommand
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
    PodcastFeedSubscription,
    PodcastListeningSession,
    PodcastPlaybackContext,
    PodcastPlaylist,
    PodcastPlaylistItem,
)
from app.models.orm import (
    ContentProgress,
    ContentProgressCursor,
    ContentSource,
    LibraryEntry,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.core import continue_items_service
from app.services.content.core.continue_items_service import (
    _build_comic_continue_items,
    _build_pdf_continue_items,
    _build_podcast_continue_item,
    sort_continue_items,
)
from app.services.content.core.continue_visibility import apply_continue_visibility


def test_sort_continue_items_handles_mixed_offset_and_naive_iso_values():
    items = [
        {"id": "older-aware", "updated_at": "2026-04-13T08:59:00+00:00"},
        {"id": "newer-naive", "updated_at": "2026-04-13T09:00:00"},
    ]

    sorted_items = sort_continue_items(items)

    assert [item["id"] for item in sorted_items] == ["newer-naive", "older-aware"]


def _provider_boom(*_args, **_kwargs):
    raise AssertionError("provider scan must not run in continue path")


async def _seed_indexed_source_item(
    db_session,
    *,
    user_id,
    source_id="builtin:reading:local",
    source_type="reading",
    item_id="indexed-book.epub",
    title="Indexed Book",
    unit_source_id="epub:indexed-book:0",
    unit_source_type="epub",
    unit_index=0,
    unit_title="Indexed Chapter",
    progress_unit="sentence",
    progress_total=5,
    cover_url=None,
    checksum=None,
    detail_json=None,
    unit_detail_json=None,
    existing_source=None,
):
    source = existing_source or await db_session.scalar(
        select(ContentSource).where(ContentSource.source_id == source_id)
    )
    if source is None:
        source = ContentSource(
            source_id=source_id, source_type=source_type, title=title, status="active"
        )
        db_session.add(source)
        await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id=item_id,
        title=title,
        item_type=(
            "comic_book"
            if unit_source_type == "comic"
            else "book"
            if source_type == "reading"
            else f"{source_type}_book"
        ),
        status="active",
        cover_url=cover_url,
        checksum=checksum,
        detail_json=detail_json or {},
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id=user_id, source_item_id=item.id))
    unit = SourceItemUnit(
        source_item_id=item.id,
        source_id=unit_source_id,
        source_type=unit_source_type,
        unit_index=unit_index,
        title=unit_title,
        progress_unit=progress_unit,
        progress_total=progress_total,
        content_profile="prose",
        status="active",
        detail_json=unit_detail_json or {},
    )
    db_session.add(unit)
    await db_session.flush()
    return item, unit


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("kind", "collection"),
    [("pdf", "reading"), ("comic", "visual-reading"), ("audiobook", "audiobook")],
)
async def test_dismissing_a_card_keeps_its_saved_position_until_new_activity(
    db_session, kind, collection
):
    user_id = "resume_reader"
    revision = "sha256:" + "a" * 64
    card_id = f"{kind}:sample"
    audio = kind == "audiobook"
    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        source_id=f"builtin:{collection}:local",
        source_type=collection,
        item_id="sample",
        unit_source_type=kind,
        unit_source_id=f"{card_id}:0",
        progress_unit="time" if audio else "page",
        progress_total=10,
        checksum=revision,
        detail_json={"document_revision": revision, "indexed_pdf_revision": revision},
        unit_detail_json={"document_revision": revision},
    )
    activity = datetime(2025, 1, 1, tzinfo=UTC)
    progress = (
        ContentProgressCursor(
            user_id=user_id,
            source_type=kind,
            content_id="sample",
            track_index=0,
            last_mode="casual",
            position_seconds=3,
            duration_seconds=10,
            last_activity_at=activity,
        )
        if audio
        else ContentProgress(
            user_id=user_id,
            source_type=kind,
            source_id=f"{card_id}:0",
            anchor_kind="page",
            anchor_index=2,
            document_revision=revision,
            last_activity_at=activity,
        )
    )
    db_session.add(progress)
    await db_session.commit()
    build = continue_items_service.build_continue_items
    (card,) = await build(db_session, user_id)
    assert card["id"] == card_id
    await apply_continue_visibility(
        db_session,
        user_id,
        ContinueVisibilityCommand(
            operation_id="hide-sample",
            source_id=card_id,
            action="hide",
            activity_at=card["updated_at"],
        ),
    )
    assert await build(db_session, user_id) == []
    progress.last_activity_at = activity + timedelta(days=1)
    await db_session.commit()
    (resumed,) = await build(db_session, user_id)
    assert resumed["progress_percent"] == 30


@pytest.mark.asyncio
async def test_epub_continue_reads_unit_index_without_provider_scan(
    db_session, monkeypatch
):
    user_id = "epub_index_continue"
    source_id = "epub:indexed-book:0"
    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        unit_source_id=source_id,
        title="Indexed Book",
    )
    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="epub",
            source_id=source_id,
            anchor_kind="sentence",
            anchor_index=1,
            updated_at=datetime(2026, 5, 5, 9, 30, tzinfo=UTC),
        )
    )
    await db_session.flush()
    monkeypatch.setattr(
        continue_items_service, "EpubProvider", _provider_boom, raising=False
    )

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert len(items) == 1
    assert items[0]["title"] == "Indexed Book"
    assert items[0]["source_id"] == source_id
    assert items[0]["progress_percent"] == 40


@pytest.mark.asyncio
async def test_epub_continue_orders_by_user_activity_not_maintenance_time(
    db_session, monkeypatch
):
    user_id = "epub_activity_order"
    old_activity = datetime(2026, 5, 7, 8, 30, tzinfo=UTC)
    recent_activity = datetime(2026, 8, 23, 9, 15, tzinfo=UTC)
    maintenance_at = datetime(2026, 8, 24, 8, 8, tzinfo=UTC)

    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        item_id="WIRED_2026-03-02.epub",
        title="WIRED_2026-03-02",
        unit_source_id="epub:WIRED_2026-03-02@u8:0",
        progress_total=8,
    )
    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        item_id="recent.epub",
        title="Actually Recent",
        unit_source_id="epub:recent@u8:0",
        progress_total=8,
    )
    db_session.add_all(
        [
            ContentProgressCursor(
                user_id=user_id,
                source_type="epub",
                content_id="epub:WIRED_2026-03-02@u8:0",
                position_seconds=2,
                duration_seconds=8,
                is_finished=False,
                last_mode="reading",
                last_activity_at=old_activity,
                updated_at=maintenance_at,
            ),
            ContentProgressCursor(
                user_id=user_id,
                source_type="epub",
                content_id="epub:recent@u8:0",
                position_seconds=2,
                duration_seconds=8,
                is_finished=False,
                last_mode="reading",
                last_activity_at=recent_activity,
                updated_at=recent_activity,
            ),
        ]
    )
    await db_session.commit()
    monkeypatch.setattr(
        continue_items_service, "EpubProvider", _provider_boom, raising=False
    )

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert [item["title"] for item in items] == [
        "Actually Recent",
        "WIRED_2026-03-02",
    ]
    assert [item["updated_at"] for item in items] == [
        recent_activity.isoformat(),
        old_activity.isoformat(),
    ]


@pytest.mark.asyncio
async def test_epub_completed_chapter_projects_atomic_handoff_to_next_unread(
    db_session,
    db_engine,
):
    user_id = "epub_next_chapter_handoff"
    current_source_id = "epub:handoff-book:0"
    next_source_id = "epub:handoff-book:1"
    item, _current_unit = await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        item_id="handoff-book.epub",
        title="Handoff Book",
        unit_source_id=current_source_id,
        unit_title="Arrival",
        progress_total=3,
    )
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=next_source_id,
            source_type="epub",
            unit_index=1,
            title="Departure",
            progress_unit="sentence",
            progress_total=4,
            content_profile="prose",
            status="active",
            detail_json={},
        )
    )
    completed_at = datetime(2026, 8, 15, 12, 0, tzinfo=UTC)
    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="epub",
            source_id=current_source_id,
            anchor_kind="sentence",
            anchor_index=2,
            updated_at=completed_at,
        )
    )
    db_session.add(
        ContentProgressCursor(
            user_id=user_id,
            source_type="epub",
            content_id=current_source_id,
            position_seconds=3,
            duration_seconds=3,
            is_finished=True,
            last_mode="reading",
            updated_at=completed_at,
        )
    )
    await db_session.commit()

    selected_columns = set()

    def observe_columns(_conn, cursor, _statement, _parameters, _context, _many):
        selected_columns.update(column[0] for column in cursor.description or ())

    event.listen(db_engine.sync_engine, "after_cursor_execute", observe_columns)
    try:
        items = await continue_items_service.build_continue_items(db_session, user_id)
    finally:
        event.remove(db_engine.sync_engine, "after_cursor_execute", observe_columns)
    assert {"detail_json", "detail_json_1", "resources_json"}.isdisjoint(
        selected_columns
    )

    assert items == [
        {
            "id": f"epub:{next_source_id}:reading:next-chapter",
            "source_type": "epub",
            "content_id": "handoff-book",
            "source_id": next_source_id,
            "mode": "reading",
            "title": "Handoff Book",
            "subtitle": "Next in Reading - Chapter 2: Departure",
            "chapter_title": "Departure",
            "cover_image_url": None,
            "progress_percent": 0,
            "updated_at": completed_at.isoformat(),
            "path": "/reading?source_id=epub%3Ahandoff-book%3A1",
            "source_collection_id": "reading",
            "source_card_id": "epub:handoff-book",
            "next_chapter_handoff": {
                "kind": "completed_to_next",
                "completed_source_id": current_source_id,
                "completed_unit_index": 0,
                "completed_chapter_title": "Arrival",
                "completed_subtitle": "Completed - Chapter 1: Arrival",
            },
        }
    ]


@pytest.mark.asyncio
async def test_epub_next_chapter_handoff_omits_finished_final_chapter(db_session):
    user_id = "epub_final_chapter"
    source_id = "epub:finished-book:0"
    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        item_id="finished-book.epub",
        title="Finished Book",
        unit_source_id=source_id,
        progress_total=3,
    )
    db_session.add(
        ContentProgressCursor(
            user_id=user_id,
            source_type="epub",
            content_id=source_id,
            position_seconds=3,
            duration_seconds=3,
            is_finished=True,
            last_mode="reading",
        )
    )
    await db_session.commit()

    items = await continue_items_service.build_continue_items(db_session, user_id)

    assert [entry for entry in items if entry["source_type"] == "epub"] == []


@pytest.mark.asyncio
async def test_epub_next_chapter_handoff_does_not_duplicate_active_book(
    db_session,
):
    user_id = "epub_active_next_chapter"
    current_source_id = "epub:active-handoff-book:0"
    next_source_id = "epub:active-handoff-book:1"
    item, _current_unit = await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        item_id="active-handoff-book.epub",
        title="Active Handoff Book",
        unit_source_id=current_source_id,
        progress_total=3,
    )
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=next_source_id,
            source_type="epub",
            unit_index=1,
            title="Already Started",
            progress_unit="sentence",
            progress_total=4,
            content_profile="prose",
            status="active",
            detail_json={},
        )
    )
    db_session.add_all(
        [
            ContentProgressCursor(
                user_id=user_id,
                source_type="epub",
                content_id=current_source_id,
                position_seconds=3,
                duration_seconds=3,
                is_finished=True,
                last_mode="reading",
            ),
            ContentProgressCursor(
                user_id=user_id,
                source_type="epub",
                content_id=next_source_id,
                position_seconds=1,
                duration_seconds=4,
                is_finished=False,
                last_mode="reading",
            ),
        ]
    )
    await db_session.commit()

    items = await continue_items_service.build_continue_items(db_session, user_id)

    epub_items = [entry for entry in items if entry["source_type"] == "epub"]
    assert len(epub_items) == 1
    assert epub_items[0]["source_id"] == next_source_id
    assert "next_chapter_handoff" not in epub_items[0]


@pytest.mark.asyncio
async def test_home_uses_current_progress_instead_of_stale_furthest_cursor(db_session):
    user_id = "resume-agreement"
    source_id = "epub:resume-book:0"
    await _seed_indexed_source_item(
        db_session, user_id=user_id, unit_source_id=source_id, progress_total=201
    )
    earlier = datetime(2026, 9, 14, 3, 4, 9, tzinfo=UTC)
    later = earlier + timedelta(seconds=15)
    db_session.add_all(
        [
            ContentProgressCursor(
                user_id=user_id,
                source_type="epub",
                content_id=source_id,
                position_seconds=11,
                duration_seconds=201,
                is_finished=False,
                last_mode="reading",
                last_activity_at=earlier,
            ),
            ContentProgress(
                user_id=user_id,
                source_type="epub",
                source_id=source_id,
                anchor_kind="sentence",
                anchor_index=2,
                is_completed=False,
                last_activity_at=later,
            ),
        ]
    )
    await db_session.commit()
    items = await continue_items_service._build_epub_continue_items(db_session, user_id)
    assert len(items) == 1
    assert items[0]["progress_percent"] == 1
    assert items[0]["updated_at"] == later.isoformat()


@pytest.mark.asyncio
async def test_epub_cursor_continue_prefers_local_book_thumbnail_cover(
    db_session, monkeypatch
):
    user_id = "epub_cursor_thumb_continue"
    source_id = "epub:thumb-book:0"
    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        item_id="thumb-book.epub",
        title="Thumb Book",
        unit_source_id=source_id,
        cover_url="/api/content/asset?source_id=local-book:thumb-book:0&path=cover",
        detail_json={
            "local_book_id": "thumb-book",
            "cover": {
                "thumbnail_asset_key": "local-book/thumb-book/v1-thumb.webp",
                "version": "v1",
            },
        },
    )
    db_session.add(
        ContentProgressCursor(
            user_id=user_id,
            source_type="epub",
            content_id=source_id,
            position_seconds=5,
            duration_seconds=20,
            is_finished=False,
            last_mode="reading",
        )
    )
    await db_session.commit()
    monkeypatch.setattr(
        continue_items_service, "EpubProvider", _provider_boom, raising=False
    )

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert len(items) == 1
    assert items[0]["cover_image_url"] == (
        "/api/content/asset?source_id=local-book:thumb-book:0&path=cover-thumb&v=v1"
    )


@pytest.mark.asyncio
async def test_epub_progress_continue_prefers_local_book_thumbnail_cover(
    db_session, monkeypatch
):
    user_id = "epub_progress_thumb_continue"
    source_id = "epub:progress-thumb-book:0"
    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        item_id="progress-thumb-book.epub",
        title="Progress Thumb Book",
        unit_source_id=source_id,
        progress_total=4,
        cover_url=(
            "/api/content/asset?source_id=local-book:progress-thumb-book:0&path=cover"
        ),
        detail_json={
            "local_book_id": "progress-thumb-book",
            "cover": {
                "thumbnail_asset_key": "local-book/progress-thumb-book/v2-thumb.webp",
                "version": "v2",
            },
        },
    )
    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="epub",
            source_id=source_id,
            anchor_kind="sentence",
            anchor_index=0,
        )
    )
    await db_session.commit()
    monkeypatch.setattr(
        continue_items_service, "EpubProvider", _provider_boom, raising=False
    )

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert len(items) == 1
    assert items[0]["cover_image_url"] == (
        "/api/content/asset?source_id=local-book:progress-thumb-book:0"
        "&path=cover-thumb&v=v2"
    )


@pytest.mark.asyncio
async def test_epub_continue_falls_back_to_original_cover_without_thumbnail(
    db_session, monkeypatch
):
    user_id = "epub_original_cover_continue"
    source_id = "epub:original-cover-book:0"
    original_cover_url = (
        "/api/content/asset?source_id=local-book:original-cover-book:0&path=cover"
    )
    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        item_id="original-cover-book.epub",
        title="Original Cover Book",
        unit_source_id=source_id,
        progress_total=4,
        cover_url=original_cover_url,
        detail_json={"local_book_id": "original-cover-book"},
    )
    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="epub",
            source_id=source_id,
            anchor_kind="sentence",
            anchor_index=0,
        )
    )
    await db_session.commit()
    monkeypatch.setattr(
        continue_items_service, "EpubProvider", _provider_boom, raising=False
    )

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert len(items) == 1
    assert items[0]["cover_image_url"] == original_cover_url


@pytest.mark.asyncio
async def test_comic_continue_reads_unit_index_without_provider_scan(
    db_session, monkeypatch
):
    user_id = "comic_index_continue"
    revision = "sha256:" + "a" * 64
    source_id = "comic:indexed-comic:0"
    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        source_id="builtin:visual-reading:local",
        source_type="visual-reading",
        item_id="indexed-comic",
        title="Indexed Comic",
        unit_source_id=source_id,
        unit_source_type="comic",
        progress_unit="page",
        progress_total=10,
        unit_detail_json={"document_revision": revision},
        cover_url="/comic.jpg",
        detail_json={"page_count": 10, "document_revision": revision},
    )
    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="comic",
            source_id=source_id,
            document_revision=revision,
            anchor_kind="page",
            anchor_index=2,
            updated_at=datetime(2026, 5, 5, 9, 30, tzinfo=UTC),
        )
    )
    await db_session.flush()
    monkeypatch.setattr(
        continue_items_service, "ComicProvider", _provider_boom, raising=False
    )

    items = await _build_comic_continue_items(db_session, user_id)

    assert len(items) == 1
    assert items[0]["title"] == "Indexed Comic"
    assert items[0]["native_progress_label"] == "Page 3/10"


@pytest.mark.asyncio
async def test_audiobook_continue_reads_index_without_provider_scan(
    db_session, monkeypatch
):
    user_id = "audiobook_index_continue"
    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        source_id="builtin:audiobook:local",
        source_type="audiobook",
        item_id="audio-book",
        title="Indexed Audio",
        unit_source_id="audiobook:audio-book:1",
        unit_source_type="audiobook",
        progress_unit="time",
        progress_total=90,
        cover_url="/audio.jpg",
    )
    db_session.add(
        ContentProgressCursor(
            user_id=user_id,
            source_type="audiobook",
            content_id="audio-book",
            track_index=1,
            position_seconds=30,
            duration_seconds=90,
            is_finished=False,
            last_mode="timeline",
        )
    )
    await db_session.flush()
    monkeypatch.setattr(
        continue_items_service, "AudiobookProvider", _provider_boom, raising=False
    )

    item = await continue_items_service._build_audiobook_continue_item(
        db_session, user_id
    )

    assert item is not None
    assert item["title"] == "Indexed Audio"
    assert item["cover_image_url"] == "/audio.jpg"
    assert item["source_id"] == "audiobook:audio-book:1"
    assert item["progress_percent"] == 33
    assert item["path"] == "/player/audiobook/audio-book?track=1&origin=remote"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "remote_owner", [None, "device_local_audiobook_continue", "another-account"]
)
async def test_device_local_audiobook_continue_keeps_origin_without_remote_index(
    db_session,
    remote_owner,
):
    user_id = "device_local_audiobook_continue"
    if remote_owner:
        await _seed_indexed_source_item(
            db_session,
            user_id=remote_owner,
            source_id="builtin:audiobook:local",
            source_type="audiobook",
            item_id="desk-book",
            title="Unrelated server book",
            unit_source_id="audiobook:desk-book:2",
            unit_source_type="audiobook",
            unit_index=2,
        )
    db_session.add(
        ContentProgressCursor(
            user_id=user_id,
            source_type="audiobook",
            content_id="@device-local/desk-book",
            track_index=2,
            position_seconds=40,
            duration_seconds=100,
            is_finished=False,
            last_mode="casual",
            locator={
                "kind": "audio_time",
                "book_id": "desk-book",
                "content_origin": "local",
            },
        )
    )
    await db_session.flush()

    mobile_item = await continue_items_service._build_audiobook_continue_item(
        db_session,
        user_id,
    )
    item = await continue_items_service._build_audiobook_continue_item(
        db_session,
        user_id,
        include_device_local=True,
    )

    assert mobile_item is None
    assert item is not None
    assert item["content_id"] == "desk-book"
    assert item["source_card_id"] == "audiobook:local:desk-book"
    assert item["title"] == "Audiobook desk-book"
    assert item["cover_image_url"] is None
    assert item["path"] == "/audiobook/desk-book?track=2&origin=local"
    assert item["progress_percent"] == 40


@pytest.mark.asyncio
@pytest.mark.parametrize("cache_state", ["fresh", "stale"])
async def test_continue_rss_membership_cannot_be_replaced_by_a_library_entry(
    db_session, monkeypatch, cache_state
):
    from app.models.content.audiobook_orm import AudiobookFeed, AudiobookSubscription
    from app.api.routers.content_interfaces import content_continue as route

    class Cache:
        def __init__(self):
            self.values = {}

        async def get(self, key):
            return (
                (self.values[key], cache_state)
                if key in self.values
                else (None, "miss")
            )

        async def set(self, key, value, **kwargs):
            self.values[key] = value

        async def refresh_in_background(self, *args, **kwargs):
            pass

    monkeypatch.setattr(route, "swr_cache", Cache())
    item, _ = await _seed_indexed_source_item(
        db_session,
        user_id="u1",
        source_id="builtin:audiobook:rss",
        source_type="audiobook",
        item_id="rss-book",
        title="Subscribed edition",
        cover_url="/api/content/audiobook/books/rss-book/cover",
        unit_source_type="audiobook",
        unit_source_id="audiobook:rss-book:0",
    )
    # Match the feed importer, not the local audiobook_book indexer.
    item.item_type = "audiobook"
    feed = AudiobookFeed(
        source_item_id=item.id,
        canonical_url="https://example.com/book.xml",
        request_url="https://example.com/book.xml",
        canonical_identity="fixture",
        title="Edition",
        feed_revision="a" * 64,
    )
    db_session.add(feed)
    db_session.add(
        ContentProgressCursor(
            user_id="u1",
            source_type="audiobook",
            content_id="rss-book",
            position_seconds=5,
            duration_seconds=20,
        )
    )
    await db_session.commit()
    # Even an erroneous imported-entry row cannot substitute for RSS membership.
    assert (await route.get_continue_items(db=db_session, user_id="u1"))["items"] == []
    subscription = AudiobookSubscription(user_id="u1", feed_id=feed.id)
    db_session.add(subscription)
    await db_session.commit()
    for _ in range(2):
        items = (await route.get_continue_items(db=db_session, user_id="u1"))["items"]
        assert [(item["title"], item["cover_image_url"]) for item in items] == [
            ("Subscribed edition", None)
        ]
    await db_session.delete(subscription)
    await db_session.commit()
    assert (await route.get_continue_items(db=db_session, user_id="u1"))["items"] == []
    assert await db_session.scalar(select(ContentProgressCursor)) is not None


@pytest.mark.asyncio
async def test_epub_continue_offloads_catalog_and_article_parsing(
    db_session, monkeypatch
):
    user_id = "epub_continue_threadpool"
    source_id = "epub:threaded-book:0"
    threaded_calls = []

    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        item_id="threaded-book.epub",
        title="Threaded Book",
        unit_source_id=source_id,
        progress_total=3,
    )

    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="epub",
            source_id=source_id,
            anchor_kind="sentence",
            anchor_index=0,
        )
    )
    await db_session.commit()

    async def fake_run_in_threadpool(func, *args, **kwargs):
        threaded_calls.append(getattr(func, "__name__", repr(func)))
        return func(*args, **kwargs)

    monkeypatch.setattr(
        continue_items_service,
        "run_in_threadpool",
        fake_run_in_threadpool,
        raising=False,
    )
    monkeypatch.setattr(
        continue_items_service, "EpubProvider", _provider_boom, raising=False
    )

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert len(items) == 1
    assert items[0]["title"] == "Threaded Book"
    assert threaded_calls == []


@pytest.mark.asyncio
async def test_podcast_continue_skips_finished_progress_without_duration(db_session):
    feed = PodcastFeed(
        rss_url="https://example.com/finished-no-duration.xml",
        title="Finished Feed",
    )
    episode = PodcastEpisode(
        feed=feed,
        guid="finished-no-duration-guid",
        title="Finished Episode",
        audio_url="https://example.com/finished-no-duration.mp3",
        duration_seconds=None,
        transcript_status="none",
    )
    db_session.add(feed)
    db_session.add(episode)
    await db_session.flush()

    db_session.add(PodcastFeedSubscription(user_id="u1", feed_id=feed.id))
    db_session.add(
        PodcastEpisodeProgress(
            user_id="u1",
            episode_id=episode.id,
            position_seconds=42,
            duration_seconds=0,
            is_finished=True,
            last_mode="podcast_normal",
        )
    )
    await db_session.commit()

    item = await _build_podcast_continue_item(db_session, "u1")

    assert item is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("has_feed_artwork", "has_episode_artwork"),
    [(True, False), (True, True), (False, True), (False, False)],
)
async def test_podcast_continue_uses_cacheable_artwork_identity(
    db_session, has_feed_artwork, has_episode_artwork
):
    feed = PodcastFeed(
        rss_url="https://example.com/podcast-cover.xml",
        title="Cover Feed",
        image_url="https://cdn.example.com/feed-large.jpg"
        if has_feed_artwork
        else None,
    )
    episode = PodcastEpisode(
        feed=feed,
        guid="podcast-cover-guid",
        title="Cover Episode",
        image_url="https://cdn.example.com/episode.jpg"
        if has_episode_artwork
        else None,
        audio_url="https://cdn.example.com/cover.mp3",
        duration_seconds=1200,
        transcript_status="none",
    )
    db_session.add(feed)
    db_session.add(episode)
    await db_session.flush()

    db_session.add(PodcastFeedSubscription(user_id="u1", feed_id=feed.id))
    db_session.add(
        PodcastEpisodeProgress(
            user_id="u1",
            episode_id=episode.id,
            position_seconds=120,
            duration_seconds=1200,
            is_finished=False,
            last_mode="podcast_normal",
        )
    )
    await db_session.commit()

    item = await _build_podcast_continue_item(db_session, "u1")

    assert item is not None
    # Home must share the Library feed identity even if the episode advertises
    # artwork: that URL can fail and yield non-persistable feed fallback bytes.
    if has_feed_artwork:
        expected_cover = f"/api/podcast/feed/{feed.id}/artwork?variant=thumb"
    elif has_episode_artwork:
        expected_cover = f"/api/podcast/episode/{episode.id}/artwork?variant=thumb"
    else:
        expected_cover = None
    assert item["cover_image_url"] == expected_cover


@pytest.mark.asyncio
async def test_podcast_continue_marks_normal_playback_single_without_context(
    db_session,
):
    feed = PodcastFeed(
        rss_url="https://example.com/single-continue.xml",
        title="Single Continue Feed",
    )
    episode = PodcastEpisode(
        feed=feed,
        guid="single-continue-guid",
        title="Single Continue Episode",
        audio_url="https://example.com/single-continue.mp3",
        duration_seconds=600,
        transcript_status="none",
    )
    db_session.add(feed)
    db_session.add(episode)
    await db_session.flush()

    db_session.add(PodcastFeedSubscription(user_id="u1", feed_id=feed.id))
    db_session.add(
        PodcastEpisodeProgress(
            user_id="u1",
            episode_id=episode.id,
            position_seconds=120,
            duration_seconds=600,
            is_finished=False,
            last_mode="podcast_normal",
        )
    )
    await db_session.commit()

    item = await _build_podcast_continue_item(db_session, "u1")

    assert item is not None
    assert item["playback_mode"] == "single"
    assert item["path"] == (
        f"/podcast/feed/{feed.id}?resume_episode={episode.id}"
        f"&source_type=single&source_id={episode.id}"
        "&source_name=Single%20Continue%20Feed"
    )
    assert item.get("playlist_id") is None
    assert item.get("next_episode_id") is None


@pytest.mark.asyncio
async def test_podcast_continue_resumes_finished_intensive_replay_mid_track(db_session):
    feed = PodcastFeed(
        rss_url="https://example.com/intensive-replay.xml",
        title="Intensive Replay Feed",
    )
    episode = PodcastEpisode(
        feed=feed,
        guid="intensive-replay-guid",
        title="Intensive Replay Episode",
        audio_url="https://example.com/intensive-replay.mp3",
        duration_seconds=900,
        transcript_status="completed",
        transcript_segments=[
            {"text": "hello", "start_time": 0, "end_time": 2},
        ],
    )
    db_session.add_all([feed, episode])
    await db_session.flush()

    db_session.add(PodcastFeedSubscription(user_id="u1", feed_id=feed.id))
    db_session.add(
        PodcastEpisodeProgress(
            user_id="u1",
            episode_id=episode.id,
            position_seconds=312,
            duration_seconds=900,
            is_finished=True,
            last_mode="podcast_intensive",
        )
    )
    await db_session.commit()

    item = await _build_podcast_continue_item(db_session, "u1")

    assert item is not None
    assert item["mode"] == "podcast_intensive"
    assert item["is_finished"] is True
    assert item["position_seconds"] == pytest.approx(312)
    assert item["path"] == f"/player/podcast/{episode.id}?resume=1&autoplay=1"


@pytest.mark.asyncio
async def test_podcast_continue_prefers_newer_intensive_progress_over_old_context(
    db_session,
):
    normal_feed = PodcastFeed(
        rss_url="https://example.com/normal-context.xml",
        title="Normal Context Feed",
    )
    intensive_feed = PodcastFeed(
        rss_url="https://example.com/newer-intensive.xml",
        title="Newer Intensive Feed",
    )
    normal_episode = PodcastEpisode(
        feed=normal_feed,
        guid="normal-context-guid",
        title="Older Normal Episode",
        audio_url="https://example.com/normal-context.mp3",
        duration_seconds=600,
        transcript_status="none",
    )
    intensive_episode = PodcastEpisode(
        feed=intensive_feed,
        guid="newer-intensive-guid",
        title="Newer Intensive Episode",
        audio_url="https://example.com/newer-intensive.mp3",
        duration_seconds=1200,
        transcript_status="completed",
        transcript_segments=[
            {"text": "hello", "start_time": 0, "end_time": 2},
        ],
    )
    older = datetime(2026, 6, 19, 12, 0, tzinfo=UTC)
    newer = older + timedelta(days=1)
    db_session.add_all([normal_feed, intensive_feed, normal_episode, intensive_episode])
    await db_session.flush()

    db_session.add_all(
        [
            PodcastFeedSubscription(user_id="u1", feed_id=normal_feed.id),
            PodcastFeedSubscription(user_id="u1", feed_id=intensive_feed.id),
            PodcastPlaybackContext(
                user_id="u1",
                mode="channel",
                source_type="channel",
                source_id=str(normal_feed.id),
                current_episode_id=normal_episode.id,
                updated_at=older,
            ),
            PodcastEpisodeProgress(
                user_id="u1",
                episode_id=normal_episode.id,
                position_seconds=120,
                duration_seconds=600,
                is_finished=False,
                last_mode="podcast_normal",
                last_synced_at=older,
            ),
            PodcastEpisodeProgress(
                user_id="u1",
                episode_id=intensive_episode.id,
                position_seconds=185,
                duration_seconds=1200,
                is_finished=False,
                last_mode="podcast_intensive",
                last_synced_at=newer,
            ),
        ]
    )
    await db_session.commit()

    item = await _build_podcast_continue_item(db_session, "u1")

    assert item is not None
    assert item["content_id"] == str(intensive_episode.id)
    assert item["mode"] == "podcast_intensive"
    assert item["path"] == f"/player/podcast/{intensive_episode.id}?resume=1&autoplay=1"


@pytest.mark.asyncio
async def test_podcast_continue_fallback_uses_bounded_joined_candidate_query(
    db_session,
    db_engine,
):
    user_id = "podcast_continue_joined_candidates"
    unsubscribed_feed = PodcastFeed(
        rss_url="https://example.com/unsubscribed-continue.xml",
        title="Unsubscribed Feed",
    )
    subscribed_feed = PodcastFeed(
        rss_url="https://example.com/subscribed-continue.xml",
        title="Subscribed Feed",
    )
    unsubscribed_episode = PodcastEpisode(
        feed=unsubscribed_feed,
        guid="unsubscribed-candidate-guid",
        title="Unsubscribed Candidate",
        audio_url="https://example.com/unsubscribed.mp3",
        duration_seconds=600,
        transcript_status="none",
    )
    near_end_episode = PodcastEpisode(
        feed=subscribed_feed,
        guid="near-end-candidate-guid",
        title="Near End Candidate",
        audio_url="https://example.com/near-end.mp3",
        duration_seconds=600,
        transcript_status="none",
    )
    valid_episode = PodcastEpisode(
        feed=subscribed_feed,
        guid="valid-candidate-guid",
        title="Valid Candidate",
        audio_url="https://example.com/valid.mp3",
        duration_seconds=600,
        transcript_status="none",
    )
    db_session.add_all(
        [
            unsubscribed_feed,
            subscribed_feed,
            unsubscribed_episode,
            near_end_episode,
            valid_episode,
        ]
    )
    await db_session.flush()

    db_session.add(PodcastFeedSubscription(user_id=user_id, feed_id=subscribed_feed.id))
    db_session.add_all(
        [
            PodcastEpisodeProgress(
                user_id=user_id,
                episode_id=unsubscribed_episode.id,
                position_seconds=120,
                duration_seconds=600,
                is_finished=False,
                last_mode="podcast_normal",
                last_synced_at=datetime(2026, 6, 15, 12, 3, tzinfo=UTC),
            ),
            PodcastEpisodeProgress(
                user_id=user_id,
                episode_id=near_end_episode.id,
                position_seconds=599,
                duration_seconds=600,
                is_finished=False,
                last_mode="podcast_normal",
                last_synced_at=datetime(2026, 6, 15, 12, 2, tzinfo=UTC),
            ),
            PodcastEpisodeProgress(
                user_id=user_id,
                episode_id=valid_episode.id,
                position_seconds=120,
                duration_seconds=600,
                is_finished=False,
                last_mode="podcast_normal",
                last_synced_at=datetime(2026, 6, 15, 12, 1, tzinfo=UTC),
            ),
        ]
    )
    await db_session.commit()

    select_count = 0

    def count_selects(_conn, _cursor, statement, _parameters, _context, _executemany):
        nonlocal select_count
        if statement.lstrip().upper().startswith("SELECT"):
            select_count += 1

    event.listen(db_engine.sync_engine, "before_cursor_execute", count_selects)
    try:
        item = await _build_podcast_continue_item(db_session, user_id)
    finally:
        event.remove(db_engine.sync_engine, "before_cursor_execute", count_selects)

    assert item is not None
    assert item["content_id"] == str(valid_episode.id)
    assert select_count <= 3


@pytest.mark.asyncio
async def test_podcast_continue_includes_playlist_context_and_next_episode(
    db_session, db_engine
):
    feed = PodcastFeed(
        rss_url="https://example.com/queue-continue.xml",
        title="Queue Continue Feed",
    )
    current_episode = PodcastEpisode(
        feed=feed,
        guid="queue-current-guid",
        title="Queue Current Episode",
        audio_url="https://example.com/queue-current.mp3",
        duration_seconds=600,
        transcript_status="none",
    )
    next_episode = PodcastEpisode(
        feed=feed,
        guid="queue-next-guid",
        title="Queue Next Episode",
        audio_url="https://example.com/queue-next.mp3",
        duration_seconds=480,
        transcript_status="none",
    )
    playlist = PodcastPlaylist(
        id="pl_queue_continue",
        user_id="u1",
        name="Deep Listening",
    )
    db_session.add(feed)
    db_session.add(current_episode)
    db_session.add(next_episode)
    db_session.add(playlist)
    await db_session.flush()

    db_session.add(PodcastFeedSubscription(user_id="u1", feed_id=feed.id))
    db_session.add_all(
        [
            PodcastPlaylistItem(
                playlist_id=playlist.id,
                episode_id=current_episode.id,
                position=0,
            ),
            PodcastPlaylistItem(
                playlist_id=playlist.id,
                episode_id=next_episode.id,
                position=1,
            ),
        ]
    )
    db_session.add(
        PodcastPlaybackContext(
            user_id="u1",
            mode="playlist",
            playlist_id=playlist.id,
            source_type="playlist",
            source_id=playlist.id,
            current_episode_id=current_episode.id,
        )
    )
    db_session.add(
        PodcastEpisodeProgress(
            user_id="u1",
            episode_id=current_episode.id,
            position_seconds=120,
            duration_seconds=600,
            is_finished=False,
            last_mode="podcast_normal",
        )
    )
    await db_session.commit()

    selected_columns = set()

    def observe_columns(_conn, cursor, _statement, _parameters, _context, _many):
        selected_columns.update(column[0] for column in cursor.description or ())

    event.listen(db_engine.sync_engine, "after_cursor_execute", observe_columns)
    try:
        item = await _build_podcast_continue_item(db_session, "u1")
    finally:
        event.remove(db_engine.sync_engine, "after_cursor_execute", observe_columns)
    assert {"transcript_text", "transcript_segments"}.isdisjoint(selected_columns)

    assert item is not None
    assert item["playback_mode"] == "playlist"
    assert item["playback_source_type"] == "playlist"
    assert item["playback_source_id"] == playlist.id
    assert item["playback_source_name"] == "Deep Listening"
    assert item["playlist_id"] == playlist.id
    assert item["playlist_name"] == "Deep Listening"
    assert item["next_episode_id"] == next_episode.id
    assert item["next_episode_title"] == "Queue Next Episode"
    assert item["path"].startswith(
        f"/podcast/feed/{feed.id}?resume_episode={current_episode.id}"
    )
    assert "source_type=playlist" in item["path"]
    assert f"source_id={playlist.id}" in item["path"]


@pytest.mark.asyncio
async def test_podcast_continue_uses_active_context_for_replayed_finished_episode(
    db_session,
):
    feed = PodcastFeed(
        rss_url="https://example.com/replayed-finished.xml",
        title="Replay Feed",
    )
    old_episode = PodcastEpisode(
        feed=feed,
        guid="replay-old-guid",
        title="Old Continue Episode",
        audio_url="https://example.com/replay-old.mp3",
        duration_seconds=600,
        transcript_status="none",
    )
    replayed_episode = PodcastEpisode(
        feed=feed,
        guid="replay-current-guid",
        title="Replayed Finished Episode",
        audio_url="https://example.com/replay-current.mp3",
        duration_seconds=600,
        transcript_status="none",
    )
    playlist = PodcastPlaylist(
        id="pl_replayed_finished",
        user_id="u1",
        name="Replay Playlist",
    )
    now = datetime.now(UTC)
    db_session.add_all([feed, old_episode, replayed_episode, playlist])
    await db_session.flush()

    db_session.add(PodcastFeedSubscription(user_id="u1", feed_id=feed.id))
    db_session.add_all(
        [
            PodcastPlaylistItem(
                playlist_id=playlist.id,
                episode_id=replayed_episode.id,
                position=0,
            ),
            PodcastPlaybackContext(
                user_id="u1",
                mode="playlist",
                playlist_id=playlist.id,
                source_type="playlist",
                source_id=playlist.id,
                current_episode_id=replayed_episode.id,
                updated_at=now,
            ),
            PodcastListeningSession(
                user_id="u1",
                episode_id=replayed_episode.id,
                listening_mode="normal",
                tracking_version=2,
                session_token_hash="hash",
                started_at=now,
                last_server_ts=now,
                last_position_seconds=156,
                last_is_playing=False,
                last_playback_rate=1,
            ),
            PodcastEpisodeProgress(
                user_id="u1",
                episode_id=old_episode.id,
                position_seconds=120,
                duration_seconds=600,
                is_finished=False,
                last_mode="podcast_normal",
                last_synced_at=datetime(2026, 6, 2, 13, 0, tzinfo=UTC),
            ),
            PodcastEpisodeProgress(
                user_id="u1",
                episode_id=replayed_episode.id,
                position_seconds=156,
                duration_seconds=600,
                is_finished=True,
                last_mode="podcast_normal",
                last_synced_at=now,
            ),
        ]
    )
    await db_session.commit()

    item = await _build_podcast_continue_item(db_session, "u1")

    assert item is not None
    assert item["content_id"] == str(replayed_episode.id)
    assert item["playback_mode"] == "playlist"
    assert item["playlist_id"] == playlist.id


@pytest.mark.asyncio
async def test_epub_continue_uses_reading_mode_for_content_progress(
    db_session, monkeypatch
):
    user_id = "epub_continue_content_progress"
    source_id = "epub:fixed-book:0"

    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        item_id="fixed-book.epub",
        title="Fixed Book",
        unit_source_id=source_id,
        unit_title="Fixed Page",
        progress_unit="page",
        progress_total=2,
    )

    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="epub",
            source_id=source_id,
            anchor_kind="page",
            anchor_index=0,
        )
    )
    await db_session.commit()

    monkeypatch.setattr(
        continue_items_service, "EpubProvider", _provider_boom, raising=False
    )

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert len(items) == 1
    assert items[0]["mode"] == "reading"
    assert items[0]["subtitle"] == "Continue in Reading - Chapter 1: Fixed Page"
    assert items[0]["path"] == "/reading?source_id=epub%3Afixed-book%3A0"


@pytest.mark.asyncio
async def test_epub_continue_includes_chapter_title_when_available(
    db_session, monkeypatch
):
    user_id = "epub_continue_chapter_title"
    source_id = "epub:titled-book:1"

    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        item_id="titled-book.epub",
        title="The Titled Book",
        unit_source_id=source_id,
        unit_index=1,
        unit_title="A Scandal in Bohemia",
        progress_total=4,
    )

    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="epub",
            source_id=source_id,
            anchor_kind="sentence",
            anchor_index=0,
        )
    )
    await db_session.commit()

    monkeypatch.setattr(
        continue_items_service, "EpubProvider", _provider_boom, raising=False
    )

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert len(items) == 1
    assert items[0]["title"] == "The Titled Book"
    assert items[0]["chapter_title"] == "A Scandal in Bohemia"
    assert items[0]["subtitle"] == (
        "Continue in Reading - Chapter 2: A Scandal in Bohemia"
    )


@pytest.mark.asyncio
async def test_epub_continue_skips_cursor_finished_by_position(db_session, monkeypatch):
    user_id = "epub_continue_cursor_complete"
    source_id = "epub:complete-book:18"

    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        item_id="complete-book.epub",
        title="Complete Book",
        unit_source_id=source_id,
        unit_index=18,
        unit_title="Complete Chapter",
        progress_total=42,
    )

    db_session.add(
        ContentProgressCursor(
            user_id=user_id,
            source_type="epub",
            content_id=source_id,
            position_seconds=42,
            duration_seconds=42,
            is_finished=False,
            last_mode="reading",
        )
    )
    await db_session.commit()

    monkeypatch.setattr(
        continue_items_service, "EpubProvider", _provider_boom, raising=False
    )

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert items == []


@pytest.mark.asyncio
async def test_epub_continue_scans_past_filtered_recent_progress(
    db_session, monkeypatch
):
    user_id = "epub_continue_scan_filtered"
    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        item_id="valid-book.epub",
        title="Valid Book",
        unit_source_id="epub:valid-book:0",
        unit_title="Valid Chapter",
        progress_total=3,
    )
    progress_rows = [
        ("epub:missing-a:0", datetime(2026, 4, 30, 12, 3, tzinfo=UTC)),
        ("epub:missing-b:0", datetime(2026, 4, 30, 12, 2, tzinfo=UTC)),
        ("epub:missing-c:0", datetime(2026, 4, 30, 12, 1, tzinfo=UTC)),
        ("epub:valid-book:0", datetime(2026, 4, 30, 12, 0, tzinfo=UTC)),
    ]
    for source_id, updated_at in progress_rows:
        db_session.add(
            ContentProgress(
                user_id=user_id,
                source_type="epub",
                source_id=source_id,
                anchor_kind="sentence",
                anchor_index=0,
                updated_at=updated_at,
            )
        )
    await db_session.commit()

    monkeypatch.setattr(
        continue_items_service, "EpubProvider", _provider_boom, raising=False
    )

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert [item["source_id"] for item in items] == ["epub:valid-book:0"]


@pytest.mark.asyncio
@pytest.mark.parametrize("prepared_cover", [False, True])
async def test_comic_continue_item_uses_page_progress_and_visual_reading_path(
    db_session, monkeypatch, prepared_cover
):
    user_id = "comic_continue_user"
    source_id = "comic:comic-id:0"
    revision = "sha256:" + "a" * 64

    item, _ = await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        source_id="builtin:visual-reading:local",
        source_type="visual-reading",
        item_id="comic-id",
        title="Sample Comic",
        unit_source_id=source_id,
        unit_source_type="comic",
        progress_unit="page",
        progress_total=184,
        cover_url="/api/content/asset?source_id=comic:comic-id:0&path=pages/0",
        detail_json={
            "page_count": 184,
            "document_revision": revision,
            "storage_mode": "managed",
            "cover": {"thumbnail_asset_key": "cover-thumb"} if prepared_cover else {},
        },
        unit_detail_json={"document_revision": revision},
    )

    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="comic",
            source_id=source_id,
            document_revision=revision,
            anchor_kind="page",
            anchor_index=11,
            updated_at=datetime(2026, 5, 5, 9, 30, tzinfo=UTC),
        )
    )
    await db_session.commit()

    monkeypatch.setattr(
        continue_items_service, "ComicProvider", _provider_boom, raising=False
    )

    items = await _build_comic_continue_items(db_session, user_id)

    assert items == [
        {
            "id": "comic:comic-id",
            "source_type": "comic",
            "content_id": "comic-id",
            "source_id": source_id,
            "mode": "visual_reading",
            "title": "Sample Comic",
            "subtitle": "Resume Visual Reading - Page 12/184",
            "chapter_title": None,
            "cover_image_url": (
                f"/api/content/delivery/cover/{item.id}/cover-thumb?v=sha256%3A{'a' * 64}"
                if prepared_cover
                else "/api/content/asset?source_id=comic:comic-id:0&path=pages/0"
            ),
            "progress_percent": 7,
            "native_progress_label": "Page 12/184",
            "updated_at": "2026-05-05T09:30:00+00:00",
            "path": "/comic/comic-id",
            "source_collection_id": "visual-reading",
            "source_card_id": "comic:comic-id",
        }
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("prepared_cover", [False, True])
async def test_pdf_continue_item_uses_page_progress_and_pdf_path(
    db_session, prepared_cover
):
    user_id = "pdf_continue_user"
    source_id = "pdf:design-patterns:0"
    revision = "sha256:" + "a" * 64

    item, _ = await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        source_id="builtin:reading:local",
        source_type="reading",
        item_id="design-patterns",
        title="Design Patterns",
        unit_source_id=source_id,
        unit_source_type="pdf",
        progress_unit="page",
        progress_total=395,
        cover_url="/api/content/asset?source_id=pdf:design-patterns:0&path=pages/0",
        checksum=revision,
        detail_json={
            "source_format": "pdf",
            "page_count": 395,
            "indexed_pdf_revision": revision,
            "storage_mode": "managed",
            "cover": {"thumbnail_asset_key": "cover-thumb"} if prepared_cover else {},
        },
        unit_detail_json={"document_revision": revision},
    )

    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="pdf",
            source_id=source_id,
            document_revision=revision,
            anchor_kind="page",
            anchor_index=9,
            updated_at=datetime(2026, 5, 5, 10, 30, tzinfo=UTC),
        )
    )
    await db_session.commit()

    items = await _build_pdf_continue_items(db_session, user_id)

    assert items == [
        {
            "id": "pdf:design-patterns",
            "source_type": "pdf",
            "content_id": "design-patterns",
            "source_id": source_id,
            "mode": "visual_reading",
            "title": "Design Patterns",
            "subtitle": "Resume PDF - Page 10/395",
            "chapter_title": None,
            "cover_image_url": (
                f"/api/content/delivery/cover/{item.id}/cover-thumb?v=sha256%3A{'a' * 64}"
                if prepared_cover
                else "/api/content/asset?source_id=pdf:design-patterns:0&path=pages/0"
            ),
            "progress_percent": 3,
            "native_progress_label": "Page 10/395",
            "updated_at": "2026-05-05T10:30:00+00:00",
            "path": "/pdf/design-patterns",
            "source_collection_id": "reading",
            "source_card_id": "pdf:design-patterns:0",
        }
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "progress_revision",
    [None, "sha256:" + "b" * 64],
)
async def test_pdf_continue_hides_unversioned_or_stale_progress(
    db_session,
    progress_revision,
):
    user_id = f"pdf_stale_continue_{progress_revision or 'legacy'}"
    source_id = "pdf:revision-bound:0"
    active_revision = "sha256:" + "a" * 64
    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        source_id="builtin:reading:local",
        source_type="reading",
        item_id="revision-bound",
        title="Revision Bound PDF",
        unit_source_id=source_id,
        unit_source_type="pdf",
        progress_unit="page",
        progress_total=20,
        checksum=active_revision,
        detail_json={
            "source_format": "pdf",
            "indexed_pdf_revision": active_revision,
        },
        unit_detail_json={"document_revision": active_revision},
    )
    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="pdf",
            source_id=source_id,
            document_revision=progress_revision,
            anchor_kind="page",
            anchor_index=4,
        )
    )
    await db_session.commit()

    assert await _build_pdf_continue_items(db_session, user_id) == []


@pytest.mark.asyncio
async def test_comic_continue_skips_completed_page_progress(db_session, monkeypatch):
    user_id = "comic_continue_completed_user"
    source_id = "comic:completed-comic:0"
    revision = "sha256:" + "a" * 64

    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        source_id="builtin:visual-reading:local",
        source_type="visual-reading",
        item_id="completed-comic",
        title="bobby_make_believe",
        unit_source_id=source_id,
        unit_source_type="comic",
        progress_unit="page",
        progress_total=4,
        detail_json={"page_count": 4, "document_revision": revision},
        unit_detail_json={"document_revision": revision},
    )

    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="comic",
            source_id=source_id,
            document_revision=revision,
            anchor_kind="page",
            anchor_index=3,
            updated_at=datetime(2026, 5, 5, 9, 31, tzinfo=UTC),
        )
    )
    await db_session.commit()

    monkeypatch.setattr(
        continue_items_service, "ComicProvider", _provider_boom, raising=False
    )

    items = await _build_comic_continue_items(db_session, user_id)

    assert items == []


@pytest.mark.asyncio
async def test_comic_continue_skips_explicitly_completed_progress(
    db_session, monkeypatch
):
    user_id = "comic_continue_explicit_completed_user"
    source_id = "comic:completed-comic:0"
    revision = "sha256:" + "a" * 64

    await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        source_id="builtin:visual-reading:local",
        source_type="visual-reading",
        item_id="completed-comic",
        title="bobby_make_believe",
        unit_source_id=source_id,
        unit_source_type="comic",
        progress_unit="page",
        progress_total=4,
        detail_json={"page_count": 4, "document_revision": revision},
        unit_detail_json={"document_revision": revision},
    )

    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="comic",
            source_id=source_id,
            document_revision=revision,
            anchor_kind="page",
            anchor_index=1,
            is_completed=True,
            completed_at=datetime(2026, 5, 5, 9, 32, tzinfo=UTC),
            updated_at=datetime(2026, 5, 5, 9, 33, tzinfo=UTC),
        )
    )
    await db_session.commit()

    monkeypatch.setattr(
        continue_items_service, "ComicProvider", _provider_boom, raising=False
    )

    items = await _build_comic_continue_items(db_session, user_id)

    assert items == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "progress_revision,item_revision,unit_revision,inactive,expected",
    [
        ("a", "a", "a", None, True),
        (None, "a", "a", None, False),
        ("b", "a", "a", None, False),
        ("a", None, "a", None, False),
        ("a", "a", None, None, False),
        ("a", "b", "a", None, False),
        ("a", "a", "b", None, False),
        ("invalid", "invalid", "invalid", None, False),
        ("a", "a", "a", "item", False),
        ("a", "a", "a", "unit", False),
        ("a", "a", "a", "source", False),
        ("a", "a", "a", "index-unreadable", False),
        ("a", "a", "a", "index-failed", False),
        ("a", "a", "a", "foreign-source", False),
        ("a", "a", "a", "item-type", False),
        ("a", "a", "a", "item-identity", False),
        ("a", "a", "a", "nonzero-unit", False),
        ("a", "a", "a", "source-extra", False),
        ("a", "a", "a", "source-alias", False),
    ],
)
async def test_comic_continue_requires_exact_active_index_without_changing_history(
    db_session,
    progress_revision,
    item_revision,
    unit_revision,
    inactive,
    expected,
):
    def revision(value):
        return None if value is None else "sha256:" + value * 64

    user_id = "comic_revision_continue"
    source_id = "comic:revision-bound:0"
    if inactive == "nonzero-unit":
        source_id = "comic:revision-bound:1"
    elif inactive == "source-extra":
        source_id = "comic:revision-bound:0:extra"
    elif inactive == "source-alias":
        source_id = "comic:revision-bound:00"
    item, unit = await _seed_indexed_source_item(
        db_session,
        user_id=user_id,
        source_id="builtin:visual-reading:local",
        source_type="visual-reading",
        item_id="revision-bound",
        unit_source_id=source_id,
        unit_source_type="comic",
        unit_index=1 if inactive == "nonzero-unit" else 0,
        progress_unit="page",
        progress_total=133,
        detail_json={"document_revision": revision(item_revision)},
        unit_detail_json={"document_revision": revision(unit_revision)},
    )
    if inactive == "item":
        item.status = "inactive"
    elif inactive == "unit":
        unit.status = "inactive"
    elif inactive == "source":
        source = await db_session.get(ContentSource, item.source_db_id)
        source.status = "inactive"
    elif inactive in {"index-unreadable", "index-failed"}:
        item.detail_json = {
            **item.detail_json,
            "index_status": inactive.removeprefix("index-"),
        }
    elif inactive == "foreign-source":
        source = await db_session.get(ContentSource, item.source_db_id)
        source.source_id = "visual:foreign-active-source"
    elif inactive == "item-type":
        item.item_type = "book"
    elif inactive == "item-identity":
        item.item_id = "different-comic"
    historical_at = datetime(2026, 9, 1, 9, 6, tzinfo=UTC)
    progress = ContentProgress(
        user_id=user_id,
        source_type="comic",
        source_id=source_id,
        document_revision=revision(progress_revision),
        anchor_kind="page",
        anchor_index=31,
        is_completed=False,
        created_at=historical_at,
        updated_at=historical_at,
        last_activity_at=historical_at,
    )
    db_session.add(progress)
    await db_session.commit()

    items = await _build_comic_continue_items(db_session, user_id)

    assert [item["native_progress_label"] for item in items] == (
        ["Page 32/133"] if expected else []
    )
    await db_session.refresh(progress)
    assert progress.document_revision == revision(progress_revision)
    assert progress.anchor_index == 31
    assert progress.is_completed is False
    assert progress.created_at == historical_at
    assert progress.updated_at == historical_at
    assert progress.last_activity_at == historical_at


@pytest.mark.asyncio
async def test_comic_continue_finds_three_valid_rows_past_ineligible_recent_history(
    db_session,
    monkeypatch,
):
    user_id = "comic_continue_filtered_history"
    revision = "sha256:" + "a" * 64
    source = ContentSource(
        source_id="builtin:visual-reading:local",
        source_type="visual-reading",
        title="Local Comic Library",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    # More than one hydration batch of malformed records also passes the SQL
    # equality prefilter. Neither those nor normal stale history may consume
    # result slots, and the fourth eligible item must remain outside the limit.
    candidates = (
        ["malformed"] * 31
        + ["legacy", "stale", "completed", "item", "unit"] * 7
        + ["valid"] * 4
    )
    now = datetime(2026, 9, 9, 12, 0, tzinfo=UTC)
    expected = []
    for index, kind in enumerate(candidates):
        source_id = f"comic:candidate-{index}:0"
        indexed_revision = "not-a-revision" if kind == "malformed" else revision
        item, unit = await _seed_indexed_source_item(
            db_session,
            user_id=user_id,
            existing_source=source,
            source_type="visual-reading",
            item_id=f"candidate-{index}",
            unit_source_id=source_id,
            unit_source_type="comic",
            progress_unit="page",
            progress_total=20,
            detail_json={"document_revision": indexed_revision},
            unit_detail_json={"document_revision": indexed_revision},
        )
        if kind == "item":
            item.status = "inactive"
        if kind == "unit":
            unit.status = "inactive"
        progress_revision = (
            None
            if kind == "legacy"
            else "sha256:" + "b" * 64
            if kind == "stale"
            else indexed_revision
        )
        db_session.add(
            ContentProgress(
                user_id=user_id,
                source_type="comic",
                source_id=source_id,
                document_revision=progress_revision,
                anchor_kind="page",
                anchor_index=19 if kind == "completed" else 4,
                last_activity_at=now - timedelta(minutes=index),
            )
        )
        if kind == "valid":
            expected.append(source_id)
    await db_session.commit()

    opened_results = []
    original_stream = db_session.stream

    async def capture_stream(*args, **kwargs):
        result = await original_stream(*args, **kwargs)
        opened_results.append(result)
        return result

    monkeypatch.setattr(db_session, "stream", capture_stream)
    items = await _build_comic_continue_items(db_session, user_id)

    assert [item["source_id"] for item in items] == expected[:3]
    assert all(item["native_progress_label"] == "Page 5/20" for item in items)
    assert len(opened_results) == 1
    assert opened_results[0].closed
