from dataclasses import replace
from functools import partial
import hashlib
from io import BytesIO
import json
import pickle
from zipfile import ZIP_BZIP2, ZIP_DEFLATED, ZIP_LZMA, ZIP_STORED, ZipFile

from PIL import Image
import pytest

from app.services.content.comic import comic_import as importer
from app.services.content.core.zip_members import ZipMemberError
from app.services.content_providers.comic.archive_reader import ComicArchiveError
from app.services.content_providers.comic.archive_tool import (
    ArchiveToolConfig,
    resolve_archive_tool,
)
from app.services.content_providers.comic.library_repository import (
    ComicLibraryRepository,
)
from app.services.core.process_isolation import run_in_fresh_process
from tests.helpers.comic_fixtures import write_stored_rar_fixture
from tests.test_epub_comic_adapter_unit import _write_epub
from tests.test_zip_members import read_mapped


def image_bytes(color="red"):
    output = BytesIO()
    Image.new("RGB", (42, 30), color).save(output, format="PNG")
    return output.getvalue()


def comic_input(path, kind="zip", method=ZIP_DEFLATED):
    entries = {
        "10.png": image_bytes("green"),
        "2.png": image_bytes("blue"),
        "cover.png": image_bytes(),
    }
    if kind == "rar":
        return write_stored_rar_fixture(path, entries), entries
    if kind == "epub":
        _write_epub(
            path,
            body_items={
                f"page{i}.xhtml": f'<html><body><img src="../images/{name}"/></body></html>'
                for i, name in enumerate(entries)
            },
            images={f"images/{name}": data for name, data in entries.items()},
        )
        return path, {f"EPUB/images/{name}": data for name, data in entries.items()}
    with ZipFile(path, "w", compression=method) as archive:
        for name, data in entries.items():
            archive.writestr(name, data)
        archive.writestr(
            "ComicInfo.xml",
            b"<ComicInfo><Title>Known title</Title><Manga>YesAndRightToLeft</Manga></ComicInfo>",
        )
    return path, entries


@pytest.mark.parametrize("format_name", ["cbz", "zip", "cbr", "rar", "epub"])
@pytest.mark.parametrize("method", [ZIP_STORED, ZIP_DEFLATED, ZIP_BZIP2, ZIP_LZMA])
def test_candidate_preserves_order_identity_metadata_without_eager_page_copies(
    tmp_path, monkeypatch, format_name, method
):
    # ZIP bytes under CBR/RAR names retain the existing accepted-container behavior.
    source, entries = comic_input(
        tmp_path / "input.upload", "epub" if format_name == "epub" else "zip", method
    )

    def forbidden(*args, **kwargs):
        raise AssertionError("targeted comic preparation scanned a library")

    monkeypatch.setattr(ComicLibraryRepository, "get_manifest_for_item", forbidden)
    monkeypatch.setattr(ComicLibraryRepository, "list_books", forbidden)
    output = tmp_path / "candidate"
    summary = importer.build_comic_import_candidate(
        source, output, item_id="stable-id", filename=f"stable.{format_name}"
    )
    assert len(pickle.dumps(summary)) < 1024
    assert {p.name for p in output.iterdir()} == {
        importer.COMIC_CANDIDATE_NAME,
        "cover-thumb.webp",
        "cover-large.webp",
    }
    candidate = importer.load_comic_import_candidate(output, summary)
    for key, image in candidate.metadata.cover_variants.images():
        payload = (output / f"{key}.webp").read_bytes()
        assert image.sha256 == hashlib.sha256(payload).hexdigest()
        assert image.size_bytes == len(payload)
        assert payload not in entries.values()  # No extracted-original copy.
    assert candidate.metadata.source_id == "comic:stable-id:0"
    assert (
        candidate.metadata.revision
        == "sha256:" + hashlib.sha256(source.read_bytes()).hexdigest()
    )
    assert candidate.metadata.format == format_name
    assert [p.asset_path for p in candidate.pages] == ["pages/0", "pages/1", "pages/2"]
    expected = (
        list(entries) if format_name == "epub" else ["2.png", "10.png", "cover.png"]
    )
    assert [p.entry_name for p in candidate.pages] == expected
    assert candidate.metadata.cover_asset_path == "pages/2"
    for page in candidate.pages:
        assert page.byte_size == len(entries[page.entry_name])
        if method in {ZIP_STORED, ZIP_DEFLATED} or format_name == "epub":
            assert read_mapped(source, page.member) == entries[page.entry_name]
        else:
            assert page.member is None
    if format_name != "epub":
        assert candidate.metadata.title == "Known title"
        assert candidate.metadata.comic_metadata.reading_direction == "rtl"
        assert {(p.width, p.height) for p in candidate.pages} == {(42, 30)}
    assert str(tmp_path) not in (output / importer.COMIC_CANDIDATE_NAME).read_text(
        encoding="utf-8"
    )


@pytest.mark.asyncio
async def test_candidate_runs_in_actual_bounded_fresh_process(tmp_path):
    source, _ = comic_input(tmp_path / "input.upload", "epub")
    summary = await run_in_fresh_process(
        partial(
            importer.build_comic_import_candidate,
            item_id="stable",
            filename="stable.epub",
        ),
        source,
        tmp_path / "candidate",
        timeout_seconds=30,
        max_rss_bytes=512 * 1024 * 1024,
    )
    assert summary.page_count == 3
    assert (
        importer.load_comic_import_candidate(tmp_path / "candidate", summary).container
        == "zip"
    )


@pytest.mark.parametrize(
    "corruption",
    ["summary", "body", "count", "order", "cover", "extent", "entry", "path"],
)
def test_candidate_directory_rejects_mutated_or_inconsistent_mappings(
    tmp_path, corruption
):
    source, _ = comic_input(tmp_path / "input.upload")
    output = tmp_path / "candidate"
    summary = importer.build_comic_import_candidate(
        source, output, item_id="stable", filename="stable.cbz"
    )
    path = output / importer.COMIC_CANDIDATE_NAME
    raw = json.loads(path.read_bytes())
    if corruption == "summary":
        summary = replace(summary, item_id="other")
    elif corruption == "body":
        path.write_bytes(path.read_bytes() + b" ")
    else:
        if corruption == "count":
            raw["metadata"]["page_count"] += 1
        elif corruption == "order":
            raw["pages"][0]["index"] = 1
        elif corruption == "cover":
            raw["metadata"]["cover_asset_path"] = "pages/0"
        elif corruption == "extent":
            raw["pages"][0]["member"]["offset"] = raw["metadata"]["source_size"]
        elif corruption == "entry":
            raw["pages"][0]["entry_name"] = "../secret"
        else:
            raw["pages"][0]["asset_path"] = "pages/00"
        encoded = json.dumps(raw).encode()
        path.write_bytes(encoded)
        summary = replace(
            summary,
            candidate_size=len(encoded),
            candidate_sha256=hashlib.sha256(encoded).hexdigest(),
        )
    with pytest.raises(importer.ComicImportError):
        importer.load_comic_import_candidate(output, summary)


@pytest.mark.parametrize(
    "kind",
    ["unsafe", "encrypted", "too_many", "too_large", "wrong_domain", "wrong_format"],
)
def test_preflight_limits_and_domain_checks_preserve_input_and_clean_owned_workspace(
    tmp_path, monkeypatch, kind
):
    source, _ = comic_input(tmp_path / "input.upload")
    filename = "stable.cbz"
    if kind == "unsafe":
        with ZipFile(source, "a") as archive:
            archive.writestr("../not-even-a-page", b"bad")
    elif kind == "encrypted":
        data = bytearray(source.read_bytes())
        data[data.index(b"PK\x01\x02") + 8] |= 1
        source.write_bytes(data)
    elif kind == "too_many":
        monkeypatch.setattr(importer.settings, "COMIC_ARCHIVE_MAX_PAGES", 2)
    elif kind == "too_large":
        monkeypatch.setattr(importer.settings, "COMIC_ARCHIVE_MAX_PAGE_BYTES", 2)
    elif kind == "wrong_domain":
        _write_epub(
            source,
            body_items={"chapter.xhtml": "<html><body>Prose only</body></html>"},
            images={},
            layout="reflowable",
        )
        filename = "prose.epub"
    else:
        source.write_bytes(b"7z\xbc\xaf\x27\x1cnot a RAR")
        filename = "misleading.cbr"
    output = tmp_path / "candidate"
    with pytest.raises((importer.ComicImportError, ZipMemberError, ComicArchiveError)):
        importer.build_comic_import_candidate(
            source, output, item_id="stable", filename=filename
        )
    assert source.exists() and not output.exists()


def test_real_rar_listing_and_bounded_original_extraction(tmp_path):
    if resolve_archive_tool(ArchiveToolConfig()) is None:
        pytest.skip(
            "7-Zip runtime unavailable; real RAR qualification required separately"
        )
    source, entries = comic_input(tmp_path / "input.upload", "rar")
    output = tmp_path / "candidate"
    summary = importer.build_comic_import_candidate(
        source, output, item_id="stable", filename="stable.cbr"
    )
    candidate = importer.load_comic_import_candidate(output, summary)
    assert candidate.container == "rar"
    for page in candidate.pages:
        assert page.member is None
        prepared = importer._prepare_page(source, output, candidate, page)
        try:
            assert prepared.path.read_bytes() == entries[page.entry_name]
            assert prepared.dimensions == (42, 30)
        finally:
            prepared.close()
    assert {p.name for p in output.iterdir()} == {
        importer.COMIC_CANDIDATE_NAME,
        "cover-thumb.webp",
        "cover-large.webp",
    }


def test_changed_source_and_foreign_directory_are_not_silently_reused(
    tmp_path, monkeypatch
):
    source, _ = comic_input(tmp_path / "input.upload")
    output = tmp_path / "candidate"
    qualify = importer.ZipMemberArchive.qualify

    def mutate(archive, name):
        result = qualify(archive, name)
        with source.open("ab") as stream:
            stream.write(b"replaced")
        return result

    monkeypatch.setattr(importer.ZipMemberArchive, "qualify", mutate)
    with pytest.raises(importer.ComicImportError, match="content.source_changed"):
        importer.build_comic_import_candidate(
            source, output, item_id="stable", filename="stable.cbz"
        )
    assert not output.exists() and source.exists()
    output.mkdir()
    (output / "keep").write_bytes(b"unrelated")
    with pytest.raises(FileExistsError):
        importer.build_comic_import_candidate(
            source, output, item_id="stable", filename="stable.cbz"
        )
    assert (output / "keep").read_bytes() == b"unrelated"
