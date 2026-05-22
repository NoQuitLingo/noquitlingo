from __future__ import annotations

import httpx
import pytest


@pytest.mark.asyncio
async def test_remote_client_contract_forwards_api_key_without_raw_html_param(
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
                "word": "mucus",
                "found": True,
                "entry": None,
            }

    class _Client:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url, params=None, headers=None):
            recorded["url"] = url
            recorded["params"] = params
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

    result = await service.lookup_collins("mucus")

    assert result.found is True
    assert recorded == {
        "url": "http://dict-service/api/dictionary/collins/mucus",
        "params": None,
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

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url, params=None, headers=None):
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
        await service.lookup_ldoce("mucus")

    assert "ldoce" in str(exc_info.value)
    assert "mucus" in str(exc_info.value)


@pytest.mark.asyncio
async def test_remote_client_reuses_http_client_between_lookups(monkeypatch):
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

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url, params=None, headers=None):
            requested_urls.append(url)
            if "/ldoce/" in url:
                return _Response({"word": "mucus", "found": True, "entries": []})
            return _Response({"word": "mucus", "found": True, "entry": None})

    monkeypatch.setattr(
        "app.services.dictionary.remote_query_service.httpx.AsyncClient", _Client
    )

    service = RemoteDictionaryQueryService(base_url="http://dict-service")

    await service.lookup_ldoce("mucus")
    await service.lookup_collins("mucus")

    assert len(created_clients) == 1
    assert requested_urls == [
        "http://dict-service/api/dictionary/ldoce/mucus",
        "http://dict-service/api/dictionary/collins/mucus",
    ]
