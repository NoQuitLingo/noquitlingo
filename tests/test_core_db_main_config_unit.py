import os
import runpy
import sys
import types

import pytest

from app import config as config_module
from app.core import db as db_module
from app.config import Settings, check_model_availability


class _SessionCtx:
    def __init__(self, session):
        self.session = session

    async def __aenter__(self):
        return self.session

    async def __aexit__(self, exc_type, exc, tb):
        return None


class _FakeSession:
    def __init__(self, fail=False):
        self.fail = fail
        self.closed = 0
        self.rollback_count = 0
        self.executed = 0

    async def execute(self, _stmt):
        self.executed += 1
        if self.fail:
            raise RuntimeError("db fail")
        return 1

    async def rollback(self):
        self.rollback_count += 1

    async def close(self):
        self.closed += 1


@pytest.mark.asyncio
async def test_get_db_and_context_manager_paths(monkeypatch):
    session = _FakeSession()
    monkeypatch.setattr(db_module, "AsyncSessionLocal", lambda: _SessionCtx(session))

    gen = db_module.get_db()
    yielded = await gen.__anext__()
    assert yielded is session
    with pytest.raises(StopAsyncIteration):
        await gen.__anext__()
    assert session.closed == 1

    session2 = _FakeSession()
    monkeypatch.setattr(db_module, "AsyncSessionLocal", lambda: _SessionCtx(session2))
    with pytest.raises(RuntimeError):
        async with db_module.get_db_context():
            raise RuntimeError("boom")
    assert session2.rollback_count == 1
    assert session2.closed == 1


@pytest.mark.asyncio
async def test_get_db_health_true_and_false(monkeypatch):
    ok_session = _FakeSession(fail=False)
    monkeypatch.setattr(db_module, "AsyncSessionLocal", lambda: _SessionCtx(ok_session))
    assert await db_module.get_db_health() is True

    bad_session = _FakeSession(fail=True)
    monkeypatch.setattr(
        db_module, "AsyncSessionLocal", lambda: _SessionCtx(bad_session)
    )
    assert await db_module.get_db_health() is False


def test_settings_helpers_and_model_availability(tmp_path):
    s = Settings(
        USER_HOME=tmp_path / "home",
        TRANSCRIPTION_SERVICE_API_KEYS="k1, k2 , ,k3",
    )
    assert s.TRANSCRIPTION_SERVICE_API_KEYS == ["k1", "k2", "k3"]
    assert s.home_dir.exists()
    assert s.themes_dir.exists()
    assert s.progress_file.name == "progress.json"
    assert s.export_file.name == "exported_practice.csv"

    ok, msg = check_model_availability(None)
    assert ok is False
    assert "missing" in msg

    client_ok = types.SimpleNamespace(
        models=types.SimpleNamespace(list=lambda: types.SimpleNamespace(data=[1, 2]))
    )
    ok2, msg2 = check_model_availability(client_ok)
    assert ok2 is True
    assert "2 models" in msg2

    class _BadModels:
        def list(self):
            raise RuntimeError("network")

    client_bad = types.SimpleNamespace(models=_BadModels())
    ok3, msg3 = check_model_availability(client_bad)
    assert ok3 is False
    assert "network" in msg3


def test_content_root_defaults_under_user_home_when_unset(monkeypatch, tmp_path):
    monkeypatch.delenv("CONTENT_ROOT", raising=False)

    settings = Settings(_env_file=None, USER_HOME=tmp_path / "home")

    assert settings.content_root == tmp_path / "home" / "content"
    assert settings.content_root.exists()


def test_blank_path_settings_use_platform_user_home(monkeypatch, tmp_path):
    default_home = tmp_path / "platform-home" / ".noquitlingo"
    monkeypatch.setattr(config_module, "_default_user_home", lambda: default_home)

    settings = Settings(_env_file=None, USER_HOME="", CONTENT_ROOT="")

    assert settings.USER_HOME == default_home
    assert settings.content_root == default_home / "content"
    assert settings.content_root.exists()


def test_content_root_override(tmp_path):
    settings = Settings(
        USER_HOME=tmp_path / "home",
        CONTENT_ROOT=str(tmp_path / "content-root"),
    )

    assert settings.content_root == tmp_path / "content-root"
    assert settings.content_root.exists()


def test_ebook_conversion_settings_defaults():
    settings = Settings(EBOOK_CONVERT_BINARY="")

    assert settings.EBOOK_CONVERT_BINARY == ""
    assert settings.EBOOK_CONVERT_TIMEOUT_SECONDS > 0


def test_content_index_settings_defaults():
    settings = Settings()

    assert settings.CONTENT_INDEX_STARTUP_PREWARM_ENABLED is True
    assert settings.CONTENT_INDEX_SCAN_INTERVAL_SECONDS == 60 * 60
    assert settings.CONTENT_INDEX_STARTUP_DELAY_SECONDS == 3


def test_speech_synthesis_defaults_to_edge_without_provider_configuration(
    monkeypatch,
):
    monkeypatch.delenv("SPEECH_SYNTHESIS_PROVIDER", raising=False)

    settings = Settings(_env_file=None)

    assert settings.SPEECH_SYNTHESIS_PROVIDER == "edge"


def test_comic_page_cache_cleanup_settings_defaults(monkeypatch):
    for name in (
        "COMIC_PAGE_CACHE_MAX_BYTES",
        "COMIC_PAGE_CACHE_MAX_AGE_DAYS",
        "COMIC_PAGE_CACHE_CLEANUP_INTERVAL_SECONDS",
        "COMIC_PAGE_CACHE_STARTUP_CLEANUP_ENABLED",
    ):
        monkeypatch.delenv(name, raising=False)
    settings = Settings(_env_file=None)

    assert settings.COMIC_PAGE_CACHE_MAX_BYTES == 10 * 1024 * 1024 * 1024
    assert settings.COMIC_PAGE_CACHE_MAX_AGE_DAYS == 30
    assert settings.COMIC_PAGE_CACHE_CLEANUP_INTERVAL_SECONDS == 24 * 60 * 60
    assert settings.COMIC_PAGE_CACHE_STARTUP_CLEANUP_ENABLED is True


def test_podcast_artwork_cache_cleanup_settings_defaults(monkeypatch):
    for name in (
        "PODCAST_ARTWORK_CACHE_MAX_BYTES",
        "PODCAST_ARTWORK_CACHE_MAX_AGE_DAYS",
        "PODCAST_ARTWORK_CACHE_CLEANUP_INTERVAL_SECONDS",
        "PODCAST_ARTWORK_CACHE_STARTUP_CLEANUP_ENABLED",
    ):
        monkeypatch.delenv(name, raising=False)
    settings = Settings(_env_file=None)

    assert settings.PODCAST_ARTWORK_CACHE_MAX_BYTES == 512 * 1024 * 1024
    assert settings.PODCAST_ARTWORK_CACHE_MAX_AGE_DAYS == 30
    assert settings.PODCAST_ARTWORK_CACHE_CLEANUP_INTERVAL_SECONDS == 24 * 60 * 60
    assert settings.PODCAST_ARTWORK_CACHE_STARTUP_CLEANUP_ENABLED is True


def test_content_upload_settings_defaults(monkeypatch):
    for name in (
        "CONTENT_UPLOADS_ENABLED",
        "CONTENT_UPLOAD_MAX_BYTES",
        "CONTENT_AUDIOBOOK_UPLOAD_MAX_BYTES",
        "CONTENT_UPLOAD_SESSION_TTL_SECONDS",
        "CONTENT_UPLOAD_MAX_ACTIVE_PER_USER",
        "CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL",
        "CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR",
        "CONTENT_UPLOAD_MIN_FREE_BYTES",
        "CONTENT_UPLOAD_STALE_PART_SECONDS",
        "AUDIOBOOK_PLAYBACK_TOKEN_EXPIRE_MINUTES",
    ):
        monkeypatch.delenv(name, raising=False)

    settings = Settings(_env_file=None)

    assert settings.CONTENT_UPLOADS_ENABLED is True
    assert settings.CONTENT_UPLOAD_MAX_BYTES == 256 * 1024 * 1024
    assert settings.CONTENT_AUDIOBOOK_UPLOAD_MAX_BYTES == 2 * 1024 * 1024 * 1024
    assert settings.CONTENT_UPLOAD_SESSION_TTL_SECONDS == 12 * 60 * 60
    assert settings.CONTENT_UPLOAD_MAX_ACTIVE_PER_USER == 1
    assert settings.CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL == 2
    assert settings.CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR == 10
    assert settings.CONTENT_UPLOAD_MIN_FREE_BYTES == 2 * 1024 * 1024 * 1024
    assert settings.CONTENT_UPLOAD_STALE_PART_SECONDS == 24 * 60 * 60
    assert settings.AUDIOBOOK_PLAYBACK_TOKEN_EXPIRE_MINUTES == 12 * 60


def test_content_upload_settings_reject_invalid_admission_values():
    with pytest.raises(ValueError):
        Settings(_env_file=None, CONTENT_UPLOAD_MAX_BYTES=0)
    with pytest.raises(ValueError):
        Settings(_env_file=None, CONTENT_AUDIOBOOK_UPLOAD_MAX_BYTES=0)
    with pytest.raises(ValueError):
        Settings(_env_file=None, CONTENT_UPLOAD_SESSION_TTL_SECONDS=0)
    with pytest.raises(ValueError):
        Settings(_env_file=None, AUDIOBOOK_PLAYBACK_TOKEN_EXPIRE_MINUTES=0)
    with pytest.raises(ValueError):
        Settings(_env_file=None, CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL=0)
    with pytest.raises(ValueError, match="cannot exceed"):
        Settings(
            _env_file=None,
            CONTENT_UPLOAD_MAX_ACTIVE_PER_USER=3,
            CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL=2,
        )


def test_background_work_cap_settings_defaults(monkeypatch):
    for name in (
        "TRANSCRIPTION_COHERE_BATCH_SIZE",
        "TRANSCRIPTION_ALIGNED_KEEP_MODELS_LOADED",
        "TRANSCRIPTION_ALIGNED_MODEL_IDLE_TIMEOUT_SECONDS",
        "TRANSCRIPTION_MAX_CONCURRENT_JOBS",
        "TRANSCRIPTION_MAX_QUEUED_JOBS",
        "CONTENT_OCR_MAX_CONCURRENT_JOBS",
        "CONTENT_OCR_MAX_QUEUED_JOBS",
        "CONTENT_OCR_MAX_CONCURRENT_SCANS",
        "CONTENT_OCR_MAX_QUEUED_SCANS",
        "CONTENT_OCR_SCAN_QUEUE_TIMEOUT_SECONDS",
        "CONTENT_OCR_RETRY_AFTER_SECONDS",
        "PDFIUM_MAX_QUEUED_OPERATIONS",
        "PDFIUM_QUEUE_WAIT_TIMEOUT_SECONDS",
        "PDFIUM_RETRY_AFTER_SECONDS",
    ):
        monkeypatch.delenv(name, raising=False)
    settings = Settings(_env_file=None)

    assert settings.TRANSCRIPTION_COHERE_BATCH_SIZE == 1
    assert settings.TRANSCRIPTION_ALIGNED_KEEP_MODELS_LOADED is False
    assert settings.TRANSCRIPTION_ALIGNED_MODEL_IDLE_TIMEOUT_SECONDS == 600
    assert settings.TRANSCRIPTION_MAX_CONCURRENT_JOBS == 1
    assert settings.TRANSCRIPTION_MAX_QUEUED_JOBS == 2
    assert settings.CONTENT_OCR_MAX_CONCURRENT_JOBS == 1
    assert settings.CONTENT_OCR_MAX_QUEUED_JOBS == 2
    assert settings.CONTENT_OCR_MAX_CONCURRENT_SCANS == 1
    assert settings.CONTENT_OCR_MAX_QUEUED_SCANS == 2
    assert settings.CONTENT_OCR_SCAN_QUEUE_TIMEOUT_SECONDS == 15.0
    assert settings.CONTENT_OCR_RETRY_AFTER_SECONDS == 2
    assert settings.PDFIUM_MAX_QUEUED_OPERATIONS == 8
    assert settings.PDFIUM_QUEUE_WAIT_TIMEOUT_SECONDS == 10.0
    assert settings.PDFIUM_RETRY_AFTER_SECONDS == 2


@pytest.mark.parametrize(
    "name,value",
    [
        ("PDFIUM_QUEUE_WAIT_TIMEOUT_SECONDS", float("inf")),
        ("PDFIUM_QUEUE_WAIT_TIMEOUT_SECONDS", 0),
        ("PDFIUM_MAX_QUEUED_OPERATIONS", -1),
        ("CONTENT_OCR_SCAN_QUEUE_TIMEOUT_SECONDS", float("nan")),
        ("TRANSCRIPTION_ALIGNED_MODEL_IDLE_TIMEOUT_SECONDS", 0),
        ("TRANSCRIPTION_ALIGNED_MODEL_IDLE_TIMEOUT_SECONDS", -1),
    ],
)
def test_background_work_settings_reject_invalid_values(name, value):
    with pytest.raises(ValueError):
        Settings(_env_file=None, **{name: value})


@pytest.mark.parametrize("value", [0, 9])
def test_cohere_batch_size_rejects_values_outside_processor_row_limit(value):
    with pytest.raises(ValueError):
        Settings(_env_file=None, TRANSCRIPTION_COHERE_BATCH_SIZE=value)


def test_llm_request_body_logging_defaults_off(monkeypatch):
    monkeypatch.delenv("LLM_REQUEST_BODY_LOGGING_ENABLED", raising=False)

    settings = Settings(_env_file=None)

    assert settings.LLM_REQUEST_BODY_LOGGING_ENABLED is False


def test_observability_settings_are_normalized_and_validated():
    settings = Settings(
        _env_file=None,
        LOG_FORMAT="JSON",
        LOG_LEVEL="warning",
    )

    assert settings.LOG_FORMAT == "json"
    assert settings.LOG_LEVEL == "WARNING"

    with pytest.raises(ValueError, match="LOG_FORMAT"):
        Settings(_env_file=None, LOG_FORMAT="xml")


def _run_main_module(monkeypatch, use_https: str, has_certs: bool):
    fake_settings = types.SimpleNamespace(
        SECRET_KEY="dev-secret-key-change-in-production-use-openssl-rand-hex-32",
        LOG_FORMAT="console",
        LOG_LEVEL="INFO",
    )
    fake_factory = types.SimpleNamespace(create_app=lambda: object())
    fake_observability = types.SimpleNamespace(
        configure_backend_logging=lambda **_kwargs: None
    )

    run_calls = []
    fake_uvicorn = types.SimpleNamespace(
        run=lambda **kwargs: run_calls.append(kwargs),
    )
    fake_uvicorn_config = types.SimpleNamespace(
        LOGGING_CONFIG={
            "formatters": {
                "default": {"fmt": "d"},
                "access": {"fmt": "a"},
            }
        }
    )
    fake_dotenv = types.SimpleNamespace(load_dotenv=lambda: None)

    monkeypatch.setitem(sys.modules, "app.app_factory", fake_factory)
    monkeypatch.setitem(
        sys.modules, "app.config", types.SimpleNamespace(settings=fake_settings)
    )
    monkeypatch.setitem(
        sys.modules,
        "app.services.core.observability",
        fake_observability,
    )
    monkeypatch.setitem(sys.modules, "uvicorn", fake_uvicorn)
    monkeypatch.setitem(sys.modules, "uvicorn.config", fake_uvicorn_config)
    monkeypatch.setitem(sys.modules, "dotenv", fake_dotenv)
    monkeypatch.setattr(
        os.path, "exists", lambda p: has_certs and p in {"key.pem", "cert.pem"}
    )
    monkeypatch.setenv("USE_HTTPS", use_https)

    monkeypatch.delitem(sys.modules, "app.main", raising=False)

    runpy.run_module("app.main", run_name="__main__")
    return run_calls


def test_main_runs_https_when_requested_and_certs_exist(monkeypatch):
    calls = _run_main_module(monkeypatch, use_https="true", has_certs=True)
    assert len(calls) == 1
    assert calls[0]["ssl_keyfile"] == "key.pem"
    assert calls[0]["ssl_certfile"] == "cert.pem"
    assert calls[0]["app"] == "app.main:app"


def test_main_runs_http_without_certs(monkeypatch):
    calls = _run_main_module(monkeypatch, use_https="true", has_certs=False)
    assert len(calls) == 1
    assert "ssl_keyfile" not in calls[0]
    assert calls[0]["port"] == 8000
