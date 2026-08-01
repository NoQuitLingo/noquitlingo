from __future__ import annotations

import copy
import importlib
import sys
from pathlib import Path

import pytest

from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    EpubResource,
    write_epub_fixture,
)


BENCHMARK_ROOT = Path(__file__).resolve().parents[1] / "scripts" / "benchmarks"


@pytest.fixture(scope="module")
def ledger_module():
    sys.path.insert(0, str(BENCHMARK_ROOT))
    try:
        yield importlib.import_module("_epub_reference_ledger")
    finally:
        sys.path.remove(str(BENCHMARK_ROOT))
        sys.modules.pop("_epub_reference_ledger", None)


def _lumora_from_reference(reference: dict) -> dict:
    blocks = copy.deepcopy(reference["blocks"])
    for block in blocks:
        block["sentences"] = [block["text"]] if block["text"] else []
    return {
        "kind": "lumora",
        "metadata": {
            "document_dispositions": [
                {"document": doc["document"], "disposition": "selected"}
                for doc in reference["documents"]
            ],
            "sentence_reconstruction_failures": [],
        },
        "documents": [],
        "blocks": blocks,
        "semantic_counts": copy.deepcopy(reference["semantic_counts"]),
        "resources": copy.deepcopy(reference["resources"]),
        "text": reference["text"],
    }


def test_source_ledger_is_deterministic_and_preserves_semantics(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "semantic.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body=(
                        "<h1>CHAPTER ONE<br/>The Third Thing</h1>"
                        "<p>Area is x<sup>2</sup> and water is H<sub>2</sub>O.</p>"
                    ),
                )
            ]
        ),
    )

    first = ledger_module.build_source_ledger(epub)
    second = ledger_module.build_source_ledger(epub)

    assert first["digest"] == second["digest"]
    assert first["semantic_counts"]["hard_break"] == 1
    assert first["semantic_counts"]["superscript"] == 1
    assert first["semantic_counts"]["subscript"] == 1
    assert first["summary"]["document_count"] == 1


def test_strict_diff_detects_missing_duplicate_reorder_and_semantic_loss(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "diff.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body=(
                        "<p>First retained paragraph.</p>"
                        "<p>Second retained paragraph with x<sup>2</sup>.</p>"
                        "<p>Third retained paragraph.</p>"
                    ),
                )
            ]
        ),
    )
    source = ledger_module.build_source_ledger(epub)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    lumora = _lumora_from_reference(source)
    original = copy.deepcopy(lumora["blocks"])
    lumora["blocks"] = [original[1], original[0], original[0]]
    lumora["text"] = " ".join(block["text"] for block in lumora["blocks"])
    lumora["semantic_counts"]["superscript"] = 0

    comparison = ledger_module.compare_ledgers(source, calibre, lumora)

    assert comparison["fidelity_status"] == "fail"
    assert comparison["gates"]["unexplained_missing_source_blocks"] == 1
    assert comparison["gates"]["duplicated_source_blocks"] == 1
    assert comparison["gates"]["reordered_source_blocks"] == 1
    assert comparison["lost_semantics"]["superscript"] == 1


def test_strict_diff_passes_identical_normalized_ledgers(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "equal.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body="<p>A complete paragraph without semantic loss.</p>",
                )
            ]
        ),
    )
    source = ledger_module.build_source_ledger(epub)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    lumora = _lumora_from_reference(source)

    comparison = ledger_module.compare_ledgers(source, calibre, lumora)

    assert comparison["fidelity_status"] == "pass"
    assert not any(comparison["gates"].values())


def test_strict_diff_explains_only_transformations_proven_by_calibre(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "recovered.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body="<p>Source spelling &amp; spacing.</p>",
                )
            ]
        ),
    )
    source = ledger_module.build_source_ledger(epub)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    calibre["blocks"][0].update(
        text="Calibre repaired spelling & spacing.",
        text_sha256="calibre-repaired",
    )
    calibre["text"] = calibre["blocks"][0]["text"]
    lumora = _lumora_from_reference(calibre)
    lumora["metadata"]["document_dispositions"] = [
        {"document": source["documents"][0]["document"], "disposition": "selected"}
    ]

    comparison = ledger_module.compare_ledgers(source, calibre, lumora)

    assert comparison["fidelity_status"] == "pass"
    assert comparison["gates"]["unexplained_missing_source_blocks"] == 0
    assert comparison["gates"]["unexplained_added_text_blocks"] == 0
    explained = comparison["explained_source_transformations"]
    assert len(explained["missing_blocks"]) == 1
    assert len(explained["added_blocks"]) == 1

    lumora["blocks"][0].update(text="Candidate-only rewrite.", text_sha256="bad")
    comparison = ledger_module.compare_ledgers(source, calibre, lumora)
    assert comparison["fidelity_status"] == "fail"
    assert comparison["gates"]["missing_calibre_blocks"] == 1
    assert comparison["gates"]["added_calibre_text_blocks"] == 1


def test_calibre_document_mapping_removes_opf_prefix_unambiguously(
    ledger_module,
) -> None:
    source_documents = {"Text/chapter.xhtml", "Notes/chapter.xhtml"}

    assert (
        ledger_module._match_source_document(
            "OEBPS/Text/chapter.xhtml", source_documents
        )
        == "Text/chapter.xhtml"
    )
    assert (
        ledger_module._match_source_document("OEBPS/chapter.xhtml", source_documents)
        is None
    )


def test_source_proven_blocks_explain_calibre_omission_and_multiplicity(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "source-proof.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body="<p>Repeated source label.</p><p>Repeated source label.</p>",
                )
            ]
        ),
    )
    source = ledger_module.build_source_ledger(epub)
    lumora = _lumora_from_reference(source)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    calibre["blocks"] = calibre["blocks"][:1]
    calibre["text"] = calibre["blocks"][0]["text"]

    comparison = ledger_module.compare_ledgers(source, calibre, lumora)

    assert comparison["fidelity_status"] == "pass"
    assert comparison["gates"]["duplicated_calibre_blocks"] == 0
    assert len(comparison["explained_calibre_differences"]["duplicated_blocks"]) == 1


def test_source_proven_cover_label_explains_calibre_omission(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "cover-label.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="cover",
                    href="cover.xhtml",
                    title="Cover",
                    body="<p>Accessible source cover label.</p>",
                )
            ]
        ),
    )
    source = ledger_module.build_source_ledger(epub)
    lumora = _lumora_from_reference(source)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    calibre["blocks"] = []
    calibre["text"] = ""

    comparison = ledger_module.compare_ledgers(source, calibre, lumora)

    assert comparison["fidelity_status"] == "pass"
    assert comparison["gates"]["added_calibre_text_blocks"] == 0
    assert len(comparison["explained_calibre_differences"]["added_blocks"]) == 1


def test_prepared_dom_ledger_preserves_preformatted_indentation(
    ledger_module,
) -> None:
    document = ledger_module._document_ledger(
        b"<html><body><pre>&lt;p&gt;\n  indented\n&lt;/p&gt;</pre></body></html>",
        document="chapter.xhtml",
        spine_index=0,
        prepared_dom=True,
    )

    assert document["blocks"][0]["text"] == "<p>\n  indented\n</p>"


def test_strict_diff_detects_unexplained_added_text(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "added.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body="<p>Only source paragraph.</p>",
                )
            ]
        ),
    )
    source = ledger_module.build_source_ledger(epub)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    lumora = _lumora_from_reference(source)
    added = copy.deepcopy(lumora["blocks"][0])
    added.update(text="Text synthesized by the candidate.", text_sha256="added")
    lumora["blocks"].append(added)

    comparison = ledger_module.compare_ledgers(source, calibre, lumora)

    assert comparison["gates"]["unexplained_added_text_blocks"] == 1
    assert comparison["source_to_lumora"]["added"][0]["example"].startswith(
        "Text synthesized"
    )


def test_source_resources_are_package_normalized_and_strictly_compared(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "resource.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="Text/chapter.xhtml",
                    title="Chapter",
                    body='<p>Before image.</p><img src="../Images/picture.png" alt="Diagram"/>',
                )
            ],
            resources=[
                EpubResource(
                    item_id="picture",
                    href="Images/picture.png",
                    data=b"not-a-real-png",
                    media_type="image/png",
                )
            ],
        ),
    )
    source = ledger_module.build_source_ledger(epub)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    lumora = _lumora_from_reference(source)

    assert source["resources"] == ["Images/picture.png"]
    assert (
        ledger_module.compare_ledgers(source, calibre, lumora)["fidelity_status"]
        == "pass"
    )

    lumora["resources"] = ["Images/wrong.png"]
    comparison = ledger_module.compare_ledgers(source, calibre, lumora)
    assert comparison["gates"]["missing_source_resources"] == 1
    assert comparison["gates"]["unexplained_added_resources"] == 1


def test_strict_diff_detects_source_range_and_unit_span_anomalies(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "ranges.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument("one", "one.xhtml", "One", "<p>First paragraph.</p>"),
                EpubDocument("two", "two.xhtml", "Two", "<p>Second paragraph.</p>"),
            ]
        ),
    )
    source = ledger_module.build_source_ledger(epub)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    lumora = _lumora_from_reference(source)
    lumora["blocks"][0]["source_range"] = {
        "document": "one.xhtml",
        "start": 10,
        "end": 20,
    }
    lumora["blocks"][1]["source_range"] = {
        "document": "one.xhtml",
        "start": 5,
        "end": 8,
    }
    lumora["metadata"].update(
        linear_documents=["one.xhtml", "two.xhtml"],
        unit_spans=[
            {"unit_index": 0, "documents": ["two.xhtml"]},
            {"unit_index": 1, "documents": ["one.xhtml"]},
        ],
    )

    comparison = ledger_module.compare_ledgers(source, calibre, lumora)

    assert comparison["gates"]["reordered_source_blocks"] == 1
    assert comparison["gates"]["overlapping_source_ranges"] == 1
    assert comparison["gates"]["non_monotonic_logical_unit_spans"] == 1


def test_every_linear_document_requires_a_disposition(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "disposition.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument("one", "one.xhtml", "One", "<p>First paragraph.</p>"),
                EpubDocument("two", "two.xhtml", "Two", "<p>Second paragraph.</p>"),
            ]
        ),
    )
    source = ledger_module.build_source_ledger(epub)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    lumora = _lumora_from_reference(source)
    lumora["metadata"]["linear_documents"] = ["one.xhtml", "two.xhtml"]
    lumora["metadata"]["document_dispositions"] = [
        {"document": "one.xhtml", "disposition": "selected"}
    ]

    comparison = ledger_module.compare_ledgers(source, calibre, lumora)

    assert comparison["gates"]["linear_spine_documents_without_disposition"] == 1
    assert comparison["linear_spine_documents_without_disposition"] == ["two.xhtml"]


def test_source_ledger_records_explained_exclusions(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "exclusions.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body=(
                        "<p>Retained.</p>"
                        "<script>unsafe()</script>"
                        "<style>.hidden { display: none }</style>"
                        '<nav epub:type="toc"><p>Generated navigation.</p></nav>'
                        '<div aria-hidden="true">Publisher-hidden duplicate.</div>'
                    ),
                )
            ]
        ),
    )

    source = ledger_module.build_source_ledger(epub)
    reasons = {
        item["reason"]
        for document in source["documents"]
        for item in document["dispositions"]
        if item.get("disposition") == "excluded"
    }

    assert {"script", "style", "generated_navigation", "hidden_content"} <= reasons


def test_protected_abbreviation_boundary_is_machine_readable(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "abbreviation.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body="<p>Green Tea Inc. expects demand to remain strong.</p>",
                )
            ]
        ),
    )
    source = ledger_module.build_source_ledger(epub)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    lumora = _lumora_from_reference(source)
    lumora["blocks"][0]["sentences"] = [
        "Green Tea Inc.",
        "expects demand to remain strong.",
    ]

    comparison = ledger_module.compare_ledgers(source, calibre, lumora)

    assert comparison["gates"]["protected_sentence_boundary_failures"] == 1
    assert comparison["protected_sentence_boundaries"][0]["before"].endswith("Inc.")
