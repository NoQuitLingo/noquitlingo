import pytest

from app.services.content_providers.comic.archive_reader import (
    ComicArchiveError,
    list_zip_pages,
    read_zip_page_bytes,
)
from tests.helpers.comic_fixtures import write_comic_zip_fixture


def test_list_zip_pages_filters_junk_and_natural_sorts(tmp_path):
    archive = write_comic_zip_fixture(
        tmp_path / "comic.cbz",
        {
            "10.jpg": b"ten",
            "2.jpg": b"two",
            "1.jpg": b"one",
            "ComicInfo.xml": b"<ComicInfo />",
            "__MACOSX/1.jpg": b"junk",
            "._2.jpg": b"junk",
            ".hidden/3.jpg": b"junk",
            "notes.txt": b"not image",
        },
    )

    pages = list_zip_pages(archive)

    assert [page.index for page in pages] == [0, 1, 2]
    assert [page.entry_name for page in pages] == ["1.jpg", "2.jpg", "10.jpg"]
    assert [page.asset_path for page in pages] == ["pages/0", "pages/1", "pages/2"]
    assert pages[0].media_type == "image/jpeg"


@pytest.mark.parametrize(
    "entry_name",
    ["../secret.jpg", "/abs.jpg", "C:/abs.jpg", "folder/../../secret.jpg", "folder\\page.jpg"],
)
def test_list_zip_pages_rejects_unsafe_entries(tmp_path, entry_name):
    archive = write_comic_zip_fixture(tmp_path / "bad.cbz", {entry_name: b"bad"})

    with pytest.raises(ComicArchiveError):
        list_zip_pages(archive)


def test_read_zip_page_bytes_reads_by_page_asset_path(tmp_path):
    archive = write_comic_zip_fixture(
        tmp_path / "comic.cbz",
        {"1.jpg": b"one", "2.jpg": b"two"},
    )

    data, media_type = read_zip_page_bytes(archive, "pages/1")

    assert data == b"two"
    assert media_type == "image/jpeg"


def test_read_zip_page_bytes_rejects_invalid_asset_path(tmp_path):
    archive = write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": b"one"})

    with pytest.raises(ComicArchiveError):
        read_zip_page_bytes(archive, "../1.jpg")
