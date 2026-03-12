import sys
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.api.routers.content_interfaces import podcast_transcription_routes as router


class _FakeResponse:
    def __init__(self, status_code=200, content=b"ok"):
        self.status_code = status_code
        self.content = content

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError("http error")


class _FakeAsyncClient:
    status_code = 200
    raises = None

    def __init__(self, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def get(self, url, headers=None):
        if _FakeAsyncClient.raises is not None:
            raise _FakeAsyncClient.raises
        return _FakeResponse(status_code=_FakeAsyncClient.status_code)


class _FakeSession:
    def __init__(self, log):
        self.log = log

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def execute(self, _stmt):
        self.log.append("execute")

    async def commit(self):
        self.log.append("commit")


@pytest.mark.asyncio
async def test_probe_transcription_service_status_mapping(monkeypatch):
    fake_httpx = SimpleNamespace(
        AsyncClient=_FakeAsyncClient, RequestError=RuntimeError
    )
    monkeypatch.setitem(sys.modules, "httpx", fake_httpx)

    req = router.TranscriptionProbeRequest(remote_url="https://srv", api_key="k")

    _FakeAsyncClient.status_code = 404
    ok404 = await router.probe_transcription_service(req, user_id="u1")
    assert ok404.ok is True

    _FakeAsyncClient.status_code = 401
    unauthorized = await router.probe_transcription_service(req, user_id="u1")
    assert unauthorized.ok is False

    _FakeAsyncClient.status_code = 405
    method_err = await router.probe_transcription_service(req, user_id="u1")
    assert method_err.ok is False

    _FakeAsyncClient.status_code = 200
    ok200 = await router.probe_transcription_service(req, user_id="u1")
    assert ok200.ok is True

    _FakeAsyncClient.status_code = 502
    bad_gateway = await router.probe_transcription_service(req, user_id="u1")
    assert bad_gateway.ok is False

    _FakeAsyncClient.raises = RuntimeError("no route")
    conn_err = await router.probe_transcription_service(req, user_id="u1")
    assert conn_err.ok is False
    _FakeAsyncClient.raises = None


@pytest.mark.asyncio
async def test_probe_transcription_service_input_validation():
    with pytest.raises(HTTPException) as exc:
        await router.probe_transcription_service(
            router.TranscriptionProbeRequest(remote_url="", api_key="k"),
            user_id="u1",
        )
    assert exc.value.status_code == 400

    with pytest.raises(HTTPException) as exc2:
        await router.probe_transcription_service(
            router.TranscriptionProbeRequest(remote_url="srv.local", api_key="k"),
            user_id="u1",
        )
    assert exc2.value.status_code == 400


@pytest.mark.asyncio
async def test_probe_transcription_service_aliyun_provider(monkeypatch):
    class _Engine:
        def is_available(self):
            return True

    monkeypatch.setattr(
        "app.services.transcription.get_default_engine",
        lambda **kwargs: _Engine(),
    )

    with pytest.raises(HTTPException) as exc:
        await router.probe_transcription_service(
            router.TranscriptionProbeRequest(
                remote_provider="aliyun_official",
                api_key="",
            ),
            user_id="u1",
        )
    assert exc.value.status_code == 400

    ok = await router.probe_transcription_service(
        router.TranscriptionProbeRequest(
            remote_provider="aliyun_official",
            api_key="k",
            remote_model="fun-asr",
        ),
        user_id="u1",
    )
    assert ok.ok is True


@pytest.mark.asyncio
async def test_probe_transcription_service_faster_whisper_provider(monkeypatch):
    class _Engine:
        def __init__(self, available: bool):
            self._available = available

        def is_available(self):
            return self._available

    monkeypatch.setattr(
        "app.services.transcription.get_default_engine",
        lambda **kwargs: _Engine(available=False),
    )

    unavailable = await router.probe_transcription_service(
        router.TranscriptionProbeRequest(remote_provider="faster_whisper"),
        user_id="u1",
    )
    assert unavailable.ok is False

    monkeypatch.setattr(
        "app.services.transcription.get_default_engine",
        lambda **kwargs: _Engine(available=True),
    )

    available = await router.probe_transcription_service(
        router.TranscriptionProbeRequest(remote_provider="faster_whisper"),
        user_id="u1",
    )
    assert available.ok is True


@pytest.mark.asyncio
async def test_transcribe_episode_paths(monkeypatch):
    created_tasks = []

    def fake_create_task(coro):
        created_tasks.append(coro)
        coro.close()
        return SimpleNamespace()

    monkeypatch.setattr(router.asyncio, "create_task", fake_create_task)

    class _FakeDB:
        def __init__(self, episode):
            self.episode = episode
            self.commits = 0

        async def get(self, model, episode_id):
            return self.episode

        async def commit(self):
            self.commits += 1

    db_missing = _FakeDB(None)
    with pytest.raises(HTTPException) as exc:
        await router.transcribe_episode(
            1, req=None, force=False, user_id="u1", db=db_missing
        )
    assert exc.value.status_code == 404

    processing = SimpleNamespace(transcript_status="processing", audio_url="https://a")
    db_processing = _FakeDB(processing)
    with pytest.raises(HTTPException) as exc2:
        await router.transcribe_episode(
            1, req=None, force=False, user_id="u1", db=db_processing
        )
    assert exc2.value.status_code == 409

    pending = SimpleNamespace(transcript_status="pending", audio_url="https://a")
    db_force = _FakeDB(pending)
    response = await router.transcribe_episode(
        1,
        req=router.TranscribeRequest(force=True, remote_url="https://r", api_key="k"),
        force=False,
        user_id="u1",
        db=db_force,
    )
    assert response.status == "pending"
    assert db_force.commits == 1
    assert len(created_tasks) == 1


@pytest.mark.asyncio
async def test_run_transcription_remote_success_and_failure(monkeypatch):
    session_log = []

    def fake_session_local():
        return _FakeSession(session_log)

    monkeypatch.setattr(router, "AsyncSessionLocal", fake_session_local)

    class _AudioInputFactory:
        _last = None

        @classmethod
        def from_url(cls, url):
            cls._last = SimpleNamespace(cleanup=lambda: session_log.append("cleanup"))
            return cls._last

    monkeypatch.setattr(router, "AudioInput", _AudioInputFactory)

    seg = SimpleNamespace(to_dict=lambda: {"text": "x", "start_time": 0, "end_time": 1})
    result = SimpleNamespace(full_text="full", segments=[seg])

    async def fake_run_in_threadpool(func):
        return result

    monkeypatch.setattr(router, "run_in_threadpool", fake_run_in_threadpool)
    await router._run_transcription(
        9, "https://audio", remote_url="https://remote", api_key="k"
    )
    assert session_log.count("commit") == 2
    assert "cleanup" in session_log

    session_log.clear()

    async def boom_run_in_threadpool(func):
        raise RuntimeError("transcribe failed")

    monkeypatch.setattr(router, "run_in_threadpool", boom_run_in_threadpool)
    await router._run_transcription(
        10, "https://audio", remote_url="https://remote", api_key="k"
    )
    # processing commit + failed commit
    assert session_log.count("commit") == 2
