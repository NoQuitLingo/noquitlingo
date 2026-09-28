from dataclasses import replace
from functools import partial
import hashlib
import json
import pickle

import pytest
from pypdf import PdfWriter
from pypdf.generic import ArrayObject, NameObject

from app.services.content.reading import pdf_import as importer
from app.services.content_providers.pdf import provider as provider_module
from app.services.content_providers.pdf.page_tree_policy import (
    inspect_verified_pdf_page_tree,
)
from app.services.core.process_isolation import run_in_fresh_process
from tests.test_pdf_page_tree_policy import _flat_pdf_writer, _nested_pdf_writer, _write


def pdf_input(path, shape="flat"):
    writer = _flat_pdf_writer() if shape != "nested" else _nested_pdf_writer()[0]
    if shape == "unqualified":
        root = writer._pages.get_object()
        # PDFium can still display the duplicate page; never fabricate a fast-path proof.
        leaf = root.raw_get("/Kids")[0]
        root[NameObject("/Kids")] = ArrayObject([leaf, leaf, leaf])
    _write(writer, path)
    return path


@pytest.mark.parametrize("shape", ["flat", "nested", "unqualified"])
def test_pdf_candidate_uses_exact_input_and_real_attestation_without_copy_or_discovery(
    tmp_path, monkeypatch, shape
):
    source = pdf_input(tmp_path / "input.upload", shape)
    expected_policy = inspect_verified_pdf_page_tree(
        source, expected_page_count=4 if shape == "nested" else 3
    )

    def forbidden(*args, **kwargs):
        raise AssertionError("targeted import scanned or made another PDF snapshot")

    monkeypatch.setattr(provider_module.PdfProvider, "_resolve_pdf_path", forbidden)
    monkeypatch.setattr(provider_module.PdfProvider, "list_books", forbidden)
    monkeypatch.setattr(provider_module, "acquire_verified_pdf_snapshot", forbidden)
    output = tmp_path / "candidate"
    summary = importer.build_pdf_import_candidate(
        source,
        output,
        item_id="existing-id",
        filename="alias.pdf",
        title="Validated title",
    )
    assert len(pickle.dumps(summary)) < 1024
    assert {p.name for p in output.iterdir()} == {
        importer.PDF_MANIFEST_NAME,
        "cover-thumb.webp",
        "cover-large.webp",
    }
    assert (
        summary.revision == "sha256:" + hashlib.sha256(source.read_bytes()).hexdigest()
    )
    manifest = importer.load_pdf_import_candidate(output, summary)
    assert manifest.metadata.item_id == "existing-id"
    assert manifest.metadata.title == "Validated title"
    assert manifest.metadata.filename == "alias.pdf"
    assert manifest.pdf_load_policy == expected_policy
    if shape == "unqualified":
        assert manifest.pdf_load_policy is None
    assert all(
        (page.width, page.height) == (240, 320) for page in manifest.metadata.pages
    )
    assert str(tmp_path) not in (output / importer.PDF_MANIFEST_NAME).read_text(
        encoding="utf-8"
    )


def test_cover_raster_is_bounded_before_loading_large_valid_page_geometry(tmp_path):
    source = tmp_path / "large-page.pdf"
    writer = PdfWriter()
    writer.add_blank_page(width=100000, height=100000)
    _write(writer, source)
    output = tmp_path / "candidate"
    summary = importer.build_pdf_import_candidate(
        source, output, item_id="stable", filename="alias.pdf", title="Large page"
    )
    manifest = importer.load_pdf_import_candidate(output, summary)
    assert manifest.metadata.pages[0].width == 100000
    assert manifest.cover_variants is not None
    assert manifest.cover_variants.large.width <= 768
    assert manifest.cover_variants.large.height <= 1152
    assert manifest.cover_variants.large.size_bytes < 2 * 1024**2


@pytest.mark.parametrize(
    "limit,error",
    [
        ("_MAX_PDF_PAGE_COUNT", "page count limit"),
        ("_MAX_PDF_PAGE_DIMENSION", "page dimensions"),
    ],
)
def test_explicit_input_seam_keeps_pdfium_safety_limits(
    tmp_path, monkeypatch, limit, error
):
    source = pdf_input(tmp_path / "input.upload")
    output = tmp_path / "candidate"
    monkeypatch.setattr(provider_module, limit, 2)
    with pytest.raises(ValueError, match=error):
        importer.build_pdf_import_candidate(
            source, output, item_id="stable", filename="alias.pdf", title="A book"
        )
    assert not output.exists() and source.exists()


@pytest.mark.asyncio
async def test_pdf_directory_build_runs_in_real_bounded_fresh_worker(tmp_path):
    source = pdf_input(tmp_path / "input.upload", "nested")
    summary = await run_in_fresh_process(
        partial(
            importer.build_pdf_import_candidate,
            item_id="stable",
            filename="alias.pdf",
            title="A book",
        ),
        source,
        tmp_path / "candidate",
        timeout_seconds=30,
        max_rss_bytes=512 * 1024 * 1024,
    )
    assert summary.page_count == 4
    assert (
        importer.load_pdf_import_candidate(
            tmp_path / "candidate", summary
        ).pdf_load_policy.version
        == 2
    )


@pytest.mark.parametrize(
    "corruption",
    [
        "body",
        "summary_revision",
        "summary_item",
        "geometry",
        "page_order",
        "policy_count",
    ],
)
def test_candidate_directory_is_bound_and_structurally_validated(tmp_path, corruption):
    source = pdf_input(tmp_path / "input.upload")
    output = tmp_path / "candidate"
    summary = importer.build_pdf_import_candidate(
        source, output, item_id="stable", filename="alias.pdf", title="A book"
    )
    path = output / importer.PDF_MANIFEST_NAME
    raw = json.loads(path.read_bytes())
    if corruption == "summary_revision":
        summary = replace(summary, revision="sha256:" + "f" * 64)
    elif corruption == "summary_item":
        summary = replace(summary, item_id="other")
    elif corruption == "body":
        path.write_bytes(path.read_bytes() + b" ")
    else:
        if corruption == "geometry":
            raw["metadata"]["pages"][0]["width"] = 0
        elif corruption == "page_order":
            raw["metadata"]["pages"][0]["index"] = 1
        else:
            raw["pdf_load_policy"]["page_count"] += 1
        encoded = json.dumps(raw).encode()
        path.write_bytes(encoded)
        summary = replace(
            summary,
            manifest_size=len(encoded),
            manifest_sha256=hashlib.sha256(encoded).hexdigest(),
        )
    with pytest.raises(importer.PdfImportError):
        importer.load_pdf_import_candidate(output, summary)


def test_source_mutation_and_failed_inspection_keep_input_and_clean_owned_candidate(
    tmp_path, monkeypatch
):
    source = pdf_input(tmp_path / "input.upload")
    output = tmp_path / "candidate"
    inspect = importer.PdfProvider.inspect_input

    def mutate(*args, **kwargs):
        result = inspect(*args, **kwargs)
        with source.open("ab") as stream:
            stream.write(b"source changed after inspection")
        return result

    monkeypatch.setattr(importer.PdfProvider, "inspect_input", mutate)
    with pytest.raises(importer.PdfImportError, match="content.source_changed"):
        importer.build_pdf_import_candidate(
            source, output, item_id="stable", filename="alias.pdf", title="A book"
        )
    assert source.exists() and not output.exists()
    output.mkdir()
    (output / "keep").write_bytes(b"unrelated")
    with pytest.raises(FileExistsError):
        importer.build_pdf_import_candidate(
            source, output, item_id="stable", filename="alias.pdf", title="A book"
        )
    assert (output / "keep").read_bytes() == b"unrelated"
