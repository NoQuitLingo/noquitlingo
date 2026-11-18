from fractions import Fraction
from zipfile import ZipFile

import pytest

from app.services.content_providers.epub.import_memory import (
    should_spill_import_documents,
)


@pytest.mark.parametrize(
    ("size", "spill"),
    [(25_739, True), (25_740, False), (2_276_778, False), (2_276_779, True)],
)
def test_fixed_budget_boundaries_match_calibrated_rule(tmp_path, size, spill):
    path = tmp_path / "book.epub"
    with ZipFile(path, "w") as archive:
        archive.writestr("chapter.xhtml", b"x" * size)
    estimate = Fraction(3, 2) * (
        128 * 1024**2 + Fraction(361_582_592, 3_680_185) * size
    )
    expected = not (25_740 <= size <= 45_508_123 and estimate <= 512 * 1024**2)
    assert expected is spill
    assert should_spill_import_documents(path) is spill


def test_metadata_matches_all_markup_suffixes_without_inflating_members(
    tmp_path, monkeypatch
):
    path = tmp_path / "book.epub"
    with ZipFile(path, "w") as archive:
        for name, size in (
            ("one.HTML", 5_000),
            ("two.htm", 5_000),
            ("three.xhtml", 5_000),
            ("META-INF/container.XML", 10_740),
        ):
            archive.writestr(name, b"x" * size)

    def no_inflation(*args, **kwargs):
        raise AssertionError("memory selection must not read member contents")

    monkeypatch.setattr(ZipFile, "open", no_inflation)
    assert should_spill_import_documents(path) is False


def test_nonmarkup_and_directory_entries_do_not_count(tmp_path):
    path = tmp_path / "book.epub"
    with ZipFile(path, "w") as archive:
        archive.writestr("chapter.xhtml", b"x" * 2_276_778)
        for name in ("book.opf", "toc.ncx", "style.css", "image.svg", "dir.xml/"):
            archive.writestr(name, b"x")
    assert should_spill_import_documents(path) is False


@pytest.mark.parametrize("contents", [None, b"not a ZIP archive"])
def test_unavailable_metadata_conservatively_spills(tmp_path, contents):
    path = tmp_path / "book.epub"
    if contents is not None:
        path.write_bytes(contents)
    assert should_spill_import_documents(path) is True
