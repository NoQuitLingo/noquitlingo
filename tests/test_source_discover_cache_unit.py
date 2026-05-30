import asyncio
import time

import pytest

from app.services.content.subscription import source_subscription_discover as service


class _FakeResponse:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self._payload


class _FakeClient:
    def __init__(self, payload, delay_seconds: float, call_counter: dict[str, int]):
        self._payload = payload
        self._delay_seconds = delay_seconds
        self._call_counter = call_counter

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        _ = (exc_type, exc, tb)
        return False

    async def get(self, url):
        _ = url
        self._call_counter["count"] += 1
        await asyncio.sleep(self._delay_seconds)
        return _FakeResponse(self._payload)


@pytest.mark.asyncio
async def test_fetch_json_stale_cache_returns_fast_then_refreshes(monkeypatch):
    url = "https://example.com/discover.json"
    stale_payload = {"sources": [{"source_id": "stale"}]}
    fresh_payload = {"sources": [{"source_id": "fresh"}]}
    calls = {"count": 0}

    service._REMOTE_JSON_CACHE.clear()
    service._REMOTE_JSON_INFLIGHT.clear()
    service._REMOTE_JSON_CACHE[url] = (time.time() - 1000, stale_payload)

    monkeypatch.setattr(service.settings, "DISCOVER_REMOTE_CACHE_TTL_SECONDS", 1)
    monkeypatch.setattr(
        service,
        "_http_client",
        lambda headers=None: _FakeClient(fresh_payload, 0.2, calls),
    )

    start = time.perf_counter()
    payload = await service.fetch_discover_json(url)
    elapsed = time.perf_counter() - start

    assert payload == stale_payload
    assert elapsed < 0.1

    await asyncio.sleep(0.25)
    assert service._REMOTE_JSON_CACHE[url][1] == fresh_payload
    assert calls["count"] == 1


@pytest.mark.asyncio
async def test_fetch_json_stale_cache_dedupes_background_refresh(monkeypatch):
    url = "https://example.com/discover.json"
    stale_payload = {"sources": [{"source_id": "stale"}]}
    fresh_payload = {"sources": [{"source_id": "fresh"}]}
    calls = {"count": 0}

    service._REMOTE_JSON_CACHE.clear()
    service._REMOTE_JSON_INFLIGHT.clear()
    service._REMOTE_JSON_CACHE[url] = (time.time() - 1000, stale_payload)

    monkeypatch.setattr(service.settings, "DISCOVER_REMOTE_CACHE_TTL_SECONDS", 1)
    monkeypatch.setattr(
        service,
        "_http_client",
        lambda headers=None: _FakeClient(fresh_payload, 0.2, calls),
    )

    first, second, third = await asyncio.gather(
        service.fetch_discover_json(url),
        service.fetch_discover_json(url),
        service.fetch_discover_json(url),
    )

    assert first == stale_payload
    assert second == stale_payload
    assert third == stale_payload

    await asyncio.sleep(0.25)
    assert service._REMOTE_JSON_CACHE[url][1] == fresh_payload
    assert calls["count"] == 1


@pytest.mark.asyncio
async def test_fetch_json_cold_cache_dedupes_inflight_request(monkeypatch):
    url = "https://example.com/discover.json"
    fresh_payload = {"sources": [{"source_id": "fresh"}]}
    calls = {"count": 0}

    service._REMOTE_JSON_CACHE.clear()
    service._REMOTE_JSON_INFLIGHT.clear()

    monkeypatch.setattr(service.settings, "DISCOVER_REMOTE_CACHE_TTL_SECONDS", 300)
    monkeypatch.setattr(
        service,
        "_http_client",
        lambda headers=None: _FakeClient(fresh_payload, 0.2, calls),
    )

    first, second, third = await asyncio.gather(
        service.fetch_discover_json(url),
        service.fetch_discover_json(url),
        service.fetch_discover_json(url),
    )

    assert first == fresh_payload
    assert second == fresh_payload
    assert third == fresh_payload
    assert calls["count"] == 1
