from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.api.routers.content_interfaces import content_player as router
from app.models.content.content_schemas import ContentBundle, SourceType


class _ExecResult:
    def __init__(self, first_value=None, scalar_value=None):
        self._first_value = first_value
        self._scalar_value = scalar_value

    def first(self):
        return self._first_value

    def scalar_one_or_none(self):
        return self._scalar_value


class _FakeDB:
    def __init__(self, results):
        self._results = list(results)

    async def execute(self, _stmt):
        return self._results.pop(0)


@pytest.mark.asyncio
async def test_get_player_content_dispatch_and_invalid_source(monkeypatch):
    async def fake_podcast(episode_id, user_id, db):
        return {"kind": "podcast", "episode_id": episode_id, "user_id": user_id}

    async def fake_audiobook(book_id, track_index, user_id, db):
        return {"kind": "audiobook", "book_id": book_id, "track_index": track_index}

    monkeypatch.setattr(router, "_get_podcast_player_content", fake_podcast)
    monkeypatch.setattr(router, "_get_audiobook_player_content", fake_audiobook)

    podcast = await router.get_player_content(
        "podcast",
        "12",
        track=0,
        user_id="u1",
        db=object(),
    )
    assert podcast["episode_id"] == 12

    audiobook = await router.get_player_content(
        "audiobook",
        "book-a",
        track=2,
        user_id="u1",
        db=object(),
    )
    assert audiobook["track_index"] == 2

    with pytest.raises(HTTPException) as exc:
        await router.get_player_content("rss", "x", user_id="u1", db=object())
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_get_podcast_player_content_not_found_and_missing_transcript(
    monkeypatch,
):
    class _FakeCacheService:
        async def get(self, _key):
            return None

        async def set(self, _key, _value, ttl_seconds=None):
            return None

        def namespaced(self, *parts):
            return ":".join(parts)

    monkeypatch.setattr(router, "cache_service", _FakeCacheService())

    db_not_found = _FakeDB([_ExecResult(first_value=None)])
    with pytest.raises(HTTPException) as exc:
        await router._get_podcast_player_content(1, "u1", db_not_found)
    assert exc.value.status_code == 404

    episode = SimpleNamespace(
        id=1,
        title="Ep",
        audio_url="https://example.com/a.mp3",
        transcript_status="pending",
        transcript_segments=[],
        description="desc",
        duration_seconds=10,
        published_at=None,
        image_url=None,
    )
    feed = SimpleNamespace(id=3, title="Feed", image_url=None)
    db_no_transcript = _FakeDB([_ExecResult(first_value=(episode, feed, None))])
    with pytest.raises(HTTPException) as exc2:
        await router._get_podcast_player_content(1, "u1", db_no_transcript)
    assert exc2.value.status_code == 400


@pytest.mark.asyncio
async def test_get_podcast_player_content_success_sorts_segments_and_capabilities(
    monkeypatch,
):
    episode = SimpleNamespace(
        id=9,
        title="Episode 9",
        audio_url="https://example.com/9.mp3",
        transcript_status="completed",
        transcript_segments=[
            {"text": "later", "start_time": 2.0, "end_time": 2.0},
            {"text": "earlier", "start_time": 1.0, "end_time": 1.6},
        ],
        description="episode desc",
        duration_seconds=33,
        published_at=None,
        image_url=None,
    )
    feed = SimpleNamespace(id=11, title="Feed title", image_url="img.png")
    user_state = SimpleNamespace(
        current_position_seconds=850.0,
        resume_position_seconds=5.5,
        furthest_position_seconds=850.0,
        duration_seconds=1000.0,
        progress_percent=85,
        is_finished=True,
    )
    db = _FakeDB([_ExecResult(first_value=(episode, feed, user_state))])

    class _FakeCacheService:
        async def get(self, _key):
            return None

        async def set(self, _key, _value, ttl_seconds=None):
            return None

        def namespaced(self, *parts):
            return ":".join(parts)

    monkeypatch.setattr(router, "cache_service", _FakeCacheService())

    provider = SimpleNamespace(get_capabilities=lambda: {"has_audio": True})
    monkeypatch.setattr(
        router.content_service, "get_provider", lambda _source: provider
    )

    bundle = await router._get_podcast_player_content(9, "u1", db)

    assert isinstance(bundle, ContentBundle)
    assert bundle.source_type == SourceType.PODCAST
    assert bundle.blocks[0].text == "earlier"
    assert bundle.blocks[1].end_time > bundle.blocks[1].start_time
    assert bundle.metadata["current_position"] == 5.5
    assert bundle.metadata["resume_position_seconds"] == 5.5
    assert bundle.metadata["furthest_position_seconds"] == 850.0
    assert bundle.metadata["progress_percent"] == 85
    assert bundle.metadata["is_finished"] is True
    assert bundle.metadata["capabilities"]["has_audio"] is True


@pytest.mark.asyncio
async def test_get_podcast_player_content_reuses_cached_static_bundle(monkeypatch):
    episode = SimpleNamespace(
        id=21,
        title="Episode 21",
        audio_url="https://example.com/21.mp3",
        transcript_status="completed",
        transcript_segments=[
            {"text": "first", "start_time": 0.0, "end_time": 1.0},
            {"text": "second", "start_time": 1.0, "end_time": 2.0},
        ],
        description="episode desc",
        duration_seconds=42,
        published_at=None,
        image_url=None,
    )
    feed = SimpleNamespace(id=7, title="Feed title", image_url="img.png")
    first_state = SimpleNamespace(current_position_seconds=1.25, is_finished=False)
    second_state = SimpleNamespace(current_position_seconds=8.5, is_finished=True)
    db = _FakeDB(
        [
            _ExecResult(first_value=(episode, feed, first_state)),
            _ExecResult(scalar_value=second_state),
        ]
    )

    class _FakeCacheService:
        def __init__(self):
            self.values = {}

        async def get(self, key):
            return self.values.get(key)

        async def set(self, key, value, ttl_seconds=None):
            self.values[key] = value

        def namespaced(self, *parts):
            return ":".join(parts)

    provider = SimpleNamespace(get_capabilities=lambda: {"has_audio": True})
    monkeypatch.setattr(
        router.content_service, "get_provider", lambda _source: provider
    )
    monkeypatch.setattr(router, "cache_service", _FakeCacheService())

    first_bundle = await router._get_podcast_player_content(21, "u1", db)
    second_bundle = await router._get_podcast_player_content(21, "u1", db)

    assert isinstance(first_bundle, ContentBundle)
    assert isinstance(second_bundle, ContentBundle)
    assert second_bundle.metadata["current_position"] == 8.5
    assert second_bundle.metadata["is_finished"] is True


@pytest.mark.asyncio
async def test_get_audiobook_player_content_success_and_errors(monkeypatch):
    class _ProviderOK:
        async def fetch(self, book_id, track_index):
            return {"id": book_id, "track": track_index}

    class _ProviderNotFound:
        async def fetch(self, book_id, track_index):
            raise FileNotFoundError("book missing")

    class _ProviderErr:
        async def fetch(self, book_id, track_index):
            raise RuntimeError("boom")

    class _ProgressDB:
        async def execute(self, _stmt):
            return _ExecResult(scalar_value=None)

    import app.services.content_providers.audiobook_provider as ap

    monkeypatch.setattr(ap, "AudiobookProvider", _ProviderOK)

    ok = await router._get_audiobook_player_content("book-1", 1, "u1", _ProgressDB())
    assert ok["id"] == "book-1"

    monkeypatch.setattr(ap, "AudiobookProvider", _ProviderNotFound)
    with pytest.raises(HTTPException) as exc:
        await router._get_audiobook_player_content("book-2", 0, "u1", _ProgressDB())
    assert exc.value.status_code == 404

    monkeypatch.setattr(ap, "AudiobookProvider", _ProviderErr)
    with pytest.raises(HTTPException) as exc2:
        await router._get_audiobook_player_content("book-3", 0, "u1", _ProgressDB())
    assert exc2.value.status_code == 500
