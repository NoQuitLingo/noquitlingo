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
