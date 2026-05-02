import pytest
from fastapi import HTTPException

from app.api.routers.content_interfaces import podcast_transcription_routes as router


@pytest.mark.asyncio
async def test_save_transcription_result_returns_completed(monkeypatch):
    saved = {}

    async def fake_save_episode_transcription_result(
        *, db, episode_id, full_text, segments
    ):
        saved["db"] = db
        saved["episode_id"] = episode_id
        saved["full_text"] = full_text
        saved["segments"] = segments

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "save_episode_transcription_result",
        fake_save_episode_transcription_result,
    )

    db = object()
    payload = router.SaveTranscriptionResultRequest(
        full_text="hello world",
        segments=[{"start": 0.0, "end": 1.5, "text": "Hello world"}],
    )

    response = await router.save_transcription_result(
        42,
        req=payload,
        user_id="u1",
        db=db,
    )

    assert saved == {
        "db": db,
        "episode_id": 42,
        "full_text": "hello world",
        "segments": [{"start": 0.0, "end": 1.5, "text": "Hello world"}],
    }
    assert response.status == "completed"
    assert response.message == "Transcript saved."


@pytest.mark.asyncio
async def test_save_transcription_result_maps_missing_episode(monkeypatch):
    async def fake_save_episode_transcription_result(
        *, db, episode_id, full_text, segments
    ):
        _ = (db, episode_id, full_text, segments)
        raise router.podcast_transcription_service.EpisodeNotFoundError(
            "Episode not found"
        )

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "save_episode_transcription_result",
        fake_save_episode_transcription_result,
    )

    with pytest.raises(HTTPException) as exc:
        await router.save_transcription_result(
            9,
            req=router.SaveTranscriptionResultRequest(full_text="", segments=[]),
            user_id="u1",
            db=object(),
        )

    assert exc.value.status_code == 404
    assert exc.value.detail == "Episode not found"


@pytest.mark.asyncio
async def test_start_transcription_job_queues_with_server_config(monkeypatch):
    queued = {}
    checked = {}

    async def fake_ensure_episode_transcription_access(*, db, user_id, episode_id):
        checked.update({"db": db, "user_id": user_id, "episode_id": episode_id})

    async def fake_queue_episode_transcription(
        *,
        db,
        episode_id,
        force,
        remote_url,
        api_key,
        remote_provider,
        remote_model,
    ):
        queued.update(
            {
                "db": db,
                "episode_id": episode_id,
                "force": force,
                "remote_url": remote_url,
                "api_key": api_key,
                "remote_provider": remote_provider,
                "remote_model": remote_model,
            }
        )
        return "pending"

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )
    monkeypatch.setattr(
        router.settings,
        "TRANSCRIPTION_REMOTE_URL",
        "https://gpu-worker.example.com/api/transcribe",
    )
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_API_KEY", "worker-key")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_PROVIDER", "")
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_REMOTE_MODEL", "")

    db = object()
    response = await router.start_transcription_job(
        42,
        req=router.StartTranscriptionRequest(force=True),
        user_id="u1",
        db=db,
    )

    assert checked == {"db": db, "user_id": "u1", "episode_id": 42}
    assert queued == {
        "db": db,
        "episode_id": 42,
        "force": True,
        "remote_url": "https://gpu-worker.example.com/api/transcribe",
        "api_key": "worker-key",
        "remote_provider": None,
        "remote_model": None,
    }
    assert response.status == "pending"
    assert response.message == "Transcription queued."


@pytest.mark.asyncio
async def test_start_transcription_job_returns_existing_running_status(monkeypatch):
    async def fake_ensure_episode_transcription_access(**kwargs):
        _ = kwargs

    async def fake_queue_episode_transcription(**kwargs):
        _ = kwargs
        raise router.podcast_transcription_service.TranscriptionAlreadyRunningError(
            "processing"
        )

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )

    response = await router.start_transcription_job(
        42,
        req=router.StartTranscriptionRequest(),
        user_id="u1",
        db=object(),
    )

    assert response.status == "processing"
    assert response.message == "Transcription already processing."


@pytest.mark.asyncio
async def test_start_transcription_job_maps_missing_episode(monkeypatch):
    async def fake_ensure_episode_transcription_access(**kwargs):
        _ = kwargs

    async def fake_queue_episode_transcription(**kwargs):
        _ = kwargs
        raise router.podcast_transcription_service.EpisodeNotFoundError(
            "Episode not found"
        )

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )

    with pytest.raises(HTTPException) as exc:
        await router.start_transcription_job(
            9,
            req=router.StartTranscriptionRequest(),
            user_id="u1",
            db=object(),
        )

    assert exc.value.status_code == 404
    assert exc.value.detail == "Episode not found"


@pytest.mark.asyncio
async def test_start_transcription_job_maps_access_denied(monkeypatch):
    class FakeAccessDenied(PermissionError):
        pass

    async def fake_ensure_episode_transcription_access(**kwargs):
        _ = kwargs
        raise FakeAccessDenied("No podcast access")

    async def fake_queue_episode_transcription(**kwargs):
        raise AssertionError("queue should not be called when access is denied")

    monkeypatch.setattr(
        router.podcast_transcription_service,
        "EpisodeAccessDeniedError",
        FakeAccessDenied,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "ensure_episode_transcription_access",
        fake_ensure_episode_transcription_access,
        raising=False,
    )
    monkeypatch.setattr(
        router.podcast_transcription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )

    with pytest.raises(HTTPException) as exc:
        await router.start_transcription_job(
            9,
            req=router.StartTranscriptionRequest(),
            user_id="u1",
            db=object(),
        )

    assert exc.value.status_code == 403
    assert exc.value.detail == "Podcast episode access denied"
