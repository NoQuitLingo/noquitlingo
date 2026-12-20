from dataclasses import replace
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit
from unittest.mock import AsyncMock

import pytest
from fastapi import BackgroundTasks, HTTPException, Request, Response
from sqlalchemy import select

from app.api.deps.auth import get_current_user_id_with_access_or_refresh
from app.api.routers.content_interfaces import audiobook as router
from app.api.routers.content_interfaces import content_continue
from app.models.content.content_schemas import ContentBlock, ContentBundle
from app.models.orm import ContentProgressCursor
from app.services.content.audiobook.audiobook_identity import (
    build_local_audiobook_track_id,
)
from app.services.content.audiobook.feed_module import (
    AudiobookFeedModuleError,
    RssAudiobookTrackSource,
)
from app.services.content.audiobook.audiobook_subtitles import (
    prepare_transcription_target,
)
from app.services.content.audiobook.audiobook_transcription_service import (
    format_timestamp,
    segments_to_srt,
)
from app.services.core import cache_invalidation
from app.services.core.cache_service import CacheService
from app.services.core.swr_cache import SwrCache


@pytest.fixture
async def indexed_audio(tmp_path):
    from tests.helpers.audiobook_access import seed_private_audiobook
    from tests.helpers.content_upload_fixtures import create_content_upload_runtime

    runtime = await create_content_upload_runtime(tmp_path)
    try:
        async with runtime.session_factory() as db:
            await seed_private_audiobook(
                db,
                book_id="book-1",
                owners=("u1", "member"),
                track_ranges=((0, None), (0, None), (0, None)),
            )
            await seed_private_audiobook(
                db,
                book_id="range-book",
                owners=("u1", "member"),
                title="Range Book",
                track_ranges=((12.5, 42.5),),
            )
            await db.commit()
        yield runtime.session_factory
    finally:
        await runtime.close()


def _install_provider(monkeypatch, provider):
    monkeypatch.setattr(router, "AudiobookProvider", provider.__class__)
    monkeypatch.setattr(
        router.content_service,
        "_providers",
        {"audiobook": provider},
        raising=False,
    )


@pytest.mark.asyncio
async def test_get_audiobook_provider_and_list_tracks_audio(
    tmp_path, monkeypatch, indexed_audio
):
    audio_file = tmp_path / "track1.mp3"
    audio_file.write_bytes(b"audio")

    class _Provider:
        def list_audiobooks(self):
            return [{"id": "book-1"}]

        def get_tracks(self, _book_id):
            return [{"index": 0, "title": "Track 1"}]

        def get_audio_file(self, _book_id, _track):
            return audio_file, "audio/mpeg"

    provider = _Provider()
    _install_provider(monkeypatch, provider)

    assert router.get_audiobook_provider() is provider

    listed = await router.list_audiobooks(user_id="u1", session_factory=indexed_audio)
    assert listed[0]["id"] == "book-1"

    tracks = await router.get_tracks(
        "book-1", user_id="u1", session_factory=indexed_audio
    )
    assert tracks[0]["title"] == "Track 1"

    audio_resp = await router.get_audio(
        "book-1", track=0, user_id="u1", session_factory=indexed_audio
    )
    assert audio_resp.media_type == "audio/mpeg"

    head_resp = await router.head_audio(
        "book-1", track=0, user_id="u1", session_factory=indexed_audio
    )
    assert head_resp.headers["accept-ranges"] == "bytes"
    assert head_resp.headers["content-length"] == str(audio_file.stat().st_size)


@pytest.mark.asyncio
@pytest.mark.parametrize("user_id", [None, "member"])
async def test_book_details_expose_local_chapter_playback_range(
    monkeypatch, user_id, indexed_audio
):
    class _Provider:
        def list_audiobooks(self):
            return [
                {
                    "id": "range-book",
                    "title": "Range Book",
                    "track_count": 1,
                }
            ]

        def get_tracks(self, _book_id):
            return [
                {
                    "index": 0,
                    "title": "Chapter One",
                    "start_time": 12.5,
                    "end_time": 42.5,
                    "has_subtitles": False,
                }
            ]

    provider = _Provider()
    _install_provider(monkeypatch, provider)

    if user_id is None:
        with pytest.raises(HTTPException) as denied:
            await router.get_audiobook_book(
                "range-book", user_id=None, session_factory=indexed_audio
            )
        assert denied.value.status_code == 404
        return
    book = await router.get_audiobook_book(
        "range-book", user_id=user_id, session_factory=indexed_audio
    )

    assert book.chapters[0].start_time_seconds == 12.5
    assert book.chapters[0].end_time_seconds == 42.5
    assert book.chapters[0].duration_seconds == 30


@pytest.mark.asyncio
async def test_rss_book_details_require_authentication():
    with pytest.raises(HTTPException) as error:
        await router.get_audiobook_book(
            _rss_source().book_id, user_id=None, session_factory=object()
        )
    assert error.value.status_code == 401


def test_rss_cover_route_accepts_query_token_asset_auth():
    routes = [
        route
        for route in router.router.routes
        if getattr(route, "path", "") == "/api/content/audiobook/books/{book_id}/cover"
    ]

    assert len(routes) == 1
    dependencies = [dependency.call for dependency in routes[0].dependant.dependencies]
    assert get_current_user_id_with_access_or_refresh in dependencies


@pytest.mark.asyncio
async def test_audiobook_provider_error_paths(monkeypatch, indexed_audio):
    monkeypatch.setattr(
        router.content_service,
        "_providers",
        {"audiobook": object()},
        raising=False,
    )
    with pytest.raises(HTTPException) as exc:
        router.get_audiobook_provider()
    assert exc.value.status_code == 500

    class _Provider:
        def get_tracks(self, _book_id):
            return []

        def get_audio_file(self, _book_id, _track):
            return None

    provider = _Provider()
    _install_provider(monkeypatch, provider)

    with pytest.raises(HTTPException) as exc2:
        await router.get_tracks("missing", user_id="u1", session_factory=indexed_audio)
    assert exc2.value.status_code == 404

    with pytest.raises(HTTPException) as exc3:
        await router.get_audio(
            "book-1", track=0, user_id="u1", session_factory=indexed_audio
        )
    assert exc3.value.status_code == 404

    with pytest.raises(HTTPException) as exc4:
        await router.head_audio(
            "book-1", track=0, user_id="u1", session_factory=indexed_audio
        )
    assert exc4.value.status_code == 404


@pytest.mark.asyncio
async def test_get_audiobook_success_and_not_found(monkeypatch, indexed_audio):
    bundle = ContentBundle(
        id="book-1:0",
        source_type="audiobook",
        title="Book",
        blocks=[ContentBlock(type="paragraph", text="hello", sentences=["hello"])],
    )

    async def _fake_get_content(_source_type, book_id, track_index):
        assert book_id == "book-1"
        assert track_index == 2
        return bundle

    monkeypatch.setattr(router.content_service, "get_content", _fake_get_content)
    result = await router.get_audiobook(
        "book-1", track=2, user_id="u1", session_factory=indexed_audio
    )
    assert result["id"] == "book-1:0"

    async def _missing(*_args, **_kwargs):
        raise FileNotFoundError("missing")

    monkeypatch.setattr(router.content_service, "get_content", _missing)
    with pytest.raises(HTTPException) as exc:
        await router.get_audiobook(
            "book-1", track=0, user_id="u1", session_factory=indexed_audio
        )
    assert exc.value.status_code == 404


def _rss_source(*, media_revision: str = "a" * 64):
    return RssAudiobookTrackSource(
        book_id="rss-" + "b" * 32,
        track_id="atrk_" + "c" * 32,
        track_index=0,
        title="Chapter One",
        enclosure_url="https://media.example.test/chapter.mp3",
        enclosure_identity="https://media.example.test/chapter.mp3",
        media_revision=media_revision,
        content_length=100,
        content_type="audio/mpeg",
        availability="available",
        language="en",
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("enabled", [False, True])
async def test_rss_media_access_is_direct_and_download_capability_does_not_renew_it(
    monkeypatch, enabled
):
    source = _rss_source()
    module = SimpleNamespace(
        acquire_track_media=AsyncMock(return_value=source),
        resolve_track_for_user=AsyncMock(return_value=source),
    )
    monkeypatch.setattr(router, "_feed_module", lambda _factory: module)
    monkeypatch.setattr(router.settings, "AUDIOBOOK_RSS_RELAY_ENABLED", enabled)
    passthrough = AsyncMock(
        side_effect=AssertionError("Metadata must not transfer audio")
    )
    monkeypatch.setattr(router, "remote_audio_passthrough_response", passthrough)
    response = Response()
    access = await router.get_rss_audiobook_media_access(
        source.book_id,
        source.track_id,
        response,
        user_id="member",
        session_factory=object(),
    )
    assert access.audio_url == source.enclosure_url
    assert access.source_revision == source.media_revision
    assert bool(access.relay_url) is enabled
    assert response.headers["cache-control"] == "private, no-store"
    token = parse_qs(urlsplit(access.download_source_url).query)["media_token"][0]
    # A capability lookup must not mint a successor token.
    monkeypatch.setattr(
        router,
        "create_rss_audiobook_playback_token",
        lambda **_kwargs: pytest.fail("Token renewed"),
    )
    approved = await router.get_rss_audiobook_download_source(
        source.book_id,
        source.track_id,
        Response(),
        media_token=token,
        session_factory=object(),
    )
    assert approved.audio_url == access.audio_url
    assert approved.relay_url == access.relay_url
    assert "download_source_url" not in approved.model_dump()
    passthrough.assert_not_awaited()


@pytest.mark.asyncio
async def test_relay_disabled_rejects_even_previously_issued_capabilities(monkeypatch):
    source = _rss_source()
    monkeypatch.setattr(router.settings, "AUDIOBOOK_RSS_RELAY_ENABLED", True)
    access = router._rss_media_access(source, "member")
    token = parse_qs(urlsplit(access.relay_url).query)["media_token"][0]
    monkeypatch.setattr(router.settings, "AUDIOBOOK_RSS_RELAY_ENABLED", False)
    upstream = AsyncMock(side_effect=AssertionError("Disabled relay reached publisher"))
    monkeypatch.setattr(router, "remote_audio_passthrough_response", upstream)
    with pytest.raises(HTTPException) as error:
        await router.stream_rss_audiobook_chapter(
            source.book_id,
            source.track_id,
            Request({"type": "http", "method": "GET", "path": "/audio", "headers": []}),
            media_token=token,
            download=True,
            session_factory=object(),
        )
    assert error.value.status_code == 403
    assert error.value.code == "audiobook.relay.disabled"
    upstream.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("disabled", [True, False])
async def test_rss_media_errors_survive_application_error_serialization(
    monkeypatch, disabled
):
    from fastapi import FastAPI
    import httpx
    from app.app_factory import register_exception_handlers

    source = _rss_source()
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(router.router)
    app.dependency_overrides[router.get_async_session_factory] = lambda: object()
    monkeypatch.setattr(router.settings, "AUDIOBOOK_RSS_RELAY_ENABLED", not disabled)
    monkeypatch.setattr(
        router,
        "verify_rss_audiobook_playback_token",
        lambda *_args, **_kwargs: SimpleNamespace(
            user_id="member", media_revision="old-source"
        ),
    )
    monkeypatch.setattr(
        router,
        "_feed_module",
        lambda _factory: SimpleNamespace(
            resolve_track_for_user=AsyncMock(return_value=source)
        ),
    )
    endpoint = "audio" if disabled else "download-source"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(
            f"/api/content/audiobook/books/{source.book_id}/chapters/{source.track_id}/{endpoint}",
            params={"media_token": "fixture-capability"},
        )
    assert response.status_code == (403 if disabled else 409)
    assert response.json()["error"] == (
        "audiobook.relay.disabled" if disabled else "audiobook.chapter.changed"
    )


@pytest.mark.asyncio
async def test_download_capability_is_chapter_bound(monkeypatch):
    source = _rss_source()
    access = router._rss_media_access(source, "member")
    token = parse_qs(urlsplit(access.download_source_url).query)["media_token"][0]
    with pytest.raises(HTTPException) as error:
        await router.get_rss_audiobook_download_source(
            source.book_id,
            "atrk_" + "d" * 32,
            Response(),
            media_token=token,
            session_factory=object(),
        )
    assert error.value.status_code == 404


@pytest.mark.asyncio
async def test_rss_audio_stream_forwards_range_only_after_membership_check(monkeypatch):
    source = _rss_source()

    class _FeedModule:
        async def resolve_track_for_user(self, **kwargs):
            assert kwargs == {
                "user_id": "member",
                "book_id": source.book_id,
                "track_id": source.track_id,
            }
            return source

    observed = {}

    async def _passthrough(**kwargs):
        observed.update(kwargs)
        return Response(
            b"bytes",
            status_code=206,
            headers={"Content-Range": "bytes 5-9/100"},
        )

    monkeypatch.setattr(
        router,
        "verify_rss_audiobook_playback_token",
        lambda *_args, **_kwargs: SimpleNamespace(
            user_id="member", media_revision=source.media_revision
        ),
    )
    monkeypatch.setattr(router, "_feed_module", lambda _factory: _FeedModule())
    monkeypatch.setattr(router.settings, "AUDIOBOOK_RSS_RELAY_ENABLED", True)
    monkeypatch.setattr(router, "remote_audio_passthrough_response", _passthrough)
    request = Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/audio",
            "headers": [(b"range", b"bytes=5-9")],
        }
    )

    response = await router.stream_rss_audiobook_chapter(
        source.book_id,
        source.track_id,
        request,
        media_token="valid",
        download=False,
        session_factory=object(),
    )

    assert response.status_code == 206
    assert observed["client_range_header"] == "bytes=5-9"
    assert observed["media_revision"] == source.media_revision


@pytest.mark.asyncio
async def test_rss_audio_stream_fails_closed_for_revoked_membership(monkeypatch):
    monkeypatch.setattr(router.settings, "AUDIOBOOK_RSS_RELAY_ENABLED", True)
    source = _rss_source()

    class _FeedModule:
        async def resolve_track_for_user(self, **_kwargs):
            raise AudiobookFeedModuleError(
                "audiobook_not_found", "not found", status_code=404
            )

    monkeypatch.setattr(
        router,
        "verify_rss_audiobook_playback_token",
        lambda *_args, **_kwargs: SimpleNamespace(
            user_id="former-member", media_revision=source.media_revision
        ),
    )
    monkeypatch.setattr(router, "_feed_module", lambda _factory: _FeedModule())
    request = Request(
        {"type": "http", "method": "GET", "path": "/audio", "headers": []}
    )

    with pytest.raises(HTTPException) as error:
        await router.stream_rss_audiobook_chapter(
            source.book_id,
            source.track_id,
            request,
            media_token="formerly-valid",
            download=False,
            session_factory=object(),
        )

    assert error.value.status_code == 404


@pytest.mark.asyncio
async def test_rss_audio_stream_rejects_stale_source_revision(
    monkeypatch,
):
    source = _rss_source(media_revision="b" * 64)

    class _FeedModule:
        async def resolve_track_for_user(self, **_kwargs):
            return source

    monkeypatch.setattr(
        router,
        "verify_rss_audiobook_playback_token",
        lambda *_args, **_kwargs: SimpleNamespace(
            user_id="member", media_revision="a" * 64
        ),
    )
    monkeypatch.setattr(router, "_feed_module", lambda _factory: _FeedModule())
    monkeypatch.setattr(router.settings, "AUDIOBOOK_RSS_RELAY_ENABLED", True)
    request = Request(
        {"type": "http", "method": "GET", "path": "/audio", "headers": []}
    )

    with pytest.raises(HTTPException) as error:
        await router.stream_rss_audiobook_chapter(
            source.book_id,
            source.track_id,
            request,
            media_token="stale",
            download=False,
            session_factory=object(),
        )

    assert error.value.status_code == 409


@pytest.mark.asyncio
async def test_rss_progress_accepts_retained_source_revision_after_feed_change(
    db_session,
    monkeypatch,
):
    source = replace(_rss_source(media_revision="b" * 64), availability="removed")

    class _FeedModule:
        async def resolve_track_for_user(self, **_kwargs):
            return source

    monkeypatch.setattr(router, "_feed_module", lambda _factory: _FeedModule())

    saved = await router.upsert_audiobook_progress(
        source.book_id,
        router.AudiobookProgressUpsertRequest(
            track_id=source.track_id,
            media_revision="a" * 64,
            position_seconds=12,
            duration_seconds=100,
            progress_event_id="retained-progress",
        ),
        origin="remote",
        user_id="retained-user",
        db=db_session,
        session_factory=object(),
    )

    assert saved["track_id"] == source.track_id
    assert saved["media_revision"] == "a" * 64
    assert saved["position_seconds"] == 12


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["timeline", "intensive"])
async def test_intensive_progress_restores_continue_mode(db_session, mode):
    from app.services.content.core.continue_items_service import (
        _build_audiobook_continue_item,
    )

    await router.upsert_audiobook_progress(
        "local-book",
        router.AudiobookProgressUpsertRequest(
            track_index=0,
            position_seconds=12,
            duration_seconds=100,
            last_mode=mode,
        ),
        origin="local",
        user_id="continue-user",
        db=db_session,
    )
    item = await _build_audiobook_continue_item(
        db_session,
        "continue-user",
        include_device_local=True,
    )
    assert item["mode"] == "audiobook_timeline"
    assert item["path"].startswith("/player/audiobook/local-book?")


@pytest.mark.asyncio
async def test_audiobook_progress_refreshes_warm_continue(indexed_audio, monkeypatch):
    cache = CacheService()
    monkeypatch.setattr(cache_invalidation, "cache_service", cache)
    monkeypatch.setattr(content_continue, "cache_service", cache)
    monkeypatch.setattr(content_continue, "swr_cache", SwrCache(time_fn=lambda: 0.0))

    async def read_home():
        async with indexed_audio() as db:
            return await content_continue.get_continue_items(
                db=db, user_id="u1", limit=20, include_device_local=True
            )

    assert await read_home() == {
        "items": [],
        "visibility": {"revision": 0, "hidden": {}},
    }

    async with indexed_audio() as db:
        await router.upsert_audiobook_progress(
            "book-1",
            router.AudiobookProgressUpsertRequest(
                track_index=1,
                position_seconds=8,
                duration_seconds=40,
                last_mode="listen",
                progress_event_id="home-continue-checkpoint",
            ),
            origin="remote",
            user_id="u1",
            db=db,
            session_factory=indexed_audio,
        )

    (item,) = (await read_home())["items"]
    assert item["path"] == "/audiobook/book-1?track=1&origin=remote"
    assert item["progress_percent"] == 20


@pytest.mark.asyncio
async def test_audiobook_progress_isolated_by_content_origin(db_session):
    remote_request = router.AudiobookProgressUpsertRequest(
        track_index=1,
        position_seconds=12,
        duration_seconds=100,
        last_mode="timeline",
    )
    local_request = router.AudiobookProgressUpsertRequest(
        track_index=2,
        position_seconds=34,
        duration_seconds=200,
        last_mode="casual",
    )

    await router.upsert_audiobook_progress(
        "same-book",
        remote_request,
        origin="remote",
        user_id="origin-user",
        db=db_session,
    )
    await router.upsert_audiobook_progress(
        "same-book",
        local_request,
        origin="local",
        user_id="origin-user",
        db=db_session,
    )

    cursors = (
        (
            await db_session.execute(
                select(ContentProgressCursor)
                .where(ContentProgressCursor.user_id == "origin-user")
                .order_by(ContentProgressCursor.content_id)
            )
        )
        .scalars()
        .all()
    )
    assert [cursor.content_id for cursor in cursors] == [
        "@device-local/same-book",
        "same-book",
    ]
    assert cursors[0].locator == {
        "kind": "audio_time",
        "book_id": "same-book",
        "content_origin": "local",
        "track_id": build_local_audiobook_track_id("same-book", 2),
    }

    local_progress = await router.get_audiobook_progress(
        "same-book",
        origin="local",
        user_id="origin-user",
        db=db_session,
    )
    remote_progress = await router.get_audiobook_progress(
        "same-book",
        origin="remote",
        user_id="origin-user",
        db=db_session,
    )
    assert local_progress["position_seconds"] == 34
    assert local_progress["content_origin"] == "local"
    assert remote_progress["position_seconds"] == 12
    assert remote_progress["content_origin"] == "remote"


@pytest.mark.asyncio
async def test_audiobook_progress_event_replay_is_idempotent(db_session):
    first = await router.upsert_audiobook_progress(
        "idempotent-book",
        router.AudiobookProgressUpsertRequest(
            track_index=1,
            position_seconds=25,
            duration_seconds=100,
            progress_event_id="event-1",
        ),
        origin="local",
        user_id="idempotent-user",
        db=db_session,
    )
    replay = await router.upsert_audiobook_progress(
        "idempotent-book",
        router.AudiobookProgressUpsertRequest(
            track_index=2,
            position_seconds=80,
            duration_seconds=100,
            progress_event_id="event-1",
        ),
        origin="local",
        user_id="idempotent-user",
        db=db_session,
    )

    assert first["idempotent"] is False
    assert replay["idempotent"] is True
    assert replay["track_index"] == 1
    assert replay["position_seconds"] == 25


@pytest.mark.asyncio
async def test_audiobook_progress_rejects_stale_conditional_write(db_session):
    first = await router.upsert_audiobook_progress(
        "conditional-book",
        router.AudiobookProgressUpsertRequest(
            position_seconds=10,
            duration_seconds=100,
            progress_event_id="event-1",
        ),
        origin="local",
        user_id="conditional-user",
        db=db_session,
    )
    second = await router.upsert_audiobook_progress(
        "conditional-book",
        router.AudiobookProgressUpsertRequest(
            position_seconds=20,
            duration_seconds=100,
            progress_event_id="event-2",
            if_updated_at=first["updated_at"],
        ),
        origin="local",
        user_id="conditional-user",
        db=db_session,
    )

    with pytest.raises(HTTPException) as error:
        await router.upsert_audiobook_progress(
            "conditional-book",
            router.AudiobookProgressUpsertRequest(
                position_seconds=30,
                duration_seconds=100,
                progress_event_id="event-3",
                if_updated_at=first["updated_at"],
            ),
            origin="local",
            user_id="conditional-user",
            db=db_session,
        )

    assert second["position_seconds"] == 20
    assert error.value.status_code == 409
    assert error.value.detail["code"] == "audiobook_progress_conflict"
    assert error.value.detail["current"]["position_seconds"] == 20


@pytest.mark.asyncio
async def test_audiobook_progress_accepts_a_conditional_rewind(db_session):
    forward = await router.upsert_audiobook_progress(
        "rewind-book",
        router.AudiobookProgressUpsertRequest(
            position_seconds=80,
            duration_seconds=100,
            progress_event_id="forward",
        ),
        origin="local",
        user_id="rewind-user",
        db=db_session,
    )
    rewind = await router.upsert_audiobook_progress(
        "rewind-book",
        router.AudiobookProgressUpsertRequest(
            position_seconds=15,
            duration_seconds=100,
            progress_event_id="rewind",
            if_updated_at=forward["updated_at"],
        ),
        origin="local",
        user_id="rewind-user",
        db=db_session,
    )

    assert rewind["position_seconds"] == 15
    assert rewind["is_finished"] is False


@pytest.mark.asyncio
async def test_audiobook_progress_keeps_explicit_unfinished_state_at_duration(
    db_session,
):
    response = await router.upsert_audiobook_progress(
        "book-at-end",
        router.AudiobookProgressUpsertRequest(
            position_seconds=100,
            duration_seconds=100,
            is_finished=False,
        ),
        origin="remote",
        user_id="unfinished-user",
        db=db_session,
    )

    cursor = await db_session.scalar(
        select(ContentProgressCursor).where(
            ContentProgressCursor.user_id == "unfinished-user"
        )
    )
    assert response["is_finished"] is False
    assert cursor is not None
    assert cursor.is_finished is False
    assert cursor.last_activity_at == cursor.updated_at


def test_timestamp_and_segments_to_srt():
    assert format_timestamp(3661.25) == "01:01:01,250"

    seg_obj = SimpleNamespace(start_time=1.0, end_time=2.0, text="obj")
    srt = segments_to_srt(
        [
            {"start_time": 0.0, "end_time": 0.5, "text": "dict"},
            seg_obj,
        ]
    )
    assert "00:00:00,000 --> 00:00:00,500" in srt
    assert "obj" in srt


@pytest.mark.asyncio
async def test_run_audiobook_transcription_success_and_failure(
    tmp_path, audiobook_transcription_service
):
    audio_path = tmp_path / "track.mp3"
    audio_path.write_bytes(b"audio")
    subtitle_path = tmp_path / "track.srt"

    class _Engine:
        def is_available(self):
            return True

        def transcribe(self, _audio_input):
            return SimpleNamespace(
                segments=[
                    {"start_time": 0.0, "end_time": 1.0, "text": "hello"},
                ]
            )

    service = audiobook_transcription_service
    from tests.helpers.audiobook_access import seed_private_audiobook

    async with service.session_factory() as db:
        await seed_private_audiobook(db, book_id="book-1", owners=("u1",))
        await db.commit()
    target = prepare_transcription_target(
        root=tmp_path,
        book_id="book-1",
        track_index=0,
        audio_path=audio_path,
        current_subtitle=None,
    )
    accepted = await service.accept(target, "u1")
    await service.run(accepted, target, _Engine())
    assert subtitle_path.exists()
    assert "hello" in subtitle_path.read_text(encoding="utf-8")

    assert (await service.latest(target.resource_key)).status == "completed"

    class _FailedEngine:
        def transcribe(self, _audio_input):
            raise RuntimeError("provider secret must not be returned")

    accepted = await service.accept(target, "u1")
    await service.run(accepted, target, _FailedEngine())
    failed = await service.latest(target.resource_key)
    assert failed.status == "failed"
    assert failed.error_code == "transcription_failed"
    assert "provider secret" not in failed.model_dump_json()
    assert "hello" in subtitle_path.read_text(encoding="utf-8")
    assert service.limiter.reserved_count == 0


@pytest.mark.asyncio
async def test_transcribe_audiobook_paths(
    tmp_path,
    monkeypatch,
    audiobook_transcription_service,
    indexed_audio,
):
    audio_path = tmp_path / "chapter1.mp3"
    audio_path.write_bytes(b"audio")

    class _Provider:
        def get_transcription_target(self, book_id, track):
            return prepare_transcription_target(
                root=tmp_path,
                book_id=book_id,
                track_index=track,
                audio_path=audio_path,
                current_subtitle=audio_path.with_suffix(".srt"),
            )

    provider = _Provider()
    _install_provider(monkeypatch, provider)

    monkeypatch.setattr(router.settings, "USAGE_ENFORCEMENT", "self_hosted")
    monkeypatch.setattr(
        router, "get_default_engine", lambda: pytest.fail("unexpected local fallback")
    )

    bg = BackgroundTasks()
    res = await router.transcribe_audiobook(
        "book-1",
        bg,
        track=0,
        req=router.TranscribeRequest(force=True, remote_url="https://r", api_key="k"),
        user_id="u1",
        session_factory=indexed_audio,
        service=audiobook_transcription_service,
    )
    assert res.status == "pending"
    assert len(bg.tasks) == 1
    task = bg.tasks[0]
    assert task.func == audiobook_transcription_service.run
    assert task.args[1].book_id == "book-1"
    assert (task.args[2].remote_url, task.args[2].api_key) == ("https://r", "k")
    await task.args[0].reservation.release()

    subtitle_path = audio_path.with_suffix(".srt")
    subtitle_path.write_text("exists", encoding="utf-8")

    with pytest.raises(HTTPException) as exc:
        await router.transcribe_audiobook(
            "book-1",
            BackgroundTasks(),
            track=0,
            req=router.TranscribeRequest(force=False),
            user_id="u1",
            session_factory=indexed_audio,
        )
    assert exc.value.status_code == 409

    class _MissingProvider:
        def get_transcription_target(self, _book_id, _track):
            raise FileNotFoundError

    missing_provider = _MissingProvider()
    _install_provider(monkeypatch, missing_provider)

    with pytest.raises(HTTPException) as exc2:
        await router.transcribe_audiobook(
            "book-1",
            BackgroundTasks(),
            track=0,
            req=None,
            user_id="u1",
            session_factory=indexed_audio,
        )
    assert exc2.value.status_code == 404


@pytest.mark.parametrize(
    ("url", "key", "mode"),
    [
        ("https://another.invalid/transcribe", None, "self_hosted"),
        (None, "key", "self_hosted"),
        ("http://another.invalid/transcribe", "key", "self_hosted"),
        ("https://another.invalid/transcribe", "key", "on"),
    ],
)
def test_audiobook_delegation_requires_independent_credentials(
    monkeypatch, url, key, mode
):
    from app.asr_config import parse_asr_profiles

    monkeypatch.setattr(router.settings, "USAGE_ENFORCEMENT", mode)
    monkeypatch.setattr(
        router.settings,
        "ASR_PROFILES",
        parse_asr_profiles(
            {
                "ASR_OTHER_PROVIDER": "worker",
                "ASR_OTHER_API_KEY": "podcast-secret",
                "ASR_OTHER_ENDPOINT": "https://podcast.invalid/transcribe",
                "ASR_OTHER_FEATURES": "podcast_transcription",
            }
        ),
    )
    with pytest.raises(router.AudiobookTranscriptionRuntimeUnavailable):
        router._resolve_audiobook_transcription_engine(url, key)


@pytest.mark.asyncio
async def test_transcribe_audiobook_rejects_unavailable_runtime(
    tmp_path, monkeypatch, indexed_audio
):
    audio_path = tmp_path / "chapter1.mp3"
    audio_path.write_bytes(b"audio")

    class _Provider:
        def get_transcription_target(self, book_id, track):
            return prepare_transcription_target(
                root=tmp_path,
                book_id=book_id,
                track_index=track,
                audio_path=audio_path,
                current_subtitle=None,
            )

    class _UnavailableEngine:
        def is_available(self):
            return False

    _install_provider(monkeypatch, _Provider())
    monkeypatch.setattr(
        router,
        "get_default_engine",
        lambda **_kwargs: _UnavailableEngine(),
    )

    background_tasks = BackgroundTasks()
    with pytest.raises(router.ApplicationError) as exc:
        await router.transcribe_audiobook(
            "book-1",
            background_tasks,
            track=0,
            req=router.TranscribeRequest(force=True),
            user_id="u1",
            session_factory=indexed_audio,
        )

    assert exc.value.status_code == 503
    assert exc.value.code == "audiobook.transcription.runtime.unavailable"
    assert background_tasks.tasks == []
