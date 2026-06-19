import asyncio

import pytest

from app.services.content.podcast import podcast_file_store as file_store_module
from app.services.content.podcast.podcast_file_store import PodcastFileStore


class _FakeCacheWarmResponse:
    def __init__(self, *, content_length: int):
        self.status_code = 200
        self.headers = {
            "Content-Length": str(content_length),
            "Content-Type": "audio/mpeg",
        }
        self.body_consumed = False
        self.closed = False

    async def aiter_bytes(self, chunk_size=65536):
        _ = chunk_size
        self.body_consumed = True
        raise AssertionError("cache warm body should not be downloaded")
        yield b""  # pragma: no cover - makes this an async generator.

    async def aclose(self):
        self.closed = True


class _FakeCacheWarmClient:
    def __init__(self, response):
        self.response = response
        self.closed = False

    def build_request(self, method, url, headers=None):
        return {"method": method, "url": url, "headers": headers}

    async def send(self, request, stream=True):
        _ = (request, stream)
        return self.response

    async def aclose(self):
        self.closed = True


class _BlockingCacheWarmResponse:
    def __init__(self, *, content: bytes):
        self.status_code = 200
        self.headers = {
            "Content-Length": str(len(content)),
            "Content-Type": "audio/mpeg",
        }
        self._content = content
        self.body_started = asyncio.Event()
        self.release_body = asyncio.Event()
        self.closed = False

    async def aiter_bytes(self, chunk_size=65536):
        _ = chunk_size
        self.body_started.set()
        await self.release_body.wait()
        yield self._content

    async def aclose(self):
        self.closed = True


@pytest.mark.asyncio
async def test_file_store_drops_cache_warm_when_max_downloads_active(
    tmp_path,
    monkeypatch,
):
    store = PodcastFileStore()
    cache_dir = tmp_path / "file-store"
    cache_dir.mkdir()
    monkeypatch.setattr(store, "_dir", cache_dir)
    monkeypatch.setattr(
        "app.services.content.podcast.podcast_file_store.settings.PODCAST_PROXY_CACHE_MAX_CONCURRENT_DOWNLOADS",
        1,
    )
    started = []
    gate = asyncio.Event()

    async def fake_download_loop(episode_id, upstream_url):
        started.append((episode_id, upstream_url))
        try:
            await gate.wait()
        finally:
            async with store._lock:
                store._download_tasks.pop(episode_id, None)
                store._retries.pop(episode_id, None)

    monkeypatch.setattr(store, "_download_loop", fake_download_loop)

    await store.need_download(1, "https://cdn.example.com/one.mp3")
    await asyncio.sleep(0)
    await store.need_download(2, "https://cdn.example.com/two.mp3")

    assert started == [(1, "https://cdn.example.com/one.mp3")]
    assert set(store._download_tasks) == {1}

    gate.set()
    await asyncio.gather(*store._download_tasks.values())

    await store.need_download(2, "https://cdn.example.com/two.mp3")
    await asyncio.sleep(0)

    assert started[-1] == (2, "https://cdn.example.com/two.mp3")


@pytest.mark.asyncio
async def test_file_store_drops_cache_warm_when_partial_usage_exhausts_byte_cap(
    tmp_path,
    monkeypatch,
):
    store = PodcastFileStore()
    cache_dir = tmp_path / "file-store"
    cache_dir.mkdir()
    monkeypatch.setattr(store, "_dir", cache_dir)
    monkeypatch.setattr(
        file_store_module.settings,
        "PODCAST_PROXY_CACHE_MAX_BYTES",
        5,
    )
    (cache_dir / "99.partial").write_bytes(b"12345")
    response = _FakeCacheWarmResponse(content_length=1)
    client = _FakeCacheWarmClient(response)
    monkeypatch.setattr(
        file_store_module,
        "build_upstream_client",
        lambda _url: client,
    )

    await store._download_one(1, "https://cdn.example.com/one.mp3")

    assert response.body_consumed is False
    assert response.closed is True
    assert client.closed is True
    assert not (cache_dir / "1.partial").exists()
    assert not (cache_dir / "1.bin").exists()


@pytest.mark.asyncio
async def test_file_store_drops_cache_warm_when_eviction_cannot_make_room(
    tmp_path,
    monkeypatch,
):
    store = PodcastFileStore()
    cache_dir = tmp_path / "file-store"
    cache_dir.mkdir()
    monkeypatch.setattr(store, "_dir", cache_dir)
    response = _FakeCacheWarmResponse(content_length=10)
    client = _FakeCacheWarmClient(response)
    required_bytes = []

    async def fake_evict_lru_locked(required):
        required_bytes.append(required)
        return False

    monkeypatch.setattr(store, "_evict_lru_locked", fake_evict_lru_locked)
    monkeypatch.setattr(
        file_store_module,
        "build_upstream_client",
        lambda _url: client,
    )

    await store._download_one(2, "https://cdn.example.com/two.mp3")

    assert required_bytes == [10]
    assert response.body_consumed is False
    assert response.closed is True
    assert client.closed is True
    assert not (cache_dir / "2.partial").exists()
    assert not (cache_dir / "2.bin").exists()


@pytest.mark.asyncio
async def test_file_store_reserves_in_flight_download_bytes_across_concurrent_warms(
    tmp_path,
    monkeypatch,
):
    store = PodcastFileStore()
    cache_dir = tmp_path / "file-store"
    cache_dir.mkdir()
    monkeypatch.setattr(store, "_dir", cache_dir)
    monkeypatch.setattr(
        file_store_module.settings,
        "PODCAST_PROXY_CACHE_MAX_BYTES",
        10,
    )
    first_response = _BlockingCacheWarmResponse(content=b"123456")
    second_response = _FakeCacheWarmResponse(content_length=6)
    clients = {
        "https://cdn.example.com/one.mp3": _FakeCacheWarmClient(first_response),
        "https://cdn.example.com/two.mp3": _FakeCacheWarmClient(second_response),
    }
    monkeypatch.setattr(
        file_store_module,
        "build_upstream_client",
        lambda url: clients[url],
    )

    first_task = asyncio.create_task(
        store._download_one(1, "https://cdn.example.com/one.mp3")
    )
    try:
        await first_response.body_started.wait()
        second_cached = await store._download_one(2, "https://cdn.example.com/two.mp3")
    finally:
        first_response.release_body.set()

    first_cached = await first_task

    assert first_cached is True
    assert second_cached is False
    assert second_response.body_consumed is False
    assert second_response.closed is True
    assert clients["https://cdn.example.com/two.mp3"].closed is True
    assert (cache_dir / "1.bin").read_bytes() == b"123456"
    assert not (cache_dir / "1.partial").exists()
    assert not (cache_dir / "2.partial").exists()
    assert not (cache_dir / "2.bin").exists()
