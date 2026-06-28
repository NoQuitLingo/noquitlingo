"""Unit tests for podcast proxy v2 background file cache."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.api.routers.content_interfaces import podcast_download_routes as router
from app.services.content.podcast import podcast_file_store as store_module
from app.services.content.podcast.podcast_file_store import PodcastFileStore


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
def podcast_store(tmp_path: Path, monkeypatch):
    cache_dir = tmp_path / "podcast-proxy"
    cache_dir.mkdir(parents=True, exist_ok=True)
    store = PodcastFileStore()
    monkeypatch.setattr(store, "_dir", cache_dir)
    monkeypatch.setattr(router, "content_paths", SimpleNamespace(podcast_proxy_cache=cache_dir))
    monkeypatch.setattr(router, "podcast_file_store", store)
    return store


def _install_fake_upstream(monkeypatch, *, response=None, raise_on_send=None):
    client = _FakeUpstreamClient(response, raise_on_send=raise_on_send)

    def _builder(audio_url: str):
        return client

    monkeypatch.setattr(store_module, "build_upstream_client", _builder)
    return client


async def _await_download(store: PodcastFileStore, episode_id: int) -> None:
    task = store._download_tasks.get(episode_id)
    if task is not None:
        await task


@pytest.mark.asyncio
async def test_need_download_writes_complete_file_and_metadata(podcast_store, monkeypatch):
    response = _FakeUpstreamResponse(
        status_code=206,
        headers={"Content-Range": "bytes 0-8/9", "Content-Type": "audio/mpeg"},
        chunks=[b"AAA", b"BBB", b"CCC"],
    )
    _install_fake_upstream(monkeypatch, response=response)

    await podcast_store.need_download(42, "https://cdn.example.com/ep.mp3")
    await _await_download(podcast_store, 42)

    assert podcast_store.is_complete(42) is True
    assert (podcast_store._dir / "42.bin").read_bytes() == b"AAABBBCCC"
    assert (podcast_store._dir / "42.bin.meta").read_text() == "audio/mpeg"


@pytest.mark.asyncio
async def test_concurrent_need_download_shares_one_upstream_request(
    podcast_store, monkeypatch
):
    response = _FakeUpstreamResponse(
        status_code=206,
        headers={"Content-Range": "bytes 0-5/6", "Content-Type": "audio/mpeg"},
        chunks=[b"abc", b"def"],
    )
    client = _install_fake_upstream(monkeypatch, response=response)

    await asyncio.gather(
        podcast_store.need_download(7, "https://cdn.example.com/x.mp3"),
        podcast_store.need_download(7, "https://cdn.example.com/x.mp3"),
        podcast_store.need_download(7, "https://cdn.example.com/x.mp3"),
    )
    await _await_download(podcast_store, 7)

    assert podcast_store.is_complete(7) is True
    assert len(client.requests) == 1


@pytest.mark.asyncio
async def test_download_failure_cleans_partial_and_does_not_cache(
    podcast_store, monkeypatch
):
    response = _FakeUpstreamResponse(status_code=502, headers={})
    _install_fake_upstream(monkeypatch, response=response)

    await podcast_store.need_download(11, "https://cdn.example.com/y.mp3")
    await _await_download(podcast_store, 11)

    assert podcast_store.is_complete(11) is False
    assert not (podcast_store._dir / "11.partial").exists()


@pytest.mark.asyncio
async def test_need_download_skips_when_concurrency_budget_exhausted(
    podcast_store, monkeypatch
):
    monkeypatch.setattr(
        store_module.settings, "PODCAST_PROXY_CACHE_MAX_CONCURRENT_DOWNLOADS", 0
    )

    await podcast_store.need_download(99, "https://cdn.example.com/z.mp3")

    assert podcast_store._download_tasks == {}
    assert podcast_store.is_complete(99) is False


@pytest.mark.asyncio
async def test_evict_lru_removes_old_complete_files_and_metadata(podcast_store, monkeypatch):
    oldest = podcast_store._dir / "1.bin"
    newest = podcast_store._dir / "2.bin"
    oldest.write_bytes(b"aaaa")
    (podcast_store._dir / "1.bin.meta").write_text("audio/mpeg")
    newest.write_bytes(b"bbbb")
    os.utime(oldest, (1000, 1000))
    os.utime(newest, (2000, 2000))
    monkeypatch.setattr(store_module.settings, "PODCAST_PROXY_CACHE_MAX_BYTES", 6)

    evicted = await podcast_store.evict_lru(required_bytes=2)

    assert evicted is True
    assert not oldest.exists()
    assert not (podcast_store._dir / "1.bin.meta").exists()
    assert newest.exists()


@pytest.mark.asyncio
async def test_route_serves_complete_cache_range(podcast_store, monkeypatch):
    (podcast_store._dir / "1.bin").write_bytes(b"0123456789")
    (podcast_store._dir / "1.bin.meta").write_text("audio/mpeg")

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
async def test_route_miss_streams_once_and_promotes_complete_cache(
    podcast_store, monkeypatch
):
    response = _FakeUpstreamResponse(
        status_code=206,
        headers={
            "Content-Range": "bytes 0-8/9",
            "Content-Length": "9",
            "Content-Type": "audio/mpeg",
        },
        chunks=[b"AAA", b"BBB", b"CCC"],
    )
    client = _FakeUpstreamClient(response)

    async def fake_send_upstream_request_with_retry(
        *, method, audio_url, headers, episode_id
    ):
        req = client.build_request(method, audio_url, headers=headers)
        upstream = await client.send(req, stream=True)
        return client, upstream

    async def fake_audio_url(db, episode_id):
        return "https://cdn.example.com/miss.mp3"

    async def fail_background_download(episode_id, upstream_url):
        raise AssertionError("cache miss should not open a background download")

    monkeypatch.setattr(
        router, "send_upstream_request_with_retry", fake_send_upstream_request_with_retry
    )
    monkeypatch.setattr(podcast_store, "need_download", fail_background_download)
    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)

    resp = await router.download_episode(
        2,
        SimpleNamespace(headers={}),
        user_id="u1",
        db=object(),
    )

    body = bytearray()
    async for chunk in resp.body_iterator:
        body.extend(chunk)

    assert bytes(body) == b"AAABBBCCC"
    assert len(client.requests) == 1
    assert client.requests[0]["headers"]["Range"] == "bytes=0-"
    assert podcast_store.is_complete(2) is True
    assert (podcast_store._dir / "2.bin").read_bytes() == b"AAABBBCCC"
    assert (podcast_store._dir / "2.bin.meta").read_text() == "audio/mpeg"
