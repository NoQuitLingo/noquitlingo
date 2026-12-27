import gzip
import hashlib
import json
import threading
from types import SimpleNamespace

import pytest
from fastapi import HTTPException, Request, Response

from app.api.routers.content_interfaces import content_player as router
from app.models.content.content_schemas import ContentBundle, SourceType
from app.models.content.podcast_orm import PodcastEpisodeProgress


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
        self.execute_count = 0
        self.close_calls = 0

    async def execute(self, _stmt):
        self.execute_count += 1
        return self._results.pop(0)

    async def close(self):
        self.close_calls += 1


def _request(
    *, accept_encoding: str | None = None, if_none_match: str | None = None
) -> Request:
    headers = []
    if accept_encoding is not None:
        headers.append((b"accept-encoding", accept_encoding.encode("ascii")))
    if if_none_match is not None:
        headers.append((b"if-none-match", if_none_match.encode("ascii")))
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/api/content/player/podcast/12",
            "headers": headers,
        }
    )


@pytest.mark.asyncio
async def test_get_player_content_dispatch_and_invalid_source(monkeypatch):
    async def fake_podcast(episode_id, user_id, db):
        return {
            "id": f"podcast:{episode_id}",
            "source_type": "podcast",
            "title": "Podcast",
            "blocks": [],
            "metadata": {"user_id": user_id},
        }

    async def fake_audiobook(book_id, track_index, user_id, db, **kwargs):
        return {"kind": "audiobook", "book_id": book_id, "track_index": track_index}

    monkeypatch.setattr(router, "_get_podcast_player_content", fake_podcast)
    monkeypatch.setattr(router, "_get_audiobook_player_content", fake_audiobook)

    podcast = await router.get_player_content(
        _request(),
        "podcast",
        "12",
        track=0,
        user_id="u1",
        db=object(),
    )
    assert isinstance(podcast, Response)
    assert json.loads(podcast.body)["id"] == "podcast:12"
    assert podcast.headers["content-encoding"] == "identity"
    assert podcast.headers["cache-control"] == "private, no-store"
    assert "x-noquitlingo-local-retention" not in podcast.headers

    audiobook = await router.get_player_content(
        _request(),
        "audiobook",
        "book-a",
        track=2,
        user_id="u1",
        db=object(),
    )
    assert audiobook["track_index"] == 2

    with pytest.raises(HTTPException) as exc:
        await router.get_player_content(
            _request(), "rss", "x", user_id="u1", db=object()
        )
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_get_player_content_encodes_large_podcast_response_off_event_loop(
    monkeypatch,
):
    block = {
        "type": "audio_segment",
        "text": "A compact transcript segment.",
        "start_time": 0.0,
        "end_time": 1.0,
    }
    bundle = {
        "id": "podcast:12",
        "source_type": "podcast",
        "title": "Podcast",
        "audio_url": "https://example.com/audio.mp3",
        "blocks": [
            dict(block, start_time=float(index), end_time=float(index + 1))
            for index in range(3003)
        ],
        "metadata": {"episode_id": 12},
    }

    async def fake_podcast(*_args):
        return bundle

    encoder_threads: list[int] = []
    real_encoder = router._encode_podcast_player_response

    def capture_encoder(payload, *, use_gzip):
        encoder_threads.append(threading.get_ident())
        return real_encoder(payload, use_gzip=use_gzip)

    monkeypatch.setattr(router, "_get_podcast_player_content", fake_podcast)
    monkeypatch.setattr(router, "_encode_podcast_player_response", capture_encoder)
    event_loop_thread = threading.get_ident()

    response = await router.get_player_content(
        _request(accept_encoding="br, gzip"),
        "podcast",
        "12",
        user_id="u1",
        db=object(),
    )

    assert isinstance(response, Response)
    assert response.headers["content-encoding"] == "gzip"
    assert response.headers["vary"] == "Accept-Encoding"
    assert encoder_threads and encoder_threads[0] != event_loop_thread
    decoded = json.loads(gzip.decompress(response.body))
    assert len(decoded["blocks"]) == 3003
    assert set(decoded["blocks"][0]) == {"type", "text", "start_time", "end_time"}
    assert len(gzip.decompress(response.body)) < 500_000


def test_podcast_gzip_negotiation_honors_explicit_quality():
    assert router._accepts_gzip("br, gzip") is True
    assert router._accepts_gzip("*;q=0.5") is True
    assert router._accepts_gzip("gzip;q=0, *;q=1") is False
    assert router._accepts_gzip(None) is False


@pytest.mark.asyncio
async def test_get_podcast_player_content_not_found_and_missing_transcript(
    monkeypatch,
):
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
        transcript_revision="missing",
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
        transcript_revision="a" * 64,
        description="episode desc",
        duration_seconds=33,
        published_at=None,
        image_url=None,
    )
    feed = SimpleNamespace(id=11, title="Feed title", image_url="img.png")
    user_state = PodcastEpisodeProgress(
        position_seconds=5.5,
        duration_seconds=1000.0,
        is_finished=True,
    )
    db = _FakeDB([_ExecResult(first_value=(episode, feed, user_state))])

    provider = SimpleNamespace(get_capabilities=lambda: {"has_audio": True})
    monkeypatch.setattr(
        router.content_service, "get_provider", lambda _source: provider
    )

    bundle = await router._get_podcast_player_content(9, "u1", db)

    assert bundle["source_type"] == SourceType.PODCAST.value
    assert bundle["blocks"][0] == {
        "type": "audio_segment",
        "text": "earlier",
        "start_time": 1.0,
        "end_time": 1.6,
    }
    assert bundle["blocks"][1]["end_time"] > bundle["blocks"][1]["start_time"]
    assert bundle["metadata"]["position_seconds"] == 5.5
    assert bundle["metadata"]["progress_percent"] == user_state.progress_percent == 0.5
    assert bundle["metadata"]["is_finished"] is True
    assert bundle["metadata"]["capabilities"]["has_audio"] is True
    assert bundle["metadata"]["transcript_revision"] == "a" * 64
    assert db.close_calls == 1
    assert "current_position" not in bundle["metadata"]
    assert "resume_position_seconds" not in bundle["metadata"]
    assert "furthest_position_seconds" not in bundle["metadata"]


@pytest.mark.asyncio
async def test_get_podcast_player_content_rebuilds_without_retaining_large_bundle(
    monkeypatch, caplog
):
    episode = SimpleNamespace(
        id=21,
        title="Episode 21",
        audio_url="https://example.com/21.mp3",
        transcript_status="completed",
        transcript_segments=[
            {
                "text": "first",
                "start_time": 0.0,
                "end_time": 1.0,
                "timed_spans": [
                    {"text_start": 0, "text_end": 5, "start_ms": 50, "end_ms": 850}
                ],
            },
            {
                "text": "second",
                "start_time": 1.0,
                "end_time": 2.0,
                # Relative word times do not belong on the episode clock.
                "timed_spans": [
                    {"text_start": 0, "text_end": 6, "start_ms": 0, "end_ms": 650}
                ],
            },
        ],
        transcript_revision="b" * 64,
        description="episode desc",
        duration_seconds=42,
        published_at=None,
        image_url=None,
    )
    feed = SimpleNamespace(id=7, title="Feed title", image_url="img.png")
    first_state = SimpleNamespace(position_seconds=1.25, is_finished=False)
    second_state = SimpleNamespace(position_seconds=8.5, is_finished=True)
    db = _FakeDB(
        [
            _ExecResult(first_value=(episode, feed, first_state)),
            _ExecResult(first_value=(episode, feed, second_state)),
            _ExecResult(first_value=(episode, feed, first_state)),
            _ExecResult(first_value=(episode, feed, second_state)),
        ]
    )

    provider = SimpleNamespace(get_capabilities=lambda: {"has_audio": True})
    monkeypatch.setattr(
        router.content_service, "get_provider", lambda _source: provider
    )
    caplog.set_level("INFO", logger="app.content_player")

    first_bundle = await router._get_podcast_player_content(21, "u1", db)
    second_bundle = await router._get_podcast_player_content(21, "u1", db)

    assert first_bundle["source_type"] == SourceType.PODCAST.value
    assert second_bundle["source_type"] == SourceType.PODCAST.value
    assert second_bundle["metadata"]["position_seconds"] == 8.5
    assert second_bundle["metadata"]["is_finished"] is True
    assert first_bundle["metadata"]["position_seconds"] == 1.25
    assert first_bundle["metadata"]["is_finished"] is False
    assert first_bundle["metadata"]["transcript_revision"] == "b" * 64
    assert second_bundle["metadata"]["transcript_revision"] == "b" * 64
    assert first_bundle is not second_bundle
    assert db.execute_count == db.close_calls == 2
    assert "Podcast player bundle built: episode_id=21 segments=2" in caplog.text

    core_response = await router.get_player_content(
        _request(), "podcast", "21", core=True, user_id="u1", db=db
    )
    assert core_response.status_code == 200
    core = json.loads(core_response.body)
    assert core["blocks"] == first_bundle["blocks"]
    assert core["blocks"][0]["timed_spans"] == [
        {"text_start": 0, "text_end": 5, "start_ms": 50, "end_ms": 850}
    ]
    assert "timed_spans" not in core["blocks"][1]
    assert core["blocks"][1]["text"] == "second"
    assert core["metadata"]["transcript_revision"] == "b" * 64
    assert "audio_url" not in core
    assert (
        not {
            "position_seconds",
            "progress_percent",
            "is_finished",
            "capabilities",
            "image_url",
        }
        & core["metadata"].keys()
    )
    content_revision = core["metadata"].pop("local_content_revision")
    assert (
        content_revision
        == hashlib.sha256(
            json.dumps(core, sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()
    )
    expected_headers = {
        "cache-control": "private, max-age=0",
        "x-noquitlingo-local-retention": "v1",
        "x-noquitlingo-content-key": "player-core/podcast%3A21/v1",
        "x-noquitlingo-content-revision": content_revision,
    }
    for header, value in expected_headers.items():
        assert core_response.headers[header] == value
    assert set(core_response.headers["vary"].split(", ")) == {
        "Authorization",
        "X-NoQuitLingo-Local-Profile-ID",
        "X-NoQuitLingo-Delivery-Capability",
        "Accept-Encoding",
        "X-NoQuitLingo-Accept-Delivery",
    }
    unchanged = await router.get_player_content(
        _request(if_none_match=core_response.headers["etag"]),
        "podcast",
        "21",
        core=True,
        user_id="u1",
        db=db,
    )
    assert unchanged.status_code == 304
    assert not unchanged.body
    for header, value in expected_headers.items():
        assert unchanged.headers[header] == value
    assert db.execute_count == db.close_calls == 4


@pytest.fixture
async def audio_runtime(tmp_path):
    from tests.helpers.audiobook_access import seed_private_audiobook
    from tests.helpers.content_upload_fixtures import create_content_upload_runtime

    runtime = await create_content_upload_runtime(tmp_path)
    try:
        async with runtime.session_factory() as db:
            for book_id in ("book-1", "book-2", "book-3"):
                await seed_private_audiobook(
                    db,
                    book_id=book_id,
                    owners=("u1",),
                    track_ranges=((0, None), (0, None)),
                )
            await db.commit()
        yield runtime
    finally:
        await runtime.close()


@pytest.mark.asyncio
async def test_get_audiobook_player_content_success_and_errors(
    monkeypatch, audio_runtime
):
    class _ProviderOK:
        async def fetch(self, book_id, track_index):
            assert audio_runtime.engine.pool.checkedout() == 0
            return ContentBundle(
                id=book_id,
                source_type=SourceType.AUDIOBOOK,
                title="Book",
                blocks=[],
                metadata={"track": track_index},
            )

    class _ProviderNotFound:
        async def fetch(self, book_id, track_index):
            raise FileNotFoundError("book missing")

    class _ProviderErr:
        async def fetch(self, book_id, track_index):
            raise RuntimeError("boom")

    import app.services.content_providers.audiobook_provider as ap

    monkeypatch.setattr(ap, "AudiobookProvider", _ProviderOK)
    async with audio_runtime.session_factory() as db:
        ok = await router._get_audiobook_player_content("book-1", 1, "u1", db)
    assert ok.id == "book-1"

    monkeypatch.setattr(ap, "AudiobookProvider", _ProviderNotFound)
    async with audio_runtime.session_factory() as db:
        with pytest.raises(HTTPException) as exc:
            await router._get_audiobook_player_content("book-2", 0, "u1", db)
    assert exc.value.status_code == 404

    monkeypatch.setattr(ap, "AudiobookProvider", _ProviderErr)
    async with audio_runtime.session_factory() as db:
        with pytest.raises(HTTPException) as exc2:
            await router._get_audiobook_player_content("book-3", 0, "u1", db)
    assert exc2.value.status_code == 500


@pytest.mark.asyncio
@pytest.mark.parametrize("withdraw", [False, True])
async def test_unified_audiobook_player_cannot_bypass_private_entry(
    monkeypatch, audio_runtime, withdraw
):
    from sqlalchemy import select
    from app.models.orm import SourceItem
    from app.services.content.core.library_entries import remove_library_entry
    import app.services.content_providers.audiobook_provider as ap

    if withdraw:
        async with audio_runtime.session_factory() as db:
            item_id = await db.scalar(
                select(SourceItem.id).where(SourceItem.item_id == "book-1")
            )
            await remove_library_entry(db, user_id="u1", item_id=item_id)
            await db.commit()
    monkeypatch.setattr(
        ap,
        "AudiobookProvider",
        lambda: pytest.fail("unadmitted player instantiated a file provider"),
    )
    async with audio_runtime.session_factory() as db:
        with pytest.raises(HTTPException) as denied:
            await router._get_audiobook_player_content(
                "book-1", 0, "u1" if withdraw else "other", db
            )
    assert denied.value.status_code == 404
