"""Pure chapter projection and compatibility with the independent frozen cores."""

from copy import deepcopy
import json
from pathlib import Path
from types import MappingProxyType, SimpleNamespace

import pytest

from app.services.content.core.bundle_projection import build_core_bundle_payload
from app.services.content.core.reading_cache_projection import project_reading_core
from app.services.content_providers.epub import core_projection, toc_metadata
from app.services.content_providers.epub.article_metadata import (
    EPUB_BUNDLE_METADATA_FIELDS,
)
from app.services.content_providers.epub.artifact_codec import (
    artifact_article_from_payload,
    epub_package_from_payload,
)
from app.services.content_providers.epub.core_projection import project_epub_bundle
from app.services.content_providers.epub.delivery_manifest import EpubDeliveryManifest
from app.services.content_providers.epub.image_projection import project_image_urls
from app.services.content_providers.epub.types import EpubPackage
from app.services.content_providers.epub_provider import (
    EpubArtifactConsistencyError,
    EpubLoadResult,
    EpubProvider,
)
from app.services.core.source_id import EPUB_UNIT_MODEL_VERSION


REVISION = "a" * 64
CASES = json.loads(
    (Path(__file__).parent / "fixtures/content_delivery/epub_core_v1.json").read_text(
        encoding="utf-8"
    )
)["cases"]


def _article(**overrides):
    return artifact_article_from_payload(
        {"title": "Chapter", "full_text": "", **overrides}, artifact_key=REVISION
    )


def _project(article, **overrides):
    return project_epub_bundle(
        article,
        **{
            "filename": "alias.epub",
            "source_item_id": "admitted-book",
            "chapter_index": 1,
            "total_chapters": 3,
            "toc": [],
            **overrides,
        },
    )


def _load_result(articles, *, artifact=None):
    return EpubLoadResult(
        filename="loaded.epub",
        package=EpubPackage(
            "unopened.epub", "OPS/book.opf", "OPS", None, None, {}, {}, []
        ),
        articles=tuple(articles),
        parse_report={},
        artifact=artifact,
    )


def _forbidden(*args, **kwargs):
    raise AssertionError("Pure projection must not access files or discover a provider")


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["id"])
def test_decoded_article_and_descriptor_toc_match_frozen_core(case, monkeypatch):
    # These immutable vectors characterize the v8 default epoch, including
    # explicit nulls. Live defaults have a separate current-version test below.
    monkeypatch.setattr(core_projection, "EPUB_UNIT_MODEL_VERSION", 8)
    monkeypatch.setattr(toc_metadata, "EPUB_UNIT_MODEL_VERSION", 8)
    # Navigation comes from descriptors + decoded package, not from another
    # projected chapter or the expected output. Goldens remain unchanged.
    admission = case["admission"]
    directory = EpubDeliveryManifest.model_validate_json(json.dumps(case["directory"]))
    load = EpubLoadResult(
        admission["filename"],
        epub_package_from_payload(case["package"]),
        tuple(directory.articles),
        {},
    )
    before = deepcopy(load)
    provider = object.__new__(EpubProvider)
    monkeypatch.setattr(EpubProvider, "__init__", _forbidden)
    monkeypatch.setattr(EpubProvider, "get_book_id", _forbidden)
    monkeypatch.setattr(EpubProvider, "_load_epub", _forbidden)
    toc = provider.project_admitted_toc(load, source_item_id=directory.source_item_id)
    assert load == before
    bundle = project_epub_bundle(
        artifact_article_from_payload(
            case["article"], artifact_key=directory.artifact_key
        ),
        filename=admission["filename"],
        source_item_id=directory.source_item_id,
        chapter_index=admission["chapter_index"],
        total_chapters=len(directory.articles),
        toc=toc,
        classification_sentence_count=admission["classification_sentence_count"],
    )
    # Images remain outside the one-article projection, with their existing owner.
    urls = project_image_urls(directory, bundle.blocks, item_id=admission["item_id"])
    if urls:
        bundle.metadata["image_delivery_urls"] = urls
    payload = build_core_bundle_payload(bundle, admission["include_sentences"])
    actual = project_reading_core(payload, admission["requested_source_id"])
    assert (
        json.loads(actual.model_dump_json(exclude_none=True)) == case["expected_core"]
    )


def test_projection_is_deterministic_without_files_or_provider(monkeypatch):
    article = _article(full_text="One sentence. Two sentences. Three sentences.")
    with monkeypatch.context() as guard:
        guard.setattr(EpubProvider, "__init__", _forbidden)
        guard.setattr(EpubProvider, "get_book_id", _forbidden)
        guard.setattr(EpubProvider, "_load_epub", _forbidden)
        guard.setattr("builtins.open", _forbidden)
        guard.setattr("io.open", _forbidden)
        guard.setattr(Path, "stat", _forbidden)
        guard.setattr(Path, "iterdir", _forbidden)
        first = _project(article)
        second = _project(article)
    assert first == second
    assert first.metadata["content_profile"] == "prose"
    first.metadata["capabilities"]["has_audio"] = True
    assert second.metadata["capabilities"]["has_audio"] is False


def test_blocks_are_deep_copied_and_inputs_are_not_mutated():
    article = _article(
        blocks=[
            {
                "type": "paragraph",
                "text": "Hello.",
                "sentences": ["Hello."],
                "sentence_spans": [{"start": 0, "end": 6}],
                "inline_spans": [
                    {
                        "start": 0,
                        "end": 5,
                        "kind": "emphasis",
                        "attributes": {"key": "value"},
                    }
                ],
                "block_id": "stored",
            }
        ],
        document_spans=[{"document_path": "OPS/chapter.xhtml", "optional": None}],
    )
    toc = [{"title": "Navigation", "children": [{"title": "Child"}]}]
    before, toc_before = deepcopy(article), deepcopy(toc)
    bundle = _project(MappingProxyType(article), toc=toc)
    assert article == before
    assert toc == toc_before
    block = bundle.blocks[0]
    assert block is not article["blocks"][0]
    block.sentences.append("New sentence.")
    block.sentence_spans[0].end = 0
    block.inline_spans[0].attributes["key"] = "changed"
    assert article == before


@pytest.mark.parametrize(
    ("fields", "marker"),
    [
        ({}, f"@u{EPUB_UNIT_MODEL_VERSION}"),
        ({"unit_model_version": None}, f"@u{EPUB_UNIT_MODEL_VERSION}"),
        ({"unit_model_version": 0}, f"@u{EPUB_UNIT_MODEL_VERSION}"),
        ({"unit_model_version": ""}, f"@u{EPUB_UNIT_MODEL_VERSION}"),
        ({"unit_model_version": 1}, ""),
        ({"unit_model_version": 7}, "@u7"),
    ],
    ids=["missing", "null", "zero", "empty", "legacy", "explicit"],
)
def test_source_identity_uses_explicit_book_and_existing_version_default(
    fields, marker
):
    bundle = _project(
        _article(source_item_id="ignored-book", source_id="OPS/ch.xhtml", **fields)
    )
    assert bundle.id == f"epub:admitted-book{marker}:1"
    assert bundle.metadata["source_item_id"] == "admitted-book"
    assert bundle.metadata["filename"] == "alias.epub"
    assert ("unit_model_version" in bundle.metadata) == ("unit_model_version" in fields)


@pytest.mark.parametrize(
    ("profile", "progress", "expected_progress"),
    [
        ("prose", None, "sentence"),
        ("mixed", "", "sentence"),
        ("image_pages", None, "page"),
        ("fixed_layout", None, "page"),
        ("prose", "page", "page"),
        ("fixed_layout", "region", "region"),
    ],
)
def test_progress_capabilities_and_stable_page_anchors(
    profile, progress, expected_progress
):
    article = _article(
        content_profile=profile,
        progress_unit=progress,
        blocks=[
            {"type": "image", "image_path": "one.png", "page_index": 90},
            {"type": "paragraph", "page_index": 77},
            {"type": "image", "image_path": "two.png"},
        ],
    )
    bundle = _project(article)
    assert bundle.metadata["progress_unit"] == expected_progress
    assert bundle.metadata["capabilities"]["supports_sentence_study"] == (
        profile == "prose"
    )
    assert [block.block_id for block in bundle.blocks] == ["b0", "b1", "b2"]
    assert [block.anchor_id for block in bundle.blocks] == [
        f"{bundle.id}#b{i}" for i in range(3)
    ]
    assert [block.page_index for block in bundle.blocks] == (
        [0, 77, 1] if expected_progress == "page" else [90, 77, None]
    )


@pytest.mark.parametrize("include_nulls", [False, True])
def test_metadata_defaults_allowlist_and_null_presence(include_nulls):
    fields = dict.fromkeys(EPUB_BUNDLE_METADATA_FIELDS) if include_nulls else {}
    bundle = _project(
        {
            "title": "Chapter",
            "full_text": "",
            **fields,
            "parse_report": {"private": "ignored"},
            "lookup_counts": {"private": 4},
            "capabilities": {"has_audio": True},
            "image_delivery_urls": {"ignored": "ignored"},
        }
    )
    assert bundle.metadata == {
        "filename": "alias.epub",
        "source_item_id": "admitted-book",
        "chapter_index": 1,
        "total_chapters": 3,
        "content_profile": "mixed",
        "progress_unit": "sentence",
        "toc": [],
        "capabilities": {
            "has_catalog": True,
            "has_units": True,
            "has_text": True,
            "has_segments": True,
            "has_audio": False,
            "has_images": True,
            "has_timeline": False,
            "has_region_alignment": False,
            "supports_tts_fallback": True,
            "supports_highlight": True,
            "supports_sentence_study": False,
        },
        "has_stable_anchors": True,
        "anchor_version": 1,
        "artifact_key": None,
        "artifact_schema_version": None,
        "parser_schema_version": None,
        "document_schema_version": None,
        "index_schema_version": None,
        **fields,
    }
    assert bundle.blocks == []


@pytest.mark.parametrize(
    ("fields", "pinned_count", "profile"),
    [
        ({"block_sentence_count": 0}, 99, "mixed"),
        ({"block_sentence_count": 3}, 0, "prose"),
        (
            {"blocks": [{"type": "heading", "sentences": ["One.", "Two.", "Three."]}]},
            99,
            "mixed",
        ),
        (
            {"blocks": [{"type": "paragraph", "sentences": ["", " ", "Three."]}]},
            0,
            "prose",
        ),
        ({"content_profile": "fixed_layout"}, 99, "fixed_layout"),
    ],
    ids=[
        "declared-zero",
        "declared-prose",
        "non-paragraph",
        "paragraph-slots",
        "declared-profile",
    ],
)
def test_pinned_classification_count_never_overrides_article_evidence(
    fields, pinned_count, profile
):
    assert (
        _project(
            _article(**fields), classification_sentence_count=pinned_count
        ).metadata["content_profile"]
        == profile
    )


@pytest.mark.parametrize(
    ("count", "profile"), [(0, "image_pages"), (2, "image_pages"), (3, "prose")]
)
def test_pinned_legacy_classification_does_not_split_full_text(
    count, profile, monkeypatch
):
    article = _article(full_text="Never split this.", raw_images=["page.png"])
    monkeypatch.setattr(core_projection, "count_epub_article_sentences", _forbidden)
    bundle = _project(article, classification_sentence_count=count)
    assert bundle.metadata["content_profile"] == profile
    assert bundle.full_text == article["full_text"]
    assert build_core_bundle_payload(bundle, True)["sentence_count"] == 0


def test_declared_null_count_is_not_treated_as_missing():
    with pytest.raises(TypeError):
        _project(_article(block_sentence_count=None), classification_sentence_count=3)


@pytest.mark.parametrize("count", [-1, True, 3.0])
def test_invalid_pinned_legacy_count_is_rejected(count):
    with pytest.raises(ValueError, match="Classification sentence count"):
        _project(_article(), classification_sentence_count=count)


@pytest.mark.parametrize(("index", "total"), [(-1, 3), (3, 3), (0, 0), (0, -1)])
def test_invalid_chapter_bounds_are_rejected(index, total):
    with pytest.raises(IndexError, match="out of range"):
        _project(_article(), chapter_index=index, total_chapters=total)


@pytest.mark.parametrize("index", [0.5, "0", None])
def test_non_integer_chapter_index_is_rejected(index):
    with pytest.raises(TypeError, match="Chapter index"):
        _project(_article(), chapter_index=index)


@pytest.mark.parametrize("identity", [None, "", " \t"])
def test_explicit_identity_is_required_even_for_empty_navigation(identity, monkeypatch):
    provider = object.__new__(EpubProvider)
    monkeypatch.setattr(provider, "_build_toc_from_load", _forbidden)
    with pytest.raises(EpubArtifactConsistencyError, match="identity is missing"):
        provider.project_admitted_toc(_load_result([]), source_item_id=identity)
    with pytest.raises(ValueError, match="item_id must not be empty"):
        _project(_article(), source_item_id=identity)


@pytest.mark.parametrize("identity_source", ["artifact", "article", "file"])
def test_provider_retains_identity_and_revision_precedence(
    identity_source, monkeypatch
):
    provider = object.__new__(EpubProvider)
    article = _article(
        source_item_id="article-book" if identity_source != "file" else None
    )
    artifact = (
        SimpleNamespace(source_item_id="artifact-book", artifact_key="b" * 64)
        if identity_source == "artifact"
        else None
    )
    load = _load_result([article], artifact=artifact)
    before = deepcopy(article)
    lookups = []
    monkeypatch.setattr(
        provider, "get_book_id", lambda ref: lookups.append(ref) or "file-book"
    )
    bundle = provider._bundle_from_load_result(
        load, file_ref="file-alias", requested_filename="request.epub", chapter_index=0
    )
    assert bundle.id == f"epub:{identity_source}-book@u{EPUB_UNIT_MODEL_VERSION}:0"
    assert bundle.metadata["filename"] == "loaded.epub"
    assert bundle.metadata["artifact_key"] == (
        "b" * 64 if artifact is not None else REVISION
    )
    assert bundle.metadata["toc"][0]["source_id"] == bundle.id
    assert lookups == (["file-alias"] if identity_source == "file" else [])
    assert article == before


@pytest.mark.parametrize(
    ("articles", "index", "error"),
    [([], 0, ValueError), ([{}], -1, IndexError), ([{}], 1, IndexError)],
)
def test_provider_rejects_invalid_chapter_before_identity_lookup(
    articles, index, error, monkeypatch
):
    provider = object.__new__(EpubProvider)
    monkeypatch.setattr(provider, "get_book_id", _forbidden)
    with pytest.raises(error):
        provider._bundle_from_load_result(
            _load_result(articles),
            file_ref="missing",
            requested_filename="missing",
            chapter_index=index,
        )


def test_provider_still_rejects_unresolved_file_identity(monkeypatch):
    provider = object.__new__(EpubProvider)
    monkeypatch.setattr(provider, "get_book_id", lambda ref: None)
    with pytest.raises(FileNotFoundError, match="Unable to resolve EPUB id"):
        provider._bundle_from_load_result(
            _load_result([_article()]),
            file_ref="missing",
            requested_filename="missing",
            chapter_index=0,
        )
