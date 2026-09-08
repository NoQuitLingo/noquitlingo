import asyncio
from types import SimpleNamespace

import pytest

from app.services.content.podcast import podcast_artwork_cache_service as service


@pytest.fixture
def artwork_cache(monkeypatch, tmp_path):
    monkeypatch.setattr(service, "content_paths", SimpleNamespace(cover_cache=tmp_path))
    monkeypatch.setattr(
        service, "_build_variant_bytes", lambda data, **_kwargs: b"webp:" + data
    )
    return tmp_path


@pytest.mark.asyncio
async def test_same_url_is_refreshed_after_absolute_validation_age_not_access_time(
    monkeypatch, artwork_cache
):
    clock = [1_000_000.0]
    monkeypatch.setattr(service.time, "time", lambda: clock[0])
    downloads = []

    async def download(url):
        downloads.append(url)
        return f"revision-{len(downloads)}".encode(), "image/jpeg"

    monkeypatch.setattr(service, "download_artwork_bytes", download)
    url = "https://8.8.8.8/unchanged-url.jpg"
    first = await service.get_or_create_podcast_artwork_thumbnail(url)
    clock[0] += service.PODCAST_ARTWORK_REVALIDATE_SECONDS - 1
    hot = await service.get_or_create_podcast_artwork_thumbnail(url)
    assert first == hot
    assert len(downloads) == 1
    clock[0] += 2
    refreshed = await service.get_or_create_podcast_artwork_thumbnail(url)
    assert refreshed == (b"webp:revision-2", "image/webp")
    assert refreshed != first
    assert len(downloads) == 2
    assert service._artwork_validation_is_fresh(
        service._podcast_artwork_cache_path(url)
    )


@pytest.mark.asyncio
async def test_refresh_failure_retains_old_bytes_without_renewing_origin_freshness(
    monkeypatch, artwork_cache
):
    async def download(_url):
        return b"original", "image/jpeg"

    monkeypatch.setattr(service, "download_artwork_bytes", download)
    url = "https://8.8.8.8/temporarily-unavailable.jpg"
    first = await service.get_or_create_podcast_artwork_thumbnail(url)
    stamp = service._podcast_artwork_cache_path(url).with_suffix(".validated")
    stamp.write_text("1", encoding="utf-8")

    async def offline(_url):
        raise TimeoutError("private origin failure")

    monkeypatch.setattr(service, "download_artwork_bytes", offline)
    assert await service.get_or_create_podcast_artwork_thumbnail(url) == first
    assert stamp.read_text(encoding="utf-8") == "1"
    assert not service._artwork_validation_is_fresh(
        service._podcast_artwork_cache_path(url)
    )


@pytest.mark.asyncio
async def test_origin_work_is_bounded_coalesced_and_survives_one_waiter_cancellation(
    monkeypatch, artwork_cache
):
    monkeypatch.setattr(service, "PODCAST_ARTWORK_MAX_ACTIVE_REFRESHES", 2)
    release = asyncio.Event()
    admitted = asyncio.Event()
    downloads = []

    async def download(url):
        downloads.append(url)
        if len(downloads) == 2:
            admitted.set()
        await release.wait()
        return b"raster", "image/jpeg"

    monkeypatch.setattr(service, "download_artwork_bytes", download)
    first = asyncio.create_task(
        service.get_or_create_podcast_artwork_thumbnail("https://8.8.8.8/one.jpg")
    )
    second = asyncio.create_task(
        service.get_or_create_podcast_artwork_thumbnail("https://8.8.8.8/two.jpg")
    )
    try:
        await asyncio.wait_for(admitted.wait(), timeout=2)
        duplicate = asyncio.create_task(
            service.get_or_create_podcast_artwork_thumbnail("https://8.8.8.8/one.jpg")
        )
        with pytest.raises(service.PodcastArtworkBusyError):
            await service.get_or_create_podcast_artwork_thumbnail(
                "https://8.8.8.8/three.jpg"
            )
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        release.set()
        assert await duplicate == await second == (b"webp:raster", "image/webp")
        assert len(downloads) == 2
    finally:
        release.set()
        await asyncio.gather(first, second, return_exceptions=True)


def test_cleanup_removes_orphan_validation_metadata(artwork_cache):
    shard = artwork_cache / "podcast" / "ab"
    shard.mkdir(parents=True)
    orphan = shard / "orphan-thumb.validated"
    retained = shard / "retained-thumb.validated"
    orphan.write_text("1", encoding="utf-8")
    retained.write_text("1", encoding="utf-8")
    retained.with_suffix(".webp").write_bytes(b"image")
    service.cleanup_podcast_artwork_cache(max_age_days=0, max_bytes=100)
    assert not orphan.exists()
    assert retained.exists()
    stats = service.cleanup_podcast_artwork_cache(max_age_days=0, max_bytes=1)
    assert not retained.exists()
    assert not retained.with_suffix(".webp").exists()
    assert stats.deleted_bytes == len(b"image1")
