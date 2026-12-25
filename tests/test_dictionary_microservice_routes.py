from fastapi.testclient import TestClient
import json
import pytest
import threading
import time

from noquitlingo_dictionary.compilers.html_artifact import HtmlArtifactCompileProgress
from noquitlingo_dictionary.schemas.artifact import DictionaryLookupResponse


@pytest.fixture
def dictionary_microservice_client(monkeypatch):
    from dictionary_service import app_factory

    class _ReadyService:
        async def is_ready(self):
            return True

    monkeypatch.setattr(app_factory, "dictionary_query_service", _ReadyService())

    with TestClient(app_factory.create_app()) as client:
        yield client


def test_dictionary_microservice_source_lookup_route_returns_schema(
    dictionary_microservice_client, monkeypatch
):
    from dictionary_service.api.routers import dictionary as router

    class _Service:
        async def lookup_sources(self, word, source_ids=None, *, learning_language):
            assert word == "mucus"
            assert source_ids == ["free_ecdict"]
            return [
                DictionaryLookupResponse(
                    source_id="free_ecdict",
                    word=word,
                    found=True,
                )
            ]

    monkeypatch.setattr(router, "dictionary_query_service", _Service())

    response = dictionary_microservice_client.get(
        "/api/dictionary/sources/lookup/mucus?source_id=free_ecdict"
    )
    assert response.status_code == 200
    assert response.json()["found"] is True
    assert response.json()["results"][0]["source_id"] == "free_ecdict"


def test_dictionary_microservice_healthz_succeeds(dictionary_microservice_client):
    response = dictionary_microservice_client.get("/healthz")

    assert response.status_code == 200
    assert response.json()["status"] in {"ok", "ready"}


def test_dictionary_microservice_livez_and_readyz_contract(
    dictionary_microservice_client, monkeypatch
):
    monkeypatch.setenv("NOQUITLINGO_DESKTOP_SIDECAR_ID", "cd" * 16)
    live_response = dictionary_microservice_client.get("/livez")
    ready_response = dictionary_microservice_client.get("/readyz")

    assert live_response.status_code == 200
    assert live_response.json()["status"] == "ok"
    assert ready_response.status_code == 200
    assert ready_response.headers["X-NoQuitLingo-Sidecar"] == "cd" * 16
    assert ready_response.json()["status"] in {"ok", "ready"}


def test_dictionary_microservice_source_list_reports_unconfigured_runtime(
    dictionary_microservice_client, monkeypatch
):
    from types import SimpleNamespace

    from dictionary_service.api.routers import dictionary as router

    class _Registry:
        async def list_sources(self):
            return SimpleNamespace(items=[])

    monkeypatch.setattr(router, "dictionary_source_registry", _Registry())

    response = dictionary_microservice_client.get("/api/dictionary/sources")

    assert response.status_code == 200
    assert response.json() == {
        "items": [],
        "runtime": {
            "state": "unconfigured",
            "source_count": 0,
            "queryable_source_count": 0,
            "issues": [{"code": "dictionary_artifacts_not_configured"}],
        },
    }


def test_dictionary_microservice_source_list_reports_invalid_registry(
    dictionary_microservice_client, monkeypatch
):
    from dictionary_service.api.routers import dictionary as router

    class _Registry:
        async def list_sources(self):
            raise ValueError("registry.json is malformed")

    monkeypatch.setattr(router, "dictionary_source_registry", _Registry())

    response = dictionary_microservice_client.get("/api/dictionary/sources")

    assert response.status_code == 200
    assert response.json()["items"] == []
    assert response.json()["runtime"]["state"] == "invalid"
    assert response.json()["runtime"]["issues"] == [
        {"code": "dictionary_artifacts_invalid"}
    ]


def test_dictionary_microservice_route_rejects_missing_api_key(
    dictionary_microservice_client, monkeypatch
):
    from dictionary_service import security

    monkeypatch.setattr(security.settings, "DICTIONARY_SERVICE_API_KEY", "secret")

    response = dictionary_microservice_client.get(
        "/api/dictionary/sources/lookup/mucus"
    )

    assert response.status_code == 401


def test_dictionary_microservice_route_allows_correct_api_key(
    dictionary_microservice_client, monkeypatch
):
    from dictionary_service.api.routers import dictionary as router
    from dictionary_service import security

    class _Service:
        async def lookup_sources(self, word, source_ids=None, *, learning_language):
            return [
                DictionaryLookupResponse(
                    source_id="free_ecdict",
                    word=word,
                    found=True,
                )
            ]

    monkeypatch.setattr(router, "dictionary_query_service", _Service())
    monkeypatch.setattr(security.settings, "DICTIONARY_SERVICE_API_KEY", "secret")

    response = dictionary_microservice_client.get(
        "/api/dictionary/sources/lookup/mucus",
        headers={"X-Dictionary-Service-Key": "secret"},
    )

    assert response.status_code == 200
    assert response.json()["found"] is True


def test_dictionary_microservice_rate_limit_rejects_excess_requests(monkeypatch):
    from fastapi.testclient import TestClient

    from dictionary_service.api.routers import dictionary as router
    from dictionary_service import app_factory

    class _Service:
        async def lookup_sources(self, word, source_ids=None, *, learning_language):
            return [
                DictionaryLookupResponse(
                    source_id="free_ecdict",
                    word=word,
                    found=True,
                )
            ]

    monkeypatch.setattr(router, "dictionary_query_service", _Service())
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(
        app_factory.settings, "DICTIONARY_RATE_LIMIT_REQUESTS_PER_MINUTE", 2
    )
    monkeypatch.setattr(
        app_factory.settings, "DICTIONARY_RATE_LIMIT_WINDOW_SECONDS", 60.0
    )
    monkeypatch.setattr(
        app_factory.settings,
        "DICTIONARY_RATE_LIMIT_EXCLUDED_PATHS",
        "/livez,/readyz,/healthz",
    )

    with TestClient(app_factory.create_app()) as client:
        first = client.get("/api/dictionary/sources/lookup/mucus")
        second = client.get("/api/dictionary/sources/lookup/mucus")
        limited = client.get("/api/dictionary/sources/lookup/mucus")

    assert first.status_code == 200
    assert first.headers["x-ratelimit-limit"] == "2"
    assert second.status_code == 200
    assert limited.status_code == 429
    assert limited.json()["detail"] == "Dictionary service rate limit exceeded"
    assert limited.headers["retry-after"] == "60"
    assert limited.headers["x-ratelimit-remaining"] == "0"


def test_dictionary_microservice_rate_limit_excludes_health(monkeypatch):
    from fastapi.testclient import TestClient

    from dictionary_service import app_factory

    monkeypatch.setattr(app_factory.settings, "DICTIONARY_RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(
        app_factory.settings, "DICTIONARY_RATE_LIMIT_REQUESTS_PER_MINUTE", 1
    )
    monkeypatch.setattr(
        app_factory.settings, "DICTIONARY_RATE_LIMIT_WINDOW_SECONDS", 60.0
    )
    monkeypatch.setattr(
        app_factory.settings,
        "DICTIONARY_RATE_LIMIT_EXCLUDED_PATHS",
        "/livez,/readyz,/healthz",
    )

    with TestClient(app_factory.create_app()) as client:
        first = client.get("/livez")
        second = client.get("/livez")
        ready = client.get("/readyz")

    assert first.status_code == 200
    assert second.status_code == 200
    assert ready.status_code == 200
    assert "x-ratelimit-limit" not in first.headers


def test_dictionary_microservice_rate_limit_can_use_forwarded_for(monkeypatch):
    from fastapi.testclient import TestClient

    from dictionary_service.api.routers import dictionary as router
    from dictionary_service import app_factory

    class _Service:
        async def lookup_sources(self, word, source_ids=None, *, learning_language):
            return [
                DictionaryLookupResponse(
                    source_id="free_ecdict",
                    word=word,
                    found=True,
                )
            ]

    monkeypatch.setattr(router, "dictionary_query_service", _Service())
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(
        app_factory.settings, "DICTIONARY_RATE_LIMIT_REQUESTS_PER_MINUTE", 1
    )
    monkeypatch.setattr(
        app_factory.settings, "DICTIONARY_RATE_LIMIT_WINDOW_SECONDS", 60.0
    )
    monkeypatch.setattr(
        app_factory.settings, "DICTIONARY_RATE_LIMIT_TRUST_PROXY_HEADERS", True
    )

    with TestClient(app_factory.create_app()) as client:
        first = client.get(
            "/api/dictionary/sources/lookup/mucus",
            headers={"X-Forwarded-For": "203.0.113.10"},
        )
        limited = client.get(
            "/api/dictionary/sources/lookup/mucus",
            headers={"X-Forwarded-For": "203.0.113.10"},
        )
        other_client = client.get(
            "/api/dictionary/sources/lookup/mucus",
            headers={"X-Forwarded-For": "203.0.113.11"},
        )

    assert first.status_code == 200
    assert limited.status_code == 429
    assert other_client.status_code == 200


def test_dictionary_microservice_local_import_plan_disabled(
    dictionary_microservice_client,
):
    response = dictionary_microservice_client.post(
        "/api/dictionary/local-imports/plan", json={}
    )

    assert response.status_code == 403


def test_dictionary_microservice_local_import_capabilities_disabled(
    dictionary_microservice_client,
    monkeypatch,
):
    from dictionary_service.services import local_import_service as import_module

    monkeypatch.setattr(import_module.settings, "DICTIONARY_SERVICE_PROFILE", "default")
    monkeypatch.setattr(
        import_module.settings, "DICTIONARY_LOCAL_IMPORT_ENABLED", False
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS",
        "",
    )

    response = dictionary_microservice_client.get(
        "/api/dictionary/local-imports/capabilities"
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["enabled"] is False
    assert payload["available"] is False
    assert payload["reason_code"] == "local_import_disabled"


def test_dictionary_microservice_local_import_capabilities_available(
    dictionary_microservice_client,
    tmp_path,
    monkeypatch,
):
    from dictionary_service.services import local_import_service as import_module

    root = tmp_path / "roots"
    output_root = tmp_path / "artifacts"
    work_dir = tmp_path / "jobs"
    root.mkdir()

    monkeypatch.setattr(import_module.settings, "DICTIONARY_SERVICE_PROFILE", "default")
    monkeypatch.setattr(import_module.settings, "DICTIONARY_LOCAL_IMPORT_ENABLED", True)
    monkeypatch.setattr(import_module, "_mdict_build_toolchain_available", lambda: True)
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS",
        str(root),
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT",
        output_root,
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_WORK_DIR",
        work_dir,
    )

    response = dictionary_microservice_client.get(
        "/api/dictionary/local-imports/capabilities"
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["enabled"] is True
    assert payload["available"] is True
    assert payload["reason_code"] == "available"
    assert payload["can_scan_server_paths"] is True
    assert payload["can_build_runtime_artifacts"] is True
    assert payload["allowed_roots"] == [str(root)]


def test_dictionary_microservice_reports_missing_offline_build_toolchain(
    dictionary_microservice_client,
    tmp_path,
    monkeypatch,
):
    from dictionary_service.services import local_import_service as import_module

    root = tmp_path / "roots"
    root.mkdir()
    monkeypatch.setattr(import_module.settings, "DICTIONARY_SERVICE_PROFILE", "default")
    monkeypatch.setattr(import_module.settings, "DICTIONARY_LOCAL_IMPORT_ENABLED", True)
    monkeypatch.setattr(
        import_module.settings, "DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS", str(root)
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT",
        tmp_path / "artifacts",
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_WORK_DIR",
        tmp_path / "jobs",
    )
    monkeypatch.setattr(
        import_module, "_mdict_build_toolchain_available", lambda: False
    )

    response = dictionary_microservice_client.get(
        "/api/dictionary/local-imports/capabilities"
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["available"] is False
    assert payload["reason_code"] == "build_toolchain_unavailable"
    assert payload["can_build_runtime_artifacts"] is False


def test_dictionary_microservice_rejects_import_job_without_build_toolchain(
    dictionary_microservice_client,
    tmp_path,
    monkeypatch,
):
    from dictionary_service.services import local_import_service as import_module

    root = tmp_path / "roots"
    root.mkdir()
    monkeypatch.setattr(import_module.settings, "DICTIONARY_LOCAL_IMPORT_ENABLED", True)
    monkeypatch.setattr(
        import_module.settings, "DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS", str(root)
    )
    monkeypatch.setattr(
        import_module, "_mdict_build_toolchain_available", lambda: False
    )

    response = dictionary_microservice_client.post(
        "/api/dictionary/local-imports/jobs", json={}
    )

    assert response.status_code == 503
    assert (
        "offline MDX/MDD build toolchain is not installed" in response.json()["detail"]
    )


def test_dictionary_microservice_local_import_capabilities_public_free(
    dictionary_microservice_client,
    tmp_path,
    monkeypatch,
):
    from dictionary_service.services import local_import_service as import_module

    root = tmp_path / "roots"
    root.mkdir()

    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_SERVICE_PROFILE",
        "public-free",
    )
    monkeypatch.setattr(import_module.settings, "DICTIONARY_LOCAL_IMPORT_ENABLED", True)
    monkeypatch.setattr(import_module, "_mdict_build_toolchain_available", lambda: True)
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS",
        str(root),
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT",
        tmp_path / "artifacts",
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_WORK_DIR",
        tmp_path / "jobs",
    )

    response = dictionary_microservice_client.get(
        "/api/dictionary/local-imports/capabilities"
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["enabled"] is True
    assert payload["available"] is False
    assert payload["reason_code"] == "public_free_profile"


def test_dictionary_microservice_local_import_plan_uses_allowed_roots(
    dictionary_microservice_client,
    tmp_path,
    monkeypatch,
):
    from dictionary_service.services import local_import_service as import_module

    source_dir = tmp_path / "Local Dict"
    source_dir.mkdir()
    (source_dir / "Fixture.mdx").write_bytes(b"x")

    monkeypatch.setattr(import_module.settings, "DICTIONARY_LOCAL_IMPORT_ENABLED", True)
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS",
        str(tmp_path),
    )

    response = dictionary_microservice_client.post(
        "/api/dictionary/local-imports/plan", json={}
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["summary"]["source_count"] == 1
    assert payload["sources"][0]["display_name"] == "Fixture"


def test_dictionary_microservice_local_import_rejects_outside_root(
    dictionary_microservice_client,
    tmp_path,
    monkeypatch,
):
    from dictionary_service.services import local_import_service as import_module

    allowed = tmp_path / "allowed"
    outside = tmp_path / "outside"
    allowed.mkdir()
    outside.mkdir()

    monkeypatch.setattr(import_module.settings, "DICTIONARY_LOCAL_IMPORT_ENABLED", True)
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS",
        str(allowed),
    )

    response = dictionary_microservice_client.post(
        "/api/dictionary/local-imports/plan", json={"roots": [str(outside)]}
    )

    assert response.status_code == 422
    assert "outside configured allowed roots" in response.json()["detail"]


def test_dictionary_microservice_local_import_job_lifecycle(
    dictionary_microservice_client,
    tmp_path,
    monkeypatch,
):
    from dictionary_service.services import local_import_service as import_module

    root = tmp_path / "roots"
    root.mkdir()
    (root / "Fixture.mdx").write_bytes(b"x")
    artifact_root = tmp_path / "artifacts"
    work_dir = tmp_path / "jobs"
    import_module.local_dictionary_import_service._jobs.clear()
    import_module.local_dictionary_import_service._loaded_work_dirs.clear()

    monkeypatch.setattr(import_module.settings, "DICTIONARY_LOCAL_IMPORT_ENABLED", True)
    monkeypatch.setattr(import_module, "_mdict_build_toolchain_available", lambda: True)
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS",
        str(root),
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT",
        artifact_root,
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_ARTIFACTS_DIR",
        artifact_root,
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_WORK_DIR",
        work_dir,
    )

    async def _reload():
        return None

    def _run_import_plan(args):
        args.progress_callback(
            HtmlArtifactCompileProgress(
                source_id="local_fixture",
                entry_count=2,
                resource_count=1,
                import_error_count=0,
                elapsed_seconds=0.1,
                entries_per_second=20.0,
            )
        )
        return {
            "summary": {
                "selected_source_count": 1,
                "compiled_source_count": 1,
                "skipped_source_count": 0,
                "entry_count": 2,
                "resource_count": 1,
                "import_error_count": 0,
            },
            "compiled_sources": [{"source_id": "local_fixture"}],
            "skipped_sources": [],
        }

    monkeypatch.setattr(import_module.dictionary_source_registry, "reload", _reload)
    monkeypatch.setattr(import_module, "run_import_plan", _run_import_plan)

    started = dictionary_microservice_client.post(
        "/api/dictionary/local-imports/jobs",
        json={"roots": [str(root)], "progress_every": 1},
    )
    assert started.status_code == 200
    job_id = started.json()["job_id"]

    payload = None
    for _ in range(50):
        response = dictionary_microservice_client.get(
            f"/api/dictionary/local-imports/jobs/{job_id}"
        )
        payload = response.json()
        if payload["status"] in {"succeeded", "completed_with_errors", "failed"}:
            break
        time.sleep(0.01)

    assert payload is not None
    assert payload["status"] == "succeeded"
    assert payload["progress"]["source_id"] == "local_fixture"
    assert payload["progress"]["entry_count"] == 2
    assert payload["report"]["summary"]["compiled_source_count"] == 1
    assert (work_dir / job_id / "plan.json").exists()
    assert (work_dir / job_id / "compile-report.json").exists()
    assert (work_dir / job_id / "job.json").exists()

    listed = dictionary_microservice_client.get("/api/dictionary/local-imports/jobs")
    assert listed.status_code == 200
    assert any(item["job_id"] == job_id for item in listed.json())

    recovered_service = import_module.LocalDictionaryImportService()
    recovered_jobs = recovered_service.list_jobs()
    recovered = [item for item in recovered_jobs if item.job_id == job_id][0]
    assert recovered.status == "succeeded"
    assert recovered.progress.source_id == "local_fixture"
    assert recovered.report["summary"]["compiled_source_count"] == 1


def test_dictionary_microservice_local_import_recovers_interrupted_jobs(
    tmp_path,
    monkeypatch,
):
    from dictionary_service.services import local_import_service as import_module

    work_dir = tmp_path / "jobs"
    job_dir = work_dir / "abc123"
    job_dir.mkdir(parents=True)
    (job_dir / "job.json").write_text(
        json.dumps(
            {
                "job_id": "abc123",
                "status": "running",
                "created_at": "2026-01-01T00:00:00+00:00",
                "started_at": "2026-01-01T00:01:00+00:00",
                "completed_at": None,
                "request": {
                    "roots": [str(tmp_path)],
                    "progress_every": 1,
                    "resource_policy": "skip",
                    "max_mdd_bytes": 52428800,
                    "write_registry": True,
                },
                "progress": {
                    "source_id": "local_fixture",
                    "entry_count": 10,
                    "resource_count": 0,
                    "import_error_count": 0,
                    "elapsed_seconds": 2.0,
                    "entries_per_second": 5.0,
                },
                "roots": [str(tmp_path)],
                "plan_report_path": str(job_dir / "plan.json"),
                "compile_report_path": str(job_dir / "compile-report.json"),
                "report": None,
                "error": None,
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_WORK_DIR",
        work_dir,
    )

    service = import_module.LocalDictionaryImportService()
    [job] = service.list_jobs()
    stored = json.loads((job_dir / "job.json").read_text(encoding="utf-8"))

    assert job.job_id == "abc123"
    assert job.status == "failed"
    assert "interrupted" in job.error
    assert job.progress.entry_count == 10
    assert stored["status"] == "failed"
    assert "interrupted" in stored["error"]


def test_dictionary_microservice_local_import_job_can_be_cancelled(
    dictionary_microservice_client,
    tmp_path,
    monkeypatch,
):
    from dictionary_service.services import local_import_service as import_module

    root = tmp_path / "roots"
    root.mkdir()
    (root / "Fixture.mdx").write_bytes(b"x")
    artifact_root = tmp_path / "artifacts"
    work_dir = tmp_path / "jobs"
    import_module.local_dictionary_import_service._jobs.clear()
    import_module.local_dictionary_import_service._loaded_work_dirs.clear()
    progress_seen = threading.Event()

    monkeypatch.setattr(import_module.settings, "DICTIONARY_LOCAL_IMPORT_ENABLED", True)
    monkeypatch.setattr(import_module, "_mdict_build_toolchain_available", lambda: True)
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS",
        str(root),
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT",
        artifact_root,
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_ARTIFACTS_DIR",
        artifact_root,
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_WORK_DIR",
        work_dir,
    )

    async def _reload():
        return None

    def _run_import_plan(args):
        for entry_count in range(1, 100):
            args.progress_callback(
                HtmlArtifactCompileProgress(
                    source_id="local_fixture",
                    entry_count=entry_count,
                    resource_count=0,
                    import_error_count=0,
                    elapsed_seconds=0.1,
                    entries_per_second=10.0,
                )
            )
            progress_seen.set()
            time.sleep(0.01)
        return {
            "summary": {
                "selected_source_count": 1,
                "compiled_source_count": 1,
                "skipped_source_count": 0,
                "entry_count": 99,
                "resource_count": 0,
                "import_error_count": 0,
            },
            "compiled_sources": [{"source_id": "local_fixture"}],
            "skipped_sources": [],
        }

    monkeypatch.setattr(import_module.dictionary_source_registry, "reload", _reload)
    monkeypatch.setattr(import_module, "run_import_plan", _run_import_plan)

    started = dictionary_microservice_client.post(
        "/api/dictionary/local-imports/jobs",
        json={"roots": [str(root)], "progress_every": 1},
    )
    assert started.status_code == 200
    job_id = started.json()["job_id"]
    assert progress_seen.wait(timeout=1.0)

    cancelled = dictionary_microservice_client.post(
        f"/api/dictionary/local-imports/jobs/{job_id}/cancel"
    )
    assert cancelled.status_code == 200
    assert cancelled.json()["status"] in {"cancelling", "cancelled"}
    assert cancelled.json()["cancel_requested_at"] is not None

    payload = None
    for _ in range(50):
        response = dictionary_microservice_client.get(
            f"/api/dictionary/local-imports/jobs/{job_id}"
        )
        payload = response.json()
        if payload["status"] == "cancelled":
            break
        time.sleep(0.01)

    assert payload is not None
    assert payload["status"] == "cancelled"
    assert "cancelled" in payload["error"]
    stored = json.loads((work_dir / job_id / "job.json").read_text(encoding="utf-8"))
    assert stored["status"] == "cancelled"
    assert stored["cancel_requested_at"] is not None


def test_dictionary_microservice_local_import_job_retry_starts_new_job(
    dictionary_microservice_client,
    tmp_path,
    monkeypatch,
):
    from dictionary_service.services import local_import_service as import_module

    root = tmp_path / "roots"
    root.mkdir()
    (root / "Fixture.mdx").write_bytes(b"x")
    artifact_root = tmp_path / "artifacts"
    work_dir = tmp_path / "jobs"
    failed_job_dir = work_dir / "failed123"
    failed_job_dir.mkdir(parents=True)
    import_module.local_dictionary_import_service._jobs.clear()
    import_module.local_dictionary_import_service._loaded_work_dirs.clear()
    (failed_job_dir / "job.json").write_text(
        json.dumps(
            {
                "job_id": "failed123",
                "status": "failed",
                "created_at": "2026-01-01T00:00:00+00:00",
                "started_at": "2026-01-01T00:01:00+00:00",
                "completed_at": "2026-01-01T00:02:00+00:00",
                "request": {
                    "roots": [str(root)],
                    "progress_every": 1,
                    "resource_policy": "skip",
                    "max_mdd_bytes": 52428800,
                    "write_registry": True,
                },
                "progress": {},
                "roots": [str(root)],
                "plan_report_path": str(failed_job_dir / "plan.json"),
                "compile_report_path": str(failed_job_dir / "compile-report.json"),
                "cancel_requested_at": None,
                "retry_of_job_id": None,
                "report": None,
                "error": "boom",
            }
        ),
        encoding="utf-8",
    )

    monkeypatch.setattr(import_module.settings, "DICTIONARY_LOCAL_IMPORT_ENABLED", True)
    monkeypatch.setattr(import_module, "_mdict_build_toolchain_available", lambda: True)
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS",
        str(root),
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT",
        artifact_root,
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_ARTIFACTS_DIR",
        artifact_root,
    )
    monkeypatch.setattr(
        import_module.settings,
        "DICTIONARY_LOCAL_IMPORT_WORK_DIR",
        work_dir,
    )

    async def _reload():
        return None

    def _run_import_plan(args):
        args.progress_callback(
            HtmlArtifactCompileProgress(
                source_id="local_fixture",
                entry_count=1,
                resource_count=0,
                import_error_count=0,
                elapsed_seconds=0.1,
                entries_per_second=10.0,
            )
        )
        return {
            "summary": {
                "selected_source_count": 1,
                "compiled_source_count": 1,
                "skipped_source_count": 0,
                "entry_count": 1,
                "resource_count": 0,
                "import_error_count": 0,
            },
            "compiled_sources": [{"source_id": "local_fixture"}],
            "skipped_sources": [],
        }

    monkeypatch.setattr(import_module.dictionary_source_registry, "reload", _reload)
    monkeypatch.setattr(import_module, "run_import_plan", _run_import_plan)

    retried = dictionary_microservice_client.post(
        "/api/dictionary/local-imports/jobs/failed123/retry"
    )
    assert retried.status_code == 200
    retry_payload = retried.json()
    retry_job_id = retry_payload["job_id"]
    assert retry_job_id != "failed123"
    assert retry_payload["retry_of_job_id"] == "failed123"

    payload = None
    for _ in range(50):
        response = dictionary_microservice_client.get(
            f"/api/dictionary/local-imports/jobs/{retry_job_id}"
        )
        payload = response.json()
        if payload["status"] in {"succeeded", "completed_with_errors", "failed"}:
            break
        time.sleep(0.01)

    assert payload is not None
    assert payload["status"] == "succeeded"
    assert payload["retry_of_job_id"] == "failed123"
    stored = json.loads(
        (work_dir / retry_job_id / "job.json").read_text(encoding="utf-8")
    )
    assert stored["retry_of_job_id"] == "failed123"
