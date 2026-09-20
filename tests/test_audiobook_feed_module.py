from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.db import Base
from app.db.pragmas import install_sqlite_pragmas
from app.models.orm import AudiobookFeed, ContentSource, SourceItem, SourceItemUnit
from app.services.content.audiobook.feed_module import (
    AudiobookFeedModule,
    AudiobookFeedModuleError,
    AudiobookFeedPreviewChangedError,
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
