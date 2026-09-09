from types import SimpleNamespace

import pytest
from fastapi import BackgroundTasks, HTTPException
from sqlalchemy import select

from app.api.routers.content_interfaces import audiobook as router
from app.models.content.content_schemas import ContentBlock, ContentBundle
from app.models.orm import ContentProgressCursor
from app.services.content.audiobook.audiobook_subtitles import (
    prepare_transcription_target,
)
from app.services.content.audiobook.audiobook_transcription_service import (
    format_timestamp,
    segments_to_srt,
)


def _install_provider(monkeypatch, provider):
    monkeypatch.setattr(router, "AudiobookProvider", provider.__class__)
    monkeypatch.setattr(
        router.content_service,
        "_providers",
        {"audiobook": provider},
        raising=False,
    )


@pytest.mark.asyncio
async def test_get_audiobook_provider_and_list_tracks_audio(tmp_path, monkeypatch):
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

    listed = await router.list_audiobooks()
    assert listed[0]["id"] == "book-1"

    tracks = await router.get_tracks("book-1")
    assert tracks[0]["title"] == "Track 1"

    audio_resp = await router.get_audio("book-1", track=0)
    assert audio_resp.media_type == "audio/mpeg"

    head_resp = await router.head_audio("book-1", track=0)
    assert head_resp.headers["accept-ranges"] == "bytes"
    assert head_resp.headers["content-length"] == str(audio_file.stat().st_size)


@pytest.mark.asyncio
async def test_audiobook_provider_error_paths(monkeypatch):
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
        await router.get_tracks("book-1")
    assert exc2.value.status_code == 404

    with pytest.raises(HTTPException) as exc3:
        await router.get_audio("book-1", track=0)
    assert exc3.value.status_code == 404

    with pytest.raises(HTTPException) as exc4:
        await router.head_audio("book-1", track=0)
    assert exc4.value.status_code == 404


@pytest.mark.asyncio
async def test_get_audiobook_success_and_not_found(monkeypatch):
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
    result = await router.get_audiobook("book-1", track=2)
    assert result["id"] == "book-1:0"

    async def _missing(*_args, **_kwargs):
        raise FileNotFoundError("missing")

    monkeypatch.setattr(router.content_service, "get_content", _missing)
    with pytest.raises(HTTPException) as exc:
        await router.get_audiobook("book-1", track=0)
    assert exc.value.status_code == 404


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
    tmp_path, monkeypatch, audiobook_transcription_service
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

    class _AvailableEngine:
        def is_available(self):
            return True

    available_engine = _AvailableEngine()
    monkeypatch.setattr(
        router,
        "get_default_engine",
        lambda **_kwargs: available_engine,
    )

    bg = BackgroundTasks()
    res = await router.transcribe_audiobook(
        "book-1",
        bg,
        track=0,
        req=router.TranscribeRequest(force=True, remote_url="https://r", api_key="k"),
        user_id="u1",
        service=audiobook_transcription_service,
    )
    assert res.status == "pending"
    assert len(bg.tasks) == 1
    task = bg.tasks[0]
    assert task.func == audiobook_transcription_service.run
    assert task.args[1].book_id == "book-1"
    assert task.args[2] is available_engine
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
        )
    assert exc.value.status_code == 409

    class _MissingProvider:
        def get_transcription_target(self, _book_id, _track):
            raise FileNotFoundError

    missing_provider = _MissingProvider()
    _install_provider(monkeypatch, missing_provider)

    with pytest.raises(HTTPException) as exc2:
        await router.transcribe_audiobook(
            "book-1", BackgroundTasks(), track=0, req=None, user_id="u1"
        )
    assert exc2.value.status_code == 404


@pytest.mark.asyncio
async def test_transcribe_audiobook_rejects_unavailable_runtime(tmp_path, monkeypatch):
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
        )

    assert exc.value.status_code == 503
    assert exc.value.code == "audiobook.transcription.runtime.unavailable"
    assert background_tasks.tasks == []
