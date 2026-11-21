from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import event, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.datetime_utils import ensure_utc_datetime
from app.core.db import Base
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastFeed,
    PodcastFeedSubscription,
)
from app.services.content.podcast.episode_reads import episode_content_options
from app.services.content.podcast.podcast_feed_fetch import (
    FeedFetchError,
    FetchedFeedDocument,
)
from app.services.content.podcast.podcast_feed_parser import FeedParseError
from app.services.content.podcast.podcast_feed_refresh_runner import (
    PodcastFeedRefreshRunner,
    RefreshBudget,
)

_NOW = datetime(2026, 7, 24, 12, 0, tzinfo=UTC)


class _RecordingSessionFactory:
    def __init__(self, factory):
        self._factory = factory
        self.sessions = []

    def __call__(self):
        session = self._factory()
        self.sessions.append(session)
        return session


class _FixtureFetcher:
    def __init__(self, responses: dict[str, bytes | Exception]):
        self.responses = responses
        self.fetch_calls: list[tuple[object, str, int]] = []
        self.client_contexts = 0

    @asynccontextmanager
    async def client(self):
        self.client_contexts += 1
        yield object()

    async def fetch(self, client, rss_url: str, *, max_body_bytes: int):
        self.fetch_calls.append((client, rss_url, max_body_bytes))
        response = self.responses[rss_url]
        if isinstance(response, Exception):
            raise response
        if len(response) > max_body_bytes:
            raise FeedFetchError("rss_body_too_large", "too large")
        return FetchedFeedDocument(body=response)


class _FixtureParser:
    def __init__(self, payloads: dict[bytes, dict[str, Any] | Exception]):
        self.payloads = payloads
        self.documents: list[bytes] = []

    async def parse(self, document: bytes):
        self.documents.append(document)
        payload = self.payloads[document]
        if isinstance(payload, Exception):
            raise payload
        return payload


class _FixtureChapterResolver:
    def __init__(self, responses: dict[str, list[dict] | None]):
        self.responses = responses
        self.calls: list[tuple[str, ...]] = []

    async def resolve_many(self, source_urls, *, client):
        _ = client
        normalized = tuple(source_urls)
        self.calls.append(normalized)
        return {url: self.responses.get(url) for url in normalized}


class _DeniedOwnership:
    @asynccontextmanager
    async def acquire(self, _feed_id: int):
        yield False


@pytest.fixture
async def refresh_database(tmp_path: Path):
    database_path = tmp_path / "podcast-refresh.sqlite3"
    engine = create_async_engine(f"sqlite+aiosqlite:///{database_path}")
    async with engine.begin() as connection:
        await connection.run_sync(
            lambda sync_connection: Base.metadata.create_all(
                sync_connection,
                tables=[
                    PodcastFeed.__table__,
                    PodcastEpisode.__table__,
                    PodcastFeedSubscription.__table__,
                ],
            )
        )
    factory = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    try:
        yield engine, factory
    finally:
        await engine.dispose()


async def _seed_feed(
    factory,
    *,
    rss_url: str,
    subscribed: bool = True,
    last_fetched_at: datetime | None = None,
) -> int:
    async with factory() as db:
        feed = PodcastFeed(
            rss_url=rss_url,
            title=rss_url.rsplit("/", 1)[-1],
            episode_count=0,
            last_fetched_at=last_fetched_at,
        )
        db.add(feed)
        await db.flush()
        if subscribed:
            db.add(PodcastFeedSubscription(user_id="user-1", feed_id=feed.id))
        await db.commit()
        return feed.id


def _payload(*episodes: dict[str, Any], image_url: str | None = None):
    return {
        "feed": {"image_url": image_url},
        "episodes": list(episodes),
        "source_entry_count": len(episodes),
    }


def _episode(guid: str, *, description: str = "new description"):
    return {
        "guid": guid,
        "title": f"Title {guid}",
        "description": description,
        "audio_url": f"https://cdn.example.com/{guid}.mp3",
        "file_size": 321,
        "duration_seconds": 111,
        "chapters": [{"start": "00:00", "title": "Intro"}],
        "image_url": f"https://cdn.example.com/{guid}.jpg",
        "published_at": _NOW,
    }


def _remote_episode(guid: str, source_url: str):
    episode = _episode(guid)
    episode["chapters"] = None
    episode["chapters_source_url"] = source_url
    return episode


@pytest.mark.asyncio
async def test_due_selection_returns_only_stale_subscribed_scalar_ids(
    refresh_database,
):
    _, factory = refresh_database
    stale_id = await _seed_feed(
        factory,
        rss_url="https://feeds.example.com/stale.xml",
        last_fetched_at=_NOW - timedelta(hours=13),
    )
    await _seed_feed(
        factory,
        rss_url="https://feeds.example.com/fresh.xml",
        last_fetched_at=_NOW - timedelta(hours=1),
    )
    await _seed_feed(
        factory,
        rss_url="https://feeds.example.com/unsubscribed.xml",
        subscribed=False,
        last_fetched_at=None,
    )
    runner = PodcastFeedRefreshRunner(session_factory=factory, clock=lambda: _NOW)

    due_ids = await runner.select_due_feed_ids(max_age_seconds=12 * 60 * 60)

    assert due_ids == [stale_id]
    assert all(isinstance(feed_id, int) for feed_id in due_ids)


@pytest.mark.asyncio
async def test_refresh_queries_only_incoming_guids_and_preserves_large_columns(
    refresh_database,
):
    engine, base_factory = refresh_database
    feed_id = await _seed_feed(
        base_factory,
        rss_url="https://feeds.example.com/large-history.xml",
    )
    async with base_factory() as db:
        db.add_all(
            [
                PodcastEpisode(
                    feed_id=feed_id,
                    guid=f"guid-{index}",
                    title=f"Episode {index}",
                    description="D" * 4096,
                    audio_url=f"https://cdn.example.com/{index}.mp3",
                    rss_duration_seconds=70,
                    transcript_text="T" * 4096,
                    transcript_segments=[{"text": "preserve me"}],
                    transcript_status="completed",
                )
                for index in range(100)
            ]
        )
        await db.commit()

    statements: list[str] = []

    def record_statement(_conn, _cursor, statement, _params, _context, _many):
        statements.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", record_statement)
    factory = _RecordingSessionFactory(base_factory)
    document = b"changed"
    fetcher = _FixtureFetcher({"https://feeds.example.com/large-history.xml": document})
    parser = _FixtureParser(
        {
            document: _payload(
                _episode("guid-1", description="must not overwrite"),
                _episode("guid-new"),
                _episode("guid-new"),
                image_url="https://cdn.example.com/feed.jpg",
            )
        }
    )
    runner = PodcastFeedRefreshRunner(
        session_factory=factory,
        fetcher=fetcher,
        parser=parser,
        clock=lambda: _NOW,
    )

    result = await runner.refresh_one(feed_id, reason="manual")

    event.remove(engine.sync_engine, "before_cursor_execute", record_statement)
    assert result.status == "refreshed"
    assert result.new_episodes == 1
    assert result.incoming_unique_guids == 2
    assert result.matched_existing_rows == 1
    assert parser.documents == [document]
    assert len(factory.sessions) == 2
    assert factory.sessions[0] is not factory.sessions[1]

    episode_selects = [
        statement.lower()
        for statement in statements
        if statement.lstrip().lower().startswith("select")
        and "from podcast_episodes" in statement.lower()
        and "count(" not in statement.lower()
    ]
    assert len(episode_selects) == 1
    assert "podcast_episodes.guid in" in episode_selects[0]
    assert "podcast_episodes.description" not in episode_selects[0]
    assert "podcast_episodes.transcript_text" not in episode_selects[0]
    assert "podcast_episodes.transcript_segments" not in episode_selects[0]

    async with base_factory() as db:
        existing = (
            await db.execute(
                select(PodcastEpisode)
                .options(episode_content_options())
                .where(
                    PodcastEpisode.feed_id == feed_id,
                    PodcastEpisode.guid == "guid-1",
                )
            )
        ).scalar_one()
        new_rss_duration = await db.scalar(
            select(PodcastEpisode.rss_duration_seconds).where(
                PodcastEpisode.feed_id == feed_id, PodcastEpisode.guid == "guid-new"
            )
        )
        feed = await db.get(PodcastFeed, feed_id)
        total = (
            await db.execute(
                select(func.count(PodcastEpisode.id)).where(
                    PodcastEpisode.feed_id == feed_id
                )
            )
        ).scalar_one()
    assert existing.description == "D" * 4096
    assert existing.transcript_text == "T" * 4096
    assert existing.transcript_segments == [{"text": "preserve me"}]
    assert existing.duration_seconds == 111
    # The matching GUID advertised a different enclosure URL. Its new timing
    # cannot describe the original enclosure retained by this feed contract.
    assert existing.rss_duration_seconds is None
    assert new_rss_duration == 111
    assert total == 101
    assert feed is not None
    assert feed.episode_count == 101
    assert feed.image_url == "https://cdn.example.com/feed.jpg"


@pytest.mark.asyncio
async def test_refresh_schedules_artwork_prewarm_after_reconcile_commit(
    refresh_database,
):
    _, factory = refresh_database
    feed_id = await _seed_feed(
        factory,
        rss_url="https://feeds.example.com/artwork-prewarm.xml",
    )
    document = b"artwork-prewarm"
    scheduled: list[dict] = []

    def schedule_artwork(**kwargs):
        scheduled.append(kwargs)
        return 2

    runner = PodcastFeedRefreshRunner(
        session_factory=factory,
        fetcher=_FixtureFetcher(
            {"https://feeds.example.com/artwork-prewarm.xml": document}
        ),
        parser=_FixtureParser(
            {
                document: _payload(
                    _episode("guid-1"),
                    image_url="https://cdn.example.com/feed.jpg",
                )
            }
        ),
        artwork_prewarm_scheduler=schedule_artwork,
        clock=lambda: _NOW,
    )

    result = await runner.refresh_one(feed_id, reason="manual")

    assert result.status == "refreshed"
    assert scheduled == [
        {
            "feed_source_url": "https://cdn.example.com/feed.jpg",
            "episode_source_urls": ("https://cdn.example.com/guid-1.jpg",),
        }
    ]


@pytest.mark.asyncio
async def test_refresh_resolves_persists_and_reuses_publisher_chapters(
    refresh_database,
):
    _, factory = refresh_database
    rss_url = "https://feeds.example.com/chapters.xml"
    source_url = "https://cdn.example.com/episode.chapters.json"
    replacement_url = "https://cdn.example.com/replacement.chapters.json"
    feed_id = await _seed_feed(factory, rss_url=rss_url)
    document = b"chapters"
    fetcher = _FixtureFetcher({rss_url: document})
    parser = _FixtureParser({document: _payload(_remote_episode("guid-1", source_url))})
    resolver = _FixtureChapterResolver(
        {
            source_url: [{"start": 0, "start_time_seconds": 0, "title": "Intro"}],
            replacement_url: None,
        }
    )
    runner = PodcastFeedRefreshRunner(
        session_factory=factory,
        fetcher=fetcher,
        parser=parser,
        chapter_resolver=resolver,
        clock=lambda: _NOW,
    )

    first = await runner.refresh_one(feed_id, reason="manual")

    assert first.status == "refreshed"
    assert resolver.calls == [(source_url,)]
    async with factory() as db:
        episode = await db.scalar(
            select(PodcastEpisode).where(PodcastEpisode.guid == "guid-1")
        )
    assert episode is not None
    assert episode.chapters_source_url == source_url
    assert episode.chapters == [{"start": 0, "start_time_seconds": 0, "title": "Intro"}]

    # A fresh parser payload with the same source proves the persisted chapter
    # state, rather than an in-memory mutated payload, suppresses another fetch.
    parser.payloads[document] = _payload(_remote_episode("guid-1", source_url))
    second = await runner.refresh_one(feed_id, reason="manual")

    assert second.status == "refreshed"
    assert resolver.calls == [(source_url,)]

    # A publisher source change invalidates old chapter JSON. If the new
    # document is unavailable, the source remains persisted for a later retry.
    parser.payloads[document] = _payload(_remote_episode("guid-1", replacement_url))
    third = await runner.refresh_one(feed_id, reason="manual")

    assert third.status == "refreshed"
    assert resolver.calls == [(source_url,), (replacement_url,)]
    async with factory() as db:
        episode = await db.scalar(
            select(PodcastEpisode).where(PodcastEpisode.guid == "guid-1")
        )
    assert episode is not None
    assert episode.chapters_source_url == replacement_url
    assert episode.chapters is None


@pytest.mark.asyncio
async def test_run_due_uses_new_sessions_and_continues_after_failure(refresh_database):
    _, base_factory = refresh_database
    failed_id = await _seed_feed(
        base_factory,
        rss_url="https://feeds.example.com/fail.xml",
    )
    healthy_id = await _seed_feed(
        base_factory,
        rss_url="https://feeds.example.com/ok.xml",
    )
    factory = _RecordingSessionFactory(base_factory)
    fetcher = _FixtureFetcher(
        {
            "https://feeds.example.com/fail.xml": FeedFetchError(
                "rss_transport_error", "offline"
            ),
            "https://feeds.example.com/ok.xml": b"ok",
        }
    )
    parser = _FixtureParser({b"ok": _payload(_episode("new-guid"))})
    runner = PodcastFeedRefreshRunner(
        session_factory=factory,
        fetcher=fetcher,
        parser=parser,
        clock=lambda: _NOW,
    )

    stats = await runner.run_due(max_age_seconds=12 * 60 * 60)

    assert [item.feed_id for item in stats.results] == [failed_id, healthy_id]
    assert [item.status for item in stats.results] == ["failed", "refreshed"]
    assert stats.failed_feeds == 1
    assert stats.feeds_refreshed == 1
    assert stats.new_episodes == 1
    assert fetcher.client_contexts == 1
    assert len({id(session) for session in factory.sessions}) == len(factory.sessions)
    # discovery + source per feed + one reconcile for the successful feed
    assert len(factory.sessions) == 4


@pytest.mark.asyncio
async def test_lock_contention_returns_skipped_without_fetch(refresh_database):
    _, factory = refresh_database
    feed_id = await _seed_feed(
        factory,
        rss_url="https://feeds.example.com/locked.xml",
    )
    fetcher = _FixtureFetcher({"https://feeds.example.com/locked.xml": b"unused"})
    runner = PodcastFeedRefreshRunner(
        session_factory=factory,
        fetcher=fetcher,
        parser=_FixtureParser({}),
        ownership=_DeniedOwnership(),
        clock=lambda: _NOW,
    )

    result = await runner.refresh_one(feed_id, reason="scheduled")

    assert result.status == "skipped"
    assert result.failure_code == "rss_refresh_owned_elsewhere"
    assert fetcher.fetch_calls == []


@pytest.mark.asyncio
async def test_scheduled_refresh_rechecks_freshness_before_fetch(refresh_database):
    _, factory = refresh_database
    feed_id = await _seed_feed(
        factory,
        rss_url="https://feeds.example.com/fresh-again.xml",
        last_fetched_at=_NOW - timedelta(minutes=5),
    )
    fetcher = _FixtureFetcher({"https://feeds.example.com/fresh-again.xml": b"unused"})
    runner = PodcastFeedRefreshRunner(
        session_factory=factory,
        fetcher=fetcher,
        parser=_FixtureParser({}),
        clock=lambda: _NOW,
    )

    result = await runner.refresh_one(
        feed_id,
        reason="scheduled",
        max_age_seconds=12 * 60 * 60,
    )

    assert result.status == "skipped"
    assert result.failure_code == "rss_feed_fresh"
    assert fetcher.fetch_calls == []


@pytest.mark.asyncio
async def test_malformed_document_keeps_previous_success_state(refresh_database):
    _, factory = refresh_database
    previous_fetch = _NOW - timedelta(days=1)
    feed_id = await _seed_feed(
        factory,
        rss_url="https://feeds.example.com/malformed.xml",
        last_fetched_at=previous_fetch,
    )
    document = b"malformed"
    runner = PodcastFeedRefreshRunner(
        session_factory=factory,
        fetcher=_FixtureFetcher({"https://feeds.example.com/malformed.xml": document}),
        parser=_FixtureParser({document: FeedParseError("rss_malformed", "invalid")}),
        clock=lambda: _NOW,
    )

    result = await runner.refresh_one(feed_id, reason="manual")

    assert result.status == "failed"
    assert result.failure_code == "rss_malformed"
    async with factory() as db:
        feed = await db.get(PodcastFeed, feed_id)
    assert feed is not None
    assert ensure_utc_datetime(feed.last_fetched_at) == previous_fetch


@pytest.mark.asyncio
async def test_reconcile_splits_incoming_guids_into_fixed_batches(refresh_database):
    engine, factory = refresh_database
    feed_id = await _seed_feed(
        factory,
        rss_url="https://feeds.example.com/batches.xml",
    )
    document = b"batches"
    statements: list[str] = []

    def record_statement(_conn, _cursor, statement, _params, _context, _many):
        statements.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", record_statement)
    yields = 0

    async def record_yield():
        nonlocal yields
        yields += 1
        await asyncio.sleep(0)

    runner = PodcastFeedRefreshRunner(
        session_factory=factory,
        fetcher=_FixtureFetcher({"https://feeds.example.com/batches.xml": document}),
        parser=_FixtureParser(
            {document: _payload(*[_episode(f"guid-{i}") for i in range(401)])}
        ),
        clock=lambda: _NOW,
        yield_control=record_yield,
    )

    result = await runner.refresh_one(feed_id, reason="manual")

    event.remove(engine.sync_engine, "before_cursor_execute", record_statement)
    episode_selects = [
        statement
        for statement in statements
        if statement.lstrip().lower().startswith("select")
        and "from podcast_episodes" in statement.lower()
        and "count(" not in statement.lower()
    ]
    assert result.status == "refreshed"
    assert result.new_episodes == 401
    assert len(episode_selects) == 2
    assert yields == 2


@pytest.mark.asyncio
async def test_feed_elapsed_budget_returns_categorized_failure(refresh_database):
    _, factory = refresh_database
    feed_id = await _seed_feed(
        factory,
        rss_url="https://feeds.example.com/slow.xml",
    )

    class _SlowParser:
        async def parse(self, _document: bytes):
            await asyncio.sleep(60)

    runner = PodcastFeedRefreshRunner(
        session_factory=factory,
        fetcher=_FixtureFetcher({"https://feeds.example.com/slow.xml": b"slow"}),
        parser=_SlowParser(),
        clock=lambda: _NOW,
    )

    result = await runner.refresh_one(
        feed_id,
        reason="manual",
        budget=RefreshBudget(max_body_bytes=1024, max_elapsed_seconds=0.01),
    )

    assert result.status == "failed"
    assert result.failure_code == "rss_refresh_timeout"


@pytest.mark.asyncio
async def test_cancellation_rolls_back_active_feed(refresh_database):
    _, factory = refresh_database
    feed_id = await _seed_feed(
        factory,
        rss_url="https://feeds.example.com/cancel.xml",
    )
    document = b"cancel"
    fetcher = _FixtureFetcher({"https://feeds.example.com/cancel.xml": document})
    parser = _FixtureParser(
        {document: _payload(*[_episode(f"new-{index}") for index in range(401)])}
    )
    yields = 0

    async def cancel_after_first_batch():
        nonlocal yields
        yields += 1
        raise asyncio.CancelledError()

    runner = PodcastFeedRefreshRunner(
        session_factory=factory,
        fetcher=fetcher,
        parser=parser,
        clock=lambda: _NOW,
        yield_control=cancel_after_first_batch,
    )

    with pytest.raises(asyncio.CancelledError):
        await runner.refresh_one(feed_id, reason="manual")

    async with factory() as db:
        count = (
            await db.execute(
                select(func.count(PodcastEpisode.id)).where(
                    PodcastEpisode.feed_id == feed_id
                )
            )
        ).scalar_one()
        feed = await db.get(PodcastFeed, feed_id)
    assert yields == 1
    assert count == 0
    assert feed is not None
    assert feed.last_fetched_at is None
