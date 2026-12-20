from __future__ import annotations

import logging
from pathlib import Path

import pytest

import app.services.transcription as transcription_module
from app.asr_config import parse_asr_profiles
from app.config import Settings
from app.services.asr import resolve_asr_route
from app.services.transcription.base import TranscriptionError
from app.services.transcription.remote import (
    RemoteTranscriptionEngine,
    build_remote_transcription_headers,
)
from app.services.transcription.schemas import AudioInput


class _Resp:
    def __init__(self, status_code=200, data=None, text="ok"):
        self.status_code = status_code
        self._data = data or {}
        self.text = text

    def json(self):
        return self._data


class _Client:
    def __init__(self, post_responses=None, get_responses=None):
        self._post = list(post_responses or [])
        self._get = list(get_responses or [])
        self.post_calls = []
        self.get_calls = []

    def post(self, url, **kwargs):
        self.post_calls.append((url, kwargs))
        if not self._post:
            raise AssertionError("No queued POST response")
        return self._post.pop(0)

    def get(self, url, **kwargs):
        self.get_calls.append((url, kwargs))
        if not self._get:
            raise AssertionError("No queued GET response")
        return self._get.pop(0)


class _ClientCM:
    def __init__(self, client):
        self.client = client

    def __enter__(self):
        return self.client

    def __exit__(self, exc_type, exc, tb):
        return False


def _result_payload():
    return {
        "segments": [{"start_time": 0.0, "end_time": 1.0, "text": "hello"}],
        "full_text": "hello",
        "duration": 1.0,
        "language": "en",
    }


def test_async_job_never_resubmits_to_another_endpoint():
    engine = RemoteTranscriptionEngine("http://worker/api/transcribe", api_key="k")
    engine._poll_interval_seconds = 0.0

    # async jobs path
    client = _Client(
        post_responses=[_Resp(200, {"job_id": "j1"})],
        get_responses=[
            _Resp(200, {"status": "processing"}),
            _Resp(200, {"status": "completed", "result": _result_payload()}),
        ],
    )
    out = engine._transcribe_via_async_job(
        client, headers={"x-api-key": "k"}, payload={"audio_url": "https://a.mp3"}
    )
    assert out.full_text == "hello"
    assert client.post_calls[0][0].endswith("/jobs")

    unavailable = _Client(post_responses=[_Resp(404, text="sensitive error")])
    with pytest.raises(TranscriptionError, match="404") as exc:
        engine._transcribe_via_async_job(
            unavailable, headers={}, payload={"audio_url": "https://a.mp3"}
        )
    assert "sensitive" not in str(exc.value)
    assert len(unavailable.post_calls) == 1


def test_remote_transcription_headers_include_authorization_bearer():
    assert build_remote_transcription_headers("k") == {
        "Authorization": "Bearer k",
        "x-api-key": "k",
    }

    assert build_remote_transcription_headers("") == {}


@pytest.mark.parametrize(
    "engine_id", ["qwen3_asr", "cohere_transcribe", "cohere_transcribe_2_nano"]
)
def test_get_default_engine_constructs_aligned_local_engines(monkeypatch, engine_id):
    monkeypatch.setattr(transcription_module, "_default_engine", None)
    monkeypatch.setattr(
        transcription_module.settings,
        "TRANSCRIPTION_LOCAL_ENGINE",
        engine_id,
    )

    engine = transcription_module.get_default_engine()

    assert type(engine).__name__ == "AlignedAsrEngine"
    assert engine.name == engine_id
    assert transcription_module.get_default_engine() is engine


def test_get_default_engine_rejects_unknown_local_engine(monkeypatch):
    monkeypatch.setattr(transcription_module, "_default_engine", None)
    monkeypatch.setattr(
        transcription_module.settings,
        "TRANSCRIPTION_LOCAL_ENGINE",
        "unknown",
    )

    with pytest.raises(ValueError, match="qwen3_asr"):
        transcription_module.get_default_engine()


def test_default_local_engine_is_still_sensevoice(monkeypatch):
    monkeypatch.delenv("TRANSCRIPTION_LOCAL_ENGINE", raising=False)
    monkeypatch.setattr(transcription_module, "settings", Settings(_env_file=None))
    monkeypatch.setattr(transcription_module, "_default_engine", None)
    assert transcription_module.get_default_engine().name == "sensevoice-small"


def test_podcast_worker_and_local_engine_have_independent_lifetimes(monkeypatch):
    config = Settings(
        _env_file=None,
        TRANSCRIPTION_LOCAL_ENGINE="cohere_transcribe_2_nano",
        ASR_PROFILES=parse_asr_profiles(
            {
                "ASR_POD_PROVIDER": "worker",
                "ASR_POD_ENDPOINT": "https://worker.invalid/api/transcribe",
                "ASR_POD_FEATURES": "podcast_transcription",
                "ASR_POD_API_KEY": "podcast-key",
            }
        ),
    )
    monkeypatch.setattr(transcription_module, "settings", config)
    monkeypatch.setattr(transcription_module, "_default_engine", None)
    local = transcription_module.get_default_engine()
    route = resolve_asr_route(config, "podcast_transcription")
    engine = transcription_module.engine_for_route(route)
    assert local.name == "cohere_transcribe_2_nano"
    assert isinstance(engine, RemoteTranscriptionEngine)
    assert engine.remote_url == "https://worker.invalid/api/transcribe"
    assert engine.api_key == "podcast-key"
    assert transcription_module.get_default_engine() is local


def test_async_job_error_paths(monkeypatch):
    engine = RemoteTranscriptionEngine("http://worker/transcribe")
    engine._poll_interval_seconds = 0.0

    with pytest.raises(TranscriptionError):
        engine._transcribe_via_async_job(
            _Client(post_responses=[_Resp(500, text="bad")]), headers={}
        )

    with pytest.raises(TranscriptionError):
        engine._transcribe_via_async_job(
            _Client(post_responses=[_Resp(200, {})]), headers={}
        )

    with pytest.raises(TranscriptionError):
        engine._transcribe_via_async_job(
            _Client(
                post_responses=[_Resp(200, {"job_id": "j"})],
                get_responses=[_Resp(500, text="oops")],
            ),
            headers={},
        )

    with pytest.raises(TranscriptionError) as exc_info:
        engine._transcribe_via_async_job(
            _Client(
                post_responses=[_Resp(200, {"job_id": "j"})],
                get_responses=[
                    _Resp(
                        200,
                        {
                            "status": "failed",
                            "error": "x",
                            "error_code": "ffmpeg_required_for_audio_recovery",
                        },
                    )
                ],
            ),
            headers={},
        )
    assert exc_info.value.code == "ffmpeg_required_for_audio_recovery"

    timeout_engine = RemoteTranscriptionEngine("http://worker/transcribe")
    timeout_engine._max_wait_seconds = 0.0
    with pytest.raises(TranscriptionError):
        timeout_engine._transcribe_via_async_job(
            _Client(post_responses=[_Resp(200, {"job_id": "j"})]), headers={}
        )


def test_transcribe_url_and_file_and_wrapped_errors(monkeypatch, tmp_path: Path):
    calls = {}

    def _fake_httpx_client(*, timeout, trust_env):
        calls["timeout"] = timeout
        calls["trust_env"] = trust_env
        return _ClientCM(_Client())

    monkeypatch.setattr(
        "app.services.transcription.remote.httpx.Client", _fake_httpx_client
    )

    engine = RemoteTranscriptionEngine("http://localhost:8000/transcribe", api_key="k")

    def _fake_job(client, headers, files=None, payload=None, on_submitted=None):
        assert headers["Authorization"] == "Bearer k"
        assert headers["x-api-key"] == "k"
        if payload:
            assert payload["audio_url"] == "https://example.com/a.mp3"
        if files:
            assert "file" in files
        return type("R", (), {"full_text": "done"})()

    monkeypatch.setattr(engine, "_transcribe_via_async_job", _fake_job)

    out1 = engine.transcribe(AudioInput.from_url("https://example.com/a.mp3"))
    assert out1.full_text == "done"
    assert calls["trust_env"] is False  # localhost remote disables env proxy

    local_file = tmp_path / "a.mp3"
    local_file.write_bytes(b"abc")
    out2 = engine.transcribe(AudioInput.from_file(local_file))
    assert out2.full_text == "done"

    def _raise_request_error(*, timeout, trust_env):
        class _BoomCM:
            def __enter__(self):
                from app.services.transcription.remote import httpx

                raise httpx.RequestError("network")

            def __exit__(self, exc_type, exc, tb):
                return False

        return _BoomCM()

    monkeypatch.setattr(
        "app.services.transcription.remote.httpx.Client", _raise_request_error
    )
    with pytest.raises(TranscriptionError, match="Network error"):
        engine.transcribe(AudioInput.from_url("https://example.com/a.mp3"))

    monkeypatch.setattr(
        "app.services.transcription.remote.httpx.Client", _fake_httpx_client
    )

    def _raise_structured(*args, **kwargs):
        raise TranscriptionError(
            "Install FFmpeg.",
            engine="remote-http",
            code="ffmpeg_required_for_audio_recovery",
        )

    monkeypatch.setattr(engine, "_transcribe_via_async_job", _raise_structured)
    with pytest.raises(TranscriptionError) as exc_info:
        engine.transcribe(AudioInput.from_url("https://example.com/a.mp3"))
    assert exc_info.value.code == "ffmpeg_required_for_audio_recovery"

    def _raise_generic(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(engine, "_transcribe_via_async_job", _raise_generic)
    with pytest.raises(TranscriptionError, match="Remote transcription failed"):
        engine.transcribe(AudioInput.from_url("https://example.com/a.mp3"))

    assert engine.is_available() is True
    assert "remote-http" in engine.name


def test_transcribe_redacts_staged_artifact_tokens_in_logs(monkeypatch, caplog):
    def _fake_httpx_client(*, timeout, trust_env):
        _ = (timeout, trust_env)
        return _ClientCM(_Client())

    monkeypatch.setattr(
        "app.services.transcription.remote.httpx.Client", _fake_httpx_client
    )

    engine = RemoteTranscriptionEngine("http://localhost:8000/transcribe")
    monkeypatch.setattr(
        engine,
        "_transcribe_via_async_job",
        lambda *args, **kwargs: type("R", (), {"full_text": "done"})(),
    )

    caplog.set_level(logging.INFO, logger="app.services.transcription.remote")
    engine.transcribe(
        AudioInput.from_url(
            "https://app.example.com/api/podcast/"
            "transcription-artifacts/secret-upload-token"
        )
    )

    assert "secret-upload-token" not in caplog.text
    assert "transcription.remote.started" in caplog.text
    assert "app.example.com" not in caplog.text
    assert "localhost:8000" not in caplog.text
