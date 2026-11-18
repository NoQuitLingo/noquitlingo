from dataclasses import replace
from io import BytesIO
import os
from types import SimpleNamespace

from PIL import Image

from app.services.content.comic import comic_page_variant_service as service
from app.services.content_providers.comic.types import (
    ComicArchiveFingerprint,
    ComicManifest,
    ComicMetadata,
    ComicPageEntry,
)


def _jpeg_bytes(size=(2400, 1600), color="orange") -> bytes:
    output = BytesIO()
    Image.new("RGB", size, color).save(output, format="JPEG", quality=95)
    return output.getvalue()


def _manifest(tmp_path, *, item_id="comic-id") -> ComicManifest:
    archive = tmp_path / "comic.cbz"
    archive.write_bytes(b"archive")
    page = ComicPageEntry(
        index=0,
        entry_name="001.jpg",
        asset_path="pages/0",
        media_type="image/jpeg",
        byte_size=123,
        width=2400,
        height=1600,
    )
    return ComicManifest(
        item_id=item_id,
        filename="comic.cbz",
        title="Comic",
        archive_path=archive,
        fingerprint=ComicArchiveFingerprint(
            resolved_path=str(archive.resolve()),
            size_bytes=archive.stat().st_size,
            modified_ns=archive.stat().st_mtime_ns,
            document_revision="sha256:" + "a" * 64,
        ),
        format="cbz",
        page_count=1,
        pages=(page,),
        cover_asset_path="pages/0",
        metadata=ComicMetadata(),
    )


def test_optimized_comic_page_resizes_reencodes_and_caches(monkeypatch, tmp_path):
    cache_root = tmp_path / "cache"
    monkeypatch.setattr(
        service, "content_paths", SimpleNamespace(comic_page_cache=cache_root)
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True, raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_MAX_WIDTH", 800, raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_FORMAT", "webp", raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_QUALITY", 75, raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_CACHE_ENABLED", True, raising=False
    )
    manifest = _manifest(tmp_path)
    page = manifest.pages[0]
    original = _jpeg_bytes()

    data, media_type = service.get_optimized_comic_page_asset(
        manifest,
        page,
        original,
        "image/jpeg",
    )

    assert media_type == "image/webp"
    assert len(data) < len(original)
    with Image.open(BytesIO(data)) as image:
        assert image.width == 800
    cached_files = list(cache_root.rglob("*.webp"))
    assert len(cached_files) == 1
    assert cached_files[0].read_bytes() == data


def test_optimized_comic_page_cache_groups_pages_under_one_variant_set(
    monkeypatch,
    tmp_path,
):
    cache_root = tmp_path / "cache"
    monkeypatch.setattr(
        service, "content_paths", SimpleNamespace(comic_page_cache=cache_root)
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True, raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_MAX_WIDTH", 800, raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_FORMAT", "webp", raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_QUALITY", 75, raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_CACHE_ENABLED", True, raising=False
    )
    first_manifest = _manifest(tmp_path)
    second_page = ComicPageEntry(
        index=1,
        entry_name="002.jpg",
        asset_path="pages/1",
        media_type="image/jpeg",
        byte_size=123,
        width=2400,
        height=1600,
    )
    manifest = replace(
        first_manifest,
        page_count=2,
        pages=(first_manifest.pages[0], second_page),
    )
    original = _jpeg_bytes()

    service.get_optimized_comic_page_asset(
        manifest,
        manifest.pages[0],
        original,
        "image/jpeg",
    )
    service.get_optimized_comic_page_asset(
        manifest,
        manifest.pages[1],
        original,
        "image/jpeg",
    )

    item_dir = cache_root / "comic" / "comic-id"
    variant_dirs = [path for path in item_dir.iterdir() if path.is_dir()]
    assert len(variant_dirs) == 1
    pages_dir = variant_dirs[0] / "pages"
    assert sorted(path.name for path in pages_dir.iterdir()) == [
        "0000.webp",
        "0001.webp",
    ]


def test_optimized_comic_page_uses_cached_variant_before_reencoding(
    monkeypatch,
    tmp_path,
):
    cache_root = tmp_path / "cache"
    monkeypatch.setattr(
        service, "content_paths", SimpleNamespace(comic_page_cache=cache_root)
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True, raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_MAX_WIDTH", 800, raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_FORMAT", "webp", raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_QUALITY", 75, raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_CACHE_ENABLED", True, raising=False
    )
    manifest = _manifest(tmp_path)
    page = manifest.pages[0]
    original = _jpeg_bytes()
    first, _media_type = service.get_optimized_comic_page_asset(
        manifest,
        page,
        original,
        "image/jpeg",
    )

    monkeypatch.setattr(
        service,
        "_build_optimized_page_bytes",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(AssertionError("cache miss")),
    )

    second, media_type = service.get_optimized_comic_page_asset(
        manifest,
        page,
        original,
        "image/jpeg",
    )

    assert media_type == "image/webp"
    assert second == first


def test_optimized_comic_page_cache_hit_refreshes_mtime(monkeypatch, tmp_path):
    cache_root = tmp_path / "cache"
    monkeypatch.setattr(
        service, "content_paths", SimpleNamespace(comic_page_cache=cache_root)
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True, raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_MAX_WIDTH", 800, raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_FORMAT", "webp", raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_QUALITY", 75, raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_CACHE_ENABLED", True, raising=False
    )
    manifest = _manifest(tmp_path)
    page = manifest.pages[0]
    original = _jpeg_bytes()
    service.get_optimized_comic_page_asset(manifest, page, original, "image/jpeg")
    [cached_path] = list(cache_root.rglob("*.webp"))
    old_timestamp = 1_700_000_000
    os.utime(cached_path, (old_timestamp, old_timestamp))

    service.get_optimized_comic_page_asset(manifest, page, original, "image/jpeg")

    assert cached_path.stat().st_mtime > old_timestamp


def test_optimized_comic_page_disabled_returns_original(monkeypatch, tmp_path):
    cache_root = tmp_path / "cache"
    monkeypatch.setattr(
        service, "content_paths", SimpleNamespace(comic_page_cache=cache_root)
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", False, raising=False
    )
    manifest = _manifest(tmp_path)
    page = manifest.pages[0]
    original = _jpeg_bytes()

    data, media_type = service.get_optimized_comic_page_asset(
        manifest,
        page,
        original,
        "image/jpeg",
    )

    assert data == original
    assert media_type == "image/jpeg"
    assert not cache_root.exists()


def test_optimized_comic_page_supports_jpeg_output(monkeypatch, tmp_path):
    cache_root = tmp_path / "cache"
    monkeypatch.setattr(
        service, "content_paths", SimpleNamespace(comic_page_cache=cache_root)
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True, raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_MAX_WIDTH", 800, raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_FORMAT", "jpeg", raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_QUALITY", 75, raising=False
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_CACHE_ENABLED", True, raising=False
    )
    manifest = _manifest(tmp_path)
    page = manifest.pages[0]
    original = _jpeg_bytes()

    data, media_type = service.get_optimized_comic_page_asset(
        manifest,
        page,
        original,
        "image/jpeg",
    )

    assert media_type == "image/jpeg"
    with Image.open(BytesIO(data)) as image:
        assert image.format == "JPEG"
        assert image.width == 800
    assert len(list(cache_root.rglob("*.jpg"))) == 1


def test_optimized_comic_page_invalid_image_falls_back(monkeypatch, tmp_path):
    cache_root = tmp_path / "cache"
    monkeypatch.setattr(
        service, "content_paths", SimpleNamespace(comic_page_cache=cache_root)
    )
    monkeypatch.setattr(
        service.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True, raising=False
    )
    manifest = _manifest(tmp_path)
    page = manifest.pages[0]

    data, media_type = service.get_optimized_comic_page_asset(
        manifest,
        page,
        b"not an image",
        "image/jpeg",
    )

    assert data == b"not an image"
    assert media_type == "image/jpeg"


def test_cleanup_comic_page_cache_deletes_files_older_than_max_age(
    monkeypatch, tmp_path
):
    cache_root = tmp_path / "cache"
    old_file = cache_root / "comic" / "old.webp"
    fresh_file = cache_root / "comic" / "fresh.webp"
    old_file.parent.mkdir(parents=True)
    old_file.write_bytes(b"old")
    fresh_file.write_bytes(b"fresh")
    now = 1_800_000_000.0
    os.utime(old_file, (now - 40 * 86400, now - 40 * 86400))
    os.utime(fresh_file, (now - 2 * 86400, now - 2 * 86400))
    monkeypatch.setattr(
        service, "content_paths", SimpleNamespace(comic_page_cache=cache_root)
    )

    stats = service.cleanup_comic_page_cache(max_age_days=30, max_bytes=0, now=now)

    assert stats.deleted_files == 1
    assert stats.deleted_bytes == 3
    assert not old_file.exists()
    assert fresh_file.exists()


def test_cleanup_comic_page_cache_prunes_oldest_files_to_size_cap(
    monkeypatch, tmp_path
):
    cache_root = tmp_path / "cache"
    paths = [cache_root / "comic" / f"page-{index}.webp" for index in range(3)]
    paths[0].parent.mkdir(parents=True)
    now = 1_800_000_000.0
    for index, path in enumerate(paths):
        path.write_bytes(bytes([index]) * 10)
        timestamp = now - (3 - index) * 10
        os.utime(path, (timestamp, timestamp))
    monkeypatch.setattr(
        service, "content_paths", SimpleNamespace(comic_page_cache=cache_root)
    )

    stats = service.cleanup_comic_page_cache(max_age_days=0, max_bytes=20, now=now)

    assert stats.deleted_files == 1
    assert stats.deleted_bytes == 10
    assert not paths[0].exists()
    assert paths[1].exists()
    assert paths[2].exists()
    assert stats.retained_bytes == 20


def test_cleanup_comic_page_cache_missing_root_is_noop(monkeypatch, tmp_path):
    cache_root = tmp_path / "missing"
    monkeypatch.setattr(
        service, "content_paths", SimpleNamespace(comic_page_cache=cache_root)
    )

    stats = service.cleanup_comic_page_cache(max_age_days=30, max_bytes=100, now=1.0)

    assert stats.scanned_files == 0
    assert stats.deleted_files == 0
    assert stats.deleted_bytes == 0
