from types import SimpleNamespace

import pytest

from app.services.content import podcast_transcription_service as transcription_service


class _FakeDB:
    def __init__(self, episode):
        self._episode = episode
        self.commits = 0
        self.get_calls = []

    async def get(self, model, episode_id, **kwargs):
        _ = model
        self.get_calls.append({"episode_id": episode_id, "kwargs": kwargs})
        if self._episode is None or episode_id != self._episode.id:
            return None
        return self._episode

    async def commit(self):
        self.commits += 1


@pytest.mark.asyncio
async def test_queue_transcription_sets_pending_and_starts_background_task():
    created_tasks = []

    def fake_create_task(coro):
        created_tasks.append(coro)
        coro.close()
        return SimpleNamespace()

    episode = SimpleNamespace(
        id=11, transcript_status="none", audio_url="https://audio"
    )
    db = _FakeDB(episode)

    status = await transcription_service.queue_episode_transcription(
        db=db,
        episode_id=11,
        create_task_fn=fake_create_task,
    )

    assert status == "pending"
    assert episode.transcript_status == "pending"
    assert db.commits == 1
    assert len(created_tasks) == 1
    assert db.get_calls[0]["kwargs"].get("with_for_update") is True


@pytest.mark.asyncio
async def test_queue_transcription_requeues_completed_episode_when_forced():
    created_tasks = []

    def fake_create_task(coro):
        created_tasks.append(coro)
        coro.close()
        return SimpleNamespace()

    episode = SimpleNamespace(
        id=12, transcript_status="completed", audio_url="https://audio"
    )
    db = _FakeDB(episode)

    status = await transcription_service.queue_episode_transcription(
        db=db,
        episode_id=12,
        force=True,
        create_task_fn=fake_create_task,
    )

    assert status == "pending"
    assert episode.transcript_status == "pending"
    assert db.commits == 1
    assert len(created_tasks) == 1


@pytest.mark.asyncio
async def test_queue_transcription_does_not_force_duplicate_running_episode():
    created_tasks = []

    def fake_create_task(coro):
        created_tasks.append(coro)
        coro.close()
        return SimpleNamespace()

    episode = SimpleNamespace(
        id=13, transcript_status="pending", audio_url="https://audio"
    )
    db = _FakeDB(episode)

    with pytest.raises(transcription_service.TranscriptionAlreadyRunningError) as exc:
        await transcription_service.queue_episode_transcription(
            db=db,
            episode_id=13,
            force=True,
            create_task_fn=fake_create_task,
        )

    assert exc.value.status == "pending"
    assert episode.transcript_status == "pending"
    assert db.commits == 0
    assert created_tasks == []


@pytest.mark.asyncio
async def test_save_episode_transcription_result_updates_episode():
    episode = SimpleNamespace(
        id=21,
        transcript_status="processing",
        transcript_text=None,
        transcript_segments=None,
    )
    db = _FakeDB(episode)
    segments = [{"start": 0.0, "end": 1.2, "text": "hello"}]

    await transcription_service.save_episode_transcription_result(
        db=db,
        episode_id=21,
        full_text="hello",
        segments=segments,
    )

    assert episode.transcript_status == "completed"
    assert episode.transcript_text == "hello"
    assert episode.transcript_segments == segments
    assert db.commits == 1


@pytest.mark.asyncio
async def test_save_episode_transcription_result_raises_for_unknown_episode():
    db = _FakeDB(None)

    with pytest.raises(transcription_service.EpisodeNotFoundError):
        await transcription_service.save_episode_transcription_result(
            db=db,
            episode_id=99,
            full_text="missing",
            segments=[],
        )

    assert db.commits == 0
