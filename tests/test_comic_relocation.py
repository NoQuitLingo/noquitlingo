"""Retained page order is an independent reviewed oracle, not today's parser sort."""

import hashlib
import json
from zipfile import ZIP_BZIP2, ZIP_DEFLATED

import pytest
from pydantic import ValidationError

from app.services.content.comic.comic_import import (
    ComicImportError,
    load_comic_import_candidate,
)
from app.services.content.comic.comic_relocation import build_comic_relocation_candidate
from app.services.content_providers.comic.archive_reader import ComicArchiveError
from tests.test_comic_import import comic_input
from tests.test_zip_members import read_mapped


def retained_map(path, source, names, *, item_id="stable"):
    path.write_text(
        json.dumps(
            {
                "version": 1,
                "source_id": f"comic:{item_id}:0",
                "document_revision": "sha256:"
                + hashlib.sha256(source.read_bytes()).hexdigest(),
                "pages": names,
            }
        ),
        encoding="utf-8",
    )
    return path


def prepare(source, pages, output, *, filename="legacy.cbz", **overrides):
    return build_comic_relocation_candidate(
        source,
        pages,
        output,
        **{
            "item_id": "stable",
            "filename": filename,
            "title": "Indexed title, not the current archive title",
            "revision": "sha256:" + hashlib.sha256(source.read_bytes()).hexdigest(),
            "page_count": 3,
            "cover_asset_path": "pages/0",
            "comic_metadata": {"reading_direction": "rtl", "series": "Retained series"},
            **overrides,
        },
    )


@pytest.mark.parametrize(
    "kind,method",
    [
        ("zip", ZIP_DEFLATED),
        ("zip", ZIP_BZIP2),
        ("epub", ZIP_DEFLATED),
        ("rar", ZIP_DEFLATED),
    ],
)
def test_retained_map_keeps_approved_order_and_metadata(tmp_path, kind, method):
    source, images = comic_input(tmp_path / "original", kind, method)
    prefix = "EPUB/images/" if kind == "epub" else ""
    names = [prefix + n for n in ("cover.png", "10.png", "2.png")]
    pages = retained_map(tmp_path / "pages.json", source, names)
    before = source.read_bytes(), pages.read_bytes()
    output = tmp_path / "candidate"
    summary = prepare(
        source,
        pages,
        output,
        filename={"epub": "old.epub", "rar": "old.cbr"}.get(kind, "old.cbz"),
    )
    candidate = load_comic_import_candidate(output, summary)
    assert [p.entry_name for p in candidate.pages] == names
    assert candidate.metadata.title == "Indexed title, not the current archive title"
    assert candidate.metadata.comic_metadata.series == "Retained series"
    assert candidate.metadata.comic_metadata.reading_direction == "rtl"
    assert candidate.metadata.cover_asset_path == "pages/0"
    assert [p.roles for p in candidate.pages] == [("cover",), (), ()]
    assert [p.asset_path for p in candidate.pages] == ["pages/0", "pages/1", "pages/2"]
    for page in candidate.pages:
        if page.member is not None:
            assert read_mapped(source, page.member) == images[page.entry_name]
        else:
            assert kind == "rar" or method == ZIP_BZIP2
    assert before == (source.read_bytes(), pages.read_bytes())
    assert not list(output.glob("page-*"))


@pytest.mark.parametrize(
    "change",
    [
        "duplicate",
        "unknown",
        "missing",
        "source",
        "revision",
        "unsafe",
        "version",
        "cover",
        "count",
    ],
)
def test_inconsistent_reviewed_map_refuses_without_touching_inputs(tmp_path, change):
    source, _ = comic_input(tmp_path / "original")
    pages = retained_map(
        tmp_path / "pages.json", source, ["cover.png", "10.png", "2.png"]
    )
    raw = json.loads(pages.read_text())
    options = {}
    if change == "duplicate":
        raw["pages"][1] = "cover.png"
    elif change == "unknown":
        raw["pages"][1] = "not-retained.png"
    elif change == "missing":
        raw["pages"].pop()
    elif change == "source":
        raw["source_id"] = "comic:foreign:0"
    elif change == "revision":
        raw["document_revision"] = "sha256:" + "a" * 64
    elif change == "unsafe":
        raw["pages"][1] = "../escape.png"
    elif change == "version":
        raw["version"] = 2
    elif change == "cover":
        options["cover_asset_path"] = "pages/1"
    else:
        options["page_count"] = 4
    pages.write_text(json.dumps(raw))
    before = source.read_bytes(), pages.read_bytes()
    output = tmp_path / "candidate"
    with pytest.raises((ComicImportError, ValidationError, ComicArchiveError)):
        prepare(source, pages, output, **options)
    assert not output.exists()
    assert before == (source.read_bytes(), pages.read_bytes())


def test_existing_output_is_not_removed(tmp_path):
    source, _ = comic_input(tmp_path / "original")
    pages = retained_map(
        tmp_path / "pages.json", source, ["cover.png", "10.png", "2.png"]
    )
    output = tmp_path / "candidate"
    output.mkdir()
    (output / "unrelated").write_bytes(b"keep")
    with pytest.raises(FileExistsError):
        prepare(source, pages, output)
    assert (output / "unrelated").read_bytes() == b"keep"
