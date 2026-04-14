from types import SimpleNamespace

import pytest

from app.services.content import podcast_transcription_service as transcription_service


class _FakeDB:
    def __init__(self, episode):
        self._episode = episode
        self.commits = 0

    async def get(self, model, episode_id):
        _ = model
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
