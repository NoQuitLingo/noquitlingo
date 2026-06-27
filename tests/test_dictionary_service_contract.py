from __future__ import annotations

import httpx
import pytest


@pytest.mark.asyncio
async def test_remote_client_contract_forwards_api_key_for_source_lookup(
    monkeypatch,
):
    from app.services.dictionary.remote_query_service import (
        RemoteDictionaryQueryService,
    )

    recorded: dict[str, object] = {}

    class _Response:
        def raise_for_status(self):
            return None

        def json(self):
            return {
                "source_id": "free_ecdict",
                "word": "mucus",
                "found": True,
                "entry": None,
            }

    class _Client:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        async def get(self, url, headers=None):
            recorded["url"] = url
            recorded["headers"] = headers
            return _Response()

    monkeypatch.setattr(
        "app.services.dictionary.remote_query_service.httpx.AsyncClient", _Client
    )

    service = RemoteDictionaryQueryService(
        base_url="http://dict-service",
        timeout_seconds=3.0,
        api_key="secret",
    )

    result = await service.lookup_source("free_ecdict", "mucus")

    assert result.found is True
    assert recorded == {
        "url": "http://dict-service/api/dictionary/sources/free_ecdict/lookup/mucus",
        "headers": {"X-Dictionary-Service-Key": "secret"},
    }


@pytest.mark.asyncio
async def test_remote_client_wraps_http_failures_in_dictionary_service_error(
    monkeypatch,
):
    from app.services.dictionary.remote_query_service import (
        DictionaryServiceClientError,
        RemoteDictionaryQueryService,
    )

    class _Client:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        async def get(self, url, headers=None):
            request = httpx.Request("GET", url)
            response = httpx.Response(status_code=503, request=request)
            raise httpx.HTTPStatusError(
                "service unavailable", request=request, response=response
            )

    monkeypatch.setattr(
        "app.services.dictionary.remote_query_service.httpx.AsyncClient", _Client
    )

    service = RemoteDictionaryQueryService(base_url="http://dict-service")

    with pytest.raises(DictionaryServiceClientError) as exc_info:
        await service.lookup_source("free_ecdict", "mucus")

    assert "/api/dictionary/sources/free_ecdict/lookup/mucus" in str(exc_info.value)


@pytest.mark.asyncio
async def test_remote_client_reuses_http_client_between_source_lookups(monkeypatch):
    from app.services.dictionary.remote_query_service import (
        RemoteDictionaryQueryService,
    )

    created_clients: list[dict[str, object]] = []
    requested_urls: list[str] = []

    class _Response:
        def __init__(self, payload: dict[str, object]):
            self._payload = payload

        def raise_for_status(self):
            return None

        def json(self):
            return self._payload

    class _Client:
        def __init__(self, **kwargs):
            created_clients.append(kwargs)

        async def get(self, url, headers=None):
            requested_urls.append(url)
            source_id = url.split("/sources/", 1)[1].split("/", 1)[0]
            return _Response(
                {
                    "source_id": source_id,
                    "word": "mucus",
                    "found": True,
                    "entry": None,
                }
            )

    monkeypatch.setattr(
        "app.services.dictionary.remote_query_service.httpx.AsyncClient", _Client
    )

    service = RemoteDictionaryQueryService(base_url="http://dict-service")

    await service.lookup_source("free_ecdict", "mucus")
    await service.lookup_source("free_wiktextract_en", "mucus")

    assert len(created_clients) == 1
    assert requested_urls == [
        "http://dict-service/api/dictionary/sources/free_ecdict/lookup/mucus",
        "http://dict-service/api/dictionary/sources/free_wiktextract_en/lookup/mucus",
    ]


@pytest.mark.asyncio
async def test_remote_client_uses_ready_entry_sources_for_multi_lookup(monkeypatch):
    from app.services.dictionary.remote_query_service import (
        RemoteDictionaryQueryService,
    )

    requested_urls: list[str] = []

    class _Response:
        def __init__(self, payload: dict[str, object]):
            self._payload = payload

        def raise_for_status(self):
            return None

        def json(self):
            return self._payload

    class _Client:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        async def get(self, url, headers=None):
            requested_urls.append(url)
            if url.endswith("/api/dictionary/sources"):
                return _Response(
                    {
                        "items": [
                            {
                                "source_id": "free_ecdict",
                                "display_name": "ECDICT",
                                "kind": "free",
                                "format": "sqlite",
                                "status": "ready",
                                "capabilities": ["entry"],
                            },
                            {
                                "source_id": "asset_only",
                                "display_name": "Assets",
                                "kind": "local",
                                "format": "artifact",
                                "status": "ready",
                                "capabilities": ["asset"],
                            },
                            {
                                "source_id": "not_ready",
                                "display_name": "Not Ready",
                                "kind": "free",
                                "format": "sqlite",
                                "status": "missing",
                                "capabilities": ["entry"],
                            },
                        ]
                    }
                )
            source_id = url.split("/sources/", 1)[1].split("/", 1)[0]
            return _Response(
                {
                    "source_id": source_id,
                    "word": "mucus",
                    "found": True,
                    "entry": None,
                }
            )

    monkeypatch.setattr(
        "app.services.dictionary.remote_query_service.httpx.AsyncClient", _Client
    )

    service = RemoteDictionaryQueryService(base_url="http://dict-service")

    results = await service.lookup_sources("mucus")

    assert [result.source_id for result in results] == ["free_ecdict"]
    assert requested_urls == [
        "http://dict-service/api/dictionary/sources",
        "http://dict-service/api/dictionary/sources/free_ecdict/lookup/mucus",
    ]
