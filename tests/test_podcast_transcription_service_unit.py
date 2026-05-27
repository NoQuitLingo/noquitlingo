from types import SimpleNamespace
from io import BytesIO

import pytest

from app.services.content.podcast import podcast_transcription_service as transcription_service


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
async def test_queue_transcription_uses_uploaded_audio_url_and_cleanup_path():
    created_tasks = []
    run_kwargs = {}

    def fake_create_task(coro):
        created_tasks.append(coro)
        coro.close()
        return SimpleNamespace()

    def fake_run_transcription_job(**kwargs):
        run_kwargs.update(kwargs)

        async def _noop():
            return None

        return _noop()

    episode = SimpleNamespace(
        id=14, transcript_status="none", audio_url="https://rss.example.com/audio.mp3"
    )
    db = _FakeDB(episode)

    status = await transcription_service.queue_episode_transcription(
        db=db,
        episode_id=14,
        audio_url_override="https://app.example.com/staged/upload-token",
        cleanup_file_path="/tmp/upload-token.mp3",
        create_task_fn=fake_create_task,
        run_job_fn=fake_run_transcription_job,
    )

    assert status == "pending"
    assert episode.transcript_status == "pending"
    assert len(created_tasks) == 1
    assert run_kwargs == {
        "episode_id": 14,
        "audio_url": "https://app.example.com/staged/upload-token",
        "remote_url": None,
        "api_key": None,
        "local_file_path": None,
        "remote_provider": None,
        "remote_model": None,
        "cleanup_file_path": "/tmp/upload-token.mp3",
    }


class _FakeUploadFile:
    def __init__(self, content: bytes, *, filename: str, content_type: str):
        self.filename = filename
        self.content_type = content_type
        self._file = BytesIO(content)

    async def read(self, size: int = -1):
        return self._file.read(size)


@pytest.mark.asyncio
async def test_stage_mobile_transcription_upload_writes_file_and_returns_artifact_url(
    tmp_path,
):
    upload = _FakeUploadFile(
        b"mp3 bytes",
        filename="episode.mp3",
        content_type="audio/mpeg",
    )

    artifact = await transcription_service.stage_mobile_transcription_upload(
        file=upload,
        episode_id=42,
        user_id="u1",
        base_url="https://app.example.com/",
        upload_dir=tmp_path,
        max_bytes=100,
        token_factory=lambda: "upload-token",
    )

    assert artifact.token == "upload-token"
    assert artifact.file_path == tmp_path / "upload-token.mp3"
    assert artifact.file_path.read_bytes() == b"mp3 bytes"
    assert artifact.audio_url == (
        "https://app.example.com/api/podcast/transcription-artifacts/upload-token"
    )
    assert (tmp_path / "upload-token.json").exists()


@pytest.mark.asyncio
async def test_stage_mobile_transcription_upload_rejects_oversized_file(tmp_path):
    upload = _FakeUploadFile(
        b"too large",
        filename="episode.mp3",
        content_type="audio/mpeg",
    )

    with pytest.raises(transcription_service.MobileTranscriptionUploadError) as exc:
        await transcription_service.stage_mobile_transcription_upload(
            file=upload,
            episode_id=42,
            user_id="u1",
            base_url="https://app.example.com/",
            upload_dir=tmp_path,
            max_bytes=3,
            token_factory=lambda: "upload-token",
        )

    assert "too large" in str(exc.value).lower()
    assert not (tmp_path / "upload-token.mp3").exists()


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


@pytest.mark.asyncio
async def test_run_transcription_job_streams_download_and_writes_chunks_via_threadpool(
    tmp_path,
    monkeypatch,
):
    status_updates = []

    class _FakeUpdateResult:
        def where(self, *args, **kwargs):
            _ = (args, kwargs)
            return self

        def values(self, **kwargs):
            status_updates.append(kwargs)
            return self

    class _FakeSession:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def execute(self, stmt):
            _ = stmt

        async def commit(self):
            pass

    class _FakeSessionFactory:
        def __call__(self):
            return _FakeSession()

    class _FakeResponse:
        def raise_for_status(self):
            pass

        async def aiter_bytes(self):
            yield b"abc"
            yield b"def"

    class _FakeStreamContext:
        def __init__(self):
            self.response = _FakeResponse()

        async def __aenter__(self):
            return self.response

        async def __aexit__(self, exc_type, exc, tb):
            return False

    class _FakeAsyncClient:
        def __init__(self, **kwargs):
            _ = kwargs
            self.get_called = False

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        def stream(self, method, url):
            assert method == "GET"
            assert url == "https://example.com/audio.mp3"
            return _FakeStreamContext()

        async def get(self, _url):  # pragma: no cover - guardrail
            raise AssertionError("download must use streaming, not full response buffering")

    class _FakeSegment:
        def to_dict(self):
            return {"start": 0.0, "end": 1.0, "text": "hello"}

    class _FakeResult:
        full_text = "hello"
        segments = [_FakeSegment()]

    class _FakeAudioInput:
        def __init__(self, path):
            self.path = path
            self.cleaned = False

        @classmethod
        def from_file(cls, path):
            return cls(path)

        def cleanup(self):
            self.cleaned = True

    threadpool_calls = []

    async def fake_run_in_threadpool(func, *args, **kwargs):
        threadpool_calls.append(getattr(func, "__name__", repr(func)))
        if getattr(func, "__name__", "") == "do_transcription":
            return _FakeResult()
        return func(*args, **kwargs)

    monkeypatch.setattr(transcription_service.tempfile, "mkdtemp", lambda prefix: str(tmp_path))
    monkeypatch.setattr(transcription_service, "update", lambda _model: _FakeUpdateResult())

    import httpx

    monkeypatch.setattr(httpx, "AsyncClient", _FakeAsyncClient)

    await transcription_service.run_transcription_job(
        episode_id=42,
        audio_url="https://example.com/audio.mp3",
        session_factory=_FakeSessionFactory(),
        run_in_threadpool_fn=fake_run_in_threadpool,
        audio_input_cls=_FakeAudioInput,
    )

    assert (tmp_path / "audio.mp3").read_bytes() == b"abcdef"
    assert "_append_bytes_to_file" in threadpool_calls
    assert status_updates[0]["transcript_status"] == "processing"
    assert status_updates[-1]["transcript_status"] == "completed"
