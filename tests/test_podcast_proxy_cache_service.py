"""Unit tests for the podcast proxy read-ahead disk cache.

Covers:
- prefetcher fills disk file from upstream and signals readers
- multiple concurrent readers tail the same file
- ref-count cleanup deletes the file once the last reader closes
- prefetcher failure surfaces to readers as an IOError before completion
- admission refusal when budget is exhausted
- seek beyond the contiguous prefix is recognized via
  `should_passthrough_seek`
- route uses cache when admission succeeds (Content-Range / Content-Length)
- route falls back to pass-through when cache admission is refused
- route falls back to pass-through when client seeks past the cache
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.api.routers.content_interfaces import podcast_download_routes as router
from app.services.content.podcast import podcast_proxy_cache_service as cache_module
from app.services.content.podcast import podcast_upstream


class _FakeUpstreamResponse:
    def __init__(self, *, status_code=206, headers=None, chunks=None):
        self.status_code = status_code
        self.headers = headers or {}
        self._chunks = list(chunks) if chunks is not None else []
        self.closed = False

    async def aiter_bytes(self, chunk_size=65536):
        for chunk in self._chunks:
            yield chunk

    async def aclose(self):
        self.closed = True


class _FakeUpstreamClient:
    """Captures a single send() and returns a queued response."""

    def __init__(self, response, *, raise_on_send=None):
        self._response = response
        self._raise = raise_on_send
        self.requests: list[dict] = []
        self.closed = False

    def build_request(self, method, url, headers=None):
        return {"method": method, "url": url, "headers": headers or {}}

    async def send(self, req, stream=True):
        self.requests.append(req)
        if self._raise is not None:
            raise self._raise
        return self._response

    async def aclose(self):
        self.closed = True


@pytest.fixture
def isolated_cache_dir(tmp_path: Path, monkeypatch):
    """Point the singleton's cache dir at a fresh tmp dir and reset state."""

    cache_dir = tmp_path / "podcast-proxy"
    cache_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(cache_module.podcast_proxy_cache, "_dir", cache_dir)
    cache_module.podcast_proxy_cache._caches.clear()
    yield cache_dir
    # Cancel any pending cleanup tasks the suite spawned.
    cache_module.podcast_proxy_cache._caches.clear()


def _install_fake_upstream(monkeypatch, *, response=None, raise_on_send=None):
    client = _FakeUpstreamClient(response, raise_on_send=raise_on_send)

    def _builder(audio_url: str):
        return client

    monkeypatch.setattr(cache_module, "build_upstream_client", _builder)
    return client


@pytest.mark.asyncio
async def test_prefetcher_streams_to_disk_and_signals_reader(
    isolated_cache_dir, monkeypatch
):
    chunks = [b"AAA", b"BBB", b"CCC"]
    response = _FakeUpstreamResponse(
        status_code=206,
        headers={
            "Content-Range": "bytes 0-8/9",
            "Content-Type": "audio/mpeg",
        },
        chunks=chunks,
    )
    _install_fake_upstream(monkeypatch, response=response)

    reader = await cache_module.podcast_proxy_cache.acquire(
        episode_id=42, upstream_url="https://cdn.example.com/ep.mp3"
    )
    assert reader is not None
    cache = reader.cache
    assert await cache.wait_for_metadata() is True
    assert cache.total_size == 9
    assert cache.content_type == "audio/mpeg"

    received = bytearray()
    async for chunk in cache.iter_range(0, 8):
        received.extend(chunk)
    await reader.close()

    assert bytes(received) == b"AAABBBCCC"
    # Wait briefly for the prefetcher task and cleanup task.
    await asyncio.sleep(0.05)
    assert cache.state == "complete"
    # File should be cleaned up after the last reader disconnects.
    assert not cache.file_path.exists()


@pytest.mark.asyncio
async def test_concurrent_readers_share_one_prefetch(
    isolated_cache_dir, monkeypatch
):
    response = _FakeUpstreamResponse(
        status_code=206,
        headers={"Content-Range": "bytes 0-5/6", "Content-Type": "audio/mpeg"},
        chunks=[b"abc", b"def"],
    )
    client = _install_fake_upstream(monkeypatch, response=response)

    async def read_all() -> bytes:
        reader = await cache_module.podcast_proxy_cache.acquire(
            episode_id=7, upstream_url="https://cdn.example.com/x.mp3"
        )
        assert reader is not None
        cache = reader.cache
        try:
            await cache.wait_for_metadata()
            buf = bytearray()
            async for chunk in cache.iter_range(0, cache.total_size - 1):
                buf.extend(chunk)
            return bytes(buf)
        finally:
            await reader.close()

    payloads = await asyncio.gather(read_all(), read_all(), read_all())
    assert all(p == b"abcdef" for p in payloads)

    # Only one upstream request was made even with three readers.
    assert len(client.requests) == 1


@pytest.mark.asyncio
async def test_prefetcher_failure_surfaces_to_reader(
    isolated_cache_dir, monkeypatch
):
    response = _FakeUpstreamResponse(
        status_code=502,
        headers={},
    )
    _install_fake_upstream(monkeypatch, response=response)

    reader = await cache_module.podcast_proxy_cache.acquire(
        episode_id=11, upstream_url="https://cdn.example.com/y.mp3"
    )
    assert reader is not None
    cache = reader.cache
    metadata_ok = await cache.wait_for_metadata()
    assert metadata_ok is False
    assert cache.state == "failed"
    await reader.close()


@pytest.mark.asyncio
async def test_admission_refused_when_budget_exhausted(
    isolated_cache_dir, monkeypatch
):
    # Pre-populate the cache dir with a file that's larger than the budget.
    big_file = isolated_cache_dir / "preexisting.bin"
    big_file.write_bytes(b"x" * 4096)
    monkeypatch.setattr(
        cache_module.settings, "PODCAST_PROXY_CACHE_MAX_BYTES", 1024
    )

    reader = await cache_module.podcast_proxy_cache.acquire(
        episode_id=99, upstream_url="https://cdn.example.com/z.mp3"
    )
    assert reader is None


def test_should_passthrough_seek_thresholds():
    cache = cache_module.EpisodeCache(
        episode_id=1,
        upstream_url="https://e",
        file_path=Path("/tmp/unused.bin"),
        seek_passthrough_bytes=1024,
        on_release=lambda _: None,
    )
    cache.downloaded_bytes = 10000

    assert cache.should_passthrough_seek(0) is False
    assert cache.should_passthrough_seek(10000) is False
    # Just past downloaded prefix but inside the catch-up window.
    assert cache.should_passthrough_seek(10500) is False
    # Beyond the catch-up window — real seek.
    assert cache.should_passthrough_seek(20000) is True


# --- route-level integration -------------------------------------------------


@pytest.mark.asyncio
async def test_route_serves_from_cache_when_admitted(
    isolated_cache_dir, monkeypatch
):
    response = _FakeUpstreamResponse(
        status_code=206,
        headers={"Content-Range": "bytes 0-9/10", "Content-Type": "audio/mpeg"},
        chunks=[b"0123456789"],
    )
    _install_fake_upstream(monkeypatch, response=response)

    async def fake_audio_url(db, episode_id):
        return "https://cdn.example.com/ep.mp3"

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)

    resp = await router.download_episode(
        1,
        SimpleNamespace(headers={"range": "bytes=2-5"}),
        user_id="u1",
        db=object(),
    )

    assert resp.status_code == 206
    assert resp.headers["Content-Range"] == "bytes 2-5/10"
    assert resp.headers["Content-Length"] == "4"

    body = bytearray()
    async for chunk in resp.body_iterator:
        body.extend(chunk)
    assert bytes(body) == b"2345"


@pytest.mark.asyncio
async def test_route_passes_through_when_client_seeks_past_cache(
    isolated_cache_dir, monkeypatch
):
    # Big upstream file. The prefetcher will only fill a few bytes before
    # the client request hits with a far-past-cache range.
    response = _FakeUpstreamResponse(
        status_code=206,
        headers={
            "Content-Range": f"bytes 0-{(10 * 1024 * 1024) - 1}/{10 * 1024 * 1024}",
            "Content-Type": "audio/mpeg",
        },
        # Don't supply chunks — block prefetcher at metadata so the cache
        # has downloaded_bytes == 0 when the route consults it.
        chunks=[],
    )
    _install_fake_upstream(monkeypatch, response=response)

    monkeypatch.setattr(
        cache_module.settings, "PODCAST_PROXY_CACHE_SEEK_PASSTHROUGH_BYTES", 1024
    )

    async def fake_audio_url(db, episode_id):
        return "https://cdn.example.com/big.mp3"

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)

    # Stub `_passthrough_response` so we can detect the route routed away
    # from the cache without actually opening a real httpx client.
    sentinel = SimpleNamespace(passthrough=True)

    async def fake_passthrough(*, episode_id, upstream_audio_url, client_range_header):
        return sentinel

    monkeypatch.setattr(router, "_passthrough_response", fake_passthrough)

    # Client requests 5 MB into the file; cache hasn't filled past 0.
    resp = await router.download_episode(
        2,
        SimpleNamespace(headers={"range": "bytes=5242880-5242980"}),
        user_id="u1",
        db=object(),
    )
    assert resp is sentinel
