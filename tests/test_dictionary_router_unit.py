from pathlib import Path

import pytest
from fastapi import HTTPException
from lumoralingo_dictionary.schemas.artifact import DictionaryLookupResponse
from lumoralingo_dictionary.schemas.collins import CollinsWord
from lumoralingo_dictionary.schemas.ldoce import LDOCEWord

from app.api.routers.learning import dictionary as router


def _local_import_capabilities_payload(**overrides):
    payload = {
        "enabled": True,
        "available": True,
        "mode": "server-side",
        "profile": "default",
        "reason_code": "available",
        "message": "Server-side dictionary import is available.",
        "allowed_roots_configured": True,
        "allowed_roots": ["C:/dicts"],
        "root_statuses": [
            {
                "root": "C:/dicts",
                "exists": True,
                "is_dir": True,
            }
        ],
        "can_scan_server_paths": True,
        "can_build_runtime_artifacts": True,
        "artifact_dir": "C:/artifacts",
        "output_root": "C:/artifacts/imports",
        "work_dir": "C:/artifacts/jobs",
        "output_root_writable": True,
        "work_dir_writable": True,
        "max_concurrent_jobs": 1,
    }
    payload.update(overrides)
    return payload


@pytest.mark.asyncio
async def test_get_dict_asset_security_disk_and_fallback(monkeypatch):
    with pytest.raises(HTTPException) as exc:
        await router.get_dict_asset("../secret.txt")
    assert exc.value.status_code == 403

    base_dir = Path("resources/dictionaries")
    base_dir.mkdir(parents=True, exist_ok=True)
    disk_file = base_dir / "_unit_asset.css"
    disk_file.write_bytes(b"body{}")
    try:
        resp = await router.get_dict_asset("_unit_asset.css")
        assert resp.body == b"body{}"
    finally:
        disk_file.unlink(missing_ok=True)

    calls = []

    async def _resource_lookup(path):
        calls.append(path)
        if path == "name.css":
            return b"x", "text/css"
        return None, "application/octet-stream"

    monkeypatch.setattr(
        router.dictionary_resource_service, "get_resource", _resource_lookup
    )
    resp2 = await router.get_dict_asset("subdir/name.css")
    assert resp2.body == b"x"
    assert calls == ["subdir/name.css", "name.css"]

    async def _none_lookup(_path):
        return None, "application/octet-stream"

    monkeypatch.setattr(
        router.dictionary_resource_service, "get_resource", _none_lookup
    )
    with pytest.raises(HTTPException) as exc2:
        await router.get_dict_asset("missing.css")
    assert exc2.value.status_code == 404


@pytest.mark.asyncio
async def test_get_dict_asset_reads_disk_file_in_threadpool(monkeypatch):
    base_dir = Path("resources/dictionaries")
    base_dir.mkdir(parents=True, exist_ok=True)
    disk_file = base_dir / "_unit_threadpool_asset.css"
    disk_file.write_bytes(b"body{}")

    calls = []

    async def fake_run_in_threadpool(func, *args, **kwargs):
        calls.append(getattr(func, "__name__", repr(func)))
        return func(*args, **kwargs)

    monkeypatch.setattr(router, "run_in_threadpool", fake_run_in_threadpool)
    try:
        resp = await router.get_dict_asset("_unit_threadpool_asset.css")
    finally:
        disk_file.unlink(missing_ok=True)

    assert resp.body == b"body{}"
    assert "read_bytes" in calls


@pytest.mark.asyncio
async def test_context_paths(monkeypatch):
    monkeypatch.setattr(router.llm_service, "async_client", None)
    no_client = await router.api_dict_context(
        router.DictionaryContextRequest(word="a", sentence="b")
    )
    assert "not configured" in no_client["explanation"]

    async def fake_json_completion(**kwargs):
        assert kwargs["json_tool"]["name"] == "return_dictionary_context"
        return '{"explanation":"ok","needs_image":true,"image_prompt":"p"}'

    monkeypatch.setattr(router.llm_service, "async_client", object())
    monkeypatch.setattr(
        router.llm_service, "create_primary_json_completion", fake_json_completion
    )
    parsed = await router.api_dict_context(
        router.DictionaryContextRequest(word="a", sentence="b")
    )
    assert parsed == {"explanation": "ok", "needs_image": True, "image_prompt": "p"}

    async def fake_text_completion(**_kwargs):
        return "plain text"

    monkeypatch.setattr(
        router.llm_service, "create_primary_json_completion", fake_text_completion
    )
    fallback = await router.api_dict_context(
        router.DictionaryContextRequest(word="a", sentence="b")
    )
    assert fallback["explanation"] == "plain text"
    assert fallback["needs_image"] is False

    async def fail_completion(**_kwargs):
        raise RuntimeError("llm down")

    monkeypatch.setattr(
        router.llm_service, "create_primary_json_completion", fail_completion
    )
    err = await router.api_dict_context(
        router.DictionaryContextRequest(word="a", sentence="b")
    )
    assert "error occurred" in err["explanation"]


@pytest.mark.asyncio
async def test_context_image_decision_suppresses_abstract_psychological_states(
    monkeypatch,
):
    async def fake_json_completion(**_kwargs):
        return (
            '{"explanation":"感到被评判。",'
            '"needs_image":true,'
            '"image_prompt":"A worried person surrounded by judging shadows."}'
        )

    monkeypatch.setattr(router.llm_service, "async_client", object())
    monkeypatch.setattr(
        router.llm_service, "create_primary_json_completion", fake_json_completion
    )

    parsed = await router.api_dict_context(
        router.DictionaryContextRequest(
            word="feel judged",
            sentence="Many students refuse to speak because they feel judged.",
        )
    )

    assert parsed["needs_image"] is False
    assert parsed["image_prompt"] is None


def test_dictionary_router_no_longer_exposes_legacy_lookup_adapter():
    assert hasattr(router, "api_dict_lookup") is False


@pytest.mark.asyncio
async def test_dictionary_routes_delegate_to_query_service(monkeypatch):
    calls: list[tuple[str, str]] = []

    class _Service:
        async def lookup_collins(self, word):
            calls.append(("collins", word))
            return CollinsWord(word=word, found=True)

        async def lookup_ldoce(self, word):
            calls.append(("ldoce", word))
            return LDOCEWord(word=word, found=True)

    monkeypatch.setattr(router, "dictionary_query_service", _Service())

    collins = await router.get_collins_word("alpha")
    ldoce = await router.get_ldoce_word("beta")

    async def _collins(word):
        return CollinsWord(word=word, found=True)

    async def _ldoce(word):
        return LDOCEWord(word=word, found=True)

    monkeypatch.setattr(router, "get_collins_word", _collins)
    monkeypatch.setattr(router, "get_ldoce_word", _ldoce)
    c = await router.get_dictionary_word("collins", "run")
    ldoce_result = await router.get_dictionary_word("ldoce", "run")
    fallback = await router.get_dictionary_word("unknown", "run")  # type: ignore[arg-type]
    assert collins.found is True
    assert ldoce.found is True
    assert calls == [("collins", "alpha"), ("ldoce", "beta")]
    assert c.found is True
    assert ldoce_result.found is True
    assert fallback.found is False


@pytest.mark.asyncio
async def test_dictionary_source_lookup_preserves_selected_source_ids(monkeypatch):
    calls: list[tuple[str, list[str] | None]] = []

    class _Service:
        async def lookup_sources(self, word, source_ids=None):
            calls.append((word, source_ids))
            return [
                DictionaryLookupResponse(
                    source_id=source_id,
                    word=word,
                    found=source_id == "free_ecdict",
                )
                for source_id in (source_ids or [])
            ]

    monkeypatch.setattr(router, "dictionary_query_service", _Service())

    result = await router.lookup_dictionary_sources(
        "clarity",
        source_id=["free_ecdict", "free_wiktextract_en"],
    )

    assert calls == [("clarity", ["free_ecdict", "free_wiktextract_en"])]
    assert result.found is True
    assert [item.source_id for item in result.results] == [
        "free_ecdict",
        "free_wiktextract_en",
    ]


@pytest.mark.asyncio
async def test_dictionary_local_import_routes_proxy_to_service(monkeypatch):
    calls: list[tuple[str, object]] = []

    class _SourceService:
        async def plan_local_import(self, request):
            calls.append(("plan", request))
            return {
                "summary": {"source_count": 1},
                "validation": {"issue_count": 0},
                "sources": [{"source_id": "local_fixture"}],
            }

        async def start_local_import_job(self, request):
            calls.append(("start", request))
            return {
                "job_id": "job1",
                "status": "queued",
                "created_at": "2026-01-01T00:00:00+00:00",
                "request": request,
                "progress": {},
                "roots": [],
            }

        async def list_local_import_jobs(self):
            calls.append(("list", None))
            return []

        async def cancel_local_import_job(self, job_id):
            calls.append(("cancel", job_id))
            return {
                "job_id": job_id,
                "status": "cancelled",
                "created_at": "2026-01-01T00:00:00+00:00",
                "request": {},
                "progress": {},
                "roots": [],
            }

        async def retry_local_import_job(self, job_id):
            calls.append(("retry", job_id))
            return {
                "job_id": "retry1",
                "status": "queued",
                "created_at": "2026-01-01T00:00:00+00:00",
                "request": {},
                "progress": {},
                "roots": [],
                "retry_of_job_id": job_id,
            }

    monkeypatch.setattr(router, "dictionary_source_service", _SourceService())

    plan = await router.plan_local_dictionary_import(
        router.LocalDictionaryImportPlanRequest(roots=["C:/dicts"])
    )
    started = await router.start_local_dictionary_import_job(
        router.LocalDictionaryImportJobRequest(
            roots=["C:/dicts"],
            source_ids=["local_fixture"],
        )
    )
    jobs = await router.list_local_dictionary_import_jobs()
    cancelled = await router.cancel_local_dictionary_import_job("job1")
    retried = await router.retry_local_dictionary_import_job("job1")

    assert plan["summary"]["source_count"] == 1
    assert started.job_id == "job1"
    assert jobs == []
    assert cancelled.status == "cancelled"
    assert retried.retry_of_job_id == "job1"
    assert calls == [
        ("plan", {"roots": ["C:/dicts"]}),
        (
            "start",
            {
                "roots": ["C:/dicts"],
                "source_ids": ["local_fixture"],
                "words": None,
                "limit": None,
                "max_sources": None,
                "resource_policy": "mdd-under-limit",
                "max_mdd_bytes": 52428800,
                "write_registry": True,
                "output_root": None,
                "progress_every": 1000,
            },
        ),
        ("list", None),
        ("cancel", "job1"),
        ("retry", "job1"),
    ]


@pytest.mark.asyncio
async def test_dictionary_local_import_capabilities_proxy(monkeypatch):
    class _SourceService:
        async def get_local_import_capabilities(self):
            return _local_import_capabilities_payload()

    monkeypatch.setattr(router, "dictionary_source_service", _SourceService())

    response = await router.get_local_dictionary_import_capabilities()

    assert response.available is True
    assert response.reason_code == "available"
    assert response.allowed_roots == ["C:/dicts"]


@pytest.mark.asyncio
async def test_dictionary_local_import_capabilities_proxy_unavailable(monkeypatch):
    class _SourceService:
        pass

    monkeypatch.setattr(router, "dictionary_source_service", _SourceService())

    response = await router.get_local_dictionary_import_capabilities()

    assert response.available is False
    assert response.reason_code == "local_import_proxy_unavailable"


@pytest.mark.asyncio
async def test_dictionary_local_import_proxy_preserves_service_error(monkeypatch):
    class _SourceService:
        async def plan_local_import(self, _request):
            raise router.RemoteDictionarySourceRequestError(
                403, "Local dictionary import is disabled"
            )

    monkeypatch.setattr(router, "dictionary_source_service", _SourceService())

    with pytest.raises(HTTPException) as exc:
        await router.plan_local_dictionary_import(
            router.LocalDictionaryImportPlanRequest()
        )

    assert exc.value.status_code == 403
    assert exc.value.detail == "Local dictionary import is disabled"
