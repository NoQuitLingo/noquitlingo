"""Portable ReadingCore characterization, not delivery/Worker acceptance.

The JSON file is the complete input/expected-output contract: one chapter plus
its backend directory/package context and already-admitted identities. It can be
copied to another runtime without importing this harness or private artifacts.
Expected JSON is frozen in the fixture, never recomputed in an assertion. Update
it only through explicit, reviewed offline authoring, not a pytest update mode.

These small tests exercise the real managed projection and an independent
span-backed projection. They do not exercise storage, gzip, SQL admission, alias
resolution, HTTP lifetime, resource budgets, or a prospective authority RPC.
"""

from contextlib import ExitStack
from io import BytesIO
import json
import math
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.services.content.core.bundle_projection import build_core_bundle_payload
from app.services.content.core.reading_cache_projection import project_reading_core
from app.services.content.reading.managed_epub_read import _project
from app.services.content_providers.epub import (
    article_projection,
    core_projection,
    toc_metadata,
    toc_projection,
)
from app.services.content_providers.epub.article_metadata import (
    count_epub_article_sentences,
)
from app.services.content_providers.epub.artifact_codec import (
    artifact_article_from_payload,
    canonical_json_bytes,
)
from app.services.content_providers.epub.fragment_index import CanonicalFragmentIndex
from app.services.content_providers.epub.span_json import JsonWriter
from app.services.content_providers.epub_provider import EpubProvider


def _unique_object(pairs):
    result = dict(pairs)
    assert len(result) == len(pairs), "duplicate JSON object keys"
    return result


FIXTURE_PATH = Path(__file__).parent / "fixtures/content_delivery/epub_core_v1.json"
FIXTURE = json.loads(
    FIXTURE_PATH.read_text(encoding="utf-8"), object_pairs_hook=_unique_object
)
CASES = FIXTURE["cases"]
FRAGMENTS = ("directory", "package", "article")


@pytest.fixture
def frozen_v8_defaults(monkeypatch):
    # Both independent paths must use the epoch of the frozen vectors. Keep
    # absent/null versions intact; live defaults have separate coverage.
    for module in (core_projection, toc_metadata, article_projection, toc_projection):
        monkeypatch.setattr(module, "EPUB_UNIT_MODEL_VERSION", 8)


def _assert_portable_values(value):
    """Fixture profile only; these are not new backend acceptance restrictions."""
    if isinstance(value, dict):
        for key, item in value.items():
            key.encode("utf-8")
            _assert_portable_values(item)
    elif isinstance(value, list):
        for item in value:
            _assert_portable_values(item)
    elif isinstance(value, str):
        value.encode("utf-8")
    elif type(value) in (int, float):
        assert math.isfinite(value) and abs(value) <= 2**53 - 1
    else:
        assert value is None or type(value) is bool


def test_fixture_v1_is_self_contained_and_portable():
    assert FIXTURE["version"] == 1
    ids = [case["id"] for case in CASES]
    assert ids and len(set(ids)) == len(ids)
    _assert_portable_values(FIXTURE)
    for case in CASES:
        assert set(case) == {
            "id",
            "notes",
            "directory",
            "package",
            "article",
            "admission",
            "expected_core",
        }
        assert len(case["id"]) <= 32
        admission = case["admission"]
        assert set(admission) == {
            "filename",
            "item_id",
            "canonical_source_id",
            "requested_source_id",
            "chapter_index",
            "classification_sentence_count",
            "include_sentences",
        }
        assert type(admission["include_sentences"]) is bool
        assert type(admission["classification_sentence_count"]) is int
        assert admission["classification_sentence_count"] >= 0
        assert isinstance(case["article"]["title"], str)
        assert isinstance(case["article"]["full_text"], str)
        expected = case["expected_core"]
        assert expected["id"] == admission["canonical_source_id"]
        assert expected["requested_source_id"] == admission["requested_source_id"]
        assert expected["core_revision"] == case["directory"]["artifact_key"]
        assert ("sentences" in expected) == admission["include_sentences"]
        for block in case["article"].get("blocks", []):
            if block.get("sentence_spans"):
                for span, sentence in zip(
                    block["sentence_spans"], block["sentences"], strict=True
                ):
                    assert block["text"][span["start"] : span["end"]] == sentence


@pytest.mark.usefixtures("frozen_v8_defaults")
@pytest.mark.parametrize("case", CASES, ids=lambda case: case["id"])
def test_managed_core_matches_frozen_http_json(case, monkeypatch):
    def forbidden_discovery(*args, **kwargs):
        pytest.fail("portable projection must not discover or load a source EPUB")

    monkeypatch.setattr(EpubProvider, "get_book_id", forbidden_discovery)
    monkeypatch.setattr(EpubProvider, "_load_epub", forbidden_discovery)
    admission = case["admission"]
    revision = case["directory"]["artifact_key"]
    # Only the detached fields read by _project: no SQL rows, managed storage,
    # artifact store fixture, or independently regenerated chapter descriptors.
    read = SimpleNamespace(
        indexed=SimpleNamespace(
            filename=admission["filename"],
            chapter_index=admission["chapter_index"],
            classification_sentence_count=admission["classification_sentence_count"],
        ),
        chapter=SimpleNamespace(revision=revision, item_id=admission["item_id"]),
        source_id=admission["canonical_source_id"],
    )
    decoded = artifact_article_from_payload(case["article"], artifact_key=revision)
    assert (
        count_epub_article_sentences(decoded)
        == admission["classification_sentence_count"]
    )
    bundle = _project(read, *(canonical_json_bytes(case[name]) for name in FRAGMENTS))
    payload = build_core_bundle_payload(bundle, admission["include_sentences"])
    # Match content_bundle.serialize_core, not exclude_unset or recursive null
    # stripping (null values inside the metadata dictionary deliberately survive).
    encoded = project_reading_core(
        payload, admission["requested_source_id"]
    ).model_dump_json(exclude_none=True)
    assert (
        json.loads(encoded, object_pairs_hook=_unique_object) == case["expected_core"]
    )


@pytest.mark.usefixtures("frozen_v8_defaults")
@pytest.mark.parametrize("case", CASES, ids=lambda case: case["id"])
def test_span_core_independently_matches_frozen_http_json(case, tmp_path):
    admission = case["admission"]
    # This lane never calls _project, the provider, or the ReadingCore model to
    # obtain its output/expected value. Tiny in-memory output handles suffice;
    # real canonical indexes and path/TOC/image projection still run unchanged.
    with ExitStack() as owners:
        indexes = []
        for name in FRAGMENTS:
            source = tmp_path / f"{name}.json"
            source.write_bytes(canonical_json_bytes(case[name]))
            indexes.append(
                owners.enter_context(
                    CanonicalFragmentIndex(
                        source,
                        tmp_path / f"{name}.sqlite",
                        max_index_bytes=2 * 1024**2,
                    )
                )
            )
        streams = {
            name: owners.enter_context(BytesIO())
            for name in ("core", "blocks", "sentences", "toc", "path")
        }
        writers = {
            name: JsonWriter(streams[name], maximum=128 * 1024)
            for name in ("core", "blocks", "sentences", "toc")
        }
        facts = article_projection.project_article(
            *indexes,
            filename=admission["filename"],
            chapter_index=admission["chapter_index"],
            artifact_key=case["directory"]["artifact_key"],
            source_id=admission["canonical_source_id"],
            requested_source_id=admission["requested_source_id"],
            classification_sentence_count=admission["classification_sentence_count"],
            managed_item_id=admission["item_id"],
            core=True,
            output=writers["core"],
            blocks=writers["blocks"],
            sentences=writers["sentences"] if admission["include_sentences"] else None,
            toc=writers["toc"],
            path_scratch=streams["path"],
            maximum_path_bytes=128 * 1024,
        )
        actual = json.loads(
            streams["core"].getvalue(), object_pairs_hook=_unique_object
        )
        assert actual == case["expected_core"]
        assert facts.source_id == case["expected_core"]["id"]
        assert facts.sentence_count == case["expected_core"]["sentence_count"]
    assert not list(tmp_path.glob("*.sqlite"))
