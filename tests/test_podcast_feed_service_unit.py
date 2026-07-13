import asyncio
from datetime import datetime
from types import SimpleNamespace

import pytest
import httpx

from app.config import Settings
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


class _AsyncSessionContext:
    def __init__(self, db):
        self.db = db

    async def __aenter__(self):
        return self.db

    async def __aexit__(self, exc_type, exc, tb):
        return False


class _RollbackSensitiveFeed:
    def __init__(self, feed_id, db):
        self._feed_id = feed_id
        self._db = db

    @property
    def id(self):
        if self._db.rollbacks:
            raise RuntimeError("expired after rollback")
        return self._feed_id


@pytest.mark.asyncio
async def test_parse_feed_extracts_metadata_and_audio_entries(monkeypatch):
    service = PodcastFeedService()

    class _FakeResponse:
        text = "<rss />"

        def raise_for_status(self):
            return None

    class _FakeClient:
        def __init__(self, **kwargs):
            _ = kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url, headers=None):
            _ = (url, headers)
            return _FakeResponse()

    fake_feed = SimpleNamespace(
        feed={
            "title": "My Feed",
            "description": "desc",
            "author": "host",
            "link": "https://site",
        },
        entries=[
            {
                "title": "Episode A",
                "summary": "summary",
                "links": [
                    {
                        "href": "https://audio-a.mp3",
                        "type": "audio/mpeg",
                        "length": "123",
                    }
                ],
                "id": "guid-a",
            }
        ],
    )

    async def _fake_run_in_threadpool(func, *args, **kwargs):
        _ = (func, args, kwargs)
        return fake_feed

    monkeypatch.setattr(
        "app.services.content.podcast.podcast_feed_service.httpx.AsyncClient", _FakeClient
    )
    monkeypatch.setattr(
        "app.services.content.podcast.podcast_feed_service.run_in_threadpool",
        _fake_run_in_threadpool,
    )

    parsed = await service.parse_feed("https://example.com/feed.rss")

    assert parsed["feed"]["title"] == "My Feed"
    assert len(parsed["episodes"]) == 1
    assert parsed["episodes"][0]["guid"] == "guid-a"
    assert parsed["episodes"][0]["audio_url"] == "https://audio-a.mp3"


@pytest.mark.asyncio
async def test_parse_feed_fetch_failure_includes_exception_type(monkeypatch):
    service = PodcastFeedService()

    class _FakeClient:
        def __init__(self, **kwargs):
            _ = kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url, headers=None):
            _ = (url, headers)
            raise httpx.ConnectError("")

    monkeypatch.setattr(
        "app.services.content.podcast.podcast_feed_service.httpx.AsyncClient", _FakeClient
    )

    with pytest.raises(ValueError) as exc_info:
        await service.parse_feed("https://example.com/feed.rss")

    assert "Failed to fetch feed: ConnectError" in str(exc_info.value)


@pytest.mark.asyncio
async def test_refresh_feed_upserts_episodes_without_duplication(monkeypatch):
    service = PodcastFeedService()

    feed = SimpleNamespace(
        id=1, rss_url="https://example.com/feed.rss", last_fetched_at=None
    )
    existing_episode = SimpleNamespace(
        guid="guid-a",
        file_size=None,
        chapters=None,
        duration_seconds=0,
        image_url=None,
    )

    async def _fake_parse_feed(rss_url):
        assert rss_url == "https://example.com/feed.rss"
        return {
            "feed": {},
            "episodes": [
                {
                    "guid": "guid-a",
                    "title": "Episode A",
                    "description": "updated",
                    "audio_url": "https://audio-a.mp3",
                    "file_size": 321,
                    "duration_seconds": 111,
                    "chapters": [{"startTime": 0, "title": "Intro"}],
                    "image_url": "https://img/a.jpg",
                    "published_at": datetime.utcnow(),
                },
                {
                    "guid": "guid-b",
                    "title": "Episode B",
                    "description": "new",
                    "audio_url": "https://audio-b.mp3",
                    "file_size": 222,
                    "duration_seconds": 99,
                    "chapters": [],
                    "image_url": None,
                    "published_at": datetime.utcnow(),
                },
            ],
        }

    monkeypatch.setattr(service, "parse_feed", _fake_parse_feed)

    db = _RecordingDB(
        [
            _ExecResult(scalar_one_or_none=SimpleNamespace(id=1)),
            _ExecResult(scalar_one_or_none=feed),
            _ExecResult(scalars_all=[existing_episode]),
        ]
    )

    new_count = await service.refresh_feed(db, user_id="u1", feed_id=1)

    assert new_count == 1
    feed_select = str(db.statements[1].compile(compile_kwargs={"literal_binds": True}))
    assert "for update" in feed_select.lower()
    assert existing_episode.duration_seconds == 111
    assert existing_episode.file_size == 321
    assert len(db.added) == 1
    assert feed.episode_count == 2
    assert db.commits == 1


@pytest.mark.asyncio
async def test_refresh_feed_updates_existing_feed_image_url(monkeypatch):
    service = PodcastFeedService()

    feed = SimpleNamespace(
        id=1,
        rss_url="https://example.com/feed.rss",
        image_url="https://cdn.example.com/stale.jpg",
        last_fetched_at=None,
    )

    async def _fake_parse_feed(rss_url):
        assert rss_url == "https://example.com/feed.rss"
        return {
            "feed": {"image_url": "https://cdn.example.com/current.jpg"},
            "episodes": [],
        }

    monkeypatch.setattr(service, "parse_feed", _fake_parse_feed)

    db = _FakeDB([_ExecResult(scalars_all=[])])

    new_count = await service._refresh_feed_record(db, feed)

    assert new_count == 0
    assert feed.image_url == "https://cdn.example.com/current.jpg"
    assert feed.episode_count == 0
    assert db.commits == 1


@pytest.mark.asyncio
async def test_refresh_due_subscribed_feeds_refreshes_due_subscribed_feeds(monkeypatch):
    service = PodcastFeedService()
    feeds = [SimpleNamespace(id=10), SimpleNamespace(id=11)]
    db = _RecordingDB([_ExecResult(scalars_all=feeds)])
    refreshed_feed_ids = []

    async def _fake_refresh_feed_by_id(db_arg, feed_id, **kwargs):
        assert db_arg is db
        assert kwargs == {"max_age_seconds": 12 * 60 * 60, "skip_locked": True}
        refreshed_feed_ids.append(feed_id)
        return {10: 3, 11: 0}[feed_id]

    monkeypatch.setattr(service, "refresh_feed_by_id", _fake_refresh_feed_by_id)

    result = await service.refresh_due_subscribed_feeds(
        db,
        max_age_seconds=12 * 60 * 60,
    )

    compiled = str(db.statements[0].compile(compile_kwargs={"literal_binds": True}))
    compiled_lower = compiled.lower()

    assert result == {
        "feeds_checked": 2,
        "feeds_refreshed": 2,
        "failed_feeds": 0,
        "new_episodes": 3,
    }
    assert refreshed_feed_ids == [10, 11]
    assert "podcast_feed_subscriptions" in compiled_lower
    assert "last_fetched_at" in compiled_lower
    assert "is null" in compiled_lower
    assert "distinct" not in compiled_lower


@pytest.mark.asyncio
async def test_refresh_due_subscribed_feeds_continues_after_feed_failure(monkeypatch):
    service = PodcastFeedService()
    feeds = [SimpleNamespace(id=10), SimpleNamespace(id=11)]
    db = _FakeDB([_ExecResult(scalars_all=feeds)])
    refreshed_feed_ids = []

    async def _fake_refresh_feed_by_id(_db, feed_id, **_kwargs):
        refreshed_feed_ids.append(feed_id)
        if feed_id == 10:
            raise RuntimeError("rss unavailable")
        return 4

    monkeypatch.setattr(service, "refresh_feed_by_id", _fake_refresh_feed_by_id)

    result = await service.refresh_due_subscribed_feeds(
        db,
        max_age_seconds=12 * 60 * 60,
    )

    assert result == {
        "feeds_checked": 2,
        "feeds_refreshed": 1,
        "failed_feeds": 1,
        "new_episodes": 4,
    }
    assert refreshed_feed_ids == [10, 11]
    assert db.rollbacks == 1


@pytest.mark.asyncio
async def test_refresh_due_subscribed_feeds_does_not_read_feed_objects_after_rollback(
    monkeypatch,
):
    service = PodcastFeedService()
    db = _FakeDB([])
    db._results = [
        _ExecResult(
            scalars_all=[
                _RollbackSensitiveFeed(10, db),
                _RollbackSensitiveFeed(11, db),
            ]
        )
    ]
    refreshed_feed_ids = []

    async def _fake_refresh_feed_by_id(_db, feed_id, **_kwargs):
        refreshed_feed_ids.append(feed_id)
        if feed_id == 10:
            raise RuntimeError("rss unavailable")
        return 1

    monkeypatch.setattr(service, "refresh_feed_by_id", _fake_refresh_feed_by_id)

    result = await service.refresh_due_subscribed_feeds(
        db,
        max_age_seconds=12 * 60 * 60,
    )

    assert result == {
        "feeds_checked": 2,
        "feeds_refreshed": 1,
        "failed_feeds": 1,
        "new_episodes": 1,
    }
    assert refreshed_feed_ids == [10, 11]


@pytest.mark.asyncio
async def test_start_subscribed_feed_auto_refresher_runs_after_startup_delay(monkeypatch):
    service = PodcastFeedService()
    db = object()
    sleep_calls = []
    refresh_calls = []

    async def _fake_refresh_due_subscribed_feeds(db_arg, *, max_age_seconds):
        assert db_arg is db
        refresh_calls.append(max_age_seconds)
        return {
            "feeds_checked": 1,
            "feeds_refreshed": 1,
            "failed_feeds": 0,
            "new_episodes": 2,
        }

    async def _fake_sleep(seconds):
        sleep_calls.append(seconds)
        if seconds == 30:
            raise asyncio.CancelledError()

    monkeypatch.setattr(
        service,
        "refresh_due_subscribed_feeds",
        _fake_refresh_due_subscribed_feeds,
    )

    with pytest.raises(asyncio.CancelledError):
        await service.start_subscribed_feed_auto_refresher(
            interval_seconds=30,
            initial_delay=5,
            session_factory=lambda: _AsyncSessionContext(db),
            sleep=_fake_sleep,
        )

    assert sleep_calls == [5, 30]
    assert refresh_calls == [30]


def test_podcast_auto_refresh_settings_default_to_twelve_hours(monkeypatch):
    monkeypatch.delenv("PODCAST_AUTO_REFRESH_ENABLED", raising=False)
    monkeypatch.delenv("PODCAST_AUTO_REFRESH_INTERVAL_SECONDS", raising=False)
    monkeypatch.delenv("PODCAST_AUTO_REFRESH_STARTUP_DELAY_SECONDS", raising=False)

    configured = Settings(_env_file=None)

    assert configured.PODCAST_AUTO_REFRESH_ENABLED is True
    assert configured.PODCAST_AUTO_REFRESH_INTERVAL_SECONDS == 12 * 60 * 60
    assert configured.PODCAST_AUTO_REFRESH_STARTUP_DELAY_SECONDS == 300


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
    assert data["episodes"][0]["progress_percent"] == pytest.approx(23.3)
    assert "current_position" not in data["episodes"][0]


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
