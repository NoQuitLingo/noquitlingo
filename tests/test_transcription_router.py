import asyncio
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import HTTPException
from starlette.datastructures import UploadFile

from app.api.routers.content_interfaces import transcription as router
from app.services.transcription.base import TranscriptionError
from app.services.transcription.job_limiter import BoundedJobLimiter


@pytest.fixture(autouse=True)
def _fresh_transcription_limiter(monkeypatch):
    monkeypatch.setattr(
        router,
        "transcription_job_limiter",
        BoundedJobLimiter(max_concurrent=100, max_queued=100),
    )


class _DummyAudioInput:
    def __init__(self):
        self.cleaned = False

    def cleanup(self):
        self.cleaned = True


def _install_captured_create_task(monkeypatch):
    real_create_task = asyncio.create_task
    tasks = []

    def fake_create_task(coro):
        task = real_create_task(coro)
        tasks.append(task)
        return task

    monkeypatch.setattr(
        router, "asyncio", SimpleNamespace(create_task=fake_create_task)
    )
    return tasks


async def _fake_run_job_release(
    _job_id,
    audio_input,
    delegate=None,
    reservation=None,
    persist_playback_repair=False,
):
    _ = (delegate, persist_playback_repair)
    audio_input.cleanup()
    if reservation is not None:
        await reservation.release()


def _make_request(
    *,
    origin: str | None = None,
    base_url: str = "http://127.0.0.1:8000/",
    client_host: str = "203.0.113.10",
):
    headers: dict[str, str] = {}
    if origin is not None:
        headers["origin"] = origin
    return SimpleNamespace(
        headers=headers,
        base_url=base_url,
        client=SimpleNamespace(host=client_host),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "placeholder",
    [
        "change-me-to-a-secure-random-key",
        "change-me-to-a-long-random-transcription-secret",
    ],
)
async def test_verify_api_key_rejects_configured_placeholders(monkeypatch, placeholder):
    monkeypatch.setattr(
        router.settings, "TRANSCRIPTION_SERVICE_API_KEYS", [placeholder, "valid"]
    )
    with pytest.raises(HTTPException) as exc:
        await router.verify_api_key(_make_request(), placeholder)
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_verify_api_key_paths(monkeypatch):
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_SERVICE_API_KEYS", ["k1", "k2"])

    remote_request = _make_request()

    with pytest.raises(HTTPException) as exc:
        await router.verify_api_key(remote_request, None)
    assert exc.value.status_code == 401

    with pytest.raises(HTTPException) as exc2:
        await router.verify_api_key(remote_request, "bad")
    assert exc2.value.status_code == 403

    ok = await router.verify_api_key(remote_request, "k1")
    assert ok == "k1"

    bearer_ok = await router.verify_api_key(remote_request, None, "Bearer k2")
    assert bearer_ok == "k2"


@pytest.mark.asyncio
async def test_verify_api_key_allows_loopback_local_runtime_without_real_key(
    monkeypatch,
):
    monkeypatch.setattr(router.settings, "TRANSCRIPTION_SERVICE_API_KEYS", ["k1", "k2"])

    local_proxy_request = _make_request(
        origin="http://127.0.0.1:5173",
        base_url="http://127.0.0.1:8000/",
        client_host="127.0.0.1",
    )
    same_origin_local_request = _make_request(
        origin=None,
        base_url="http://127.0.0.1:8000/",
        client_host="127.0.0.1",
    )

    proxied = await router.verify_api_key(local_proxy_request)
    direct = await router.verify_api_key(same_origin_local_request)

    assert proxied == router.LOCAL_RUNTIME_API_KEY_SENTINEL
    assert direct == router.LOCAL_RUNTIME_API_KEY_SENTINEL


@pytest.mark.asyncio
async def test_job_state_helpers_cleanup_and_set_state():
    router._jobs.clear()
    now = datetime.now(timezone.utc)
    router._jobs["old"] = {
        "job_id": "old",
        "status": "pending",
        "created_at": now - router.JOB_TTL - timedelta(minutes=1),
        "updated_at": now - router.JOB_TTL - timedelta(minutes=1),
    }
    router._jobs["new"] = {
        "job_id": "new",
        "status": "pending",
        "created_at": now,
        "updated_at": now,
    }

    await router._cleanup_expired_jobs()
    assert "old" not in router._jobs
    assert "new" in router._jobs

    await router._set_job_state("new", status=router._JobStatus.PROCESSING)
    assert router._jobs["new"]["status"] == router._JobStatus.PROCESSING

    # Non-existing job should be ignored without error.
    await router._set_job_state("missing", status=router._JobStatus.FAILED)


@pytest.mark.asyncio
async def test_run_job_success_and_failure(monkeypatch):
    async def fake_run_in_threadpool(func):
        return {"text": "ok"}

    monkeypatch.setattr(router, "run_in_threadpool", fake_run_in_threadpool)
    router._jobs.clear()
    router._jobs["j1"] = {
        "job_id": "j1",
        "status": router._JobStatus.PENDING,
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
    }

    audio = _DummyAudioInput()
    await router._run_job("j1", cast(Any, audio))
    assert router._jobs["j1"]["status"] == router._JobStatus.COMPLETED
    assert router._jobs["j1"]["result"] == {"text": "ok"}
    assert audio.cleaned is True

    async def boom_run_in_threadpool(func):
        raise RuntimeError("boom")

    monkeypatch.setattr(router, "run_in_threadpool", boom_run_in_threadpool)
    router._jobs["j2"] = {
        "job_id": "j2",
        "status": router._JobStatus.PENDING,
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
    }
    audio2 = _DummyAudioInput()
    await router._run_job("j2", cast(Any, audio2))
    assert router._jobs["j2"]["status"] == router._JobStatus.FAILED
    assert "boom" in router._jobs["j2"]["error"]
    assert router._jobs["j2"]["error_code"] is None
    assert audio2.cleaned is True


@pytest.mark.asyncio
async def test_run_job_preserves_structured_transcription_error(monkeypatch):
    async def fail_with_recovery_error(func):
        del func
        raise TranscriptionError(
            "Install FFmpeg and retry transcription.",
            engine="faster-whisper",
            code="ffmpeg_required_for_audio_recovery",
        )

    monkeypatch.setattr(router, "run_in_threadpool", fail_with_recovery_error)
    router._jobs.clear()
    router._jobs["j-recovery"] = {
        "job_id": "j-recovery",
        "status": router._JobStatus.PENDING,
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
    }

    audio = _DummyAudioInput()
    await router._run_job("j-recovery", cast(Any, audio))

    assert router._jobs["j-recovery"]["status"] == router._JobStatus.FAILED
    assert router._jobs["j-recovery"]["error_code"] == (
        "ffmpeg_required_for_audio_recovery"
    )
    assert router._jobs["j-recovery"]["error"] == (
        "Install FFmpeg and retry transcription."
    )
    assert audio.cleaned is True


@pytest.mark.asyncio
async def test_run_job_classifies_unavailable_transcription_runtime(monkeypatch):
    class _UnavailableEngine:
        name = "faster-whisper-distil-large-v3"

        def is_available(self):
            return False

    async def run_tp(func):
        return func()

    monkeypatch.setattr(
        router,
        "get_default_engine",
        lambda: _UnavailableEngine(),
    )
    monkeypatch.setattr(router, "run_in_threadpool", run_tp)
    router._jobs.clear()
    router._jobs["j-unavailable"] = {
        "job_id": "j-unavailable",
        "status": router._JobStatus.PENDING,
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
    }

    audio = _DummyAudioInput()
    await router._run_job("j-unavailable", cast(Any, audio))

    assert router._jobs["j-unavailable"]["status"] == router._JobStatus.FAILED
    assert router._jobs["j-unavailable"]["error_code"] == (
        "transcription_runtime_unavailable"
    )
    assert "faster-whisper-distil-large-v3" in router._jobs["j-unavailable"]["error"]
    assert audio.cleaned is True


@pytest.mark.asyncio
async def test_run_job_persists_repaired_playback_audio_before_completing(
    monkeypatch,
    tmp_path,
):
    source_path = tmp_path / "42_episode.mp3"
    repaired_path = tmp_path / "42_episode.noquitlingo-repaired.tmp.mp3"
    source_path.write_bytes(b"source")
    repaired_path.write_bytes(b"repaired")
    captured: dict[str, Any] = {}

    class _SourceAudioInput:
        requested_language = "en"

        def to_local_path(self):
            return source_path

        def cleanup(self):
            captured["source_cleaned"] = True

    class _Prepared:
        audio_path = repaired_path

        def commit(self):
            return SimpleNamespace(
                to_dict=lambda: {
                    "source_path": str(source_path),
                    "repaired_path": str(
                        tmp_path / "42_episode.noquitlingo-repaired.mp3"
                    ),
                    "source_duration_seconds": 7007.5,
                    "repaired_duration_seconds": 6997.3,
                    "reason": "duration_mismatch",
                    "source_size_bytes": 6,
                    "repaired_size_bytes": 8,
                }
            )

    @contextmanager
    def fake_prepare(path: Path):
        captured["prepared_source"] = path
        yield _Prepared()

    class _PreparedAudioInput:
        def __init__(self, path):
            self.path = Path(path)

        def cleanup(self):
            pass

    class _AudioFactory:
        @staticmethod
        def from_file(path, *, requested_language):
            assert requested_language == "en"
            return _PreparedAudioInput(path)

    class _Result:
        def to_dict(self):
            return {"full_text": "done", "segments": []}

    class _Engine:
        def is_available(self):
            return True

        def transcribe(self, audio_input):
            captured["engine_path"] = audio_input.path
            return _Result()

    async def run_tp(func):
        return func()

    monkeypatch.setattr(router, "AudioInput", _AudioFactory)
    monkeypatch.setattr(
        router,
        "prepare_persistent_playback_audio",
        fake_prepare,
    )
    monkeypatch.setattr(router, "get_default_engine", lambda: _Engine())
    monkeypatch.setattr(router, "run_in_threadpool", run_tp)
    router._jobs.clear()
    router._jobs["j-repair"] = {
        "job_id": "j-repair",
        "status": router._JobStatus.PENDING,
        "created_at": datetime.now(timezone.utc),
        "updated_at": datetime.now(timezone.utc),
    }

    await router._run_job(
        "j-repair",
        cast(Any, _SourceAudioInput()),
        persist_playback_repair=True,
    )

    assert captured["prepared_source"] == source_path
    assert captured["engine_path"] == repaired_path
    assert captured["source_cleaned"] is True
    assert router._jobs["j-repair"]["status"] == router._JobStatus.COMPLETED
    assert router._jobs["j-repair"]["result"]["playback_audio_repair"] == {
        "source_path": str(source_path),
        "repaired_path": str(tmp_path / "42_episode.noquitlingo-repaired.mp3"),
        "source_duration_seconds": 7007.5,
        "repaired_duration_seconds": 6997.3,
        "reason": "duration_mismatch",
        "source_size_bytes": 6,
        "repaired_size_bytes": 8,
    }


@pytest.mark.asyncio
async def test_inbound_worker_key_does_not_authorize_delegation():
    with pytest.raises(HTTPException) as exc:
        await router.submit_transcription_job(
            file=None,
            audio_url="https://app.invalid/audio",
            api_key="worker-key",
            remote_url="https://unrelated.invalid/api/transcribe",
        )
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_local_runtime_only_delegates_to_loopback_without_credentials(
    monkeypatch,
):
    with pytest.raises(HTTPException) as exc:
        await router.submit_transcription_job(
            file=None,
            audio_url="https://app.invalid/audio",
            api_key=router.LOCAL_RUNTIME_API_KEY_SENTINEL,
            remote_url="https://unrelated.invalid/api/transcribe",
        )
    assert exc.value.status_code == 400
    tasks = _install_captured_create_task(monkeypatch)
    captured = []

    def transcribe(engine, _audio):
        captured.append((engine.remote_url, engine.api_key))
        return SimpleNamespace(to_dict=lambda: {"text": "remote"})

    monkeypatch.setattr(router.RemoteTranscriptionEngine, "transcribe", transcribe)
    url = "http://127.0.0.1:9191/api/transcribe"
    job = await router.submit_transcription_job(
        file=None,
        audio_url="https://app.invalid/audio",
        api_key=router.LOCAL_RUNTIME_API_KEY_SENTINEL,
        remote_url=url,
    )
    await asyncio.gather(*tasks)
    assert captured == [(url, None)]
    assert router._jobs[job["job_id"]]["result"] == {"text": "remote"}


@pytest.mark.asyncio
async def test_transcribe_audio_validation_and_success(monkeypatch):
    with pytest.raises(HTTPException) as exc:
        await router.transcribe_audio(file=None, audio_url=None, api_key="k1")
    assert exc.value.status_code == 400

    dummy_file = UploadFile(filename="a.wav", file=BytesIO(b"abc"))
    with pytest.raises(HTTPException) as exc2:
        await router.transcribe_audio(
            file=dummy_file, audio_url="https://x", api_key="k1"
        )
    assert exc2.value.status_code == 400

    class _AudioFactory:
        @staticmethod
        def from_url(url):
            if url == "bad-url":
                raise ValueError("bad url")
            return _DummyAudioInput()

    monkeypatch.setattr(router, "AudioInput", _AudioFactory)

    with pytest.raises(HTTPException) as exc3:
        await router.transcribe_audio(file=None, audio_url="bad-url", api_key="k1")
    assert exc3.value.status_code == 400

    async def fake_run_in_threadpool(func):
        return {"segments": []}

    monkeypatch.setattr(router, "run_in_threadpool", fake_run_in_threadpool)
    ok = await router.transcribe_audio(file=None, audio_url="https://ok", api_key="k1")
    assert ok["segments"] == []

    async def boom_run_in_threadpool(func):
        raise RuntimeError("failed")

    monkeypatch.setattr(router, "run_in_threadpool", boom_run_in_threadpool)
    with pytest.raises(HTTPException) as exc4:
        await router.transcribe_audio(file=None, audio_url="https://ok", api_key="k1")
    assert exc4.value.status_code == 500


@pytest.mark.asyncio
async def test_transcribe_audio_returns_429_and_cleans_upload_when_limiter_full(
    tmp_path,
    monkeypatch,
):
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    held = limiter.try_reserve()
    assert held is not None
    monkeypatch.setattr(router, "transcription_job_limiter", limiter)

    temp_dir = tmp_path / "direct_upload"
    temp_dir.mkdir()
    monkeypatch.setattr(router.tempfile, "mkdtemp", lambda prefix: str(temp_dir))

    cleaned = []

    class _AudioInputUpload:
        def __init__(self, _local_path, _is_temp):
            self.path = _local_path
            self.is_temp = _is_temp

        def cleanup(self):
            cleaned.append(self.path)
            self.path.unlink(missing_ok=True)
            self.path.parent.rmdir()

    async def fail_run_in_threadpool(func, *args, **kwargs):
        if getattr(func, "__name__", "") == "_save_upload_to_path":
            return func(*args, **kwargs)
        raise AssertionError(
            "direct transcription should not start when limiter is full"
        )

    monkeypatch.setattr(router, "AudioInput", _AudioInputUpload)
    monkeypatch.setattr(router, "run_in_threadpool", fail_run_in_threadpool)

    try:
        upload = UploadFile(filename="sample.wav", file=BytesIO(b"abc"))
        with pytest.raises(HTTPException) as exc:
            await router.transcribe_audio(file=upload, audio_url=None, api_key="k1")
    finally:
        await held.release()

    assert exc.value.status_code == 429
    assert cleaned == [temp_dir / "sample.wav"]
    assert not temp_dir.exists()


@pytest.mark.asyncio
async def test_transcribe_audio_reserves_and_releases_limiter(monkeypatch):
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    monkeypatch.setattr(router, "transcription_job_limiter", limiter)

    class _AudioFactory:
        @staticmethod
        def from_url(_url):
            return _DummyAudioInput()

    class _Result:
        def to_dict(self):
            return {"segments": []}

    class _Engine:
        def is_available(self):
            return True

        def transcribe(self, _audio_input):
            assert limiter.active_count == 1
            assert limiter.reserved_count == 1
            return _Result()

    async def run_tp(func):
        return func()

    monkeypatch.setattr(router, "AudioInput", _AudioFactory)
    monkeypatch.setattr(router, "get_default_engine", lambda: _Engine())
    monkeypatch.setattr(router, "run_in_threadpool", run_tp)

    response = await router.transcribe_audio(
        file=None,
        audio_url="https://ok",
        api_key="k1",
    )

    assert response == {"segments": []}
    assert limiter.reserved_count == 0
    assert limiter.active_count == 0


@pytest.mark.asyncio
async def test_submit_job_and_poll_status(monkeypatch):
    router._jobs.clear()

    class _AudioFactory:
        @staticmethod
        def from_url(url):
            return _DummyAudioInput()

    monkeypatch.setattr(router, "AudioInput", _AudioFactory)
    monkeypatch.setattr(router, "uuid4", lambda: SimpleNamespace(hex="job123"))

    monkeypatch.setattr(router, "_run_job", _fake_run_job_release)
    created_tasks = _install_captured_create_task(monkeypatch)

    submitted = await router.submit_transcription_job(
        file=None,
        audio_url="https://ok",
        api_key="k1",
    )
    assert submitted == {"job_id": "job123", "status": router._JobStatus.PENDING}
    assert "job123" in router._jobs
    assert len(created_tasks) == 1
    await asyncio.gather(*created_tasks)

    pending = await router.get_transcription_job_status("job123", api_key="k1")
    assert pending["status"] == router._JobStatus.PENDING

    router._jobs["job123"]["status"] = router._JobStatus.COMPLETED
    router._jobs["job123"]["result"] = {"text": "done"}
    completed = await router.get_transcription_job_status("job123", api_key="k1")
    assert completed["result"]["text"] == "done"

    router._jobs["job123"]["status"] = router._JobStatus.FAILED
    router._jobs["job123"]["error"] = "bad"
    failed = await router.get_transcription_job_status("job123", api_key="k1")
    assert failed["error"] == "bad"

    with pytest.raises(HTTPException) as exc:
        await router.get_transcription_job_status("missing", api_key="k1")
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_submit_job_returns_429_without_creating_job_when_limiter_full(
    monkeypatch,
):
    router._jobs.clear()
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    held = limiter.try_reserve()
    assert held is not None
    monkeypatch.setattr(router, "transcription_job_limiter", limiter)

    from_url_calls = []

    class _AudioFactory:
        @staticmethod
        def from_url(url):
            from_url_calls.append(url)
            return _DummyAudioInput()

    monkeypatch.setattr(router, "AudioInput", _AudioFactory)

    try:
        with pytest.raises(HTTPException) as exc:
            await router.submit_transcription_job(
                file=None,
                audio_url="https://ok",
                api_key="k1",
            )
    finally:
        await held.release()

    assert exc.value.status_code == 429
    assert "transcription" in str(exc.value.detail).lower()
    assert from_url_calls == []
    assert router._jobs == {}


@pytest.mark.asyncio
async def test_submit_job_releases_limiter_after_background_job(monkeypatch):
    router._jobs.clear()
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    monkeypatch.setattr(router, "transcription_job_limiter", limiter)

    class _AudioFactory:
        @staticmethod
        def from_url(_url):
            return _DummyAudioInput()

    async def fake_run_in_threadpool(func):
        return {"text": "done"}

    monkeypatch.setattr(router, "AudioInput", _AudioFactory)
    monkeypatch.setattr(router, "run_in_threadpool", fake_run_in_threadpool)
    monkeypatch.setattr(router, "uuid4", lambda: SimpleNamespace(hex="job-release"))
    created_tasks = _install_captured_create_task(monkeypatch)

    response = await router.submit_transcription_job(
        file=None,
        audio_url="https://ok",
        api_key="k1",
    )

    assert response == {"job_id": "job-release", "status": router._JobStatus.PENDING}
    for _ in range(20):
        if limiter.reserved_count == 0:
            break
        await asyncio.sleep(0.01)

    assert router._jobs["job-release"]["status"] == router._JobStatus.COMPLETED
    assert limiter.reserved_count == 0
    await asyncio.gather(*created_tasks)


@pytest.mark.asyncio
async def test_transcribe_audio_file_path_success_and_save_error(tmp_path, monkeypatch):
    temp_dir = tmp_path / "upload"
    temp_dir.mkdir()
    monkeypatch.setattr(router.tempfile, "mkdtemp", lambda prefix: str(temp_dir))

    class _Result:
        def to_dict(self):
            return {"text": "ok"}

    class _Engine:
        def is_available(self):
            return True

        def transcribe(self, _audio_input):
            return _Result()

    monkeypatch.setattr(router, "get_default_engine", lambda: _Engine())

    async def run_tp(func):
        return func()

    monkeypatch.setattr(router, "run_in_threadpool", run_tp)

    upload = UploadFile(filename="sample.wav", file=BytesIO(b"abc"))
    out = await router.transcribe_audio(file=upload, audio_url=None, api_key="k1")
    assert out == {"text": "ok"}

    def boom_copy(_src, _dst):
        raise OSError("copy failed")

    monkeypatch.setattr(router.shutil, "copyfileobj", boom_copy)
    upload2 = UploadFile(filename="bad.wav", file=BytesIO(b"abc"))
    with pytest.raises(HTTPException) as exc:
        await router.transcribe_audio(file=upload2, audio_url=None, api_key="k1")
    assert exc.value.status_code == 500


@pytest.mark.asyncio
async def test_transcribe_audio_upload_cancellation_cleans_temp_dir(
    tmp_path, monkeypatch
):
    temp_dir = tmp_path / "direct_upload_cancel"
    temp_dir.mkdir()
    monkeypatch.setattr(router.tempfile, "mkdtemp", lambda prefix: str(temp_dir))

    async def cancel_save(_source_file, destination):
        destination.write_bytes(b"partial")
        raise asyncio.CancelledError()

    monkeypatch.setattr(router, "_save_upload_file", cancel_save)

    upload = UploadFile(filename="sample.wav", file=BytesIO(b"abc"))
    with pytest.raises(asyncio.CancelledError):
        await router.transcribe_audio(file=upload, audio_url=None, api_key="k1")

    assert not temp_dir.exists()


@pytest.mark.asyncio
async def test_transcribe_audio_upload_save_runs_in_threadpool(tmp_path, monkeypatch):
    temp_dir = tmp_path / "upload_threadpool"
    temp_dir.mkdir()
    monkeypatch.setattr(router.tempfile, "mkdtemp", lambda prefix: str(temp_dir))

    calls = []

    async def fake_run_in_threadpool(func, *args, **kwargs):
        calls.append(getattr(func, "__name__", repr(func)))
        if getattr(func, "__name__", "") == "do_transcription":
            return {"text": "ok"}
        return func(*args, **kwargs)

    monkeypatch.setattr(router, "run_in_threadpool", fake_run_in_threadpool)

    upload = UploadFile(filename="sample.wav", file=BytesIO(b"abc"))
    out = await router.transcribe_audio(file=upload, audio_url=None, api_key="k1")

    assert out == {"text": "ok"}
    assert "_save_upload_to_path" in calls


@pytest.mark.asyncio
async def test_transcribe_audio_engine_unavailable_and_http_passthrough(monkeypatch):
    class _AudioFactory:
        @staticmethod
        def from_url(_url):
            return _DummyAudioInput()

    class _UnavailableEngine:
        name = "faster-whisper-test"

        def is_available(self):
            return False

    monkeypatch.setattr(router, "AudioInput", _AudioFactory)
    monkeypatch.setattr(router, "get_default_engine", lambda: _UnavailableEngine())

    async def run_tp(func):
        return func()

    monkeypatch.setattr(router, "run_in_threadpool", run_tp)

    with pytest.raises(HTTPException) as exc:
        await router.transcribe_audio(file=None, audio_url="https://ok", api_key="k1")
    assert exc.value.status_code == 503
    assert "local ASR dependencies" in str(exc.value.detail)


@pytest.mark.asyncio
async def test_submit_job_validation_file_paths_and_status_fallback(
    tmp_path, monkeypatch
):
    router._jobs.clear()

    with pytest.raises(HTTPException) as exc:
        await router.submit_transcription_job(file=None, audio_url=None, api_key="k1")
    assert exc.value.status_code == 400

    upload = UploadFile(filename="a.wav", file=BytesIO(b"a"))
    with pytest.raises(HTTPException) as exc2:
        await router.submit_transcription_job(
            file=upload, audio_url="https://ok", api_key="k1"
        )
    assert exc2.value.status_code == 400

    class _AudioFactory:
        @staticmethod
        def from_url(_url):
            raise ValueError("bad url")

    monkeypatch.setattr(router, "AudioInput", _AudioFactory)
    with pytest.raises(HTTPException) as exc3:
        await router.submit_transcription_job(
            file=None, audio_url="https://bad", api_key="k1"
        )
    assert exc3.value.status_code == 400

    temp_dir = tmp_path / "job_upload"
    temp_dir.mkdir()
    monkeypatch.setattr(router.tempfile, "mkdtemp", lambda prefix: str(temp_dir))

    class _AudioInputOk:
        def __init__(self, _local_path, _is_temp):
            self.path = _local_path

        def cleanup(self):
            pass

    monkeypatch.setattr(router, "AudioInput", _AudioInputOk)
    monkeypatch.setattr(router, "uuid4", lambda: SimpleNamespace(hex="job-file"))

    monkeypatch.setattr(router, "_run_job", _fake_run_job_release)
    tasks = _install_captured_create_task(monkeypatch)
    upload2 = UploadFile(filename="job.wav", file=BytesIO(b"abc"))
    submitted = await router.submit_transcription_job(
        file=upload2, audio_url=None, api_key="k1"
    )
    assert submitted["job_id"] == "job-file"
    assert len(tasks) == 1
    await asyncio.gather(*tasks)

    router._jobs["job-file"]["status"] = router._JobStatus.FAILED
    router._jobs["job-file"]["error"] = None
    router._jobs["job-file"]["error_code"] = "ffmpeg_required_for_audio_recovery"
    failed = await router.get_transcription_job_status("job-file", api_key="k1")
    assert failed["error"] == "Transcription failed"
    assert failed["error_code"] == "ffmpeg_required_for_audio_recovery"

    def boom_copy(_src, _dst):
        raise OSError("copy failed")

    monkeypatch.setattr(router.shutil, "copyfileobj", boom_copy)
    upload3 = UploadFile(filename="err.wav", file=BytesIO(b"abc"))
    with pytest.raises(HTTPException) as exc4:
        await router.submit_transcription_job(
            file=upload3, audio_url=None, api_key="k1"
        )
    assert exc4.value.status_code == 500


@pytest.mark.asyncio
async def test_submit_job_upload_cancellation_releases_limiter_and_cleans_temp_dir(
    tmp_path,
    monkeypatch,
):
    router._jobs.clear()
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    monkeypatch.setattr(router, "transcription_job_limiter", limiter)
    temp_dir = tmp_path / "job_upload_cancel"
    temp_dir.mkdir()
    monkeypatch.setattr(router.tempfile, "mkdtemp", lambda prefix: str(temp_dir))

    async def cancel_save(_source_file, destination):
        destination.write_bytes(b"partial")
        raise asyncio.CancelledError()

    monkeypatch.setattr(router, "_save_upload_file", cancel_save)

    upload = UploadFile(filename="job.wav", file=BytesIO(b"abc"))
    with pytest.raises(asyncio.CancelledError):
        await router.submit_transcription_job(
            file=upload,
            audio_url=None,
            api_key="k1",
        )

    assert limiter.reserved_count == 0
    assert router._jobs == {}
    assert not temp_dir.exists()


@pytest.mark.asyncio
async def test_submit_job_schedule_cancellation_cleans_job_audio_and_reservation(
    monkeypatch,
):
    router._jobs.clear()
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    monkeypatch.setattr(router, "transcription_job_limiter", limiter)
    audio = _DummyAudioInput()

    class _AudioFactory:
        @staticmethod
        def from_url(_url):
            return audio

    def cancel_create_task(coro):
        coro.close()
        raise asyncio.CancelledError()

    monkeypatch.setattr(router, "AudioInput", _AudioFactory)
    monkeypatch.setattr(router, "uuid4", lambda: SimpleNamespace(hex="job-cancel"))
    monkeypatch.setattr(
        router, "asyncio", SimpleNamespace(create_task=cancel_create_task)
    )

    with pytest.raises(asyncio.CancelledError):
        await router.submit_transcription_job(
            file=None,
            audio_url="https://ok",
            api_key="k1",
        )

    assert audio.cleaned is True
    assert router._jobs == {}
    assert limiter.reserved_count == 0


@pytest.mark.asyncio
async def test_submit_job_registration_cancellation_cleans_audio_and_reservation(
    monkeypatch,
):
    router._jobs.clear()
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    monkeypatch.setattr(router, "transcription_job_limiter", limiter)
    audio = _DummyAudioInput()

    class _AudioFactory:
        @staticmethod
        def from_url(_url):
            return audio

    class _CancellingJobsLock:
        def __init__(self):
            self.enters = 0

        async def __aenter__(self):
            self.enters += 1
            if self.enters == 2:
                raise asyncio.CancelledError()
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

    monkeypatch.setattr(router, "AudioInput", _AudioFactory)
    monkeypatch.setattr(router, "_jobs_lock", _CancellingJobsLock())

    with pytest.raises(asyncio.CancelledError):
        await router.submit_transcription_job(
            file=None,
            audio_url="https://ok",
            api_key="k1",
        )

    assert audio.cleaned is True
    assert router._jobs == {}
    assert limiter.reserved_count == 0


@pytest.mark.asyncio
async def test_submit_job_upload_save_runs_in_threadpool(tmp_path, monkeypatch):
    router._jobs.clear()
    temp_dir = tmp_path / "job_upload_threadpool"
    temp_dir.mkdir()
    monkeypatch.setattr(router.tempfile, "mkdtemp", lambda prefix: str(temp_dir))
    monkeypatch.setattr(router, "uuid4", lambda: SimpleNamespace(hex="job-threadpool"))

    calls = []

    async def fake_run_in_threadpool(func, *args, **kwargs):
        calls.append(getattr(func, "__name__", repr(func)))
        return func(*args, **kwargs)

    monkeypatch.setattr(router, "_run_job", _fake_run_job_release)
    created_tasks = _install_captured_create_task(monkeypatch)
    monkeypatch.setattr(router, "run_in_threadpool", fake_run_in_threadpool)

    upload = UploadFile(filename="job.wav", file=BytesIO(b"abc"))
    submitted = await router.submit_transcription_job(
        file=upload, audio_url=None, api_key="k1"
    )

    assert submitted == {
        "job_id": "job-threadpool",
        "status": router._JobStatus.PENDING,
    }
    assert "_save_upload_to_path" in calls
    assert (temp_dir / "job.wav").exists()
    assert len(created_tasks) == 1
    await asyncio.gather(*created_tasks)


@pytest.mark.asyncio
async def test_submit_job_accepts_local_file_path_for_loopback_runtime(monkeypatch):
    router._jobs.clear()

    monkeypatch.setattr(router, "_run_job", _fake_run_job_release)
    created_tasks = _install_captured_create_task(monkeypatch)

    class _AudioInputLocal:
        def __init__(self, _local_path, _is_temp=False):
            self.path = _local_path
            self.is_temp = _is_temp

        @staticmethod
        def from_file(path):
            return _AudioInputLocal(path, False)

        def cleanup(self):
            pass

    monkeypatch.setattr(router, "AudioInput", _AudioInputLocal)
    monkeypatch.setattr(router, "uuid4", lambda: SimpleNamespace(hex="job-local"))

    submitted = await router.submit_transcription_job(
        file=None,
        audio_url=None,
        api_key=router.LOCAL_RUNTIME_API_KEY_SENTINEL,
        local_file_path="C:/Downloads/podcasts/42.mp3",
        repair_playback_audio=True,
    )

    assert submitted == {"job_id": "job-local", "status": router._JobStatus.PENDING}
    assert len(created_tasks) == 1
    assert router._jobs["job-local"]["status"] == router._JobStatus.PENDING
    await asyncio.gather(*created_tasks)


@pytest.mark.asyncio
async def test_submit_job_rejects_local_file_path_for_remote_clients(monkeypatch):
    with pytest.raises(HTTPException) as exc:
        await router.submit_transcription_job(
            file=None,
            audio_url=None,
            api_key="k1",
            local_file_path="C:/Downloads/podcasts/42.mp3",
        )

    assert exc.value.status_code == 400
