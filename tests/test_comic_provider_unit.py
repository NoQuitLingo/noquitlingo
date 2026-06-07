import pytest
from PIL import Image

from app.models.content.content_schemas import SourceType
from app.services.content.comic import comic_page_variant_service
from app.services.content.core.content_service import ContentService
from app.services.content_providers.comic.archive_tool import ResolvedArchiveTool
from app.services.content_providers.comic.provider import ComicProvider
from app.services.content_providers.comic.types import ComicPageEntry
from tests.helpers.comic_fixtures import write_comic_zip_fixture


def _jpeg_bytes(size=(2400, 1600), color="orange") -> bytes:
    from io import BytesIO

    output = BytesIO()
    Image.new("RGB", size, color).save(output, format="JPEG", quality=95)
    return output.getvalue()


@pytest.mark.asyncio
async def test_comic_provider_fetches_single_archive_bundle(tmp_path):
    write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": b"one"})
    provider = ComicProvider(main_dir=tmp_path, local_dir=tmp_path / "local")
    item = provider.list_books()[0]

    bundle = await provider.fetch(filename=item["filename"], unit_index=0)

    assert bundle.source_type == SourceType.COMIC
    assert bundle.metadata["page_count"] == 1


@pytest.mark.asyncio
async def test_comic_provider_fetch_uses_supplied_item_id_without_hashing_archive(
    monkeypatch,
    tmp_path,
):
    write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": b"one"})
    provider = ComicProvider(main_dir=tmp_path, local_dir=tmp_path / "local")
    monkeypatch.setattr(
        provider.repository,
        "compute_book_id",
        lambda _path: (_ for _ in ()).throw(
            AssertionError("indexed comic fetch must not hash archive")
        ),
    )

    bundle = await provider.fetch(
        filename="comic.cbz",
        unit_index=0,
        item_id="stable-id",
    )

    assert bundle.id == "comic:stable-id:0"
    assert bundle.metadata["page_count"] == 1


def test_comic_provider_serves_page_asset(tmp_path):
    write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": b"one"})
    provider = ComicProvider(main_dir=tmp_path, local_dir=tmp_path / "local")
    item = provider.list_books()[0]

    data, media_type = provider.get_image(item["filename"], "pages/0")

    assert data == b"one"
    assert media_type == "image/jpeg"


def test_comic_provider_serves_configured_optimized_page(
    monkeypatch,
    tmp_path,
):
    from io import BytesIO
    from types import SimpleNamespace

    write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": _jpeg_bytes()})
    monkeypatch.setattr(
        comic_page_variant_service,
        "content_paths",
        SimpleNamespace(comic_page_cache=tmp_path / "cache"),
    )
    monkeypatch.setattr(
        comic_page_variant_service.settings,
        "COMIC_PAGE_OPTIMIZATION_ENABLED",
        True,
        raising=False,
    )
    monkeypatch.setattr(
        comic_page_variant_service.settings,
        "COMIC_PAGE_OPTIMIZATION_MAX_WIDTH",
        800,
        raising=False,
    )
    monkeypatch.setattr(
        comic_page_variant_service.settings,
        "COMIC_PAGE_OPTIMIZATION_FORMAT",
        "webp",
        raising=False,
    )
    monkeypatch.setattr(
        comic_page_variant_service.settings,
        "COMIC_PAGE_OPTIMIZATION_QUALITY",
        75,
        raising=False,
    )
    provider = ComicProvider(main_dir=tmp_path, local_dir=tmp_path / "local")
    item = provider.list_books()[0]

    data, media_type = provider.get_image(
        item["filename"],
        "pages/0",
        item_id=item["id"],
    )

    assert media_type == "image/webp"
    with Image.open(BytesIO(data)) as image:
        assert image.width == 800


def test_comic_provider_get_image_uses_supplied_item_id_without_hashing_archive(
    monkeypatch,
    tmp_path,
):
    write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": b"one"})
    provider = ComicProvider(main_dir=tmp_path, local_dir=tmp_path / "local")
    monkeypatch.setattr(
        provider.repository,
        "compute_book_id",
        lambda _path: (_ for _ in ()).throw(
            AssertionError("indexed comic asset must not hash archive")
        ),
    )

    data, media_type = provider.get_image(
        "comic.cbz",
        "pages/0",
        item_id="stable-id",
    )

    assert data == b"one"
    assert media_type == "image/jpeg"


def test_comic_provider_serves_rar_page_asset(monkeypatch, tmp_path):
    (tmp_path / "comic.cbr").write_bytes(b"rar")
    monkeypatch.setattr(
        "app.services.content_providers.comic.library_repository.resolve_archive_tool",
        lambda config: ResolvedArchiveTool("7z", "explicit", "7z"),
    )
    monkeypatch.setattr(
        "app.services.content_providers.comic.provider.resolve_archive_tool",
        lambda config: ResolvedArchiveTool("7z", "explicit", "7z"),
    )
    monkeypatch.setattr(
        "app.services.content_providers.comic.library_repository.list_rar_pages",
        lambda *args, **kwargs: [
            ComicPageEntry(0, "1.jpg", "pages/0", "image/jpeg", 10),
        ],
    )
    monkeypatch.setattr(
        "app.services.content_providers.comic.library_repository.generate_comic_cover_metadata",
        lambda manifest: None,
    )
    monkeypatch.setattr(
        "app.services.content_providers.comic.provider.read_rar_page_bytes",
        lambda *args, **kwargs: (b"one", "image/jpeg"),
    )
    provider = ComicProvider(main_dir=tmp_path, local_dir=tmp_path / "local")
    item = provider.list_books()[0]

    data, media_type = provider.get_image(item["filename"], "pages/0")

    assert data == b"one"
    assert media_type == "image/jpeg"


def test_comic_provider_catalog_includes_manifest_metadata_and_thumbnail(tmp_path):
    write_comic_zip_fixture(
        tmp_path / "comic.cbz",
        {
            "cover.jpg": b"cover",
            "2.jpg": b"two",
            "ComicInfo.xml": b"<ComicInfo><Title>Comic Title</Title></ComicInfo>",
        },
    )
    provider = ComicProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    item = provider.list_books()[0]

    assert item["title"] == "Comic Title"
    assert item["page_count"] == 2
    assert item["cover_asset_path"] == "pages/1"
    assert item["thumbnail_url"].startswith("/api/content/asset?source_id=comic:")
    assert item["metadata"]["title"] == "Comic Title"


def test_content_service_registers_comic_provider():
    service = ContentService()

    assert service.get_provider(SourceType.COMIC).source_type == SourceType.COMIC
