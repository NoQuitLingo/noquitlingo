from __future__ import annotations

import asyncio
import re
from contextlib import asynccontextmanager
from datetime import timedelta
from unittest.mock import AsyncMock
from pathlib import Path

import pytest
from sqlalchemy import event, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import settings
from app.core.datetime_utils import utc_now
from app.core.db import Base
from app.db.pragmas import install_sqlite_pragmas
from app.models.orm import AudiobookFeed, ContentSource, SourceItem, SourceItemUnit
from app.services.content.audiobook.feed_module import (
    AudiobookFeedModule,
    AudiobookFeedModuleError,
    AudiobookFeedPreviewChangedError,
)
from app.services.content.audiobook.metadata_reads import (
    rss_book_columns,
    rss_book_from_row,
    rss_chapter_columns,
    rss_chapter_from_row,
)
from app.services.content.audiobook.rss_transcripts import resolve_rss_track
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from app.services.content.podcast.podcast_feed_fetch import FetchedFeedDocument


def _item(guid: str, title: str, suffix: str, episode: int) -> str:
    return f"""
<item>
  <guid>{guid}</guid>
  <title>{title}</title>
  <itunes:episode>{episode}</itunes:episode>
  <itunes:duration>00:01:00</itunes:duration>
  <enclosure url="https://media.example.test/{suffix}.mp3" length="1000" type="audio/mpeg" />
</item>"""


def _feed(*items: str) -> bytes:
    return f"""<?xml version="1.0"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>Fixture Book by Fixture Author</title>
    <author>Fixture Publisher</author>
    <description>Fixture description</description>
    <language>en</language>
    {"".join(items)}
  </channel>
</rss>""".encode()


class MutableFeedFetcher:
    def __init__(self, body: bytes, *, final_url: str) -> None:
        self.body = body
        self.final_url = final_url
        self.etag = '"fixture-v1"'
        self.requests: list[tuple[str, str | None]] = []

    @asynccontextmanager
    async def client(self):
        yield object()

    async def fetch(self, _client, url: str, **kwargs) -> FetchedFeedDocument:
        self.requests.append((url, kwargs.get("etag")))
        return FetchedFeedDocument(
            body=self.body,
            final_url=self.final_url,
            etag=self.etag,
        )


class BlockingRefreshFetcher(MutableFeedFetcher):
    def __init__(self, body: bytes, *, final_url: str) -> None:
        super().__init__(body, final_url=final_url)
        self.block = False
        self.started = asyncio.Event()
        self.release = asyncio.Event()

    async def fetch(self, client, url: str, **kwargs) -> FetchedFeedDocument:
        if self.block:
            self.started.set()
            await self.release.wait()
        return await super().fetch(client, url, **kwargs)


@pytest.fixture
async def feed_runtime(tmp_path: Path):
    database_path = tmp_path / "rss-audiobook.db"
    database_url = f"sqlite+aiosqlite:///{database_path.as_posix()}"
    engine = create_async_engine(database_url)
    install_sqlite_pragmas(engine, database_url=database_url)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    try:
        yield sessions
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_weekly_refresh_is_shared_and_media_access_does_not_fetch_audio(
    feed_runtime, monkeypatch
):
    from app.services.content.audiobook import feed_module
    from app.services.content.podcast import podcast_upstream

    clock = [utc_now()]
    monkeypatch.setattr(feed_module, "utc_now", lambda: clock[0])
    monkeypatch.setattr(settings, "AUDIOBOOK_RSS_FEED_REFRESH_SECONDS", 7 * 86400)
    assert type(settings).model_fields["AUDIOBOOK_RSS_RELAY_ENABLED"].default is False
    upstream = AsyncMock(side_effect=AssertionError("Metadata refresh fetched audio"))
    monkeypatch.setattr(podcast_upstream, "send_upstream_request_with_retry", upstream)
    url = "https://feeds.example.test/request.xml"
    fetcher = MutableFeedFetcher(
        _feed(_item("one", "Chapter 1", "one", 1)), final_url=url
    )
    module = AudiobookFeedModule(feed_runtime, fetcher=fetcher)
    for user in ("first", "second"):
        preview = await module.preview(url)
        subscribed = await module.subscribe(
            user_id=user,
            feed_url=url,
            preview_revision=preview.preview_revision,
            preview_token=preview.preview_token,
        )
    calls = len(fetcher.requests)
    chapter = subscribed.book.chapters[0]
    source = await module.acquire_track_media(
        user_id="first", book_id=subscribed.book.id, track_id=chapter.track_id
    )
    assert source.enclosure_url.endswith("/one.mp3")
    assert len(source.media_revision) == 64
    clock[0] += timedelta(days=6)
    assert await module.refresh_due_feeds() == 0
    assert len(fetcher.requests) == calls
    clock[0] += timedelta(days=1, seconds=1)
    assert await module.refresh_due_feeds() == 1
    assert len(fetcher.requests) == calls + 1
    assert await module.refresh_due_feeds() == 0
    await module.refresh(user_id="second", feed_id=subscribed.feed_id)
    assert len(fetcher.requests) == calls + 2
    upstream.assert_not_awaited()


@pytest.mark.asyncio
async def test_recording_hints_change_revision_but_title_and_order_do_not(feed_runtime):
    url = "https://feeds.example.test/request.xml"
    fetcher = MutableFeedFetcher(
        _feed(_item("one", "Chapter 1", "one", 1)), final_url=url
    )
    module = AudiobookFeedModule(feed_runtime, fetcher=fetcher)
    preview = await module.preview(url)
    subscribed = await module.subscribe(
        user_id="owner",
        feed_url=url,
        preview_revision=preview.preview_revision,
        preview_token=preview.preview_token,
    )
    track = subscribed.book.chapters[0]
    original = await module.acquire_track_media(
        user_id="owner", book_id=subscribed.book.id, track_id=track.track_id
    )
    fetcher.body = _feed(_item("one", "Renamed chapter", "one", 2))
    await module.refresh(user_id="owner", feed_id=subscribed.feed_id)
    renamed = await module.acquire_track_media(
        user_id="owner", book_id=subscribed.book.id, track_id=track.track_id
    )
    assert renamed.media_revision == original.media_revision
    fetcher.body = fetcher.body.replace(b'length="1000"', b'length="2000"')
    await module.refresh(user_id="owner", feed_id=subscribed.feed_id)
    changed = await module.acquire_track_media(
        user_id="owner", book_id=subscribed.book.id, track_id=track.track_id
    )
    assert changed.track_id == original.track_id
    assert changed.media_revision != original.media_revision
    fetcher.body = _feed(_item("one", "Renamed chapter", "replacement", 2))
    before = len(fetcher.requests)
    repaired = await module.refresh_track_media(
        user_id="owner", book_id=subscribed.book.id, track_id=track.track_id
    )
    assert len(fetcher.requests) == before + 1
    assert repaired.track_id == original.track_id
    assert repaired.enclosure_url.endswith("/replacement.mp3")


@pytest.mark.asyncio
async def test_preview_accept_is_revision_bound_and_membership_is_private(
    feed_runtime,
) -> None:
    original = _feed(_item("one", "Chapter 1", "one", 1))
    fetcher = MutableFeedFetcher(
        original, final_url="https://cdn.example.test/canonical.xml"
    )
    module = AudiobookFeedModule(feed_runtime, fetcher=fetcher)

    preview = await module.preview("https://feeds.example.test/request.xml")
    fetcher.body = _feed(
        _item("one", "Chapter One", "one", 1),
        _item("two", "Chapter 2", "two", 2),
    )

    with pytest.raises(AudiobookFeedPreviewChangedError) as error:
        await module.subscribe(
            user_id="user-1",
            feed_url="https://feeds.example.test/request.xml",
            preview_revision=preview.preview_revision,
            preview_token=preview.preview_token,
        )

    assert error.value.preview.chapter_count == 2
    assert (await module.list_subscribed(user_id="user-1"))[1] == 0


@pytest.mark.asyncio
async def test_shared_feed_preserves_track_ids_and_tombstones_removed_chapters(
    feed_runtime,
) -> None:
    first_document = _feed(
        _item("one", "Chapter 1", "one", 1),
        _item("two", "Chapter 2", "two", 2),
    )
    fetcher = MutableFeedFetcher(
        first_document, final_url="https://cdn.example.test/canonical.xml"
    )
    module = AudiobookFeedModule(feed_runtime, fetcher=fetcher)

    preview = await module.preview("https://feeds.example.test/request.xml")
    first = await module.subscribe(
        user_id="user-1",
        feed_url="https://feeds.example.test/request.xml",
        preview_revision=preview.preview_revision,
        preview_token=preview.preview_token,
    )
    other_preview = await module.preview("https://feeds.example.test/alias.xml")
    second = await module.subscribe(
        user_id="user-2",
        feed_url="https://feeds.example.test/alias.xml",
        preview_revision=other_preview.preview_revision,
        preview_token=other_preview.preview_token,
    )

    assert first.feed_id == second.feed_id
    assert first.book.id == second.book.id
    original_ids = {chapter.title: chapter.track_id for chapter in first.book.chapters}

    async with feed_runtime() as session:
        assert await session.scalar(select(func.count(AudiobookFeed.id))) == 1
        assert await session.scalar(select(func.count(ContentSource.id))) == 1
        assert await session.scalar(select(func.count(SourceItem.id))) == 1

    fetcher.body = _feed(
        _item("zero", "Prologue", "zero", 1),
        _item("one", "Chapter 1", "one", 2),
    )
    fetcher.etag = '"fixture-v2"'
    refreshed = await module.refresh(user_id="user-1", feed_id=first.feed_id)
    assert refreshed.status == "refreshed"

    book = await module.get_book_for_user(user_id="user-2", book_id=first.book.id)
    by_title = {chapter.title: chapter for chapter in book.chapters}
    assert by_title["Chapter 1"].track_id == original_ids["Chapter 1"]
    assert by_title["Chapter 2"].track_id == original_ids["Chapter 2"]
    assert by_title["Chapter 2"].availability == "removed"
    assert by_title["Prologue"].availability == "available"

    async with feed_runtime() as session:
        units = list((await session.scalars(select(SourceItemUnit))).all())
        assert len(units) == 3
        assert len({unit.unit_index for unit in units}) == 3

    await module.unsubscribe(user_id="user-1", feed_id=first.feed_id)
    assert (await module.list_subscribed(user_id="user-1"))[1] == 0
    assert (await module.list_subscribed(user_id="user-2"))[1] == 1
    async with feed_runtime() as session:
        assert await session.scalar(select(func.count(AudiobookFeed.id))) == 1


@pytest.mark.asyncio
async def test_concurrent_subscribe_reuses_one_feed_and_one_membership(
    feed_runtime,
) -> None:
    body = _feed(_item("one", "Chapter 1", "one", 1))
    fetcher = MutableFeedFetcher(
        body, final_url="https://cdn.example.test/canonical.xml"
    )
    module = AudiobookFeedModule(feed_runtime, fetcher=fetcher)
    first_preview, second_preview = await asyncio.gather(
        module.preview("https://feeds.example.test/request.xml"),
        module.preview("https://feeds.example.test/request.xml"),
    )

    first, second = await asyncio.gather(
        module.subscribe(
            user_id="same-user",
            feed_url="https://feeds.example.test/request.xml",
            preview_revision=first_preview.preview_revision,
            preview_token=first_preview.preview_token,
        ),
        module.subscribe(
            user_id="same-user",
            feed_url="https://feeds.example.test/request.xml",
            preview_revision=second_preview.preview_revision,
            preview_token=second_preview.preview_token,
        ),
    )

    assert first.feed_id == second.feed_id
    assert {first.status, second.status} == {"subscribed", "already_subscribed"}
    assert (await module.list_subscribed(user_id="same-user"))[1] == 1
    async with feed_runtime() as session:
        assert await session.scalar(select(func.count(AudiobookFeed.id))) == 1


@pytest.mark.asyncio
async def test_refresh_lease_returns_busy_without_holding_session_over_network(
    feed_runtime,
) -> None:
    body = _feed(_item("one", "Chapter 1", "one", 1))
    fetcher = BlockingRefreshFetcher(
        body, final_url="https://cdn.example.test/canonical.xml"
    )
    module = AudiobookFeedModule(feed_runtime, fetcher=fetcher)
    preview = await module.preview("https://feeds.example.test/request.xml")
    subscribed = await module.subscribe(
        user_id="user-1",
        feed_url="https://feeds.example.test/request.xml",
        preview_revision=preview.preview_revision,
        preview_token=preview.preview_token,
    )

    fetcher.block = True
    first = asyncio.create_task(
        module.refresh(user_id="user-1", feed_id=subscribed.feed_id)
    )
    await asyncio.wait_for(fetcher.started.wait(), timeout=2)
    second = await module.refresh(user_id="user-1", feed_id=subscribed.feed_id)
    assert second.status == "busy"
    fetcher.release.set()
    assert (await asyncio.wait_for(first, timeout=2)).status == "unchanged"


@pytest.mark.asyncio
async def test_failed_refresh_preserves_published_chapters_and_records_failure(
    feed_runtime,
) -> None:
    body = _feed(
        _item("one", "Chapter 1", "one", 1),
        _item("two", "Chapter 2", "two", 2),
    )
    fetcher = MutableFeedFetcher(
        body, final_url="https://cdn.example.test/canonical.xml"
    )
    module = AudiobookFeedModule(feed_runtime, fetcher=fetcher)
    preview = await module.preview("https://feeds.example.test/request.xml")
    subscribed = await module.subscribe(
        user_id="user-1",
        feed_url="https://feeds.example.test/request.xml",
        preview_revision=preview.preview_revision,
        preview_token=preview.preview_token,
    )
    book_id = subscribed.book.id
    original_track = subscribed.book.chapters[0].track_id

    # One full entry survives parsing, but this is not an authoritative chapter
    # list: the response ended in the middle of the second entry.
    fetcher.body = body[: body.index(b"<title>Chapter 2") + 8]
    with pytest.raises(AudiobookFeedModuleError):
        await module.refresh(user_id="user-1", feed_id=subscribed.feed_id)

    retained = await module.get_book_for_user(user_id="user-1", book_id=book_id)
    assert retained.chapters[0].track_id == original_track
    assert len(retained.chapters) == 2
    assert all(chapter.availability == "available" for chapter in retained.chapters)
    async with feed_runtime() as session:
        feed = await session.get(AudiobookFeed, subscribed.feed_id)
        assert feed.last_failure_code
        assert feed.refresh_lease_token is None
        assert feed.refresh_lease_expires_at is None


@pytest.mark.asyncio
async def test_non_subscriber_cannot_read_shared_book_or_refresh_feed(
    feed_runtime,
) -> None:
    body = _feed(_item("one", "Chapter 1", "one", 1))
    fetcher = MutableFeedFetcher(
        body, final_url="https://cdn.example.test/canonical.xml"
    )
    module = AudiobookFeedModule(feed_runtime, fetcher=fetcher)
    preview = await module.preview("https://feeds.example.test/request.xml")
    subscribed = await module.subscribe(
        user_id="owner",
        feed_url="https://feeds.example.test/request.xml",
        preview_revision=preview.preview_revision,
        preview_token=preview.preview_token,
    )

    with pytest.raises(AudiobookFeedModuleError) as read_error:
        await module.get_book_for_user(user_id="stranger", book_id=subscribed.book.id)
    assert read_error.value.status_code == 404
    with pytest.raises(AudiobookFeedModuleError) as refresh_error:
        await module.refresh(user_id="stranger", feed_id=subscribed.feed_id)
    assert refresh_error.value.status_code == 404


@pytest.mark.asyncio
async def test_rss_metadata_projects_only_finite_fields_and_never_fetches_content(
    feed_runtime,
):
    url = "https://feeds.example.test/metadata.xml"
    fetcher = MutableFeedFetcher(
        _feed(_item("one", "Chapter 1", "one", 1)), final_url=url
    )
    module = AudiobookFeedModule(feed_runtime, fetcher=fetcher)
    preview = await module.preview(url)
    subscribed = await module.subscribe(
        user_id="owner",
        feed_url=url,
        preview_revision=preview.preview_revision,
        preview_token=preview.preview_token,
    )
    assert subscribed.book.cover_image_url is None
    cover_path = f"/api/content/audiobook/books/{subscribed.book.id}/cover"
    async with feed_runtime() as db:
        item_id = await db.scalar(select(SourceItem.id))
        item = await get_source_item_content(db, item_id)
        item.detail_json = {
            **item.detail_json,
            "author": "Display author",
            "publisher": "Display publisher",
            "language": "en",
            "track_count": 1,
            "provenance_label": "Fixture RSS",
            "cover_url": "https://covers.example.test/book.jpg",
            "irrelevant_book_payload": "B" * 1_000_000,
        }
        item.resources_json = {"irrelevant_resources": "R" * 1_000_000}
        unit = await db.scalar(
            select(SourceItemUnit).options(source_unit_content_options())
        )
        unit.detail_json = {
            **unit.detail_json,
            "irrelevant_unit_payload": "U" * 1_000_000,
            "transcript_segments": [{"text": "not a normalized selection"}],
            "transcript_path": "/unread/historical.srt",
        }
        unit_id = unit.id
        await db.commit()
    calls = len(fetcher.requests)
    statements = []

    def observe(_connection, _cursor, statement, *_):
        if statement.lstrip().lower().startswith("select"):
            statements.append(statement)

    engine = feed_runtime.kw["bind"]
    event.listen(engine.sync_engine, "before_cursor_execute", observe)
    try:
        books, total = await module.list_subscribed(user_id="owner")
        book = await module.get_book_for_user(
            user_id="owner", book_id=subscribed.book.id
        )
        assert total == 1
        assert books[0].model_dump() == book.model_dump(exclude={"chapters"})
        assert book.cover_image_url == cover_path
        assert (
            book.author,
            book.publisher,
            book.language,
            book.track_count,
            book.provenance_label,
        ) == ("Display author", "Display publisher", "en", 1, "Fixture RSS")
        assert not book.has_subtitles
        chapter = book.chapters[0]
        assert (
            chapter.title,
            chapter.display_order,
            chapter.duration_seconds,
            chapter.file_size_bytes,
            chapter.mime_type,
        ) == ("Chapter 1", 0, 60, 1000, "audio/mpeg")
        assert chapter.transcript_status == "missing"
        assert (
            await module.get_cover_source_for_user(user_id="owner", book_id=book.id)
            == "https://covers.example.test/book.jpg"
        )
        async with feed_runtime() as db:
            row = (
                (
                    await db.execute(
                        select(*rss_book_columns())
                        .select_from(SourceItem)
                        .join(
                            AudiobookFeed, AudiobookFeed.source_item_id == SourceItem.id
                        )
                    )
                )
                .mappings()
                .one()
            )
            metadata = rss_book_from_row(row)
            assert not hasattr(metadata, "detail_json")
            assert not hasattr(metadata, "resources_json")
        memberships = []
        for lock in (False, True):
            async with feed_runtime() as db:
                source, membership = await resolve_rss_track(
                    db,
                    user_id="owner",
                    book_id=book.id,
                    track_id=chapter.track_id,
                    lock=lock,
                )
                assert membership[:2] == (item_id, unit_id)
                assert membership[3].utcoffset() == timedelta(0)
                memberships.append(membership)
                assert source.enclosure_url == "https://media.example.test/one.mp3"
                assert source.media_revision == chapter.media_revision
                assert (
                    source.content_length,
                    source.content_type,
                    source.language,
                    source.availability,
                ) == (1000, "audio/mpeg", "en", "available")
        assert memberships[0] == memberships[1]
        assert len(fetcher.requests) == calls
        assert await module.list_subscribed(user_id="stranger") == ([], 0)
        with pytest.raises(AudiobookFeedModuleError) as denied:
            await module.get_cover_source_for_user(user_id="stranger", book_id=book.id)
        assert denied.value.status_code == 404
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", observe)
    assert statements
    assert all("resources_json" not in sql for sql in statements)
    # Inspect the result projection, not JSON_EXTRACT inputs in WHERE/JOIN:
    # JSON members are allowed; returning either whole detail payload is not.
    for sql in statements:
        projection = sql.split("\nFROM ", 1)[0]
        assert (
            re.search(
                r"source_item(?:s|_units)\.detail_json(?:\s*(?:,|$)|\s+AS\b)",
                projection,
                re.I,
            )
            is None
        ), projection

    # Older items may still have a synthesized cover path without publisher art.
    for detail in ({}, {"cover_url": None}):
        async with feed_runtime() as db:
            item = await get_source_item_content(db, item_id)
            item.detail_json = detail
            item.cover_url = cover_path
            await db.commit()
        books, _ = await module.list_subscribed(user_id="owner")
        assert books[0].cover_image_url is None
        assert (
            await module.get_cover_source_for_user(user_id="owner", book_id=book.id)
            is None
        )


@pytest.mark.asyncio
async def test_rss_projection_preserves_missing_vs_json_null_display_order(
    feed_runtime,
):
    async with feed_runtime() as db:
        source = ContentSource(
            source_id="rss-projection", source_type="audiobook", title="RSS"
        )
        db.add(source)
        await db.flush()
        item = SourceItem(
            source_db_id=source.id, item_id="rss-projection", title="Book"
        )
        db.add(item)
        await db.flush()
        for index, detail in enumerate(
            ({}, {"display_order": None}, {"display_order": 0})
        ):
            db.add(
                SourceItemUnit(
                    source_item_id=item.id,
                    source_type="audiobook",
                    unit_index=index,
                    source_id=f"projection-{index}",
                    title="Chapter",
                    progress_unit="seconds",
                    detail_json=detail,
                )
            )
        await db.commit()
        rows = (
            (
                await db.execute(
                    select(*rss_chapter_columns()).order_by(SourceItemUnit.unit_index)
                )
            )
            .mappings()
            .all()
        )
        units = [rss_chapter_from_row(row) for row in rows]
        assert [unit.display_order for unit in units] == [0, None, 0]
        assert not any(hasattr(unit, "detail_json") for unit in units)
