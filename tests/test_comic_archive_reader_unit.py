import pytest

from app.services.content_providers.comic.archive_reader import (
    ComicArchiveError,
    SevenZipArchiveRunner,
    list_rar_pages,
    list_zip_pages,
    read_rar_page_bytes,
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
    [
        "../secret.jpg",
        "/abs.jpg",
        "C:/abs.jpg",
        "folder/../../secret.jpg",
        "folder\\page.jpg",
    ],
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


class FakeRunner(SevenZipArchiveRunner):
    def __init__(
        self, text_output: str | None = None, byte_output: bytes = b"image-bytes"
    ):
        self.calls = []
        self.text_output = (
            text_output
            or """
Path = cover.jpg
Folder = -
Size = 10

Path = pages/002.png
Folder = -
Size = 20

Path = ../bad.jpg
Folder = -
Size = 30
"""
        )
        self.byte_output = byte_output

    def run_text(self, args, *, timeout_seconds, max_output_bytes):
        self.calls.append(args)
        return self.text_output

    def run_bytes(self, args, *, timeout_seconds, max_output_bytes):
        self.calls.append(args)
        return self.byte_output


def test_list_rar_pages_filters_and_natural_sorts(tmp_path):
    archive = tmp_path / "book.cbr"
    archive.write_bytes(b"rar")

    pages = list_rar_pages(
        archive,
        tool_command="7z",
        runner=FakeRunner(),
        timeout_seconds=5,
    )

    assert [page.entry_name for page in pages] == ["cover.jpg", "pages/002.png"]
    assert [page.asset_path for page in pages] == ["pages/0", "pages/1"]


def test_rar_native_listing_normalizes_separators_and_requests_utf8(tmp_path):
    archive = tmp_path / "book.cbr"
    runner = FakeRunner(
        text_output="Path = 漫画\\10.png\nFolder = -\nSize = 20\n\n"
        "Path = 漫画/2.png\nFolder = -\nSize = 10\n"
    )
    pages = list_rar_pages(archive, tool_command="7z", runner=runner)
    assert [page.entry_name for page in pages] == ["漫画/2.png", "漫画/10.png"]
    assert runner.calls == [["7z", "l", "-slt", "-sccUTF-8", "--", str(archive)]]


@pytest.mark.parametrize(
    "entry_name",
    [
        r"..\secret.png",
        r"C:\abs.png",
        r"\abs.png",
        r"\\host\share.png",
        r"a\..\..\bad.png",
    ],
)
def test_rar_native_separators_cannot_bypass_path_filter(tmp_path, entry_name):
    runner = FakeRunner(text_output=f"Path = {entry_name}\nFolder = -\nSize = 10\n")
    assert list_rar_pages(tmp_path / "book.cbr", tool_command="7z", runner=runner) == []


def test_rar_native_separator_aliases_remain_ambiguous(tmp_path):
    runner = FakeRunner(
        text_output="Path = pages\\2.png\nFolder = -\nSize = 10\n\n"
        "Path = pages/2.png\nFolder = -\nSize = 10\n"
    )
    with pytest.raises(ComicArchiveError):
        list_rar_pages(tmp_path / "book.cbr", tool_command="7z", runner=runner)


def test_read_rar_page_bytes_extracts_selected_entry(tmp_path):
    archive = tmp_path / "book.cbr"
    archive.write_bytes(b"rar")
    runner = FakeRunner()

    data, media_type = read_rar_page_bytes(
        archive,
        "pages/002.png",
        tool_command="7z",
        runner=runner,
        timeout_seconds=5,
        max_page_bytes=1024,
    )

    assert data == b"image-bytes"
    assert media_type == "image/png"
    assert runner.calls[-1] == [
        "7z",
        "x",
        "-so",
        "-spd",
        "--",
        str(archive),
        "pages/002.png",
    ]


def test_read_rar_page_bytes_rejects_unsafe_entry(tmp_path):
    archive = tmp_path / "book.cbr"
    archive.write_bytes(b"rar")

    with pytest.raises(ComicArchiveError):
        read_rar_page_bytes(
            archive,
            "../bad.jpg",
            tool_command="7z",
            runner=FakeRunner(),
            timeout_seconds=5,
            max_page_bytes=1024,
        )
