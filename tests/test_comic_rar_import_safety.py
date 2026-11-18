"""Selected RAR pages must be literal original bytes, not tool selectors."""

import pytest

from app.services.content_providers.comic.archive_reader import (
    ComicArchiveError,
    list_rar_pages,
    read_rar_page_bytes,
)
from app.services.content_providers.comic.archive_tool import (
    ArchiveToolConfig,
    resolve_archive_tool,
)
from tests.helpers.comic_fixtures import (
    write_stored_rar_fixture,
    write_stored_rar5_fixture,
)
from tests.test_comic_archive_reader_unit import FakeRunner


@pytest.mark.parametrize(
    "extra",
    [
        "Encrypted = +",
        "Symbolic Link = ../private",
        "Hard Link = ../private",
        "Size = -1",
        "\nPath = page.png\nFolder = -\nSize = 10",
    ],
)
def test_rar_directory_rejects_ambiguous_encrypted_linked_and_negative_size_pages(
    tmp_path, extra
):
    runner = FakeRunner(
        text_output=f"Path = page.png\nFolder = -\nSize = 10\n{extra}\n"
    )
    with pytest.raises(ComicArchiveError):
        list_rar_pages(tmp_path / "archive.cbr", tool_command="7z", runner=runner)


@pytest.mark.parametrize(
    "writer",
    [write_stored_rar_fixture, write_stored_rar5_fixture],
    ids=["rar4", "rar5"],
)
def test_real_rar_extract_treats_wildcards_and_leading_dashes_as_literal_entry_names(
    tmp_path, writer
):
    tool = resolve_archive_tool(ArchiveToolConfig())
    if tool is None:
        pytest.skip("Real 7-Zip RAR test needs the runtime archive tool")
    entries = {
        "page*.png": b"exact star",
        "page1.png": b"not star",
        "-switch.png": b"literal dash",
    }
    archive = writer(tmp_path / "archive.cbr", entries)
    for name, expected in entries.items():
        data, media_type = read_rar_page_bytes(archive, name, tool_command=tool.command)
        assert data == expected and media_type == "image/png"


@pytest.mark.parametrize(
    "writer",
    [write_stored_rar_fixture, write_stored_rar5_fixture],
    ids=["rar4", "rar5"],
)
def test_real_rar_corrupt_original_fails_7zip_crc_validation(tmp_path, writer):
    tool = resolve_archive_tool(ArchiveToolConfig())
    if tool is None:
        pytest.skip("Real 7-Zip RAR test needs the runtime archive tool")
    archive = writer(tmp_path / "archive.cbr", {"page.png": b"original bytes"})
    archive.write_bytes(
        archive.read_bytes().replace(b"original bytes", b"changed! bytes")
    )
    with pytest.raises(ComicArchiveError):
        read_rar_page_bytes(archive, "page.png", tool_command=tool.command)


def test_real_rar5_lists_and_extracts_utf8_names_with_multibyte_sizes(tmp_path):
    tool = resolve_archive_tool(ArchiveToolConfig())
    if tool is None:
        pytest.skip("Real 7-Zip RAR5 test needs the runtime archive tool")
    # Exercise multi-byte header/name sizes and three-byte payload-size vints.
    prefix = "日本語/" + "頁" * 48
    entries = {
        f"{prefix}10.png": b"large utf8 page" * 1200,
        f"{prefix}2.png": b"small utf8 page",
    }
    archive = write_stored_rar5_fixture(tmp_path / "unicode.cbr", entries)
    pages = list_rar_pages(archive, tool_command=tool.command)
    assert [page.entry_name for page in pages] == [f"{prefix}2.png", f"{prefix}10.png"]
    for page in pages:
        expected = entries[page.entry_name]
        assert page.byte_size == len(expected)
        data, media_type = read_rar_page_bytes(
            archive, page.entry_name, tool_command=tool.command
        )
        assert data == expected and media_type == "image/png"
