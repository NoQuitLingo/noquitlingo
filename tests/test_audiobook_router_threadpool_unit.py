from pathlib import Path
from types import SimpleNamespace

import pytest

from app.api.routers.content_interfaces import audiobook
from app.services.content.audiobook.audiobook_subtitles import (
    prepare_transcription_target,
)


class FakeAudiobookProvider:
    def __init__(self, audio_path: Path):
        self.audio_path = audio_path

    def list_audiobooks(self):
        return [{"id": "book"}]

    def get_tracks(self, book_id):
        return [{"book_id": book_id, "track": 0}]

    def get_audio_file(self, book_id, track):
        return self.audio_path, "audio/mpeg"

    def get_cover_file(self, book_id):
        return self.audio_path, "image/jpeg"

    def get_transcription_target(self, book_id, track):
        return prepare_transcription_target(
            root=self.audio_path.parent,
            book_id=book_id,
            track_index=track,
            audio_path=self.audio_path,
            current_subtitle=None,
        )


@pytest.fixture
async def indexed_audio(tmp_path):
    from tests.helpers.audiobook_access import seed_private_audiobook
    from tests.helpers.content_upload_fixtures import create_content_upload_runtime

    runtime = await create_content_upload_runtime(tmp_path)
    try:
        async with runtime.session_factory() as db:
            await seed_private_audiobook(db, book_id="book", owners=("u1",))
            await db.commit()
        yield runtime.session_factory
    finally:
        await runtime.close()


@pytest.fixture()
def threadpool_calls(monkeypatch):
    calls = []

    async def fake_run_in_threadpool(func, *args, **kwargs):
        calls.append(getattr(func, "__name__", repr(func)))
        return func(*args, **kwargs)

    monkeypatch.setattr(audiobook, "run_in_threadpool", fake_run_in_threadpool)
    return calls


@pytest.fixture()
def fake_provider(monkeypatch, tmp_path):
    audio_path = tmp_path / "track.mp3"
    audio_path.write_bytes(b"audio")
    provider = FakeAudiobookProvider(audio_path)

    class _AvailableEngine:
        def is_available(self):
            return True

    monkeypatch.setattr(audiobook, "get_audiobook_provider", lambda: provider)
    monkeypatch.setattr(
        audiobook,
        "get_default_engine",
        lambda **_kwargs: _AvailableEngine(),
    )
    return provider


@pytest.mark.asyncio
async def test_list_audiobooks_reads_only_index(
    fake_provider, threadpool_calls, indexed_audio
):
    result = await audiobook.list_audiobooks(
        user_id="u1", session_factory=indexed_audio
    )
    assert [item["id"] for item in result] == ["book"]
    assert threadpool_calls == []


@pytest.mark.asyncio
async def test_get_tracks_reads_only_index(
    fake_provider, threadpool_calls, indexed_audio
):
    tracks = await audiobook.get_tracks(
        "book", user_id="u1", session_factory=indexed_audio
    )
    assert [track["index"] for track in tracks] == [0]
    assert threadpool_calls == []


@pytest.mark.asyncio
async def test_audio_preflight_uses_threadpool(
    fake_provider, threadpool_calls, indexed_audio
):
    response = await audiobook.get_audio(
        "book", track=0, user_id="u1", session_factory=indexed_audio
    )
    assert str(response.path).endswith("track.mp3")
    assert threadpool_calls == ["get_audio_file"]


@pytest.mark.asyncio
async def test_head_audio_preflight_and_stat_use_threadpool(
    fake_provider,
    threadpool_calls,
    indexed_audio,
):
    response = await audiobook.head_audio(
        "book", track=0, user_id="u1", session_factory=indexed_audio
    )
    assert response.headers["content-length"] == "5"
    assert threadpool_calls == ["get_audio_file", "stat"]


@pytest.mark.asyncio
async def test_transcribe_preflight_uses_threadpool(
    fake_provider,
    threadpool_calls,
    audiobook_transcription_service,
    indexed_audio,
):
    background_tasks = SimpleNamespace(
        tasks=[], add_task=lambda *args: background_tasks.tasks.append(args)
    )

    response = await audiobook.transcribe_audiobook(
        "book",
        background_tasks=background_tasks,
        track=0,
        req=audiobook.TranscribeRequest(force=False),
        user_id="u1",
        session_factory=indexed_audio,
        service=audiobook_transcription_service,
    )

    try:
        assert response.status == "pending"
        assert threadpool_calls == [
            "get_transcription_target",
            "_resolve_audiobook_transcription_engine",
        ]
    finally:
        await background_tasks.tasks[0][1].reservation.release()
