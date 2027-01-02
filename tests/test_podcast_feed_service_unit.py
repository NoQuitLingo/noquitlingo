import asyncio
from dataclasses import fields
from datetime import datetime
from types import SimpleNamespace

import pytest

from app.config import Settings
from app.services.content.podcast.episode_reads import PodcastEpisodeSummary
from app.services.content.podcast.podcast_feed_service import PodcastFeedService


class _ExecResult:
    def __init__(
        self, scalar_one_or_none=None, scalar_one=None, scalars_all=None, all_rows=None
    ):
        self._scalar_one_or_none = scalar_one_or_none
        self._scalar_one = scalar_one
        self._scalars_all = scalars_all or []
        self._all_rows = all_rows or []

    def scalar_one_or_none(self):
        return self._scalar_one_or_none

    def scalar_one(self):
        return self._scalar_one

    def scalars(self):
        return SimpleNamespace(all=lambda: list(self._scalars_all))

    def all(self):
        return list(self._all_rows)

    def mappings(self):
        return [
            {
                **{
                    f"episode__{field.name}": getattr(episode, field.name, None)
                    for field in fields(PodcastEpisodeSummary)
                },
                "PodcastEpisodeProgress": progress,
            }
            for episode, progress in self._all_rows
        ]


class _FakeDB:
    def __init__(self, results):
        self._results = list(results)
        self.added = []
        self.commits = 0
        self.rollbacks = 0

    async def execute(self, _stmt):
        return self._results.pop(0)

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        self.commits += 1

    async def rollback(self):
        self.rollbacks += 1


class _RecordingDB(_FakeDB):
    def __init__(self, results):
        super().__init__(results)
        self.statements = []

    async def execute(self, stmt):
        self.statements.append(stmt)
        return await super().execute(stmt)


@pytest.mark.asyncio
async def test_parse_feed_delegates_to_bounded_runner():
    class _Runner:
        async def parse_url(self, rss_url):
            assert rss_url == "https://example.com/feed.rss"
            return {"feed": {"title": "My Feed"}, "episodes": []}

    service = PodcastFeedService(refresh_runner=_Runner())

    parsed = await service.parse_feed("https://example.com/feed.rss")

    assert parsed["feed"]["title"] == "My Feed"


@pytest.mark.asyncio
async def test_refresh_feed_uses_runner_owned_subscription_session():
    calls = []

    class _Runner:
        async def is_subscribed(self, **kwargs):
            calls.append(("subscription", kwargs))
            return True

        async def refresh_one(self, feed_id, **kwargs):
            calls.append(("refresh", feed_id, kwargs))
            return SimpleNamespace(
                status="refreshed",
                new_episodes=2,
                failure_code=None,
            )

    service = PodcastFeedService(refresh_runner=_Runner())
    db = _FakeDB([])

    count = await service.refresh_feed(db, user_id="u1", feed_id=7)

    assert count == 2
    assert db.rollbacks == 0
    assert calls == [
        ("subscription", {"user_id": "u1", "feed_id": 7}),
        ("refresh", 7, {"reason": "manual"}),
    ]


@pytest.mark.asyncio
async def test_refresh_feed_does_not_dispatch_for_non_subscriber():
    class _Runner:
        async def is_subscribed(self, **_kwargs):
            return False

        async def refresh_one(self, *_args, **_kwargs):
            raise AssertionError("runner must not be called")

    service = PodcastFeedService(refresh_runner=_Runner())
    db = _FakeDB([])

    count = await service.refresh_feed(db, user_id="u1", feed_id=7)

    assert count == 0
    assert db.rollbacks == 0


@pytest.mark.asyncio
async def test_refresh_due_subscribed_feeds_maps_runner_stats():
    calls = []

    class _Runner:
        async def run_due(self, **kwargs):
            calls.append(kwargs)
            return SimpleNamespace(
                feeds_checked=2,
                feeds_refreshed=1,
                failed_feeds=1,
                new_episodes=3,
            )

    service = PodcastFeedService(refresh_runner=_Runner())
    db = _FakeDB([])

    result = await service.refresh_due_subscribed_feeds(
        db,
        max_age_seconds=12 * 60 * 60,
    )

    assert result == {
        "feeds_checked": 2,
        "feeds_refreshed": 1,
        "failed_feeds": 1,
        "new_episodes": 3,
    }
    assert db.rollbacks == 0
    assert calls[0]["max_age_seconds"] == 12 * 60 * 60


@pytest.mark.asyncio
async def test_start_subscribed_feed_auto_refresher_runs_after_startup_delay():
    refresh_calls = []
    sleep_calls = []

    class _Runner:
        async def run_due(self, **kwargs):
            refresh_calls.append(kwargs)
            return SimpleNamespace()

    async def fake_sleep(seconds):
        sleep_calls.append(seconds)
        if seconds == 30:
            raise asyncio.CancelledError()

    service = PodcastFeedService(refresh_runner=_Runner())

    with pytest.raises(asyncio.CancelledError):
        await service.start_subscribed_feed_auto_refresher(
            interval_seconds=30,
            initial_delay=5,
            sleep=fake_sleep,
        )

    assert sleep_calls == [5, 30]
    assert len(refresh_calls) == 1
    assert refresh_calls[0]["max_age_seconds"] == 30


@pytest.mark.asyncio
async def test_auto_refresher_continues_after_cycle_level_failure():
    attempts = 0
    sleeps = 0

    class _Runner:
        async def run_due(self, **_kwargs):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise RuntimeError("database unavailable")
            return SimpleNamespace()

    async def fake_sleep(_seconds):
        nonlocal sleeps
        sleeps += 1
        if sleeps == 2:
            raise asyncio.CancelledError()

    service = PodcastFeedService(refresh_runner=_Runner())

    with pytest.raises(asyncio.CancelledError):
        await service.start_subscribed_feed_auto_refresher(
            interval_seconds=30,
            sleep=fake_sleep,
        )

    assert attempts == 2


def test_podcast_auto_refresh_settings_default_to_twelve_hours(monkeypatch):
    monkeypatch.delenv("PODCAST_AUTO_REFRESH_ENABLED", raising=False)
    monkeypatch.delenv("PODCAST_AUTO_REFRESH_INTERVAL_SECONDS", raising=False)
    monkeypatch.delenv("PODCAST_AUTO_REFRESH_STARTUP_DELAY_SECONDS", raising=False)

    configured = Settings(_env_file=None)

    assert configured.PODCAST_AUTO_REFRESH_ENABLED is True
    assert configured.PODCAST_AUTO_REFRESH_INTERVAL_SECONDS == 12 * 60 * 60
    assert configured.PODCAST_AUTO_REFRESH_STARTUP_DELAY_SECONDS == 300
    assert not hasattr(configured, "PODCAST_REFRESH_MAX_BODY_BYTES")
    assert not hasattr(configured, "PODCAST_REFRESH_MAX_ELAPSED_SECONDS")


@pytest.mark.asyncio
async def test_get_feed_with_episodes_applies_query_and_pagination():
    service = PodcastFeedService()

    feed = SimpleNamespace(id=1)
    episode = SimpleNamespace(
        id=9,
        guid="guid-9",
        title="Search Match",
        description="desc",
        audio_url="https://audio.mp3",
        file_size=123,
        duration_seconds=45,
        chapters=[],
        image_url=None,
        published_at=datetime.utcnow(),
        transcript_status="none",
    )
    state = SimpleNamespace(
        position_seconds=10.5,
        last_synced_at=None,
        duration_seconds=45.0,
        is_finished=False,
    )

    db = _FakeDB(
        [
            _ExecResult(scalar_one_or_none=SimpleNamespace(id=1)),
            _ExecResult(scalar_one_or_none=feed),
            _ExecResult(scalar_one=1),
            _ExecResult(all_rows=[(episode, state)]),
        ]
    )

    data = await service.get_feed_with_episodes(
        db=db,
        user_id="u1",
        feed_id=1,
        limit=1,
        offset=0,
        query="search",
    )

    assert data is not None
    assert data["is_subscribed"] is True
    assert data["total_episodes"] == 1
    assert len(data["episodes"]) == 1
    assert data["episodes"][0]["id"] == 9
    assert data["episodes"][0]["position_seconds"] == 10.5
    assert data["episodes"][0]["position_updated_at_ms"] is None
    assert data["episodes"][0]["progress_percent"] == pytest.approx(23.3)
    assert "current_position" not in data["episodes"][0]


@pytest.mark.asyncio
async def test_feed_detail_schedules_existing_feed_artwork_prewarm():
    scheduled: list[dict] = []
    service = PodcastFeedService(
        artwork_prewarm_scheduler=lambda **kwargs: scheduled.append(kwargs) or 1,
    )
    feed = SimpleNamespace(id=1, image_url="https://cdn.example.com/feed.jpg")
    episode = SimpleNamespace(
        id=9,
        guid="guid-9",
        title="Episode",
        description="desc",
        audio_url="https://audio.mp3",
        file_size=123,
        duration_seconds=45,
        chapters=[],
        image_url=None,
        published_at=datetime.utcnow(),
        transcript_status="none",
    )
    state = SimpleNamespace(
        position_seconds=0,
        last_synced_at=None,
        duration_seconds=45.0,
        is_finished=False,
    )
    db = _FakeDB(
        [
            _ExecResult(scalar_one_or_none=SimpleNamespace(id=1)),
            _ExecResult(scalar_one_or_none=feed),
            _ExecResult(scalar_one=1),
            _ExecResult(all_rows=[(episode, state)]),
        ]
    )

    await service.get_feed_with_episodes(db=db, user_id="u1", feed_id=1)

    assert scheduled == [{"feed_source_url": "https://cdn.example.com/feed.jpg"}]


@pytest.mark.asyncio
async def test_get_feed_with_episodes_filters_finished_rows_in_count_and_page_queries():
    service = PodcastFeedService()

    feed = SimpleNamespace(id=1)
    episode = SimpleNamespace(
        id=11,
        guid="guid-11",
        title="Finished Episode",
        description="desc",
        audio_url="https://audio.mp3",
        file_size=123,
        duration_seconds=45,
        chapters=[],
        image_url=None,
        published_at=datetime.utcnow(),
        transcript_status="completed",
    )
    state = SimpleNamespace(
        position_seconds=45.0,
        last_synced_at=None,
        duration_seconds=45.0,
        is_finished=True,
    )

    db = _RecordingDB(
        [
            _ExecResult(scalar_one_or_none=SimpleNamespace(id=1)),
            _ExecResult(scalar_one_or_none=feed),
            _ExecResult(scalar_one=1),
            _ExecResult(all_rows=[(episode, state)]),
        ]
    )

    data = await service.get_feed_with_episodes(
        db=db,
        user_id="u1",
        feed_id=1,
        limit=1,
        offset=0,
        query="",
        progress_filter="finished",
    )

    compiled = "\n".join(
        str(stmt.compile(compile_kwargs={"literal_binds": True}))
        for stmt in db.statements[2:]
    ).lower()

    assert data is not None
    assert data["total_episodes"] == 1
    assert "is_finished" in compiled
    assert "true" in compiled


@pytest.mark.asyncio
async def test_get_feed_with_episodes_filters_unfinished_rows_in_count_and_page_queries():
    service = PodcastFeedService()

    feed = SimpleNamespace(id=1)
    episode = SimpleNamespace(
        id=12,
        guid="guid-12",
        title="Unfinished Episode",
        description="desc",
        audio_url="https://audio.mp3",
        file_size=123,
        duration_seconds=45,
        chapters=[],
        image_url=None,
        published_at=datetime.utcnow(),
        transcript_status="none",
    )

    db = _RecordingDB(
        [
            _ExecResult(scalar_one_or_none=SimpleNamespace(id=1)),
            _ExecResult(scalar_one_or_none=feed),
            _ExecResult(scalar_one=1),
            _ExecResult(all_rows=[(episode, None)]),
        ]
    )

    data = await service.get_feed_with_episodes(
        db=db,
        user_id="u1",
        feed_id=1,
        limit=1,
        offset=0,
        query="",
        progress_filter="unfinished",
    )

    compiled = "\n".join(
        str(stmt.compile(compile_kwargs={"literal_binds": True}))
        for stmt in db.statements[2:]
    ).lower()

    assert data is not None
    assert data["total_episodes"] == 1
    assert "is_finished" in compiled
    assert "is null" in compiled or "false" in compiled
