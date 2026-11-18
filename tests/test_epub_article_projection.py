"""Complete wire parity without hydrating chapter/context values."""

from contextlib import ExitStack
from copy import deepcopy
from io import BytesIO
import hashlib
import json
import tracemalloc
from types import SimpleNamespace

import pytest

from app.models.content.content_schemas import ContentBundleResponse
from app.services.content.core.bundle_decorations import project_bundle_decorations
from app.services.content.core.bundle_projection import build_core_bundle_payload
from app.services.content.core.reading_cache_projection import project_reading_core
from app.services.content.reading.epub_index_builder import (
    build_epub_artifact_index_candidate,
)
from app.services.content_providers.epub.article_metadata import (
    count_epub_article_sentences,
)
from app.services.content_providers.epub.article_projection import (
    inspect_article,
    project_article,
)
from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    artifact_article_from_payload,
    canonical_json_bytes,
    epub_package_from_payload,
)
from app.services.content_providers.epub.delivery_manifest import article_descriptor
from app.services.content_providers.epub.fragment_index import CanonicalFragmentIndex
from app.services.content_providers.epub.span_json import EncodedJson, JsonWriter
from app.services.content_providers.epub_provider import EpubLoadResult, EpubProvider
from app.services.core.managed_storage import StorageError
from app.services.core.source_id import EPUB_UNIT_MODEL_VERSION

REVISION = "a" * 64
SOURCE = "epub:book@u8:0"
REQUESTED = "epub:legacy-alias:2"


def chapter():
    return {
        "title": "A chapter 文",
        "full_text": "One. Two. Three.",
        "unit_model_version": 8,
        "document_path": "OPS/one.xhtml",
        "blocks": [
            {
                "type": "paragraph",
                "text": "One. Two. Three.",
                "sentences": ["One.", "", "Three."],
            }
        ],
        "raw_images": [],
    }


def context(article):
    descriptor = article_descriptor(article, unit_model_version=EPUB_UNIT_MODEL_VERSION)
    # Published descriptors are strict integers; article binding retains Python
    # numeric equality when a canonical fragment spells the same value as float.
    descriptor["unit_model_version"] = int(descriptor["unit_model_version"])
    return {
        "artifact_key": REVISION,
        "source_item_id": "book",
        "images": [],
        "articles": [
            descriptor,
            {"title": "An unindexed chapter", "unit_model_version": 7},
        ],
    }, {
        "opf_path": "OPS/book.opf",
        "opf_dir": "OPS",
        "manifest": [],
        "spine": [],
        "toc": [
            {
                "id": "one",
                "title": "TOC title",
                "href": "OPS/one.xhtml",
                "children": [
                    {"id": "child", "title": "Child", "href": "#part", "children": []}
                ],
            }
        ],
    }


def project(
    tmp_path,
    article,
    *,
    core=True,
    include_sentences=True,
    maximum=32 * 1024**2,
    overrides=None,
    classification_count=None,
    decorations=None,
    ordinary_overlays=None,
):
    directory, package = context(article)
    version = int(article.get("unit_model_version") or EPUB_UNIT_MODEL_VERSION)
    source_id = f"epub:book@u{version}:0"
    if overrides:
        directory.update(overrides.get("directory", {}))
        package.update(overrides.get("package", {}))
    for name, value in (
        ("article", article),
        ("directory", directory),
        ("package", package),
    ):
        (tmp_path / (name + ".json")).write_bytes(canonical_json_bytes(value))
    decoded = artifact_article_from_payload(article, artifact_key=REVISION)
    decoded["source_item_id"] = "book"
    count = (
        count_epub_article_sentences(decoded)
        if classification_count is None
        else classification_count
    )
    with ExitStack() as owners:
        indexes = [
            owners.enter_context(
                CanonicalFragmentIndex(
                    tmp_path / (name + ".json"),
                    tmp_path / (name + ".sqlite"),
                    max_index_bytes=16 * 1024**2,
                )
            )
            for name in ("directory", "package", "article")
        ]
        writers = [
            JsonWriter(
                owners.enter_context((tmp_path / (name + ".out")).open("w+b")),
                maximum=maximum,
            )
            for name in ("body", "blocks", "sentences", "toc")
        ]
        scratch = owners.enter_context((tmp_path / "path.bin").open("w+b"))
        facts = project_article(
            *indexes,
            filename="book.epub",
            chapter_index=0,
            artifact_key=REVISION,
            source_id=source_id,
            requested_source_id=REQUESTED,
            core=core,
            output=writers[0],
            blocks=writers[1],
            sentences=writers[2] if include_sentences else None,
            toc=writers[3],
            path_scratch=scratch,
            maximum_path_bytes=16 * 1024**2,
            classification_sentence_count=count,
            decorations=decorations,
        )
        assert (
            inspect_article(
                *indexes,
                chapter_index=0,
                artifact_key=REVISION,
                source_id=source_id,
                classification_sentence_count=count,
            )
            == facts
        )
        size, digest = writers[0].size, writers[0].digest.hexdigest()
    encoded = (tmp_path / "body.out").read_bytes()
    assert size == len(encoded)
    assert digest == hashlib.sha256(encoded).hexdigest()
    expected_bundle = EpubProvider().project_admitted_article(
        EpubLoadResult(
            "book.epub",
            epub_package_from_payload(package),
            (decoded, directory["articles"][1]),
            {},
        ),
        chapter_index=0,
    )
    expected = build_core_bundle_payload(expected_bundle, include_sentences)
    metadata = expected["metadata"]
    assert facts.collocation_eligible == (
        str(metadata.get("progress_unit") or "").strip().lower()
        not in {"page", "region"}
        and str(metadata.get("content_profile") or "").strip().lower()
        not in {"image_pages", "fixed_layout"}
    )
    if core:
        expected = project_reading_core(expected, REQUESTED).model_dump(
            mode="json", exclude_none=True
        )
    else:
        overlays = decorations if ordinary_overlays is None else ordinary_overlays
        if overlays is not None:
            expected["metadata"].update(overlays.get("metadata", {}))
            expected.update(
                (name, value) for name, value in overlays.items() if name != "metadata"
            )
        expected = ContentBundleResponse.model_validate(expected).model_dump(
            mode="json", exclude_unset=True
        )

    def unique_object(pairs):
        result = dict(pairs)
        assert len(result) == len(pairs), "duplicate JSON object keys"
        return result

    assert json.loads(encoded, object_pairs_hook=unique_object) == expected
    assert facts.source_id == source_id
    assert facts.core_revision == REVISION
    assert facts.sentence_count == expected["sentence_count"]
    assert not list(tmp_path.glob("*.sqlite"))
    return facts


@pytest.mark.parametrize("core", [True, False])
@pytest.mark.parametrize("include_sentences", [True, False])
@pytest.mark.parametrize(
    "patch",
    [
        {},
        {"content_profile": "prose", "progress_unit": "sentence"},
        {"content_profile": "fixed_layout", "blocks": []},
        {"content_profile": "mixed", "progress_unit": "region"},
        {"content_profile": " Image_Pages ", "progress_unit": " ReGiOn "},
        {"content_profile": {"unknown": [1, None]}, "progress_unit": ["page"]},
        {"content_profile": False, "progress_unit": False},
        {"blocks": [], "raw_images": ["cover.png"]},
        {"blocks": [], "full_text": "Only one sentence.", "raw_images": ["cover.png"]},
        {"blocks": [], "full_text": "A BB. Second. Third. Fourth."},
        {"blocks": [], "full_text": "No punctuation"},
        {"blocks": [], "full_text": ""},
        {"block_sentence_count": 2.9, "raw_images": ["cover.png"]},
        {"block_sentence_count": -(10**100), "raw_images": "image"},
        {"block_sentence_count": 10**100, "raw_images": {}},
        {"block_sentence_count": True},
        {
            "artifact_schema_version": None,
            "parser_schema_version": {"future": None},
            "document_schema_version": [1, 2],
            "index_schema_version": "future",
        },
        {
            "spine_index": None,
            "physical_article_index": 4,
            "physical_sentence_start": 7,
            "document_spans": [{"path": "OPS/one.xhtml", "extra": {"key": None}}],
        },
        {"unit_model_version": None},
        {"unit_model_version": 8.0},
        {
            "blocks": [
                {"type": "image", "image_path": "one.png", "page_index": 900},
                {"type": "heading", "text": "A heading", "page_index": 9},
                {"type": "image", "image_path": "two.png"},
            ],
            "content_profile": "image_pages",
        },
    ],
)
def test_complete_projection_matches_provider_and_core_models(
    tmp_path, patch, core, include_sentences
):
    facts = project(
        tmp_path,
        {**chapter(), **deepcopy(patch)},
        core=core,
        include_sentences=include_sentences,
    )
    if patch.get("content_profile") == "fixed_layout":
        assert facts.progress_total == 1
    if patch.get("content_profile") == "image_pages":
        assert (
            facts.progress_total == 10
        )  # Surviving non-image page coordinates count too.


def bundle_overlays(text):
    return {
        "metadata": {
            "resume_anchor": {"kind": "sentence", "index": 1, "future_label": text},
            "resume_progress_current": 2,
            "resume_progress_total": 3,
        },
        "highlights": [text],
        "study_highlights": [text, {"future_phrase": text, "detail": None}],
        # Bundle entries retain future fields and need not supply ReadingState's
        # required max_simplify_stage.
        "unclear_sentences": [{"sentence_index": 1, "reason": text, "detail": None}],
        "reader_bootstrap": {
            "navigation": {
                "previous": None,
                "next": {"source_id": "epub:book@u8:1", "title": text},
            },
            "lookup": {"count": "2"},
            "revisions": {"core": REVISION, "study": "content:4"},
        },
        "collocation_bootstrap": {
            "anchor_index": "1",
            "anchor_source": "server_resume",
            "start_index": 0,
            "end_index": 3,
            "requested_sentence_count": 3,
            "cache_hit_count": 1,
            "cache_miss_count": 2,
            "entries": [
                {
                    "sentence_index": "1",
                    "collocations": [
                        {
                            "text": text,
                            "start_word_idx": "0",
                            "end_word_idx": "1",
                            "reasoning": None,
                            "future_detail": {"label": text, "value": None},
                        }
                    ],
                }
            ],
        },
    }


@pytest.mark.parametrize("include_sentences", [True, False])
@pytest.mark.parametrize(
    "overlays",
    [
        pytest.param({}, id="unset"),
        pytest.param(
            {
                "metadata": {
                    "resume_anchor": None,
                    "resume_progress_current": None,
                    "resume_progress_total": None,
                },
                "study_highlights": None,
                "unclear_sentences": None,
                "reader_bootstrap": None,
                "collocation_bootstrap": None,
            },
            id="explicit-null",
        ),
        pytest.param(
            bundle_overlays('文 😀 \\"\n\t\x00\x1f\u2028\u2029'),
            id="extensible-overlays-and-typed-bootstraps",
        ),
    ],
)
def test_decorated_bundle_matches_ordinary_response_model(
    tmp_path, include_sentences, overlays
):
    original = deepcopy(overlays)
    decorations, _ = project_bundle_decorations(
        overlays, highlights=overlays.get("highlights", ())
    )
    project(
        tmp_path,
        chapter(),
        core=False,
        include_sentences=include_sentences,
        decorations=decorations,
        ordinary_overlays=overlays,
    )
    assert overlays == original


@pytest.mark.parametrize("decorations", [{}, {"highlights": None}])
def test_missing_highlights_default_without_replacing_explicit_null(
    tmp_path, decorations
):
    project(tmp_path, chapter(), core=False, decorations=decorations)
    payload = json.loads((tmp_path / "body.out").read_bytes())
    assert payload["highlights"] == decorations.get("highlights", [])
    assert payload["study_highlights"] == []
    assert "unclear_sentences" not in payload
    assert "reader_bootstrap" not in payload
    assert "collocation_bootstrap" not in payload


@pytest.mark.parametrize(
    "decorations",
    [{}, *({key: value} for key, value in bundle_overlays("private").items())],
)
def test_core_rejects_all_supplied_decorations_before_any_projection_write(
    tmp_path, decorations
):
    with pytest.raises(ValueError, match="core projection does not accept"):
        project(tmp_path, chapter(), core=True, decorations=decorations)
    for name in ("body.out", "blocks.out", "sentences.out", "toc.out", "path.bin"):
        assert (tmp_path / name).read_bytes() == b""


@pytest.mark.parametrize(
    "decorations",
    [
        {"id": "replacement"},
        {"source_id": "replacement"},
        {"requested_source_id": "replacement"},
        {"source_type": "replacement"},
        {"core_revision": "replacement"},
        {"title": "replacement"},
        {"full_text": "replacement"},
        {"blocks": []},
        {"sentences": []},
        {"sentence_count": 0},
        {"future_overlay": None},
        {"metadata": {"artifact_key": "replacement"}},
        {"metadata": {"toc": []}},
        {"metadata": {"title": "replacement"}},
        {"metadata": {"source_item_id": "replacement"}},
        {"metadata": {"capabilities": {}}},
        {"metadata": {"custom_user_metadata": None}},
        {"metadata": None},
        {"metadata": []},
        [],
    ],
)
def test_bundle_rejects_unexpected_decorations_before_any_projection_write(
    tmp_path, decorations
):
    with pytest.raises(ValueError, match="unexpected bundle decoration"):
        project(tmp_path, chapter(), core=False, decorations=decorations)
    for name in ("body.out", "blocks.out", "sentences.out", "toc.out", "path.bin"):
        assert (tmp_path / name).read_bytes() == b""


@pytest.mark.parametrize("field", list(bundle_overlays("")))
def test_output_capacity_and_decoration_size_include_every_overlay(tmp_path, field):
    baseline = tmp_path / "baseline"
    baseline.mkdir()
    project(baseline, chapter(), core=False, include_sentences=False)
    baseline_size = (baseline / "body.out").stat().st_size
    overlays = {field: bundle_overlays('文 😀 \\"\n' * 4000)[field]}
    decorations, encoded_size = project_bundle_decorations(
        overlays, highlights=overlays.get("highlights", ())
    )

    complete = tmp_path / "complete"
    complete.mkdir()
    project(
        complete,
        chapter(),
        core=False,
        include_sentences=False,
        decorations=decorations,
        ordinary_overlays=overlays,
    )
    complete_size = (complete / "body.out").stat().st_size
    assert baseline_size < complete_size <= baseline_size + encoded_size

    exact = tmp_path / "exact"
    exact.mkdir()
    project(
        exact,
        chapter(),
        core=False,
        include_sentences=False,
        decorations=decorations,
        ordinary_overlays=overlays,
        maximum=complete_size,
    )
    assert (exact / "body.out").read_bytes() == (complete / "body.out").read_bytes()

    for limit in (baseline_size, complete_size - 1):
        bounded = tmp_path / str(limit)
        bounded.mkdir()
        with pytest.raises(StorageError) as error:
            project(
                bounded,
                chapter(),
                core=False,
                include_sentences=False,
                decorations=decorations,
                maximum=limit,
            )
        assert error.value.code == "storage.capacity_exhausted"
        assert error.value.retryable
        assert (bounded / "body.out").stat().st_size <= limit
        assert not list(bounded.glob("*.sqlite"))


def test_facts_reader_control_keywords_trim_without_retaining_long_whitespace_runs(
    tmp_path,
):
    facts = project(
        tmp_path,
        {**chapter(), "progress_unit": " " * 100000 + "PaGe" + chr(9) * 100000},
    )
    assert not facts.page_progress  # Anchor assignment does not normalize this field.
    assert not facts.collocation_eligible  # The existing optional-overlay policy does.


def test_text_only_classification_uses_real_index_count_not_empty_wire_count(tmp_path):
    article = {**chapter(), "blocks": [], "full_text": "A BB. Second. Third. Fourth."}
    decoded = artifact_article_from_payload(article, artifact_key=REVISION)
    decoded["source_item_id"] = "book"
    candidate = build_epub_artifact_index_candidate(
        SimpleNamespace(articles=(decoded,), parse_report={}, source_item_id="book"),
        filename="book.epub",
    )
    detail = candidate.entries[0]["detail_json"]
    assert detail["artifact_key"] == REVISION
    assert detail["sentence_count"] == 4
    facts = project(tmp_path, article, classification_count=detail["sentence_count"])
    assert facts.sentence_count == 0
    assert (
        json.loads((tmp_path / "body.out").read_bytes())["metadata"]["content_profile"]
        == "prose"
    )


def test_bundle_allows_null_full_text_when_classification_does_not_read_it(tmp_path):
    project(
        tmp_path,
        {**chapter(), "full_text": None, "content_profile": "prose"},
        core=False,
    )


@pytest.mark.parametrize(
    "patch",
    [
        {"full_text": 123},
        {"full_text": None},
        {"raw_images": None},
        {"block_sentence_count": "3"},
        {"block_sentence_count": None},
        {"blocks": [{"type": "paragraph", "sentences": None}]},
    ],
)
def test_invalid_model_or_used_classification_fields_fail_before_completed_output(
    tmp_path, patch
):
    with pytest.raises((EpubArtifactCodecError, TypeError, ValueError)):
        project(tmp_path, {**chapter(), **patch})
    assert not list(tmp_path.glob("*.sqlite"))


def test_body_capacity_failure_leaves_owned_subprojections(tmp_path):
    with pytest.raises(StorageError) as error:
        project(tmp_path, chapter(), maximum=1100)
    assert error.value.code == "storage.capacity_exhausted"
    assert error.value.retryable
    assert (tmp_path / "body.out").stat().st_size <= 1100
    assert not list(tmp_path.glob("*.sqlite"))


@pytest.mark.parametrize("limit", [1, 7, 65536])
def test_composing_private_json_handles_short_reads_and_bounded_io(limit):
    encoded = b'"' + b"value" * 40000 + b'"'

    class ShortReader(BytesIO):
        def read(self, size):
            assert size <= 65536
            return super().read(min(size, limit))

    output = BytesIO()
    writer = JsonWriter(output, maximum=len(encoded))
    source = ShortReader(encoded)
    writer.value(EncodedJson(source, len(encoded)))
    assert output.getvalue() == encoded
    assert not source.closed
    assert writer.digest.hexdigest() == hashlib.sha256(encoded).hexdigest()


def test_composing_incomplete_private_json_fails_without_closing_callers_handle():
    source = BytesIO(b"[")
    with pytest.raises(StorageError) as error:
        JsonWriter(BytesIO(), maximum=2).value(EncodedJson(source, 2))
    assert error.value.code == "storage.local_io_failed"
    assert not source.closed


def test_giant_text_title_and_arbitrary_metadata_are_composed_without_hydration(
    tmp_path,
):
    # Inputs are built before tracing. All projection output stays on disk.
    giant = '文\\" giant text ' * 600000
    article = {
        **chapter(),
        "title": giant,
        "full_text": giant,
        "content_profile": "prose",
        "spine_index": {giant: [giant, None]},
        "blocks": [{"type": "paragraph", "text": giant, "sentences": [giant]}],
    }
    directory, package = context(article)
    for name, value in (
        ("article", article),
        ("directory", directory),
        ("package", package),
    ):
        (tmp_path / (name + ".json")).write_bytes(canonical_json_bytes(value))
    del article, directory, package, giant
    tracemalloc.start()
    try:
        with ExitStack() as owners:
            indexes = [
                owners.enter_context(
                    CanonicalFragmentIndex(
                        tmp_path / (name + ".json"),
                        tmp_path / (name + ".sqlite"),
                        max_index_bytes=1024**2,
                    )
                )
                for name in ("directory", "package", "article")
            ]
            writers = [
                JsonWriter(
                    owners.enter_context((tmp_path / (name + ".out")).open("w+b")),
                    maximum=128 * 1024**2,
                )
                for name in ("body", "blocks", "sentences", "toc")
            ]
            facts = project_article(
                *indexes,
                filename="book.epub",
                chapter_index=0,
                artifact_key=REVISION,
                source_id=SOURCE,
                requested_source_id=REQUESTED,
                core=True,
                output=writers[0],
                blocks=writers[1],
                sentences=writers[2],
                toc=writers[3],
                path_scratch=owners.enter_context((tmp_path / "path.bin").open("w+b")),
                maximum_path_bytes=1024**2,
            )
            assert facts.sentence_count == 1
            assert writers[0].size > 50 * 1024**2
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 4 * 1024**2
    assert not list(tmp_path.glob("*.sqlite"))
