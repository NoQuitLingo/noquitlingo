from __future__ import annotations

import json

import pytest
import httpx

from lumoralingo_dictionary.artifacts import DictionarySourceNotFoundError
from lumoralingo_dictionary.schemas.artifact import (
    DictionaryHtmlLookupResponse,
    DictionaryLookupResponse,
    DictionaryResourceLookupResponse,
    DictionarySourceDetail,
    DictionarySourceListResponse,
    DictionarySourceSummary,
)
from lumoralingo_dictionary.schemas.entry import DictionaryEntry


class _FakeSourceService:
    async def list_sources(self):
        return DictionarySourceListResponse(
            items=[
                DictionarySourceSummary(
                    source_id="free_ecdict",
                    display_name="ECDICT",
                    kind="free",
                    format="fixture",
                    capabilities=["entry", "html"],
                    status="ready",
                    entry_count=1,
                ),
                DictionarySourceSummary(
                    source_id="local_html",
                    display_name="Local HTML",
                    kind="local",
                    format="fixture-html",
                    capabilities=["html"],
                    status="ready",
                    entry_count=1,
                ),
            ]
        )

    async def get_source(self, source_id: str):
        if source_id == "local_html":
            return DictionarySourceDetail(
                source_id=source_id,
                display_name="Local HTML",
                kind="local",
                format="fixture-html",
                capabilities=["html"],
                status="ready",
                entry_count=1,
            )
        if source_id == "free_ecdict":
            return DictionarySourceDetail(
                source_id=source_id,
                display_name="ECDICT",
                kind="free",
                format="fixture",
                capabilities=["entry", "html"],
                status="ready",
                entry_count=1,
            )
        raise DictionarySourceNotFoundError(source_id)

    async def lookup(self, source_id: str, word: str, *, learning_language: str):
        if source_id != "free_ecdict":
            raise DictionarySourceNotFoundError(source_id)
        if word == "missing":
            return DictionaryLookupResponse(
                source_id=source_id,
                word=word,
                found=False,
                artifact_version=1,
            )
        return DictionaryLookupResponse(
            source_id=source_id,
            word=word,
            found=True,
            artifact_version=1,
            source_record_hash="hash-run",
            entry=DictionaryEntry(
                source_id=source_id,
                word=word,
                headword=word,
                definitions=[{"text": "fixture definition"}],
            ),
        )

    async def lookup_html(self, source_id: str, word: str, *, learning_language: str):
        if source_id != "local_html":
            raise DictionarySourceNotFoundError(source_id)
        if word == "missing":
            return DictionaryHtmlLookupResponse(
                source_id=source_id,
                word=word,
                found=False,
                artifact_version=1,
            )
        return DictionaryHtmlLookupResponse(
            source_id=source_id,
            word=word,
            found=True,
            artifact_version=1,
            source_record_hash="hash-local-run",
            html="<span class='def'>local fixture definition</span>",
            html_size_bytes=49,
        )

    async def lookup_resource(self, source_id: str, path: str):
        if source_id != "local_html":
            raise DictionarySourceNotFoundError(source_id)
        if path == "bad:path":
            raise ValueError("dictionary resource path is not allowed")
        if path == "missing.mp3":
            return DictionaryResourceLookupResponse(
                source_id=source_id,
                path=path,
                found=False,
            )
        return DictionaryResourceLookupResponse(
            source_id=source_id,
            path="audio/run.mp3",
            found=True,
            content=b"fixture-audio",
            media_type="audio/mpeg",
            content_hash="hash-audio",
            content_size_bytes=len(b"fixture-audio"),
        )


@pytest.mark.asyncio
async def test_main_dictionary_source_api_routes(client, monkeypatch):
    from app.api.routers.learning import dictionary as router

    monkeypatch.setattr(router, "dictionary_source_service", _FakeSourceService())

    list_response = await client.get("/api/dictionary/sources")
    detail_response = await client.get("/api/dictionary/sources/free_ecdict")
    hit_response = await client.get("/api/dictionary/sources/free_ecdict/lookup/run")
    miss_response = await client.get(
        "/api/dictionary/sources/free_ecdict/lookup/missing"
    )
    local_html_response = await client.get(
        "/api/dictionary/sources/local_html/html/run"
    )
    local_html_miss_response = await client.get(
        "/api/dictionary/sources/local_html/html/missing"
    )
    free_html_response = await client.get(
        "/api/dictionary/sources/free_ecdict/html/run"
    )
    local_asset_response = await client.get(
        "/api/dictionary/sources/local_html/assets/audio/run.mp3"
    )
    local_asset_miss_response = await client.get(
        "/api/dictionary/sources/local_html/assets/missing.mp3"
    )
    invalid_asset_response = await client.get(
        "/api/dictionary/sources/local_html/assets/bad:path"
    )
    free_asset_response = await client.get(
        "/api/dictionary/sources/free_ecdict/assets/audio/run.mp3"
    )
    unknown_response = await client.get("/api/dictionary/sources/free_unknown")
    invalid_response = await client.get("/api/dictionary/sources/../bad")

    assert list_response.status_code == 200
    assert list_response.json()["items"][0]["source_id"] == "free_ecdict"
    assert detail_response.status_code == 200
    assert hit_response.status_code == 200
    assert hit_response.json()["found"] is True
    assert hit_response.json()["entry"]["headword"] == "run"
    assert miss_response.status_code == 200
    assert miss_response.json()["found"] is False
    assert local_html_response.status_code == 200
    assert local_html_response.json()["found"] is True
    assert "local fixture definition" in local_html_response.json()["html"]
    assert local_html_miss_response.status_code == 200
    assert local_html_miss_response.json()["found"] is False
    assert free_html_response.status_code == 404
    assert local_asset_response.status_code == 200
    assert local_asset_response.content == b"fixture-audio"
    assert local_asset_response.headers["content-type"] == "audio/mpeg"
    assert local_asset_response.headers["x-dictionary-resource-hash"] == "hash-audio"
    assert local_asset_miss_response.status_code == 404
    assert invalid_asset_response.status_code == 422
    assert free_asset_response.status_code == 404
    assert unknown_response.status_code == 404
    assert invalid_response.status_code in {404, 422}


@pytest.mark.asyncio
async def test_main_dictionary_source_list_degrades_when_service_is_unavailable(
    client, monkeypatch
):
    from app.api.routers.learning import dictionary as router

    class _UnavailableSourceService:
        async def list_sources(self):
            raise httpx.ConnectError("dictionary service is offline")

    monkeypatch.setattr(
        router,
        "dictionary_source_service",
        _UnavailableSourceService(),
    )

    response = await client.get("/api/dictionary/sources")

    assert response.status_code == 200
    assert response.json() == {
        "items": [],
        "runtime": {
            "state": "unavailable",
            "source_count": 0,
            "queryable_source_count": 0,
            "issues": [{"code": "dictionary_service_unavailable"}],
        },
    }


def test_dictionary_microservice_source_api_routes(monkeypatch):
    from fastapi.testclient import TestClient

    from dictionary_service.api.routers import dictionary as router
    from dictionary_service.app_factory import create_app

    monkeypatch.setattr(router, "dictionary_source_registry", _FakeSourceService())

    with TestClient(create_app()) as client:
        list_response = client.get("/api/dictionary/sources")
        hit_response = client.get("/api/dictionary/sources/free_ecdict/lookup/run")
        local_html_response = client.get("/api/dictionary/sources/local_html/html/run")
        free_html_response = client.get("/api/dictionary/sources/free_ecdict/html/run")
        local_asset_response = client.get(
            "/api/dictionary/sources/local_html/assets/audio/run.mp3"
        )
        free_asset_response = client.get(
            "/api/dictionary/sources/free_ecdict/assets/audio/run.mp3"
        )
        unknown_response = client.get("/api/dictionary/sources/free_unknown")

    assert list_response.status_code == 200
    assert list_response.json()["items"][0]["source_id"] == "free_ecdict"
    assert hit_response.status_code == 200
    assert hit_response.json()["found"] is True
    assert local_html_response.status_code == 200
    assert local_html_response.json()["found"] is True
    assert free_html_response.status_code == 404
    assert local_asset_response.status_code == 200
    assert local_asset_response.content == b"fixture-audio"
    assert free_asset_response.status_code == 404
    assert unknown_response.status_code == 404


def test_dictionary_microservice_source_lookup_uses_fast_json_path(monkeypatch):
    from fastapi.testclient import TestClient

    from dictionary_service.api.routers import dictionary as router
    from dictionary_service.app_factory import create_app

    class _FastSourceService(_FakeSourceService):
        def __init__(self):
            self.fast_path_used = False

        async def lookup_response_json_bytes(
            self, source_id: str, word: str, *, learning_language: str
        ) -> bytes:
            self.fast_path_used = True
            return json.dumps(
                {
                    "source_id": source_id,
                    "word": word,
                    "found": True,
                    "entry": {
                        "source_id": source_id,
                        "word": word,
                        "headword": word,
                    },
                    "artifact_version": 1,
                    "source_record_hash": "hash-fast",
                    "payload_size_bytes": 42,
                    "coverage": None,
                }
            ).encode("utf-8")

    service = _FastSourceService()
    monkeypatch.setattr(router, "dictionary_source_registry", service)

    with TestClient(create_app()) as client:
        response = client.get("/api/dictionary/sources/free_ecdict/lookup/run")

    assert response.status_code == 200
    assert response.json()["source_record_hash"] == "hash-fast"
    assert service.fast_path_used is True


@pytest.mark.asyncio
async def test_remote_dictionary_source_asset_proxy_normalizes_paths(monkeypatch):
    from app.services.dictionary.source_registry_service import (
        RemoteDictionarySourceService,
    )

    service = RemoteDictionarySourceService("http://dictionary-service.local")
    seen: dict[str, str] = {}

    async def fake_fetch_resource(path: str):
        seen["path"] = path
        return httpx.Response(
            status_code=200,
            content=b"fixture-audio",
            headers={
                "content-type": "audio/mpeg",
                "x-dictionary-resource-hash": "hash-audio",
            },
        )

    monkeypatch.setattr(service, "_fetch_resource", fake_fetch_resource)

    response = await service.lookup_resource("local_html", "\\audio\\run file.mp3")

    assert seen["path"] == (
        "/api/dictionary/sources/local_html/assets/audio/run%20file.mp3"
    )
    assert response.path == "audio/run file.mp3"
    assert response.content == b"fixture-audio"
    assert response.media_type == "audio/mpeg"
    assert response.content_hash == "hash-audio"
    with pytest.raises(ValueError):
        await service.lookup_resource("local_html", "../audio/run.mp3")
