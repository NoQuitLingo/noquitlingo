from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import delete, event, select
from sqlalchemy.dialects import postgresql

from app.models.content.source_subscription_schemas import (
    ContentSourceSummaryResponse,
    SourceCollectionSummary,
)
from app.models.orm import (
    ContentIndexState,
    ContentSource,
    LibraryEntry,
    SourceItem as OrmSourceItem,
    UserLibraryCollection,
)
from app.models.content.podcast_orm import PodcastFeed, PodcastFeedSubscription
from app.services.content.subscription import (
    library_collection_intent_service,
    library_collection_service,
    source_subscription_service,
    source_summary_service,
)
from app.services.content.reading import visual_reading_library_service


def SourceItem(*args, **kwargs):
    detail = dict(kwargs.get("detail_json") or {})
    if kwargs.get("item_type") == "book":
        source_format = str(detail.get("source_format") or "epub").lower()
        detail.setdefault("source_format", source_format)
        if source_format != "plain_text":
            detail.setdefault("local_book_id", str(kwargs.get("item_id") or "book"))
    kwargs["detail_json"] = detail
    return OrmSourceItem(*args, **kwargs)


async def _grant_items(db, user_id, *item_ids):
    """Explicit account inclusions for only the fixture identities named here."""
    ids = list(
        await db.scalars(
            select(OrmSourceItem.id).where(OrmSourceItem.item_id.in_(item_ids))
        )
    )
    assert len(ids) == len(item_ids)
    db.add_all(LibraryEntry(user_id=user_id, source_item_id=item_id) for item_id in ids)
    await db.flush()


class _FakeSessionContext:
    def __init__(self, db):
        self.db = db

    async def __aenter__(self):
        return self.db

    async def __aexit__(self, exc_type, exc, tb):
        return False


class _StaleSwrCache:
    def __init__(self):
        self.refresh_calls = []

    async def get(self, key):
        return ContentSourceSummaryResponse(
            collections={"reading": SourceCollectionSummary(count=99)}
        ), "stale"

    async def refresh_in_background(
        self,
        key,
        refresh_fn,
        *,
        fresh_seconds,
        stale_seconds,
    ):
        self.refresh_calls.append((key, fresh_seconds, stale_seconds))
        await refresh_fn()


class _CachingSwrCache:
    def __init__(self):
        self.store = {}
        self.get_calls = []
        self.set_calls = []

    async def get(self, key):
        self.get_calls.append(key)
        if key not in self.store:
            return None, "miss"
        return self.store[key], "fresh"

    async def set(self, key, value, *, fresh_seconds, stale_seconds):
        self.set_calls.append((key, fresh_seconds, stale_seconds))
        self.store[key] = value


@pytest.mark.asyncio
async def test_content_source_summary_swr_refresh_uses_new_db_session(monkeypatch):
    swr = _StaleSwrCache()
    build_calls = []

    class FakeCacheService:
        async def get_version(self, domain, user_id):
            return 11

        def namespaced(self, *parts):
            return ":".join(parts)

    async def fake_build(db, *, user_id, preview_limit=3, collection=None):
        build_calls.append((db, user_id, preview_limit, collection))
        return ContentSourceSummaryResponse(
            collections={"reading": SourceCollectionSummary(count=1)}
        )

    monkeypatch.setattr(source_summary_service, "cache_service", FakeCacheService())
    monkeypatch.setattr(
        source_summary_service,
        "library_membership_cache_token",
        AsyncMock(return_value="fixture"),
    )
    monkeypatch.setattr(source_summary_service, "swr_cache", swr, raising=False)
    monkeypatch.setattr(
        source_summary_service,
        "AsyncSessionLocal",
        lambda: _FakeSessionContext("refresh-db"),
        raising=False,
    )
    monkeypatch.setattr(
        source_summary_service,
        "_build_content_source_summary",
        fake_build,
    )

    response = await source_summary_service.get_content_source_summary(
        "request-db",
        user_id="u1",
        preview_limit=2,
        collection="reading",
    )

    assert response.collections["reading"].count == 99
    assert build_calls == [("refresh-db", "u1", 2, "reading")]
    assert len(swr.refresh_calls) == 1
    _, fresh_seconds, stale_seconds = swr.refresh_calls[0]
    assert (fresh_seconds, stale_seconds) == (30, 900)


@pytest.mark.asyncio
async def test_content_source_summary_uses_swr_cache(monkeypatch):
    build_calls = []

    class FakeCacheService:
        async def get_version(self, domain, user_id):
            return 7

        def namespaced(self, *parts):
            return ":".join(parts)

    fake_cache = FakeCacheService()
    swr = _CachingSwrCache()

    async def fake_build(db, *, user_id, preview_limit=3, collection=None):
        build_calls.append((db, user_id, preview_limit, collection))
        return ContentSourceSummaryResponse(
            collections={
                "reading": SourceCollectionSummary(count=len(build_calls)),
            }
        )

    monkeypatch.setattr(source_summary_service, "cache_service", fake_cache)
    monkeypatch.setattr(
        source_summary_service,
        "library_membership_cache_token",
        AsyncMock(return_value="fixture"),
    )
    monkeypatch.setattr(source_summary_service, "swr_cache", swr)
    monkeypatch.setattr(
        source_summary_service,
        "_build_content_source_summary",
        fake_build,
    )

    request_db = object()
    first = await source_summary_service.get_content_source_summary(
        request_db, user_id="u1"
    )
    second = await source_summary_service.get_content_source_summary(
        object(), user_id="u1"
    )

    assert first.collections["reading"].count == 1
    assert second.collections["reading"].count == 1
    assert build_calls == [(request_db, "u1", 3, None)]
    assert len(swr.get_calls) == 2
    assert swr.get_calls[0] == swr.get_calls[1], (
        "A repeat read must share the same partition"
    )
    assert swr.set_calls == [(swr.get_calls[0], 30, 900)]
    for changed in [
        dict(user_id="other", preview_limit=3, collection=None),
        dict(user_id="u1", preview_limit=4, collection=None),
        dict(user_id="u1", preview_limit=3, collection="reading"),
    ]:
        await source_summary_service.get_content_source_summary(object(), **changed)
        assert swr.get_calls[-1] != swr.get_calls[0]
    assert len(build_calls) == 4, "Each changed account/preview/collection must miss"


@pytest.mark.asyncio
async def test_content_source_summary_cache_key_includes_visual_reading_generation(
    db_session, monkeypatch
):
    build_calls = []

    class FakeCacheService:
        async def get_version(self, domain, user_id):
            return 3

        def namespaced(self, *parts):
            return ":".join(parts)

    swr = _CachingSwrCache()

    async def fake_build(db, *, user_id, preview_limit=3, collection=None):
        build_calls.append((user_id, preview_limit, collection))
        return ContentSourceSummaryResponse(
            collections={
                "visual-reading": SourceCollectionSummary(count=len(build_calls))
            }
        )

    state = ContentIndexState(scope="visual-reading", generation=1, status="idle")
    db_session.add(state)
    await db_session.flush()
    monkeypatch.setattr(source_summary_service, "cache_service", FakeCacheService())
    monkeypatch.setattr(source_summary_service, "swr_cache", swr)
    monkeypatch.setattr(
        source_summary_service, "_build_content_source_summary", fake_build
    )

    first = await source_summary_service.get_content_source_summary(
        db_session,
        user_id="u1",
        collection="visual-reading",
    )
    state.generation = 2
    await db_session.flush()
    second = await source_summary_service.get_content_source_summary(
        db_session,
        user_id="u1",
        collection="visual-reading",
    )

    assert first.collections["visual-reading"].count == 1
    assert second.collections["visual-reading"].count == 2
    assert len(swr.get_calls) == 2
    assert swr.get_calls[0] != swr.get_calls[1], (
        "A new index generation must invalidate the old partition"
    )


@pytest.mark.asyncio
async def test_source_summary_retires_membership_on_every_cache_owner(
    db_session, monkeypatch
):
    caches = [_CachingSwrCache(), _CachingSwrCache()]
    feeds = [
        PodcastFeed(
            title=f"Feed {n}", rss_url=f"https://example.com/{n}.rss", author=author
        )
        for n, author in [(1, "  Harbor Studio  "), (2, None)]
    ]
    db_session.add_all(feeds)
    await db_session.flush()

    async def read_every_owner(expected_subtitles):
        for cache in caches:
            monkeypatch.setattr(source_summary_service, "swr_cache", cache)
            summary = await source_summary_service.get_content_source_summary(
                db_session, user_id="membership-owner", collection="podcast"
            )
            podcast = summary.collections["podcast"]
            assert podcast.count == len(expected_subtitles)
            assert {item.id: item.subtitle for item in podcast.previews} == {
                f"podcast:feed:{feed_id}": subtitle
                for feed_id, subtitle in expected_subtitles.items()
            }

    await read_every_owner({})
    subscription = PodcastFeedSubscription(
        user_id="membership-owner", feed_id=feeds[0].id
    )
    db_session.add(subscription)
    await db_session.flush()
    await read_every_owner({feeds[0].id: "Harbor Studio"})
    # Equal counts cannot identify different memberships, nor may another
    # account's subscription affect this account's summary identity.
    await db_session.delete(subscription)
    db_session.add(
        PodcastFeedSubscription(user_id="membership-owner", feed_id=feeds[1].id)
    )
    db_session.add(PodcastFeedSubscription(user_id="other-owner", feed_id=feeds[0].id))
    await db_session.flush()
    await read_every_owner({feeds[1].id: "Podcast channel"})
    for cache in caches:
        assert len(set(cache.get_calls)) == 3
    await db_session.execute(
        delete(PodcastFeedSubscription).where(
            PodcastFeedSubscription.user_id == "membership-owner"
        )
    )
    await read_every_owner({})


def _boom(*_args, **_kwargs):
    raise AssertionError(
        "provider-backed visual catalog must not run in source summary"
    )


@pytest.mark.asyncio
async def test_content_source_summary_reads_indexed_items_without_visual_provider(
    db_session,
    monkeypatch,
):
    reading_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local", "allow_unsubscribe": False},
        status="active",
    )
    audiobook_source = ContentSource(
        source_id="builtin:audiobook:local",
        source_type="audiobook",
        title="Audiobook Library",
        detail_json={"provider": "builtin_local", "allow_unsubscribe": False},
        status="active",
    )
    visual_source = ContentSource(
        source_id="builtin:visual-reading:local",
        source_type="visual-reading",
        title="Local Comic Library",
        detail_json={"provider": "builtin_local", "allow_unsubscribe": False},
        status="active",
    )
    db_session.add_all([reading_source, audiobook_source, visual_source])
    await db_session.flush()
    reading_item = SourceItem(
        source_db_id=reading_source.id,
        item_id="summary.epub",
        title="Summary Reading",
        item_type="book",
        status="active",
        cover_url="/reading.jpg",
        capabilities_json={"reading": "native"},
        detail_json={"author": "  Reading Author  "},
    )
    audio_item = SourceItem(
        source_db_id=audiobook_source.id,
        item_id="audio-1",
        title="Summary Audio",
        item_type="audiobook_book",
        status="active",
        cover_url="/audio.jpg",
        detail_json={
            "canonical_id": "urn:uuid:summary-audio",
            "track_count": 2,
            "author": "Book Author",
            "narrator": "Audio Narrator",
        },
    )
    comic_item = SourceItem(
        source_db_id=visual_source.id,
        item_id="comic-1",
        title="Summary Comic",
        item_type="comic_book",
        status="active",
        cover_url="/comic.jpg",
        detail_json={"format": "cbz", "page_count": 9},
    )
    db_session.add_all([reading_item, audio_item, comic_item])
    await db_session.flush()
    await _grant_items(db_session, "u1", "summary.epub", "audio-1", "comic-1")
    monkeypatch.setattr(
        visual_reading_library_service,
        "build_visual_reading_catalog",
        _boom,
    )

    response = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="u1",
        preview_limit=3,
    )

    assert response.collections["reading"].count == 1
    reading_preview = response.collections["reading"].previews[0]
    assert reading_preview.title == "Summary Reading"
    assert reading_preview.subtitle == "Reading Author"
    assert response.collections["audiobook"].count == 1
    audiobook_preview = response.collections["audiobook"].previews[0]
    assert audiobook_preview.subtitle == "Book Author"
    assert audiobook_preview.cover_url == "/audio.jpg"
    assert audiobook_preview.canonical_id == "urn:uuid:summary-audio"
    assert audiobook_preview.track_count == 2
    assert audiobook_preview.stat == "2 tracks"
    assert response.collections["visual-reading"].count == 1
    assert response.collections["visual-reading"].previews[0].title == "Summary Comic"
    assert response.collections["visual-reading"].previews[0].stat == "9 pages"


@pytest.mark.asyncio
async def test_content_source_summary_marks_blocked_epub_migration_as_problem(
    db_session,
):
    reading_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local", "allow_unsubscribe": False},
        status="active",
    )
    db_session.add(reading_source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=reading_source.id,
            item_id="blocked-book",
            title="Blocked Book",
            item_type="book",
            status="active",
            capabilities_json={"reading": "native", "sentence_study": "native"},
            detail_json={
                "source_format": "epub",
                "index_status": "migration_blocked",
                "index_error": "EPUB reference migration cannot commit",
            },
        )
    )
    await db_session.flush()

    await _grant_items(db_session, "u1", "blocked-book")
    response = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="u1",
        preview_limit=3,
        collection="reading",
    )

    assert response.collections["reading"].count == 1
    preview = response.collections["reading"].previews[0]
    assert preview.title == "Blocked Book"
    assert preview.is_problem is True
    assert preview.stat == "Learning migration"
    assert preview.problem_label == "Learning migration"
    assert preview.problem_detail == (
        "Saved reading and review positions are being migrated. "
        "Your learning data is preserved; try this book again after indexing finishes."
    )


@pytest.mark.asyncio
async def test_content_source_summary_does_not_sort_all_source_items(
    db_session,
    db_engine,
    monkeypatch,
):
    reading_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local", "allow_unsubscribe": False},
        status="active",
    )
    db_session.add(reading_source)
    await db_session.flush()
    db_session.add_all(
        [
            SourceItem(
                source_db_id=reading_source.id,
                item_id=f"summary-{index}.epub",
                title=f"Summary Reading {index}",
                item_type="book",
                status="active",
                detail_json={"diagnostics": "x" * 100_000},
                capabilities_json={"reading": "native"},
            )
            for index in range(20)
        ]
    )
    await db_session.flush()

    await _grant_items(
        db_session, "u1", *(f"summary-{index}.epub" for index in range(20))
    )

    def fail_if_full_sort_runs(*_args, **_kwargs):
        raise AssertionError("source summary should not sort every source item")

    monkeypatch.setattr(
        source_subscription_service,
        "_sort_shelf_source_items",
        fail_if_full_sort_runs,
    )

    inventory_statements = []

    def record_inventory(_conn, _cursor, statement, _params, _context, _many):
        if statement.lstrip().upper().startswith("SELECT"):
            inventory_statements.append(statement)

    event.listen(db_engine.sync_engine, "before_cursor_execute", record_inventory)
    try:
        token = await source_summary_service.library_membership_cache_token(
            db_session, user_id="u1"
        )
        rows = await source_summary_service._summary_source_item_rows(
            db_session, [reading_source.id], user_id="u1"
        )
    finally:
        event.remove(db_engine.sync_engine, "before_cursor_execute", record_inventory)

    assert token
    assert len(rows) == 20
    assert len(inventory_statements) == 2
    assert all("detail_json" not in statement for statement in inventory_statements)

    response = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="u1",
        preview_limit=3,
    )

    assert response.collections["reading"].count == 20
    assert len(response.collections["reading"].previews) == 3


@pytest.mark.asyncio
async def test_content_source_summary_counts_local_pdf_as_reading(db_session):
    reading_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading Library",
        detail_json={"provider": "builtin_local", "allow_unsubscribe": False},
        status="active",
    )
    db_session.add(reading_source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=reading_source.id,
            item_id="local-pdf-id",
            title="Local PDF",
            item_type="book",
            status="active",
            summary="Fixed-layout PDF",
            capabilities_json={"reading": "native", "sentence_study": "unsupported"},
            detail_json={
                "source_format": "pdf",
                "index_status": "indexed",
                "page_count": 12,
            },
        )
    )
    await db_session.flush()

    await _grant_items(db_session, "u1", "local-pdf-id")
    response = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="u1",
        preview_limit=10,
    )

    assert response.collections["reading"].count == 1
    assert response.collections["visual-reading"].count == 0
    assert response.collections["visual-reading"].previews == []
    preview = response.collections["reading"].previews[0]
    assert preview.id == "pdf:local-pdf-id:0"
    assert preview.source_type == "pdf"
    assert preview.item_id == "local-pdf-id"
    assert preview.title == "Local PDF"
    assert preview.stat == "12 pages"

    reading_only = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="u1",
        preview_limit=10,
        collection="reading",
    )
    assert reading_only.collections["reading"].count == 1
    assert reading_only.collections["reading"].previews[0].source_type == "pdf"

    visual_only = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="u1",
        preview_limit=10,
        collection="visual-reading",
    )
    assert visual_only.collections["visual-reading"].count == 0
    assert visual_only.collections["visual-reading"].previews == []


@pytest.mark.asyncio
async def test_content_source_summary_excludes_failed_pdf_from_home_summary(db_session):
    reading_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading Library",
        detail_json={"provider": "builtin_local", "allow_unsubscribe": False},
        status="active",
    )
    db_session.add(reading_source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=reading_source.id,
            item_id="failed-pdf-id",
            title="Failed PDF",
            item_type="book",
            status="active",
            capabilities_json={"reading": "native", "sentence_study": "unsupported"},
            detail_json={
                "source_format": "pdf",
                "index_status": "failed",
                "index_error": "cannot read page count",
            },
        )
    )
    await db_session.flush()
    await _grant_items(db_session, "u1", "failed-pdf-id")

    response = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="u1",
        preview_limit=10,
        collection="reading",
    )

    assert response.collections["reading"].count == 0
    assert response.collections["reading"].previews == []


@pytest.mark.asyncio
async def test_content_source_summary_marks_visual_reading_problem_preview(db_session):
    visual_source = ContentSource(
        source_id="builtin:visual-reading:local",
        source_type="visual-reading",
        title="Local Comic Library",
        detail_json={"provider": "builtin_local", "allow_unsubscribe": False},
        status="active",
    )
    db_session.add(visual_source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=visual_source.id,
            item_id="bad-cbr",
            title="Bad CBR",
            item_type="comic_book",
            status="active",
            summary="CBR/RAR support is unavailable in this runtime",
            detail_json={
                "format": "cbr",
                "page_count": 0,
                "index_status": "unreadable",
                "metadata": {
                    "problem_label": "CBR/RAR support unavailable",
                    "problem_detail": "CBR/RAR support is unavailable in this runtime",
                },
            },
        )
    )
    await db_session.flush()

    await _grant_items(db_session, "u1", "bad-cbr")
    response = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="u1",
        preview_limit=10,
        collection="visual-reading",
    )

    preview = response.collections["visual-reading"].previews[0]
    assert preview.is_problem is True
    assert preview.problem_label == "CBR/RAR support unavailable"
    assert preview.problem_detail == "CBR/RAR support is unavailable in this runtime"
    assert preview.stat == "CBR/RAR support unavailable"


@pytest.mark.asyncio
async def test_content_source_summary_can_build_one_collection_only(
    db_session, monkeypatch
):
    reading_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local", "allow_unsubscribe": False},
        status="active",
    )
    audiobook_source = ContentSource(
        source_id="builtin:audiobook:local",
        source_type="audiobook",
        title="Audiobook Library",
        detail_json={"provider": "builtin_local", "allow_unsubscribe": False},
        status="active",
    )
    db_session.add_all([reading_source, audiobook_source])
    await db_session.flush()
    reading_item = SourceItem(
        source_db_id=reading_source.id,
        item_id="summary-reading.epub",
        title="Summary Reading",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native"},
    )
    audio_item = SourceItem(
        source_db_id=audiobook_source.id,
        item_id="audio-ignored",
        title="Audio Ignored",
        item_type="audiobook_book",
        status="active",
    )
    db_session.add_all([reading_item, audio_item])
    await db_session.flush()
    await _grant_items(db_session, "u1", "summary-reading.epub", "audio-ignored")

    response = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="u1",
        preview_limit=10,
        collection="reading",
    )

    assert response.collections["reading"].count == 1
    assert response.collections["reading"].previews[0].title == "Summary Reading"
    assert response.collections["audiobook"].count == 0


@pytest.mark.asyncio
async def test_content_source_summary_omits_remote_audiobook_sources(db_session):
    local_source = ContentSource(
        source_id="builtin:audiobook:local",
        source_type="audiobook",
        title="Audiobook Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    remote_source = ContentSource(
        source_id="audiobook:remote",
        source_type="audiobook",
        title="Remote Audiobook",
        detail_json={"provider": "builtin"},
        status="active",
    )
    db_session.add_all([local_source, remote_source])
    await db_session.flush()
    db_session.add_all(
        [
            SourceItem(
                source_db_id=local_source.id,
                item_id="local-audio",
                title="Local Audio",
                item_type="audiobook_book",
                status="active",
            ),
            SourceItem(
                source_db_id=remote_source.id,
                item_id="remote-audio",
                title="Remote Audio",
                item_type="audiobook_book",
                status="active",
            ),
        ]
    )
    await db_session.flush()

    await _grant_items(db_session, "u1", "local-audio", "remote-audio")
    response = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="u1",
        preview_limit=10,
        collection="audiobook",
    )

    assert response.collections["audiobook"].count == 1
    assert response.collections["audiobook"].previews[0].item_id == "local-audio"


@pytest.mark.asyncio
async def test_content_source_summary_omits_legacy_remote_reading_sources(db_session):
    remote_source = ContentSource(
        source_id="reading:legacy-remote",
        source_type="reading",
        title="Awesome English Ebooks - Economist",
        detail_json={"provider": "builtin"},
        status="active",
    )
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add_all([remote_source, local_source])
    await db_session.flush()
    remote_item = SourceItem(
        source_db_id=remote_source.id,
        item_id="01_economist/te_2026.02.28/TheEconomist.2026.02.28.epub",
        title="The Economist 2026-02-28",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native"},
    )
    local_item = SourceItem(
        source_db_id=local_source.id,
        item_id="local-book-cf6022eb1a7d0f9a",
        title="The_Economist_2026-02-28",
        item_type="book",
        status="active",
        detail_json={
            "local_book_id": "local-book-cf6022eb1a7d0f9a",
            "source_format": "epub",
        },
        capabilities_json={"reading": "native"},
    )
    db_session.add_all([remote_item, local_item])
    await db_session.flush()
    await _grant_items(db_session, "u1", local_item.item_id)

    response = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="u1",
        preview_limit=10,
        collection="reading",
    )

    assert response.collections["reading"].count == 1
    assert response.collections["reading"].previews[0].item_id == local_item.item_id
    assert response.collections["reading"].previews[0].subtitle is None


@pytest.mark.asyncio
async def test_content_source_summary_excludes_failed_local_conversion_preview(
    db_session,
):
    reading_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(reading_source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=reading_source.id,
            item_id="local-book-drm",
            title="DRM Book",
            item_type="book",
            status="active",
            summary="Local AZW3 resource. Conversion to EPUB is required before reading.",
            detail_json={
                "local_book_id": "local-book-drm",
                "source_format": "azw3",
                "index_status": "failed",
                "index_error": "ebook-convert failed: DRMError",
            },
            capabilities_json={"reading": "derivable", "sentence_study": "derivable"},
        )
    )
    await db_session.flush()
    await _grant_items(db_session, "u1", "local-book-drm")

    response = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="u1",
        preview_limit=10,
        collection="reading",
    )

    assert response.collections["reading"].count == 0
    assert response.collections["reading"].previews == []


@pytest.mark.asyncio
async def test_local_source_library_pages_failed_reading_items_last(db_session):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    base_time = datetime(2026, 1, 1, tzinfo=timezone.utc)
    db_session.add_all(
        [
            SourceItem(
                source_db_id=local_source.id,
                item_id="failed-newest",
                title="Failed Newest",
                item_type="book",
                status="active",
                created_at=base_time + timedelta(days=3),
                detail_json={"index_status": "failed"},
                capabilities_json={
                    "reading": "derivable",
                    "sentence_study": "derivable",
                },
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="ready-middle",
                title="Ready Middle",
                item_type="book",
                status="active",
                created_at=base_time + timedelta(days=2),
                detail_json={"index_status": "indexed"},
                capabilities_json={"reading": "native"},
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="ready-oldest",
                title="Ready Oldest",
                item_type="book",
                status="active",
                created_at=base_time + timedelta(days=1),
                detail_json={"index_status": "indexed"},
                capabilities_json={"reading": "native"},
            ),
        ]
    )
    await db_session.flush()

    await _grant_items(
        db_session, "default_user", "failed-newest", "ready-middle", "ready-oldest"
    )
    first_page = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
        source_id="builtin:reading:local",
        items_limit=2,
    )
    second_page = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
        source_id="builtin:reading:local",
        items_limit=2,
        items_offset=2,
    )

    assert [item.item_id for item in first_page.sources[0].items] == [
        "ready-middle",
        "ready-oldest",
    ]
    assert [item.item_id for item in second_page.sources[0].items] == [
        "failed-newest",
    ]


def test_local_source_library_query_uses_stored_shelf_metadata():
    source = ContentSource(
        id=2,
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading Library",
        status="active",
    )
    conditions = source_summary_service._source_item_page_conditions(
        user_id="u1",
        source=source,
        item_id=None,
        collection=None,
        library_kind=None,
    )
    statement = (
        select(OrmSourceItem.id)
        .where(*conditions)
        .order_by(*source_summary_service._source_item_order_by())
        .limit(36)
    )

    compiled = statement.compile(
        dialect=postgresql.dialect(),
        compile_kwargs={"render_postcompile": True},
    )
    sql = str(compiled)

    assert "source_items.status = 'active'" in sql
    assert "source_items.item_type = 'book'" in sql
    for column in ("local_book_id", "source_format", "index_status"):
        assert f"source_items.{column}" in sql
        assert f"source_items.detail_json ->> '{column}'" not in sql
    assert "source_items.detail_json ->> 'index_error'" in sql
    assert "library_entries" in sql
    assert set(compiled.params.values()) <= {2, 36, "u1", "active"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("reference", "user_id", "expected"),
    [
        ("target:book", "default_user", ["target:book"]),
        ("indexed-epub-id", "default_user", ["target:book"]),
        ("local-cache/target.epub", "default_user", ["target:book"]),
        ("indexed-epub-id", "another-user", []),
    ],
)
async def test_local_source_library_resolves_one_book_identity(
    db_session, reference, user_id, expected
):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    db_session.add_all(
        [
            SourceItem(
                source_db_id=local_source.id,
                item_id="first-book",
                title="First Book",
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="target:book",
                title="Target Book",
                detail_json={
                    "source_format": "epub",
                    "indexed_epub_book_id": "indexed-epub-id",
                    "epub_filename": "local-cache/target.epub",
                },
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
            ),
        ]
    )
    await db_session.flush()

    await _grant_items(db_session, "default_user", "first-book", "target:book")
    response = await source_summary_service.get_local_source_library(
        db_session,
        user_id=user_id,
        source_id="builtin:reading:local",
        item_id=reference,
        items_limit=1,
        include_collections=False,
    )

    source = response.sources[0]
    assert [item.item_id for item in source.items] == expected
    assert source.item_count == len(expected)
    assert source.has_more_items is False
    assert source.library_collections == []


@pytest.mark.asyncio
async def test_local_source_library_searches_full_shelf_before_paginating(db_session):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    base_time = datetime(2026, 1, 1, tzinfo=timezone.utc)
    db_session.add_all(
        [
            SourceItem(
                source_db_id=local_source.id,
                item_id="unrelated-newest",
                title="Unrelated Newest",
                item_type="book",
                status="active",
                created_at=base_time + timedelta(days=4),
                capabilities_json={"reading": "native"},
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="course-101-alpha",
                title="Course 101 Alpha",
                item_type="book",
                status="active",
                created_at=base_time + timedelta(days=3),
                capabilities_json={"reading": "native"},
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="course-notes",
                title="Course Notes",
                summary="Course 101 Beta",
                item_type="book",
                status="active",
                created_at=base_time + timedelta(days=2),
                capabilities_json={"reading": "native"},
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="folder-match",
                title="Folder Match",
                item_type="book",
                status="active",
                created_at=base_time + timedelta(days=1),
                detail_json={
                    "library_rel_path": "archive/course-101/folder-match.epub",
                },
                capabilities_json={"reading": "native"},
            ),
        ]
    )
    await db_session.flush()

    await _grant_items(
        db_session,
        "default_user",
        "unrelated-newest",
        "course-101-alpha",
        "course-notes",
        "folder-match",
    )
    first_page = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
        source_id="builtin:reading:local",
        search_query="course 101",
        items_limit=2,
    )
    second_page = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
        source_id="builtin:reading:local",
        search_query="course 101",
        items_limit=2,
        items_offset=2,
    )

    assert [item.item_id for item in first_page.sources[0].items] == [
        "course-101-alpha",
        "course-notes",
    ]
    assert first_page.sources[0].item_count == 3
    assert first_page.sources[0].has_more_items is True
    assert [item.item_id for item in second_page.sources[0].items] == [
        "folder-match",
    ]
    assert second_page.sources[0].has_more_items is False


@pytest.mark.asyncio
async def test_local_source_library_pages_by_client_shelf_status_rank(db_session):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    base_time = datetime(2026, 1, 1, tzinfo=timezone.utc)
    db_session.add_all(
        [
            SourceItem(
                source_db_id=local_source.id,
                item_id="drm-newest",
                title="DRM Newest",
                item_type="book",
                status="active",
                created_at=base_time + timedelta(days=6),
                detail_json={"index_status": "failed", "index_error": "DRMError"},
                capabilities_json={
                    "reading": "derivable",
                    "sentence_study": "derivable",
                },
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="unsupported-newer",
                title="Unsupported Newer",
                item_type="book",
                status="active",
                created_at=base_time + timedelta(days=5),
                detail_json={"index_status": "pending_materialization"},
                capabilities_json={
                    "reading": "unsupported",
                    "sentence_study": "unsupported",
                },
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="ready-middle",
                title="Ready Middle",
                item_type="book",
                status="active",
                created_at=base_time + timedelta(days=4),
                detail_json={"index_status": "indexed"},
                capabilities_json={"reading": "native"},
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="queued-older",
                title="Queued Older",
                item_type="book",
                status="active",
                created_at=base_time + timedelta(days=3),
                detail_json={"index_status": "queued"},
                capabilities_json={"reading": "native"},
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="ready-oldest",
                title="Ready Oldest",
                item_type="book",
                status="active",
                created_at=base_time + timedelta(days=2),
                detail_json={"index_status": "indexed"},
                capabilities_json={"reading": "native"},
            ),
        ]
    )
    await db_session.flush()

    await _grant_items(
        db_session,
        "default_user",
        "drm-newest",
        "unsupported-newer",
        "ready-middle",
        "queued-older",
        "ready-oldest",
    )
    first_page = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
        source_id="builtin:reading:local",
        items_limit=3,
    )
    second_page = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
        source_id="builtin:reading:local",
        items_limit=3,
        items_offset=3,
    )

    assert [item.item_id for item in first_page.sources[0].items] == [
        "ready-middle",
        "ready-oldest",
        "queued-older",
    ]
    assert [item.item_id for item in second_page.sources[0].items] == [
        "unsupported-newer",
        "drm-newest",
    ]


@pytest.mark.asyncio
async def test_content_source_summary_exposes_local_book_thumbnail_url(db_session):
    reading_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(reading_source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=reading_source.id,
            item_id="local-book-thumb",
            title="Thumbnail Book",
            item_type="book",
            status="active",
            cover_url=(
                "/api/content/asset?source_id=local-book:local-book-thumb:0&path=cover"
            ),
            detail_json={
                "local_book_id": "local-book-thumb",
                "cover": {
                    "thumbnail_asset_key": "local-book/local-book-thumb/v1-thumb.webp",
                    "version": "v1",
                },
            },
            capabilities_json={"reading": "native"},
        )
    )
    await db_session.flush()
    await _grant_items(db_session, "u1", "local-book-thumb")

    response = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="u1",
        preview_limit=10,
        collection="reading",
    )

    preview = response.collections["reading"].previews[0]
    assert preview.cover_url.endswith("&path=cover")
    assert preview.thumbnail_url == (
        "/api/content/asset?source_id=local-book:local-book-thumb:0"
        "&path=cover-thumb&v=v1"
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["comic", "epub", "pdf"])
async def test_home_prepared_covers_keep_managed_identity_and_revision(
    db_session, kind
):
    collection = "visual-reading" if kind == "comic" else "reading"
    revision = ("" if kind == "epub" else "sha256:") + "a" * 64
    source = ContentSource(
        source_id=f"builtin:{collection}:local",
        source_type=collection,
        title="Managed library",
        status="active",
        detail_json={"provider": "builtin_local"},
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="999",  # Alias is not the numeric delivery identity.
        title="Managed cover",
        item_type="comic_book" if kind == "comic" else "book",
        status="active",
        checksum=revision,
        active_epub_artifact_key=revision if kind == "epub" else None,
        cover_url="/legacy-cover",
        detail_json={
            "storage_mode": "managed",
            "source_format": kind,
            "document_revision": revision,
            "index_status": "indexed",
            "page_count": 3,
            "cover": {
                "thumbnail_asset_key": "cover-thumb",
                "large_asset_key": "cover-large",
                "version": "short-derivative-version",
            },
        },
    )
    db_session.add(item)
    await db_session.flush()
    await _grant_items(db_session, "u1", item.item_id)
    response = await source_summary_service._build_content_source_summary(
        db_session, user_id="u1", preview_limit=3, collection=collection
    )
    preview = response.collections[collection].previews[0]
    encoded_revision = revision.replace(":", "%3A")
    assert preview.thumbnail_url == (
        f"/api/content/delivery/cover/{item.id}/cover-thumb?v={encoded_revision}"
    )
    if kind == "comic":
        assert preview.cover_url == (
            f"/api/content/delivery/cover/{item.id}/cover-large?v={encoded_revision}"
        )
    else:
        assert preview.cover_url == "/legacy-cover"


@pytest.mark.asyncio
async def test_local_source_library_returns_only_builtin_local_sources(db_session):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        summary="Local books",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    remote_source = ContentSource(
        source_id="remote-reading",
        source_type="reading",
        title="Remote Reading",
        detail_json={"provider": "builtin"},
        status="active",
    )
    db_session.add_all([local_source, remote_source])
    await db_session.flush()
    local_item = SourceItem(
        source_db_id=local_source.id,
        item_id="local-book",
        title="Local Book",
        item_type="book",
        status="active",
        cover_url="/local-cover.jpg",
        capabilities_json={"reading": "native", "sentence_study": "native"},
        resources_json={"native": [{"download_url": "/local-book.epub"}]},
    )
    remote_item = SourceItem(
        source_db_id=remote_source.id,
        item_id="remote-book",
        title="Remote Book",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native"},
    )
    db_session.add_all([local_item, remote_item])
    await db_session.flush()
    await _grant_items(db_session, "default_user", "local-book")

    response = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
    )

    assert [source.source_id for source in response.sources] == [
        "builtin:reading:local"
    ]
    assert response.sources[0].items[0].item_db_id == local_item.id
    assert response.sources[0].items[0].item_id == "local-book"
    assert response.sources[0].items[0].mode_capabilities == {
        "reading": "native",
        "sentence_study": "native",
    }


@pytest.mark.asyncio
async def test_local_source_library_keeps_local_pdfs_in_reading_shelf(db_session):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading Library",
        summary="Local books",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    db_session.add_all(
        [
            SourceItem(
                source_db_id=local_source.id,
                item_id="local-epub",
                title="Local EPUB",
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
                detail_json={"source_format": "epub", "library_folder_key": "Shared"},
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="local-pdf",
                title="Local PDF",
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
                detail_json={
                    "source_format": "pdf",
                    "page_count": 12,
                    "library_folder_key": "Shared",
                },
            ),
        ]
    )
    await db_session.flush()
    await _grant_items(db_session, "default_user", "local-epub", "local-pdf")

    response = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
    )

    assert [source.source_id for source in response.sources] == [
        "builtin:reading:local",
    ]
    reading_source = response.sources[0]
    assert reading_source.source_type == "reading"
    assert reading_source.item_count == 2
    assert [item.item_id for item in reading_source.items] == [
        "local-pdf",
        "local-epub",
    ]
    assert [
        collection.item_count for collection in reading_source.library_collections
    ] == [2]
    collection_source_ids = [
        source_id
        for source_id in (
            await db_session.execute(select(UserLibraryCollection.source_id))
        )
        .scalars()
        .all()
    ]
    assert sorted(collection_source_ids) == ["builtin:reading:local"]


@pytest.mark.asyncio
async def test_local_source_library_can_page_source_items(db_session):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    items = [
        SourceItem(
            source_db_id=local_source.id,
            item_id=f"local-book-{index}",
            title=f"Local Book {index}",
            item_type="book",
            status="active",
            capabilities_json={"reading": "native"},
        )
        for index in range(5)
    ]
    db_session.add_all(items)
    await db_session.flush()
    await _grant_items(db_session, "default_user", *(item.item_id for item in items))

    response = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
        source_id="builtin:reading:local",
        items_limit=2,
        items_offset=1,
    )

    source = response.sources[0]
    assert source.item_count == 5
    assert source.items_limit == 2
    assert source.items_offset == 1
    assert source.has_more_items is True
    assert [item.item_db_id for item in source.items] == [items[3].id, items[2].id]


@pytest.mark.asyncio
async def test_local_source_library_pages_by_created_order_not_updated_order(
    db_session,
):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    base_time = datetime(2026, 1, 1, tzinfo=timezone.utc)
    older_updated_item = SourceItem(
        source_db_id=local_source.id,
        item_id="older-but-updated",
        title="Older But Updated",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native"},
        created_at=base_time,
        updated_at=base_time + timedelta(days=10),
    )
    newer_item = SourceItem(
        source_db_id=local_source.id,
        item_id="newer-book",
        title="Newer Book",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native"},
        created_at=base_time + timedelta(days=1),
        updated_at=base_time + timedelta(days=1),
    )
    newest_item = SourceItem(
        source_db_id=local_source.id,
        item_id="newest-book",
        title="Newest Book",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native"},
        created_at=base_time + timedelta(days=2),
        updated_at=base_time + timedelta(days=2),
    )
    db_session.add_all([older_updated_item, newer_item, newest_item])
    await db_session.flush()
    await _grant_items(
        db_session, "default_user", "older-but-updated", "newer-book", "newest-book"
    )

    response = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
        source_id="builtin:reading:local",
        items_limit=2,
    )

    assert [item.item_id for item in response.sources[0].items] == [
        "newest-book",
        "newer-book",
    ]


@pytest.mark.asyncio
async def test_local_source_library_can_return_counts_without_items(db_session):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    db_session.add_all(
        [
            SourceItem(
                source_db_id=local_source.id,
                item_id=f"local-book-{index}",
                title=f"Local Book {index}",
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
            )
            for index in range(3)
        ]
    )
    await db_session.flush()
    await _grant_items(
        db_session, "default_user", *(f"local-book-{index}" for index in range(3))
    )

    response = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
        source_id="builtin:reading:local",
        items_limit=0,
    )

    source = response.sources[0]
    assert source.item_count == 3
    assert source.items == []
    assert source.items_limit == 0
    assert source.has_more_items is True


@pytest.mark.asyncio
async def test_local_source_library_can_skip_collection_metadata(
    db_session, monkeypatch
):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=local_source.id,
            item_id="paged-book",
            title="Paged Book",
            item_type="book",
            status="active",
            detail_json={
                "local_book_id": "paged-book",
                "source_format": "epub",
                "index_status": "indexed",
            },
            capabilities_json={"reading": "native"},
        )
    )
    await db_session.flush()

    await _grant_items(db_session, "default_user", "paged-book")

    async def fail_if_called(*_args, **_kwargs):
        raise AssertionError("collection metadata should be skipped")

    monkeypatch.setattr(
        library_collection_intent_service,
        "sync_pending_classification_state",
        fail_if_called,
    )
    monkeypatch.setattr(
        library_collection_service,
        "ensure_source_library_collections",
        fail_if_called,
    )

    response = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
        source_id="builtin:reading:local",
        items_limit=36,
        include_collections=False,
    )

    source = response.sources[0]
    assert source.library_collections == []
    assert source.classification_status is None
    assert source.item_count == 1
    assert [item.item_id for item in source.items] == ["paged-book"]


@pytest.mark.asyncio
async def test_local_source_library_metadata_does_not_hydrate_item_payloads(
    db_session,
):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    db_session.add_all(
        [
            SourceItem(
                source_db_id=local_source.id,
                item_id=f"large-book-{index}",
                title=f"Large Book {index}",
                item_type="book",
                status="active",
                detail_json={"unused_payload": "x" * 20_000},
                capabilities_json={"reading": "native"},
            )
            for index in range(12)
        ]
    )
    await db_session.flush()
    await _grant_items(
        db_session, "default_user", *(f"large-book-{index}" for index in range(12))
    )
    db_session.expunge_all()

    loaded_item_ids: list[int] = []

    def record_load(item, _context):
        loaded_item_ids.append(item.id)

    event.listen(OrmSourceItem, "load", record_load)
    try:
        response = await source_summary_service.get_local_source_library(
            db_session,
            user_id="default_user",
            source_id="builtin:reading:local",
            items_limit=0,
        )
    finally:
        event.remove(OrmSourceItem, "load", record_load)

    assert response.sources[0].item_count == 12
    assert response.sources[0].items == []
    assert loaded_item_ids == []


@pytest.mark.asyncio
async def test_local_source_library_projects_requested_page_without_entities(
    db_session,
):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    db_session.add_all(
        [
            SourceItem(
                source_db_id=local_source.id,
                item_id=f"page-book-{index}",
                title=f"Page Book {index}",
                item_type="book",
                status="active",
                detail_json={"unused_payload": "x" * 20_000},
                capabilities_json={"reading": "native"},
            )
            for index in range(20)
        ]
    )
    await db_session.flush()
    db_session.expunge_all()

    loaded_item_ids: list[int] = []

    def record_load(item, _context):
        loaded_item_ids.append(item.id)

    event.listen(OrmSourceItem, "load", record_load)
    try:
        await _grant_items(
            db_session, "default_user", *(f"page-book-{index}" for index in range(20))
        )
        response = await source_summary_service.get_local_source_library(
            db_session,
            user_id="default_user",
            source_id="builtin:reading:local",
            items_limit=3,
            items_offset=4,
        )
    finally:
        event.remove(OrmSourceItem, "load", record_load)

    page_item_ids = [item.item_db_id for item in response.sources[0].items]
    assert response.sources[0].item_count == 20
    assert len(page_item_ids) == 3
    assert loaded_item_ids == []


@pytest.mark.asyncio
async def test_local_source_library_search_projects_matching_page_without_entities(
    db_session,
):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    db_session.add_all(
        [
            SourceItem(
                source_db_id=local_source.id,
                item_id=f"search-book-{index}",
                title=(
                    f"Course 101 Volume {index}"
                    if index % 2 == 0
                    else f"Unrelated Volume {index}"
                ),
                item_type="book",
                status="active",
                detail_json={"unused_payload": "x" * 20_000},
                capabilities_json={"reading": "native"},
            )
            for index in range(20)
        ]
    )
    await db_session.flush()
    db_session.expunge_all()

    loaded_item_ids: list[int] = []

    def record_load(item, _context):
        loaded_item_ids.append(item.id)

    event.listen(OrmSourceItem, "load", record_load)
    try:
        await _grant_items(
            db_session, "default_user", *(f"search-book-{index}" for index in range(20))
        )
        response = await source_summary_service.get_local_source_library(
            db_session,
            user_id="default_user",
            source_id="builtin:reading:local",
            search_query="course 101",
            items_limit=2,
        )
    finally:
        event.remove(OrmSourceItem, "load", record_load)

    page = response.sources[0]
    page_item_ids = [item.item_db_id for item in page.items]
    assert page.item_count == 10
    assert len(page_item_ids) == 2
    assert loaded_item_ids == []


@pytest.mark.asyncio
async def test_local_source_library_metadata_count_includes_items_without_folder(
    db_session,
):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    db_session.add_all(
        [
            SourceItem(
                source_db_id=local_source.id,
                item_id="folder-book",
                title="Folder Book",
                item_type="book",
                status="active",
                detail_json={"library_folder_key": "SeriesA"},
                capabilities_json={"reading": "native"},
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="legacy-book",
                title="Legacy Book",
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
            ),
        ]
    )
    await db_session.flush()

    await _grant_items(db_session, "default_user", "folder-book", "legacy-book")
    response = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
        source_id="builtin:reading:local",
        items_limit=0,
    )

    source = response.sources[0]
    assert source.item_count == 2
    assert source.items == []
    assert [collection.item_count for collection in source.library_collections] == [1]


@pytest.mark.asyncio
async def test_local_source_library_pages_items_with_collection_filter(db_session):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    db_session.add_all(
        [
            SourceItem(
                source_db_id=local_source.id,
                item_id="series-a-1",
                title="Series A 1",
                item_type="book",
                status="active",
                detail_json={"library_folder_key": "SeriesA"},
                capabilities_json={"reading": "native"},
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="series-b-1",
                title="Series B 1",
                item_type="book",
                status="active",
                detail_json={"library_folder_key": "SeriesB"},
                capabilities_json={"reading": "native"},
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="series-a-2",
                title="Series A 2",
                item_type="book",
                status="active",
                detail_json={"library_folder_key": "SeriesA"},
                capabilities_json={"reading": "native"},
            ),
        ]
    )
    await db_session.flush()

    await _grant_items(
        db_session, "default_user", "series-a-1", "series-b-1", "series-a-2"
    )
    initial = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
        source_id="builtin:reading:local",
        items_limit=1,
    )
    collection_key = next(
        collection.collection_key
        for collection in initial.sources[0].library_collections
        if collection.title == "SeriesA"
    )

    response = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
        source_id="builtin:reading:local",
        collection_key=collection_key,
        items_limit=1,
    )

    source = response.sources[0]
    assert source.item_count == 2
    assert source.has_more_items is True
    assert [item.item_id for item in source.items] == ["series-a-2"]


@pytest.mark.asyncio
async def test_local_source_library_filters_non_mode_capability_flags(db_session):
    local_source = ContentSource(
        source_id="builtin:visual-reading:local",
        source_type="visual-reading",
        title="Local Comic Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=local_source.id,
            item_id="comic-book",
            title="Comic Book",
            item_type="comic_book",
            status="active",
            capabilities_json={
                "has_catalog": True,
                "has_images": True,
                "supports_sentence_study": False,
                "reading": "unsupported",
            },
        )
    )
    await db_session.flush()
    await _grant_items(db_session, "default_user", "comic-book")

    response = await source_summary_service.get_local_source_library(
        db_session,
        user_id="default_user",
    )

    assert response.sources[0].items[0].mode_capabilities == {"reading": "unsupported"}


@pytest.mark.asyncio
async def test_content_source_summary_omits_inline_cover_url_without_thumbnail_metadata(
    db_session,
):
    reading_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(reading_source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=reading_source.id,
        item_id="remote-inline.epub",
        title="Remote Inline Cover",
        item_type="book",
        status="active",
        cover_url="data:image/jpeg;base64,abc",
        detail_json={"local_book_id": "remote-inline", "source_format": "epub"},
        capabilities_json={"reading": "native"},
    )
    db_session.add(item)
    await db_session.flush()

    await _grant_items(db_session, "u_inline", "remote-inline.epub")
    response = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="u_inline",
        preview_limit=10,
        collection="reading",
    )

    preview = response.collections["reading"].previews[0]
    assert preview.cover_url is None
    assert preview.thumbnail_url is None


@pytest.mark.asyncio
async def test_source_summary_and_shelf_require_entries_and_hide_plain_text(db_session):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Books",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    shared_book = SourceItem(
        source_db_id=source.id,
        item_id="shared-book",
        title="Shared Book",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native"},
        detail_json={
            "local_book_id": "shared-book",
            "owner_user_id": "owner-user",
            "source_format": "epub",
        },
    )
    private_text = SourceItem(
        source_db_id=source.id,
        item_id="private-notes",
        title="Private Notes",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native"},
        detail_json={
            "owner_user_id": "owner-user",
            "source_format": "plain_text",
        },
    )
    db_session.add_all([shared_book, private_text])
    await db_session.flush()
    await _grant_items(db_session, "owner-user", "shared-book")

    owner_summary = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="owner-user",
        preview_limit=10,
        collection="reading",
    )
    other_summary = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="other-user",
        preview_limit=10,
        collection="reading",
    )
    owner_shelf = await source_summary_service.get_local_source_library(
        db_session,
        user_id="owner-user",
    )
    other_shelf = await source_summary_service.get_local_source_library(
        db_session,
        user_id="other-user",
    )

    assert owner_summary.collections["reading"].count == 1
    assert other_summary.collections["reading"].count == 0
    assert owner_summary.collections["reading"].previews[0].item_id == "shared-book"
    assert other_summary.collections["reading"].previews == []
    assert [item.item_id for item in owner_shelf.sources[0].items] == ["shared-book"]
    assert other_shelf.sources[0].items == []
    await _grant_items(db_session, "other-user", "shared-book")
    independent_shelf = await source_summary_service.get_local_source_library(
        db_session, user_id="other-user"
    )
    assert [item.item_id for item in independent_shelf.sources[0].items] == [
        "shared-book"
    ]
