import asyncio
import logging
import sys
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app import app_factory


_START_CONTENT_UPLOAD_RECOVERY = app_factory._start_content_upload_recovery


async def _no_stale_podcast_jobs() -> int:
    return 0


@pytest.fixture(autouse=True)
def _stub_content_upload_recovery(monkeypatch):
    class _NoopUploadModule:
        async def shutdown(self):
            return None

    class _NoopRuntime:
        uploads = _NoopUploadModule()

        async def aclose(self):
            await self.uploads.shutdown()

    async def _create(policies):
        return _NoopRuntime()

    async def _start(runtime):
        return runtime.uploads, 0

    monkeypatch.setattr(app_factory, "_create_content_runtime", _create)
    monkeypatch.setattr(app_factory, "_start_content_upload_recovery", _start)


def test_is_debug_enabled(monkeypatch):
    monkeypatch.setattr(app_factory.settings, "DEBUG", True)
    assert app_factory._is_debug_enabled() is True
    monkeypatch.setattr(app_factory.settings, "DEBUG", False)
    assert app_factory._is_debug_enabled() is False


def test_database_target_label_redacts_credentials(monkeypatch):
    monkeypatch.setattr(
        app_factory.settings,
        "DATABASE_URL",
        "postgresql+asyncpg://postgres:secret@localhost:5432/nce_practice",
    )

    label = app_factory._database_target_label()

    assert label == "postgresql+asyncpg://localhost:5432/nce_practice"
    assert "secret" not in label
    assert "postgres@" not in label


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        (
            "sqlite+aiosqlite:////home/private-owner/local/learning.sqlite",
            "sqlite+aiosqlite:<file>",
        ),
        ("sqlite:///C:/Users/private-owner/local/learning.sqlite", "sqlite:<file>"),
        ("sqlite:///private-owner.sqlite", "sqlite:<file>"),
        (
            "sqlite:///file:/private-owner/learning.sqlite?mode=ro&uri=true",
            "sqlite:<file>",
        ),
        ("sqlite+aiosqlite:///:memory:", "sqlite+aiosqlite:<memory>"),
        ("sqlite://", "sqlite:<memory>"),
        (
            "sqlite:///file:private-owner?mode=memory&cache=shared&uri=true",
            "sqlite:<memory>",
        ),
    ],
)
def test_database_target_label_omits_sqlite_paths(monkeypatch, url, expected):
    monkeypatch.setattr(app_factory.settings, "DATABASE_URL", url)
    assert app_factory._database_target_label() == expected


def test_startup_exception_summary_omits_private_messages():
    error = OSError("cannot open /home/private-owner/learning.sqlite secret-token")
    assert app_factory._format_startup_exception(error) == "OSError"


@pytest.mark.asyncio
@pytest.mark.parametrize("fails", [False, True])
async def test_sqlite_startup_logs_never_include_private_database_path(
    monkeypatch, caplog, fails
):
    from app.core import db as db_module

    class Session:
        async def execute(self, _statement):
            if fails:
                raise OSError("/home/private-owner/learning.sqlite secret-token")

    class SessionContext:
        async def __aenter__(self):
            return Session()

        async def __aexit__(self, *args):
            return None

    monkeypatch.setattr(
        app_factory.settings,
        "DATABASE_URL",
        "sqlite+aiosqlite:////home/private-owner/learning.sqlite",
    )
    monkeypatch.setattr(db_module, "AsyncSessionLocal", SessionContext)
    caplog.set_level(logging.INFO, logger="app.app_factory")
    assert await app_factory._check_startup_database_ready() is (not fails)
    assert "sqlite+aiosqlite:<file>" in caplog.text
    assert "private-owner" not in caplog.text
    assert "learning.sqlite" not in caplog.text
    assert "secret-token" not in caplog.text
    if fails:
        assert "OSError" in caplog.text


@pytest.mark.asyncio
async def test_check_startup_database_ready_logs_redacted_target(monkeypatch, caplog):
    from app.core import db as db_module

    class _FailingSession:
        async def execute(self, _stmt):
            raise ConnectionRefusedError(111, "Connect call failed ('127.0.0.1', 5432)")

    class _SessionCtx:
        async def __aenter__(self):
            return _FailingSession()

        async def __aexit__(self, exc_type, exc, tb):
            return None

    monkeypatch.setattr(
        app_factory.settings,
        "DATABASE_URL",
        "postgresql+asyncpg://postgres:secret@localhost:5432/nce_practice",
    )
    monkeypatch.setattr(db_module, "AsyncSessionLocal", lambda: _SessionCtx())
    caplog.set_level(logging.WARNING, logger="app.app_factory")

    assert await app_factory._check_startup_database_ready() is False

    assert (
        "Database is not reachable at postgresql+asyncpg://localhost:5432/nce_practice"
        in caplog.text
    )
    assert "secret" not in caplog.text
    assert "postgres:secret" not in caplog.text


@pytest.mark.asyncio
async def test_reconcile_stale_podcast_transcription_jobs_uses_isolated_session(
    monkeypatch,
):
    from app.core import db as db_module
    from app.services.content.podcast import podcast_transcription_service

    session = object()

    class _SessionCtx:
        async def __aenter__(self):
            return session

        async def __aexit__(self, exc_type, exc, tb):
            return None

    calls = []

    async def reconcile(*, db):
        calls.append(db)
        return 2

    monkeypatch.setattr(db_module, "AsyncSessionLocal", lambda: _SessionCtx())
    monkeypatch.setattr(
        podcast_transcription_service,
        "mark_stale_transcription_jobs_interrupted",
        reconcile,
    )

    count = await app_factory._reconcile_stale_podcast_transcription_jobs()

    assert count == 2
    assert calls == [session]


@pytest.mark.asyncio
async def test_content_upload_startup_recovery_reuses_runtime_module():
    calls = []

    class _UploadModule:
        async def resume_pending(self):
            calls.append("resume")
            return 2

        async def shutdown(self):
            calls.append("shutdown")

    created = _UploadModule()

    async def recover():
        calls.append("reconcile storage")
        return await created.resume_pending()

    module, resumed = await _START_CONTENT_UPLOAD_RECOVERY(
        SimpleNamespace(uploads=created, recover=recover)
    )

    assert module is created
    assert resumed == 2
    assert calls == ["reconcile storage", "resume"]


def test_exception_handlers_and_remote_log_route(monkeypatch):
    app = FastAPI()
    app_factory.register_exception_handlers(app)
    monkeypatch.setattr(app_factory.settings, "DEBUG", True)
    app_factory.register_remote_log_route(app)

    @app.get("/http")
    async def http_error():
        raise HTTPException(status_code=404, detail="missing")

    @app.get("/explode")
    async def explode():
        raise RuntimeError("boom")

    @app.get("/validate")
    async def validate(age: int):
        return {"age": age}

    received_entries = []

    async def _to_thread(func, entry):
        received_entries.append(entry)
        return None

    monkeypatch.setattr(app_factory.asyncio, "to_thread", _to_thread)

    client = TestClient(app, raise_server_exceptions=False)

    res_http = client.get("/http")
    assert res_http.status_code == 404
    assert res_http.json()["error"] == "resource.not_found"
    assert res_http.json()["params"] == {}
    assert res_http.json()["retryable"] is False
    assert "missing" not in res_http.text

    res_validation = client.get("/validate", params={"age": "oops"})
    assert res_validation.status_code == 422
    assert res_validation.json()["error"] == "request.validation"
    assert res_validation.json()["params"]["fields"] == ["query.age"]

    res_global = client.get("/explode")
    assert res_global.status_code == 500
    assert res_global.json()["error"] == "service.unavailable"
    assert res_global.json()["retryable"] is True
    assert "boom" not in res_global.text

    log_payload = {
        "level": "INVALID",
        "message": "frontend message",
        "category": "not-a-category",
        "timestamp": "bad-ts",
        "data": {"a": 1},
    }
    res_log = client.post("/api/logs", json=log_payload)
    assert res_log.status_code == 403

    res_log_allowed = client.post(
        "/api/logs",
        json=log_payload,
        headers={"origin": "http://testserver"},
    )
    assert res_log_allowed.status_code == 200
    assert res_log_allowed.json() == {"status": "ok"}
    assert len(received_entries) == 1


def test_configure_cors_and_mount_frontend(monkeypatch, tmp_path):
    app = FastAPI()
    monkeypatch.setattr(app_factory.settings, "CORS_ALLOW_ALL", True)
    app_factory.configure_cors(app)
    cors = [m for m in app.user_middleware if m.cls.__name__ == "CORSMiddleware"]
    assert cors
    assert cors[0].kwargs["allow_origins"] == ["*"]
    assert "Retry-After" in cors[0].kwargs["expose_headers"]
    assert "ETag" in cors[0].kwargs["expose_headers"]
    assert "Last-Modified" in cors[0].kwargs["expose_headers"]
    assert "X-NoQuitLingo-Audio-Sample-Rate-Hz" in cors[0].kwargs["expose_headers"]
    assert "X-NoQuitLingo-Audio-Channels" in cors[0].kwargs["expose_headers"]

    fake_app_dir = tmp_path / "app"
    frontend_dist = tmp_path / "apps" / "web" / "dist"
    assets_dir = frontend_dist / "assets"
    assets_dir.mkdir(parents=True)
    index_html = frontend_dist / "index.html"
    index_html.write_text("<html>index</html>", encoding="utf-8")
    page_html = frontend_dist / "about.html"
    page_html.write_text("<html>about</html>", encoding="utf-8")

    monkeypatch.setattr(app_factory.os.path, "dirname", lambda _: str(fake_app_dir))

    app2 = FastAPI()
    app_factory.mount_frontend(app2)
    client = TestClient(app2)

    res_page = client.get("/about.html")
    assert res_page.status_code == 200
    assert "about" in res_page.text

    res_fallback = client.get("/unknown-route")
    assert res_fallback.status_code == 200
    assert "index" in res_fallback.text


@pytest.mark.asyncio
async def test_run_cache_sweep_once_removes_expired_cache_entries(monkeypatch):
    calls = []

    class _CacheService:
        async def evict_expired(self):
            calls.append("evict_expired")
            return 2

        async def prune_version_store(self):
            calls.append("prune_version_store")
            return 1

    class _SwrCache:
        async def evict_expired(self):
            calls.append("evict_swr_expired")
            return 4

    monkeypatch.setattr(app_factory, "cache_service", _CacheService())
    monkeypatch.setattr(app_factory, "swr_cache", _SwrCache(), raising=False)
    monkeypatch.setattr(
        app_factory,
        "sweep_in_memory_caches",
        lambda: {"context": 3},
    )

    result = await app_factory._run_cache_sweep_once()

    assert calls == [
        "evict_expired",
        "prune_version_store",
        "evict_swr_expired",
    ]
    assert result == {
        "api_expired": 2,
        "version_orphans": 1,
        "swr_expired": 4,
        "llm_expired": 3,
    }


@pytest.mark.asyncio
async def test_run_cache_sweep_periodically_repeats(monkeypatch):
    sweep_calls = []
    sleep_calls = []

    async def _sweep_once():
        sweep_calls.append("sweep")
        return {
            "api_expired": 0,
            "version_orphans": 0,
            "swr_expired": 0,
            "llm_expired": 0,
        }

    async def _sleep(seconds):
        sleep_calls.append(seconds)
        if len(sleep_calls) == 3:
            raise asyncio.CancelledError

    monkeypatch.setattr(app_factory, "_run_cache_sweep_once", _sweep_once)
    monkeypatch.setattr(app_factory.asyncio, "sleep", _sleep)

    with pytest.raises(asyncio.CancelledError):
        await app_factory._run_cache_sweep_periodically(interval_seconds=7)

    assert sleep_calls == [7, 7, 7]
    assert sweep_calls == ["sweep", "sweep"]


@pytest.mark.asyncio
async def test_lifespan_startup_and_shutdown(monkeypatch):
    calls = []
    monkeypatch.setattr(app_factory.settings, "OUTBOUND_SSL_VERIFY", False)
    monkeypatch.setattr(
        app_factory.settings, "AUTH_SOCIAL_PUBLIC_ORIGIN", "https://login.example.test"
    )
    monkeypatch.setattr(
        app_factory,
        "verified_public_tls_context",
        lambda: calls.append("auth_tls_ready"),
    )
    monkeypatch.setattr(app_factory, "resolve_clip_asr", lambda _: object())
    monkeypatch.setattr(
        app_factory, "verified_env_tls_context", lambda: calls.append("clip_tls_ready")
    )

    from app.services.core import runtime_diagnostics

    async def _log_runtime_census(_cache, _swr, *, reason="periodic"):
        calls.append(f"runtime_census:{reason}")

    monkeypatch.setattr(
        runtime_diagnostics,
        "log_runtime_census",
        _log_runtime_census,
    )

    class _InputService:
        async def start_listener(self):
            calls.append("start_listener")

        async def stop_listener(self):
            calls.append("stop_listener")

    class _DictionaryResourceService:
        async def load(self):
            calls.append("dictionary_resource_load")

        async def shutdown(self):
            calls.append("dictionary_resource_shutdown")

    class _PodcastService:
        async def start_cache_refresher(self, initial_delay):
            calls.append(f"podcast_refresher:{initial_delay}")

        async def start_subscribed_feed_auto_refresher(
            self, interval_seconds, initial_delay
        ):
            calls.append(f"podcast_auto_refresh:{interval_seconds}")

        feed = SimpleNamespace(refresh_runner=object())

    class _DiscoveryService:
        async def aclose(self):
            calls.append("podcast_discovery_close")

    monkeypatch.setitem(
        sys.modules,
        "app.services.content.podcast.discovery.service",
        SimpleNamespace(podcast_discovery_service=_DiscoveryService()),
    )
    monkeypatch.setattr(
        app_factory,
        "dictionary_resource_service",
        _DictionaryResourceService(),
    )
    monkeypatch.setitem(
        sys.modules,
        "app.services.aui.aui_input",
        SimpleNamespace(input_service=_InputService()),
    )
    monkeypatch.setitem(
        sys.modules,
        "app.services.content.podcast.podcast_service",
        SimpleNamespace(podcast_service=_PodcastService()),
    )

    async def _sleep(_seconds):
        return None

    monkeypatch.setattr(app_factory.asyncio, "sleep", _sleep)

    class _PendingTask:
        def __init__(self, name):
            self.name = name
            self._done = False
            self.cancelled = False
            self.callbacks = []

        def done(self):
            return self._done

        def add_done_callback(self, callback):
            self.callbacks.append(callback)

        def cancel(self):
            self.cancelled = True

    tasks = []

    def _create_task(coro):
        try:
            name = coro.cr_code.co_name
        except Exception:
            name = "task"
        coro.close()
        task = _PendingTask(name)
        tasks.append(task)
        return task

    async def _wait_for(task, timeout):
        if "load" in task.name:
            raise asyncio.TimeoutError()
        if "start_cache_refresher" in task.name:
            raise RuntimeError("wait failed")
        return None

    monkeypatch.setattr(app_factory.asyncio, "create_task", _create_task)
    monkeypatch.setattr(app_factory.asyncio, "wait_for", _wait_for)
    monkeypatch.setattr(app_factory.settings, "AUI_ENABLED", True)
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_SERVICE_MANAGED", False)
    monkeypatch.setattr(
        app_factory.settings, "TRANSCRIPTION_ALIGNED_KEEP_MODELS_LOADED", True
    )

    async def _db_ready():
        return True

    async def _reconcile_stale_jobs():
        calls.append("reconcile_stale_jobs")
        return 2

    monkeypatch.setattr(app_factory, "_check_startup_database_ready", _db_ready)
    monkeypatch.setattr(
        app_factory,
        "_reconcile_stale_podcast_transcription_jobs",
        _reconcile_stale_jobs,
    )

    async with app_factory.lifespan(FastAPI()):
        assert "auth_tls_ready" in calls
        assert "clip_tls_ready" in calls
        assert "start_listener" in calls

    assert "reconcile_stale_jobs" in calls
    assert "stop_listener" in calls
    assert "dictionary_resource_shutdown" in calls
    assert "podcast_discovery_close" in calls
    assert "runtime_census:shutdown" in calls
    assert "run_idle_model_cleanup" in [task.name for task in tasks]
    assert len(tasks) >= 3


@pytest.mark.asyncio
async def test_lifespan_skips_db_backed_startup_tasks_when_database_unavailable(
    monkeypatch, caplog
):
    calls = []

    class _InputService:
        async def start_listener(self):
            calls.append("start_listener")

        async def stop_listener(self):
            calls.append("stop_listener")

    class _DictionaryResourceService:
        async def load(self):
            calls.append("dictionary_resource_load")

        async def shutdown(self):
            calls.append("dictionary_resource_shutdown")

    class _PodcastService:
        async def start_cache_refresher(self, initial_delay):
            calls.append(f"podcast_refresher:{initial_delay}")

        async def start_subscribed_feed_auto_refresher(
            self, interval_seconds, initial_delay
        ):
            calls.append(f"podcast_auto_refresh:{interval_seconds}:{initial_delay}")

    monkeypatch.setattr(
        app_factory,
        "dictionary_resource_service",
        _DictionaryResourceService(),
    )

    async def _db_unavailable():
        return False

    monkeypatch.setattr(app_factory, "_check_startup_database_ready", _db_unavailable)
    monkeypatch.setattr(app_factory.settings, "AUI_ENABLED", True)
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_SERVICE_MANAGED", False)
    monkeypatch.setattr(app_factory.settings, "PODCAST_AUTO_REFRESH_ENABLED", True)
    monkeypatch.setattr(
        app_factory.settings, "PODCAST_AUTO_REFRESH_INTERVAL_SECONDS", 60
    )
    monkeypatch.setattr(
        app_factory.settings, "CONTENT_INDEX_STARTUP_PREWARM_ENABLED", True
    )
    monkeypatch.setattr(app_factory.settings, "CONTENT_INDEX_SCAN_INTERVAL_SECONDS", 60)
    monkeypatch.setattr(
        app_factory.settings, "EXPLAIN_CACHE_AUTO_CLEANUP_ENABLED", True
    )
    monkeypatch.setitem(
        sys.modules,
        "app.services.aui.aui_input",
        SimpleNamespace(input_service=_InputService()),
    )
    monkeypatch.setitem(
        sys.modules,
        "app.services.content.podcast.podcast_service",
        SimpleNamespace(podcast_service=_PodcastService()),
    )

    class _PendingTask:
        def __init__(self, name):
            self.name = name
            self.cancelled = False
            self.callbacks = []

        def done(self):
            return False

        def add_done_callback(self, callback):
            self.callbacks.append(callback)

        def cancel(self):
            self.cancelled = True

    def _create_task(coro):
        try:
            name = coro.cr_code.co_name
        except Exception:
            name = "task"
        coro.close()
        return _PendingTask(name)

    async def _wait_for(_task, _timeout):
        return None

    monkeypatch.setattr(app_factory.asyncio, "create_task", _create_task)
    monkeypatch.setattr(app_factory.asyncio, "wait_for", _wait_for)
    caplog.set_level(logging.INFO, logger="app.app_factory")
    app = FastAPI()

    async with app_factory.lifespan(app):
        assert app.state.database_ready is False

    assert "start_listener" not in calls
    assert "stop_listener" not in calls
    assert all(not item.startswith("podcast_auto_refresh") for item in calls)
    assert "Skipping AUI Postgres listener" in caplog.text
    assert "Skipping managed build maintenance" in caplog.text
    assert "Skipping context explanation cache auto-cleanup" in caplog.text


@pytest.mark.asyncio
async def test_lifespan_starts_and_stops_managed_dictionary_service(monkeypatch):
    calls = []

    class _InputService:
        async def start_listener(self):
            calls.append("start_listener")

        async def stop_listener(self):
            calls.append("stop_listener")

    class _DictionaryResourceService:
        async def load(self):
            calls.append("dictionary_resource_load")

        async def shutdown(self):
            calls.append("dictionary_resource_shutdown")

    class _Controller:
        def should_manage_locally(self):
            return True

        async def start_if_needed(self):
            calls.append("start_if_needed")

        async def stop(self):
            calls.append("stop")

    class _PodcastService:
        feed = SimpleNamespace(refresh_runner=object())

        async def start_cache_refresher(self, initial_delay):
            calls.append(f"podcast_refresher:{initial_delay}")

        async def start_subscribed_feed_auto_refresher(
            self, interval_seconds, initial_delay
        ):
            calls.append(f"podcast_auto_refresh:{interval_seconds}")

    monkeypatch.setattr(
        app_factory,
        "dictionary_resource_service",
        _DictionaryResourceService(),
    )
    monkeypatch.setattr(
        app_factory,
        "create_managed_dictionary_service_controller",
        lambda: _Controller(),
    )
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_QUERY_MODE", "remote")
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_SERVICE_MANAGED", True)
    monkeypatch.setattr(app_factory, "resolve_clip_asr", lambda _: None)
    monkeypatch.setattr(
        app_factory, "verified_env_tls_context", lambda: calls.append("probe_tls_ready")
    )
    monkeypatch.setitem(
        sys.modules,
        "app.services.aui.aui_input",
        SimpleNamespace(input_service=_InputService()),
    )
    monkeypatch.setitem(
        sys.modules,
        "app.services.content.podcast.podcast_service",
        SimpleNamespace(podcast_service=_PodcastService()),
    )

    async def _sleep(_seconds):
        return None

    monkeypatch.setattr(app_factory.asyncio, "sleep", _sleep)
    monkeypatch.setattr(
        app_factory,
        "_reconcile_stale_podcast_transcription_jobs",
        _no_stale_podcast_jobs,
    )

    async with app_factory.lifespan(FastAPI()):
        pass

    assert calls.index("probe_tls_ready") < calls.index("start_if_needed")
    assert "stop" in calls


@pytest.mark.asyncio
async def test_lifespan_skips_managed_dictionary_service_when_disabled(monkeypatch):
    calls = []

    class _InputService:
        async def start_listener(self):
            calls.append("start_listener")

        async def stop_listener(self):
            calls.append("stop_listener")

    class _DictionaryResourceService:
        async def load(self):
            calls.append("dictionary_resource_load")

        async def shutdown(self):
            calls.append("dictionary_resource_shutdown")

    class _PodcastService:
        async def start_cache_refresher(self, initial_delay):
            calls.append(f"podcast_refresher:{initial_delay}")

        async def start_subscribed_feed_auto_refresher(
            self, interval_seconds, initial_delay
        ):
            calls.append(f"podcast_auto_refresh:{interval_seconds}")

        feed = SimpleNamespace(refresh_runner=object())

    def _factory():
        raise AssertionError("controller should not be created")

    monkeypatch.setattr(
        app_factory,
        "dictionary_resource_service",
        _DictionaryResourceService(),
    )
    monkeypatch.setattr(
        app_factory,
        "create_managed_dictionary_service_controller",
        _factory,
    )
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_QUERY_MODE", "local")
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_SERVICE_MANAGED", False)
    monkeypatch.setattr(app_factory, "resolve_clip_asr", lambda _: None)
    monkeypatch.setattr(
        app_factory, "verified_env_tls_context", lambda: pytest.fail("no env TLS user")
    )
    monkeypatch.setattr(app_factory.settings, "AUI_ENABLED", True)
    monkeypatch.setitem(
        sys.modules,
        "app.services.aui.aui_input",
        SimpleNamespace(input_service=_InputService()),
    )
    monkeypatch.setitem(
        sys.modules,
        "app.services.content.podcast.podcast_service",
        SimpleNamespace(podcast_service=_PodcastService()),
    )

    async def _sleep(_seconds):
        return None

    monkeypatch.setattr(app_factory.asyncio, "sleep", _sleep)
    monkeypatch.setattr(
        app_factory,
        "_reconcile_stale_podcast_transcription_jobs",
        _no_stale_podcast_jobs,
    )

    async with app_factory.lifespan(FastAPI()):
        pass

    assert "start_listener" in calls


@pytest.mark.asyncio
async def test_lifespan_skips_aui_listener_when_disabled(monkeypatch, caplog):
    calls = []

    class _InputService:
        async def start_listener(self):
            calls.append("start_listener")

        async def stop_listener(self):
            calls.append("stop_listener")

    class _DictionaryResourceService:
        async def load(self):
            calls.append("dictionary_resource_load")

        async def shutdown(self):
            calls.append("dictionary_resource_shutdown")

    class _PodcastService:
        async def start_cache_refresher(self, initial_delay):
            calls.append(f"podcast_refresher:{initial_delay}")

        async def start_subscribed_feed_auto_refresher(
            self, interval_seconds, initial_delay
        ):
            calls.append(f"podcast_auto_refresh:{interval_seconds}")

        feed = SimpleNamespace(refresh_runner=object())

    monkeypatch.setattr(
        app_factory,
        "dictionary_resource_service",
        _DictionaryResourceService(),
    )
    monkeypatch.setattr(app_factory.settings, "AUI_ENABLED", False)
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_SERVICE_MANAGED", False)
    monkeypatch.setitem(
        sys.modules,
        "app.services.aui.aui_input",
        SimpleNamespace(input_service=_InputService()),
    )
    monkeypatch.setitem(
        sys.modules,
        "app.services.content.podcast.podcast_service",
        SimpleNamespace(podcast_service=_PodcastService()),
    )

    async def _sleep(_seconds):
        return None

    async def _db_ready():
        return True

    monkeypatch.setattr(app_factory.asyncio, "sleep", _sleep)
    monkeypatch.setattr(app_factory, "_check_startup_database_ready", _db_ready)
    monkeypatch.setattr(
        app_factory,
        "_reconcile_stale_podcast_transcription_jobs",
        _no_stale_podcast_jobs,
    )
    caplog.set_level(logging.INFO, logger="app.app_factory")

    async with app_factory.lifespan(FastAPI()):
        pass

    assert "start_listener" not in calls
    assert "stop_listener" not in calls
    assert "AUI is disabled; skipping AUI Postgres listener startup." in caplog.text


def test_create_app_calls_wiring_functions(monkeypatch):
    called = []

    def _register(_app):
        called.append("register_exception_handlers")

    def _cors(_app):
        called.append("configure_cors")

    def _routers(_app):
        called.append("include_routers")

    def _remote(_app):
        called.append("register_remote_log_route")

    def _mount(_app):
        called.append("mount_frontend")

    monkeypatch.setattr(app_factory, "register_exception_handlers", _register)
    monkeypatch.setattr(app_factory, "configure_cors", _cors)
    monkeypatch.setattr(app_factory, "include_routers", _routers)
    monkeypatch.setattr(app_factory, "register_remote_log_route", _remote)
    monkeypatch.setattr(app_factory, "mount_frontend", _mount)

    app = app_factory.create_app()
    assert isinstance(app, FastAPI)
    assert called == [
        "register_exception_handlers",
        "configure_cors",
        "include_routers",
        "register_remote_log_route",
        "mount_frontend",
    ]
