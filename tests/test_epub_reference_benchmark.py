from __future__ import annotations

import copy
import hashlib
import importlib
import json
import subprocess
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


def _noquitlingo_from_reference(reference: dict) -> dict:
    blocks = copy.deepcopy(reference["blocks"])
    for block in blocks:
        block["sentences"] = [block["text"]] if block["text"] else []
    return {
        "kind": "noquitlingo",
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
    noquitlingo = _noquitlingo_from_reference(source)
    original = copy.deepcopy(noquitlingo["blocks"])
    noquitlingo["blocks"] = [original[1], original[0], original[0]]
    noquitlingo["text"] = " ".join(block["text"] for block in noquitlingo["blocks"])
    noquitlingo["semantic_counts"]["superscript"] = 0

    comparison = ledger_module.compare_ledgers(source, calibre, noquitlingo)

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
    noquitlingo = _noquitlingo_from_reference(source)

    comparison = ledger_module.compare_ledgers(source, calibre, noquitlingo)

    assert comparison["fidelity_status"] == "pass"
    assert not any(comparison["gates"].values())


def test_css_oracle_compares_visible_character_coverage_not_dom_segmentation(
    ledger_module,
) -> None:
    candidate = {
        "text": "alpha beta, gamma",
        "inline_spans": [{"kind": "strong", "start": 0, "end": 10}],
    }
    oracle = {
        "text": "alpha beta, gamma",
        "ranges": [
            {"kind": "strong", "start": 0, "end": 5},
            {"kind": "strong", "start": 6, "end": 10},
        ],
    }

    assert ledger_module._candidate_css_ranges(
        candidate
    ) == ledger_module._oracle_css_ranges(oracle)

    oracle["ranges"][1]["end"] = 11
    assert ledger_module._candidate_css_ranges(
        candidate
    ) != ledger_module._oracle_css_ranges(oracle)

    footnote = {
        "text": "note1",
        "inline_spans": [{"kind": "footnote_reference", "start": 4, "end": 5}],
    }
    superscript = {
        "text": "note1",
        "ranges": [{"kind": "superscript", "start": 4, "end": 5}],
    }
    assert ledger_module._candidate_css_ranges(
        footnote
    ) == ledger_module._oracle_css_ranges(superscript)


def test_css_oracle_classifies_browser_vendor_expansions(ledger_module) -> None:
    assert ledger_module._oracle_property_is_classified(
        "-webkit-border-horizontal-spacing",
        {"border-spacing"},
    )
    assert ledger_module._oracle_property_is_classified(
        "-webkit-text-decoration-line",
        {"text-decoration"},
    )
    assert ledger_module._oracle_property_is_classified(
        "border-bottom-left-radius",
        {"border-radius"},
    )
    assert ledger_module._oracle_property_is_classified(
        "white-space-collapse",
        {"white-space"},
    )
    assert ledger_module._oracle_property_is_classified(
        "overflow-x",
        {"overflow"},
    )
    assert ledger_module._oracle_property_is_classified(
        "background-position-x",
        {"background-position"},
    )


def test_css_range_oracle_gates_fail_for_each_deliberate_mutation(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "css-oracle.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body=(
                        "<style>.meaning { font-style: italic; }"
                        ".weight { font-weight: 700; }"
                        ".under { text-decoration: underline; }"
                        ".strike { text-decoration: line-through; }"
                        ".super { vertical-align: super; }"
                        ".sub { vertical-align: sub; }"
                        ".hidden { display: none; }</style>"
                        '<p><span class="meaning">emphasis</span> '
                        '<span class="weight">strong</span> '
                        '<span class="under">underline</span> '
                        '<span class="strike">strike</span> x'
                        '<span class="super">2</span> H'
                        '<span class="sub">2</span>O remains. '
                        '<span class="hidden">hidden leak marker</span></p>'
                    ),
                )
            ]
        ),
    )
    source = ledger_module.build_source_ledger(epub)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    noquitlingo = ledger_module.build_noquitlingo_ledger(epub)
    projection = noquitlingo["metadata"]["production_projection"]
    projection["index_entry_count"] = projection["article_count"]
    oracle_documents = []
    oracle_blocks = []
    for document in noquitlingo["documents"]:
        blocks = []
        for block in document["blocks"]:
            ranges = [
                {
                    "kind": span["kind"],
                    "start": span["start"],
                    "end": span["end"],
                    "text": block["text"][span["start"] : span["end"]],
                }
                for span in block.get("inline_spans") or []
                if span["kind"]
                in {
                    "emphasis",
                    "strong",
                    "underline",
                    "strikethrough",
                    "superscript",
                    "subscript",
                }
            ]
            oracle_block = {
                "document": document["document"],
                "order": len(blocks),
                "tag": block["tag"],
                "text": block["text"],
                "text_length": len(block["text"]),
                "ranges": ranges,
            }
            blocks.append(oracle_block)
            oracle_blocks.append({**oracle_block, "order": len(oracle_blocks)})
        oracle_documents.append(
            {
                "document": document["document"],
                "blocks": blocks,
                "hidden_texts": ["hidden leak marker"],
                "matched_declarations": {
                    "font-style": 1,
                    "font-weight": 1,
                    "text-decoration": 2,
                    "vertical-align": 2,
                    "display": 1,
                },
                "stylesheet_failures": [],
            }
        )
    css_oracle = {
        "schema_version": 1,
        "documents": oracle_documents,
        "blocks": oracle_blocks,
    }

    baseline = ledger_module.compare_ledgers(
        source, calibre, noquitlingo, css_oracle=css_oracle
    )
    assert baseline["fidelity_status"] == "pass", {
        key: value for key, value in baseline["gates"].items() if value
    }

    duplicate_hidden_text = copy.deepcopy(css_oracle)
    duplicate_hidden_text["documents"][0]["hidden_texts"].append("emphasis")
    assert not ledger_module.compare_ledgers(
        source,
        calibre,
        noquitlingo,
        css_oracle=duplicate_hidden_text,
    )["gates"]["hidden_calibre_text_leaks"]

    for semantic_kind in {
        "emphasis",
        "strong",
        "underline",
        "strikethrough",
        "superscript",
        "subscript",
    }:
        missing = copy.deepcopy(noquitlingo)
        for block in missing["documents"][0]["blocks"]:
            block["inline_spans"] = [
                span
                for span in block.get("inline_spans") or []
                if span["kind"] != semantic_kind
            ]
        comparison = ledger_module.compare_ledgers(
            source, calibre, missing, css_oracle=css_oracle
        )
        assert comparison["gates"]["missing_calibre_css_semantic_ranges"] == 1

    unexpected = copy.deepcopy(noquitlingo)
    unexpected["documents"][0]["blocks"][0]["inline_spans"].append(
        {"kind": "strong", "start": 2, "end": 16, "attributes": {}}
    )
    assert (
        ledger_module.compare_ledgers(
            source, calibre, unexpected, css_oracle=css_oracle
        )["gates"]["unexpected_css_semantic_ranges"]
        == 1
    )

    leaked = copy.deepcopy(noquitlingo)
    leaked["documents"][0]["text"] += " hidden leak marker"
    assert (
        ledger_module.compare_ledgers(source, calibre, leaked, css_oracle=css_oracle)[
            "gates"
        ]["hidden_calibre_text_leaks"]
        == 1
    )

    unclassified_oracle = copy.deepcopy(css_oracle)
    unclassified_oracle["documents"][0]["matched_declarations"]["future-property"] = 1
    assert (
        ledger_module.compare_ledgers(
            source, calibre, noquitlingo, css_oracle=unclassified_oracle
        )["gates"]["unclassified_matched_css_declarations"]
        == 1
    )

    broken_stylesheet_oracle = copy.deepcopy(css_oracle)
    broken_stylesheet_oracle["documents"][0]["stylesheet_failures"] = ["missing.css"]
    assert (
        ledger_module.compare_ledgers(
            source, calibre, noquitlingo, css_oracle=broken_stylesheet_oracle
        )["gates"]["css_oracle_stylesheet_failures"]
        == 1
    )

    missing_document = copy.deepcopy(noquitlingo)
    missing_document["documents"] = []
    assert (
        ledger_module.compare_ledgers(
            source, calibre, missing_document, css_oracle=css_oracle
        )["gates"]["css_oracle_missing_documents"]
        == 1
    )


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
    noquitlingo = _noquitlingo_from_reference(calibre)
    noquitlingo["metadata"]["document_dispositions"] = [
        {"document": source["documents"][0]["document"], "disposition": "selected"}
    ]

    comparison = ledger_module.compare_ledgers(source, calibre, noquitlingo)

    assert comparison["fidelity_status"] == "pass"
    assert comparison["gates"]["unexplained_missing_source_blocks"] == 0
    assert comparison["gates"]["unexplained_added_text_blocks"] == 0
    explained = comparison["explained_source_transformations"]
    assert len(explained["missing_blocks"]) == 1
    assert len(explained["added_blocks"]) == 1

    noquitlingo["blocks"][0].update(text="Candidate-only rewrite.", text_sha256="bad")
    comparison = ledger_module.compare_ledgers(source, calibre, noquitlingo)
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
    noquitlingo = _noquitlingo_from_reference(source)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    calibre["blocks"] = calibre["blocks"][:1]
    calibre["text"] = calibre["blocks"][0]["text"]

    comparison = ledger_module.compare_ledgers(source, calibre, noquitlingo)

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
    noquitlingo = _noquitlingo_from_reference(source)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    calibre["blocks"] = []
    calibre["text"] = ""

    comparison = ledger_module.compare_ledgers(source, calibre, noquitlingo)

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


@pytest.mark.parametrize("prepared_dom", [False, True])
def test_reference_normalization_keeps_image_alt_out_of_body_text(
    ledger_module, prepared_dom: bool
) -> None:
    document = ledger_module._document_ledger(
        b'<html><body><p>Visible text.</p><div><img src="picture.jpg" '
        b'alt="Diagram accessibility label"/></div></body></html>',
        document="chapter.xhtml",
        spine_index=0,
        prepared_dom=prepared_dom,
    )

    assert document["text"] == "Visible text."
    assert [block["text"] for block in document["blocks"]] == ["Visible text.", ""]
    assert document["blocks"][1]["tag"] == "img"
    assert document["blocks"][1]["resource"] == "picture.jpg"


@pytest.mark.parametrize("prepared_dom", [False, True])
def test_reference_normalization_ignores_processing_instructions(
    ledger_module, prepared_dom: bool
) -> None:
    document = ledger_module._document_ledger(
        b'<html><body><p>Every <?pagebreak number="3"?>author remains.</p>'
        b"</body></html>",
        document="chapter.xhtml",
        spine_index=0,
        prepared_dom=prepared_dom,
    )

    assert document["text"] == "Every author remains."
    assert [block["text"] for block in document["blocks"]] == ["Every author remains."]


@pytest.mark.parametrize(
    ("special_node", "expected"),
    [
        ({"s": "o", "x": 'number="3"'}, "Every author remains."),
        (
            {"s": "c", "x": "editor-only comment", "l": "visible tail"},
            "Every visible tailauthor remains.",
        ),
    ],
)
def test_calibre_json_projection_discards_non_rendered_special_nodes(
    ledger_module, special_node: dict, expected: str
) -> None:
    markup = ledger_module._json_tree_to_markup(
        {
            "n": "p",
            "x": "Every ",
            "c": [
                special_node,
                {"n": "a", "a": [["id", "p3"]], "l": "author remains."},
            ],
        }
    )
    document = ledger_module._document_ledger(
        f"<html><body>{markup}</body></html>".encode(),
        document="chapter.xhtml",
        spine_index=0,
        prepared_dom=True,
    )

    assert document["text"] == expected
    assert [block["text"] for block in document["blocks"]] == [expected]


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
    noquitlingo = _noquitlingo_from_reference(source)
    added = copy.deepcopy(noquitlingo["blocks"][0])
    added.update(text="Text synthesized by the candidate.", text_sha256="added")
    noquitlingo["blocks"].append(added)

    comparison = ledger_module.compare_ledgers(source, calibre, noquitlingo)

    assert comparison["gates"]["unexplained_added_text_blocks"] == 1
    assert comparison["source_to_noquitlingo"]["added"][0]["example"].startswith(
        "Text synthesized"
    )


def test_noquitlingo_ledger_records_production_image_and_index_projection(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "production-projection.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="page",
                    href="Text/page.xhtml",
                    title="Illustration",
                    body=(
                        '<div><div><img src="../Images/page.jpg" '
                        'alt="Comic Book Images"/></div></div>'
                    ),
                )
            ],
            resources=[
                EpubResource(
                    item_id="page-image",
                    href="Images/page.jpg",
                    data=b"fixture-image",
                    media_type="image/jpeg",
                )
            ],
        ),
    )

    noquitlingo = ledger_module.build_noquitlingo_ledger(epub)
    assert noquitlingo["kind"] == "noquitlingo"
    assert noquitlingo["schema_version"] == 4
    projection = noquitlingo["metadata"]["production_projection"]

    assert len(projection["retained_supported_image_events"]) == 1
    assert (
        projection["retained_supported_image_events"]
        == projection["projected_image_blocks"]
    )
    assert projection["unprojected_supported_image_events"] == []
    assert projection["unexpected_projected_image_blocks"] == []
    assert projection["article_count"] == 1
    assert projection["content_profile_counts"] == {"image_pages": 1}
    assert projection["raw_image_count"] == 1
    assert projection["index_entry_count"] == 1
    assert projection["index_source_item_identity_mismatches"] == []
    assert projection["image_only_non_image_profile_articles"] == []
    assert projection["parse_quality_status"] in {
        "ready",
        "ready_with_warnings",
    }


def test_noquitlingo_compatibility_snapshot_is_deterministic_and_index_complete(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "compatibility.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body=(
                        "<h1>Chapter</h1>"
                        "<p>First sentence. Second sentence. Third sentence.</p>"
                    ),
                )
            ]
        ),
    )

    first = ledger_module.build_noquitlingo_ledger(epub)
    second = ledger_module.build_noquitlingo_ledger(epub)
    compatibility = first["metadata"]["compatibility"]

    assert compatibility == second["metadata"]["compatibility"]
    assert compatibility["counts"] == {
        "article_count": 1,
        "content_block_count": 2,
        "index_entry_count": 1,
        "indexed_sentence_count": 3,
        "indexed_image_count": 0,
    }
    assert compatibility["indexed_unit_text_hashes"][0]["sentence_count"] == 3
    assert "profile:prose" in compatibility["category_labels"]
    for field in (
        "content_block_projection_sha256",
        "article_projection_sha256",
        "production_index_projection_sha256",
        "indexed_text_sha256",
        "indexed_image_sequence_sha256",
        "legacy_migration_sha256",
        "category_labels_sha256",
    ):
        assert len(compatibility[field]) == 64


def test_production_candidate_probe_records_artifact_resources(
    ledger_module, tmp_path: Path
) -> None:
    del ledger_module
    epub = write_epub_fixture(
        tmp_path / "candidate-probe.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body="<p>First sentence. Second sentence. Third sentence.</p>",
                )
            ]
        ),
    )

    output = tmp_path / "candidate-probe.json"
    subprocess.run(
        [
            sys.executable,
            str(BENCHMARK_ROOT / "_epub_candidate_probe.py"),
            "--input",
            str(epub),
            "--output",
            str(output),
        ],
        cwd=BENCHMARK_ROOT.parents[1],
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    result = json.loads(output.read_text(encoding="utf-8"))

    assert result["article_count"] == 1
    assert result["index_entry_count"] == 1
    assert result["artifact_gzip_bytes"] > 0
    assert result["artifact_envelope_bytes"] > result["artifact_gzip_bytes"]
    assert 0 < result["artifact_access_bytes"] < 1024 * 1024
    assert result["artifact_access_ratio"] > 0
    assert result["peak_rss_bytes"] > 0
    assert result["wall_seconds"] > 0


def test_random_access_probe_records_fresh_process_bundle_hash(
    ledger_module, tmp_path: Path
) -> None:
    del ledger_module
    from app.services.content_providers.epub.artifact import (
        build_parsed_epub_artifact,
        compute_source_item_id,
        compute_source_sha256,
    )
    from app.services.content_providers.epub.artifact_codec import (
        canonical_json_bytes,
    )
    from app.services.content_providers.epub.artifact_store import (
        FilesystemEpubArtifactStore,
    )
    from app.services.content_providers.epub.package_reader import read_epub_package
    from app.services.content_providers.epub_provider import EpubProvider

    epub = write_epub_fixture(
        tmp_path / "random-access-probe.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body="<p>First sentence. Second sentence. Third sentence.</p>",
                )
            ]
        ),
    )
    artifact = build_parsed_epub_artifact(
        read_epub_package(epub),
        source_sha256=compute_source_sha256(epub),
        source_item_id=compute_source_item_id(epub),
    )
    artifact_root = tmp_path / "artifacts"
    store = FilesystemEpubArtifactStore(artifact_root)
    store.save(artifact)
    provider = EpubProvider(
        artifact_store=store,
        indexed_gzip_reads_enabled=False,
    )
    provider.EPUB_DIR = epub.parent
    provider.LOCAL_CACHE_EPUB_DIR = epub.parent
    expected = provider.fetch_sync(
        filename=f"local-cache/{epub.name}",
        chapter_index=0,
        expected_artifact_key=artifact.artifact_key,
    )
    expected_hash = hashlib.sha256(
        canonical_json_bytes(expected.model_dump(mode="json"))
    ).hexdigest()

    output = tmp_path / "random-access-probe.json"
    subprocess.run(
        [
            sys.executable,
            str(BENCHMARK_ROOT / "_epub_random_access_probe.py"),
            "--input",
            str(epub),
            "--artifact-root",
            str(artifact_root),
            "--artifact-key",
            artifact.artifact_key,
            "--chapter-index",
            "0",
            "--mode",
            "indexed",
            "--output",
            str(output),
        ],
        cwd=BENCHMARK_ROOT.parents[1],
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    result = json.loads(output.read_text(encoding="utf-8"))

    assert result["mode"] == "indexed"
    assert 0 < result["access_bytes"] < 1024 * 1024
    assert result["access_ratio"] > 0
    assert result["results"][0]["bundle_sha256"] == expected_hash
    assert result["results"][0]["elapsed_seconds"] > 0
    assert result["results"][0]["peak_rss_bytes"] > 0


def test_noquitlingo_ledger_reuses_one_parsed_artifact_for_index_projection(
    ledger_module,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    epub = write_epub_fixture(
        tmp_path / "single-artifact.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body="<p>First sentence. Second sentence. Third sentence.</p>",
                )
            ]
        ),
    )
    artifact_module = importlib.import_module(
        "app.services.content_providers.epub.artifact"
    )
    provider_module = importlib.import_module(
        "app.services.content_providers.epub_provider"
    )
    original_builder = artifact_module.build_parsed_epub_artifact
    build_calls = 0

    def counting_builder(*args, **kwargs):
        nonlocal build_calls
        build_calls += 1
        return original_builder(*args, **kwargs)

    monkeypatch.setattr(
        artifact_module,
        "build_parsed_epub_artifact",
        counting_builder,
    )
    monkeypatch.setattr(
        provider_module,
        "build_parsed_epub_artifact",
        counting_builder,
    )

    noquitlingo = ledger_module.build_noquitlingo_ledger(epub)

    assert noquitlingo["metadata"]["production_projection"]["index_entry_count"] == 1
    assert build_calls == 1


def test_image_alt_metadata_does_not_create_reference_text_failures(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "alt-metadata.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="page",
                    href="Text/page.xhtml",
                    title="Page",
                    body=(
                        '<div><div><img src="../Images/page.jpg" '
                        'alt="Comic Book Images"/></div></div>'
                    ),
                )
            ],
            resources=[
                EpubResource(
                    item_id="page-image",
                    href="Images/page.jpg",
                    data=b"fixture-image",
                    media_type="image/jpeg",
                )
            ],
        ),
    )
    source = ledger_module.build_source_ledger(epub)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    noquitlingo = ledger_module.build_noquitlingo_ledger(epub)

    comparison = ledger_module.compare_ledgers(source, calibre, noquitlingo)

    assert comparison["gates"]["unexplained_missing_source_blocks"] == 0
    assert comparison["gates"]["missing_calibre_blocks"] == 0
    assert comparison["gates"]["unexplained_added_text_blocks"] == 0
    assert comparison["gates"]["added_calibre_text_blocks"] == 0
    assert comparison["fidelity_status"] == "pass"


def test_business_gates_reject_structurally_retained_but_unusable_images(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "image-projection.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="page",
                    href="Text/page.xhtml",
                    title="Page",
                    body=(
                        '<div><div><img src="../Images/page.jpg" '
                        'alt="Comic Book Images"/></div></div>'
                    ),
                )
            ],
            resources=[
                EpubResource(
                    item_id="page-image",
                    href="Images/page.jpg",
                    data=b"fixture-image",
                    media_type="image/jpeg",
                )
            ],
        ),
    )
    source = ledger_module.build_source_ledger(epub)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    noquitlingo = _noquitlingo_from_reference(source)
    noquitlingo["metadata"]["production_projection"] = {
        "retained_supported_image_events": [
            {
                "document": "Text/page.xhtml",
                "path": "body/div:1/div:1/img:1",
                "resource": "Images/page.jpg",
            }
        ],
        "projected_image_blocks": [],
        "unprojected_supported_image_events": [
            {
                "document": "Text/page.xhtml",
                "path": "body/div:1/div:1/img:1",
                "resource": "Images/page.jpg",
            }
        ],
        "unexpected_projected_image_blocks": [],
        "article_count": 1,
        "content_profile_counts": {"mixed": 1},
        "raw_image_count": 0,
        "index_entry_count": 0,
        "index_source_item_identity_mismatches": [],
        "image_only_non_image_profile_articles": [
            {
                "unit_index": 0,
                "title": "Page",
                "content_profile": "mixed",
                "image_count": 1,
            }
        ],
    }

    comparison = ledger_module.compare_ledgers(source, calibre, noquitlingo)

    assert comparison["gates"]["lost_supported_semantic_events"] == 0
    assert comparison["gates"]["missing_calibre_resources"] == 0
    assert comparison["gates"]["unprojected_supported_image_events"] == 1
    assert comparison["gates"]["parsed_articles_without_index_entries"] == 1
    assert comparison["gates"]["image_dominant_content_without_image_profile"] == 1
    assert comparison["fidelity_status"] == "fail"


def test_image_profile_gate_uses_explicit_article_evidence(
    ledger_module, tmp_path: Path
) -> None:
    epub = write_epub_fixture(
        tmp_path / "illustrated-prose.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body="<p>Ordinary prose with one illustration.</p>",
                )
            ]
        ),
    )
    source = ledger_module.build_source_ledger(epub)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    noquitlingo = _noquitlingo_from_reference(source)
    projection = {
        "retained_supported_image_events": [
            {
                "document": "chapter.xhtml",
                "path": "body/img:1",
                "resource": "picture.jpg",
            }
        ],
        "projected_image_blocks": [],
        "unprojected_supported_image_events": [],
        "unexpected_projected_image_blocks": [],
        "article_count": 1,
        "content_profile_counts": {"mixed": 1},
        "raw_image_count": 1,
        "index_entry_count": 1,
        "index_source_item_identity_mismatches": [],
        "image_only_non_image_profile_articles": [],
    }
    noquitlingo["metadata"]["production_projection"] = projection

    comparison = ledger_module.compare_ledgers(source, calibre, noquitlingo)
    assert comparison["gates"]["image_dominant_content_without_image_profile"] == 0

    projection["image_only_non_image_profile_articles"] = [
        {
            "unit_index": 0,
            "title": "Broken image page",
            "content_profile": "mixed",
            "image_count": 1,
        }
    ]
    comparison = ledger_module.compare_ledgers(source, calibre, noquitlingo)
    assert comparison["gates"]["image_dominant_content_without_image_profile"] == 1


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
    noquitlingo = _noquitlingo_from_reference(source)

    assert source["resources"] == ["Images/picture.png"]
    assert (
        ledger_module.compare_ledgers(source, calibre, noquitlingo)["fidelity_status"]
        == "pass"
    )

    noquitlingo["resources"] = ["Images/wrong.png"]
    comparison = ledger_module.compare_ledgers(source, calibre, noquitlingo)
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
    noquitlingo = _noquitlingo_from_reference(source)
    noquitlingo["blocks"][0]["source_range"] = {
        "document": "one.xhtml",
        "start": 10,
        "end": 20,
    }
    noquitlingo["blocks"][1]["source_range"] = {
        "document": "one.xhtml",
        "start": 5,
        "end": 8,
    }
    noquitlingo["metadata"].update(
        linear_documents=["one.xhtml", "two.xhtml"],
        unit_spans=[
            {"unit_index": 0, "documents": ["two.xhtml"]},
            {"unit_index": 1, "documents": ["one.xhtml"]},
        ],
    )

    comparison = ledger_module.compare_ledgers(source, calibre, noquitlingo)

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
    noquitlingo = _noquitlingo_from_reference(source)
    noquitlingo["metadata"]["linear_documents"] = ["one.xhtml", "two.xhtml"]
    noquitlingo["metadata"]["document_dispositions"] = [
        {"document": "one.xhtml", "disposition": "selected"}
    ]

    comparison = ledger_module.compare_ledgers(source, calibre, noquitlingo)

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


def test_protected_abbreviation_and_numbered_prefix_are_machine_readable(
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
                    body=(
                        "<p>Green Tea Inc. expects demand to remain strong.</p>"
                        "<p>1. Follow this instruction.</p>"
                    ),
                )
            ]
        ),
    )
    source = ledger_module.build_source_ledger(epub)
    calibre = copy.deepcopy(source)
    calibre["kind"] = "calibre"
    noquitlingo = _noquitlingo_from_reference(source)
    noquitlingo["blocks"][0]["sentences"] = [
        "Green Tea Inc.",
        "expects demand to remain strong.",
    ]

    noquitlingo["blocks"][1]["sentences"] = ["1.", "Follow this instruction."]
    comparison = ledger_module.compare_ledgers(source, calibre, noquitlingo)

    assert comparison["gates"]["protected_sentence_boundary_failures"] == 2
    assert comparison["protected_sentence_boundaries"][0]["before"].endswith("Inc.")
    assert comparison["protected_sentence_boundaries"][1]["before"] == "1."
