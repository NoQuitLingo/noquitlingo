from datetime import datetime
from types import SimpleNamespace

import pytest

from app.services.content.podcast_feed_service import PodcastFeedService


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

    async def execute(self, _stmt):
        return self._results.pop(0)

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        self.commits += 1


class _RecordingDB(_FakeDB):
    def __init__(self, results):
        super().__init__(results)
        self.statements = []

    async def execute(self, stmt):
        self.statements.append(stmt)
        return await super().execute(stmt)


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
        "app.services.content.podcast_feed_service.httpx.AsyncClient", _FakeClient
    )
    monkeypatch.setattr(
        "app.services.content.podcast_feed_service.run_in_threadpool",
        _fake_run_in_threadpool,
    )

    parsed = await service.parse_feed("https://example.com/feed.rss")

    assert parsed["feed"]["title"] == "My Feed"
    assert len(parsed["episodes"]) == 1
    assert parsed["episodes"][0]["guid"] == "guid-a"
    assert parsed["episodes"][0]["audio_url"] == "https://audio-a.mp3"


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

    db = _FakeDB(
        [
            _ExecResult(scalar_one_or_none=SimpleNamespace(id=1)),
            _ExecResult(scalar_one_or_none=feed),
            _ExecResult(scalars_all=[existing_episode]),
        ]
    )

    new_count = await service.refresh_feed(db, user_id="u1", feed_id=1)

    assert new_count == 1
    assert existing_episode.duration_seconds == 111
    assert existing_episode.file_size == 321
    assert len(db.added) == 1
    assert db.commits == 1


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
        resume_position_seconds=10.5,
        furthest_position_seconds=20.0,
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
    assert data["episodes"][0]["current_position"] == 10.5
    assert data["episodes"][0]["progress_percent"] == 44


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
        resume_position_seconds=45.0,
        furthest_position_seconds=45.0,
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
