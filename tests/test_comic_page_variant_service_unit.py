from io import BytesIO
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
        ),
        format="cbz",
        page_count=1,
        pages=(page,),
        cover_asset_path="pages/0",
        metadata=ComicMetadata(),
    )


def test_optimized_comic_page_resizes_reencodes_and_caches(monkeypatch, tmp_path):
    cache_root = tmp_path / "cache"
    monkeypatch.setattr(service, "content_paths", SimpleNamespace(comic_page_cache=cache_root))
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True, raising=False)
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_MAX_WIDTH", 800, raising=False)
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_FORMAT", "webp", raising=False)
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_QUALITY", 75, raising=False)
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_CACHE_ENABLED", True, raising=False)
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


def test_optimized_comic_page_uses_cached_variant_before_reencoding(
    monkeypatch,
    tmp_path,
):
    cache_root = tmp_path / "cache"
    monkeypatch.setattr(service, "content_paths", SimpleNamespace(comic_page_cache=cache_root))
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True, raising=False)
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_MAX_WIDTH", 800, raising=False)
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_FORMAT", "webp", raising=False)
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_QUALITY", 75, raising=False)
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_CACHE_ENABLED", True, raising=False)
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


def test_optimized_comic_page_disabled_returns_original(monkeypatch, tmp_path):
    cache_root = tmp_path / "cache"
    monkeypatch.setattr(service, "content_paths", SimpleNamespace(comic_page_cache=cache_root))
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", False, raising=False)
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
    monkeypatch.setattr(service, "content_paths", SimpleNamespace(comic_page_cache=cache_root))
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True, raising=False)
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_MAX_WIDTH", 800, raising=False)
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_FORMAT", "jpeg", raising=False)
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_QUALITY", 75, raising=False)
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_CACHE_ENABLED", True, raising=False)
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
    monkeypatch.setattr(service, "content_paths", SimpleNamespace(comic_page_cache=cache_root))
    monkeypatch.setattr(service.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True, raising=False)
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
