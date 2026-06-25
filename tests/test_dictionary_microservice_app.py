def test_dictionary_microservice_app_factory_exists():
    from dictionary_service.app_factory import create_app

    assert create_app is not None


def test_dictionary_microservice_app_imports_without_manual_sys_path_mutation():
    from dictionary_service.app_factory import create_app

    assert create_app is not None


def test_dictionary_microservice_settings_have_required_fields():
    from dictionary_service.config import Settings

    settings = Settings()
    assert hasattr(settings, "DICTIONARY_SERVICE_PROFILE")
    assert hasattr(settings, "DICTIONARY_BASE_DIR")
    assert hasattr(settings, "DICTIONARY_PUBLIC_SOURCE_IDS")
    assert hasattr(settings, "DICTIONARY_SERVICE_API_KEY")
    assert hasattr(settings, "DICTIONARY_SOURCE_CONCURRENCY_LIMIT")
    assert hasattr(settings, "DICTIONARY_SOURCE_CONCURRENCY_LIMITS")
    assert hasattr(settings, "DICTIONARY_WARMUP_WORDS")
    assert hasattr(settings, "DICTIONARY_WARMUP_SOURCE_IDS")
    assert hasattr(settings, "DICTIONARY_WARMUP_CONCURRENCY")
    assert hasattr(settings, "DICTIONARY_RATE_LIMIT_ENABLED")
    assert hasattr(settings, "DICTIONARY_RATE_LIMIT_REQUESTS_PER_MINUTE")
    assert hasattr(settings, "DICTIONARY_RATE_LIMIT_TRUST_PROXY_HEADERS")
    assert hasattr(settings, "DICTIONARY_LOCAL_IMPORT_ENABLED")
    assert hasattr(settings, "DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS")
    assert hasattr(settings, "DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT")
    assert hasattr(settings, "DICTIONARY_LOCAL_IMPORT_WORK_DIR")
    assert hasattr(settings, "HOST")
    assert hasattr(settings, "PORT")


def test_dictionary_microservice_startup_warms_configured_sources(monkeypatch):
    from fastapi.testclient import TestClient

    from dictionary_service import app_factory

    class _Registry:
        def __init__(self):
            self.calls = []

        async def warmup_entry_cache(self, words, *, source_ids=None, concurrency=8):
            self.calls.append(
                {
                    "words": words,
                    "source_ids": source_ids,
                    "concurrency": concurrency,
                }
            )
            return {
                "requested_word_count": len(words),
                "source_count": len(source_ids or []),
                "attempt_count": len(words) * len(source_ids or []),
                "warmed_count": 2,
                "found_count": 2,
                "miss_count": 0,
                "error_count": 0,
                "sources": {},
            }

    registry = _Registry()
    monkeypatch.setattr(app_factory, "dictionary_source_registry", registry)
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_WARMUP_WORDS", "run, go")
    monkeypatch.setattr(
        app_factory.settings,
        "DICTIONARY_WARMUP_SOURCE_IDS",
        "free_ecdict",
    )
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_WARMUP_CONCURRENCY", 3)

    with TestClient(app_factory.create_app()) as client:
        report = client.app.state.dictionary_warmup_report

    assert registry.calls == [
        {
            "words": ["run", "go"],
            "source_ids": ["free_ecdict"],
            "concurrency": 3,
        }
    ]
    assert report["warmed_count"] == 2


def test_dictionary_microservice_public_profile_ready_uses_source_registry(
    monkeypatch,
):
    from fastapi.testclient import TestClient
    from types import SimpleNamespace

    from dictionary_service import app_factory

    class _CompatQueryService:
        async def is_ready(self):
            raise AssertionError("public-free profile should not use compatibility DB readiness")

    class _Registry:
        async def list_sources(self):
            return SimpleNamespace(
                items=[
                    _source("free_ecdict"),
                    _source("free_wiktextract_en"),
                ]
            )

        async def warmup_entry_cache(self, *args, **kwargs):
            return {"skipped": True}

    monkeypatch.setattr(app_factory.settings, "DICTIONARY_SERVICE_PROFILE", "public-free")
    monkeypatch.setattr(
        app_factory.settings,
        "DICTIONARY_PUBLIC_SOURCE_IDS",
        "free_ecdict,free_wiktextract_en",
    )
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_LOCAL_IMPORT_ENABLED", False)
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_WARMUP_WORDS", "")
    monkeypatch.setattr(app_factory, "dictionary_query_service", _CompatQueryService())
    monkeypatch.setattr(app_factory, "dictionary_source_registry", _Registry())

    with TestClient(app_factory.create_app()) as client:
        response = client.get("/readyz")
        startup_report = client.app.state.dictionary_profile_report

    payload = response.json()
    assert response.status_code == 200
    assert payload["status"] == "ready"
    assert payload["profile"] == "public-free"
    assert payload["issues"] == []
    assert set(payload["sources"]) == {"free_ecdict", "free_wiktextract_en"}
    assert startup_report["status"] == "ready"


def test_dictionary_microservice_public_profile_rejects_unsafe_configuration(
    monkeypatch,
):
    from fastapi.testclient import TestClient
    from types import SimpleNamespace

    from dictionary_service import app_factory

    class _Registry:
        async def list_sources(self):
            return SimpleNamespace(
                items=[
                    _source("free_ecdict", capabilities=["entry", "html"]),
                ]
            )

        async def warmup_entry_cache(self, *args, **kwargs):
            return {"skipped": True}

    monkeypatch.setattr(app_factory.settings, "DICTIONARY_SERVICE_PROFILE", "public-free")
    monkeypatch.setattr(
        app_factory.settings,
        "DICTIONARY_PUBLIC_SOURCE_IDS",
        "free_ecdict,free_wiktextract_en",
    )
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_LOCAL_IMPORT_ENABLED", True)
    monkeypatch.setattr(app_factory.settings, "DICTIONARY_WARMUP_WORDS", "")
    monkeypatch.setattr(app_factory, "dictionary_source_registry", _Registry())

    with TestClient(app_factory.create_app()) as client:
        response = client.get("/readyz")

    payload = response.json()
    issue_codes = {issue["code"] for issue in payload["issues"]}
    assert response.status_code == 200
    assert payload["status"] == "not_ready"
    assert "local_import_enabled_in_public_profile" in issue_codes
    assert "public_source_html_capability_forbidden" in issue_codes
    assert "public_source_missing" in issue_codes


def _source(
    source_id,
    *,
    status="ready",
    kind="free",
    capabilities=None,
    redistributable=True,
):
    from types import SimpleNamespace

    return SimpleNamespace(
        source_id=source_id,
        status=status,
        kind=kind,
        capabilities=capabilities or ["entry"],
        entry_count=1,
        license=SimpleNamespace(redistributable=redistributable),
    )
