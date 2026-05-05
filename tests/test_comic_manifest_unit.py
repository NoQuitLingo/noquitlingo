from io import BytesIO

from PIL import Image

import pytest

from app.services.content_providers.comic.archive_reader import ComicArchiveError
from app.services.content_providers.comic.manifest import build_comic_manifest
from tests.helpers.comic_fixtures import write_comic_zip_fixture


def _png(width: int, height: int) -> bytes:
    image = Image.new("RGB", (width, height), color="white")
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def test_build_comic_manifest_uses_comic_info_title_and_cover_role(tmp_path):
    archive = write_comic_zip_fixture(
        tmp_path / "sample.cbz",
        {
            "002.jpg": b"two",
            "cover.jpg": b"cover",
            "ComicInfo.xml": b"<ComicInfo><Title>Comic Title</Title><Manga>YesAndRightToLeft</Manga></ComicInfo>",
        },
    )

    manifest = build_comic_manifest(
        archive_path=archive,
        filename="sample.cbz",
        item_id="id",
    )

    assert manifest.title == "Comic Title"
    assert manifest.page_count == 2
    assert manifest.cover_asset_path == "pages/1"
    assert manifest.pages[1].entry_name == "cover.jpg"
    assert "cover" in manifest.pages[1].roles
    assert manifest.metadata.reading_direction == "rtl"


def test_build_comic_manifest_falls_back_to_archive_stem_and_first_page(tmp_path):
    archive = write_comic_zip_fixture(
        tmp_path / "fallback.cbz",
        {"2.jpg": b"two", "10.jpg": b"ten"},
    )

    manifest = build_comic_manifest(
        archive_path=archive,
        filename="fallback.cbz",
        item_id="id",
    )

    assert manifest.title == "fallback"
    assert manifest.cover_asset_path == "pages/0"
    assert manifest.pages[0].entry_name == "2.jpg"


def test_build_comic_manifest_includes_page_dimensions(tmp_path):
    image_bytes = _png(320, 480)
    archive = write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.png": image_bytes})

    manifest = build_comic_manifest(archive_path=archive, filename="comic.cbz", item_id="id")

    assert manifest.pages[0].width == 320
    assert manifest.pages[0].height == 480


def test_build_comic_manifest_selects_cover_without_reordering_pages(tmp_path):
    archive = write_comic_zip_fixture(
        tmp_path / "comic.cbz",
        {"001.jpg": b"one", "folder.jpg": b"folder"},
    )

    manifest = build_comic_manifest(archive_path=archive, filename="comic.cbz", item_id="id")

    assert [page.entry_name for page in manifest.pages] == ["001.jpg", "folder.jpg"]
    assert manifest.cover_asset_path == "pages/1"
    assert manifest.pages[1].roles == ("cover",)


def test_build_comic_manifest_rejects_archives_without_supported_pages(tmp_path):
    archive = write_comic_zip_fixture(
        tmp_path / "empty.cbz",
        {"ComicInfo.xml": b"<ComicInfo><Title>Empty</Title></ComicInfo>"},
    )

    with pytest.raises(ComicArchiveError):
        build_comic_manifest(archive_path=archive, filename="empty.cbz", item_id="id")
