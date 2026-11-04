"""Semantic parity and bounded ownership of streamed canonical block projection."""

from copy import deepcopy
import hashlib
from io import BytesIO
import itertools
import json
from pathlib import Path
from random import Random
from types import SimpleNamespace
import tracemalloc

from pydantic import TypeAdapter, ValidationError
import pytest

from app.models.content.content_schemas import ContentBundle
from app.services.content.core.bundle_projection import build_core_bundle_payload
from app.services.content.core.reading_cache_projection import project_reading_core
from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    artifact_article_from_payload,
    canonical_json_bytes,
)
from app.services.content_providers.epub.block_projection import (
    _integer,
    _ignored_float,
    inspect_article_blocks,
    project_article_blocks,
)
from app.services.content_providers.epub.fragment_index import CanonicalFragmentIndex
from app.services.content_providers.epub.span_json import JsonWriter
from app.services.content_providers.epub_provider import EpubProvider
from app.services.core.managed_storage import StorageError

BUNDLE_ID = "epub:example@u8:7"
REVISION = "a" * 64


def expected_projection(article, *, progress="sentence", core=False, include=True):
    decoded = artifact_article_from_payload(deepcopy(article), artifact_key=REVISION)
    blocks = EpubProvider()._assign_stable_anchors(
        list(decoded["blocks"]), BUNDLE_ID, progress
    )
    bundle = ContentBundle(
        id=BUNDLE_ID,
        source_type="epub",
        title="Chapter",
        full_text="independent",
        blocks=blocks,
        metadata={"artifact_key": REVISION},
    )
    payload = build_core_bundle_payload(bundle, include)
    if core:
        payload = project_reading_core(payload).model_dump(
            mode="json", exclude_none=True
        )
    return payload


def project(
    tmp_path,
    article,
    *,
    progress="sentence",
    core=False,
    include=True,
    maximum=32 * 1024**2,
):
    source = tmp_path / "chapter.json"
    source.write_bytes(canonical_json_bytes(article))
    blocks, sentences = BytesIO(), BytesIO()
    with CanonicalFragmentIndex(
        source, tmp_path / "index.sqlite", max_index_bytes=16 * 1024**2
    ) as index:
        facts = project_article_blocks(
            index,
            bundle_id=BUNDLE_ID,
            progress_unit=progress,
            blocks=JsonWriter(blocks, maximum=maximum),
            sentences=JsonWriter(sentences, maximum=maximum) if include else None,
            core=core,
        )
        assert (
            inspect_article_blocks(index, bundle_id=BUNDLE_ID, progress_unit=progress)
            == facts
        )
    return (
        json.loads(blocks.getvalue()),
        json.loads(sentences.getvalue()) if include else None,
        facts,
    )


@pytest.mark.parametrize(
    "block",
    [
        {"type": "unknown"},
        {"type": "paragraph", "sentences": [None]},
        {"type": "paragraph", "sentence_spans": [{"start": -1, "end": 2}]},
        {
            "type": "paragraph",
            "inline_spans": [
                {"start": 0, "end": 1, "kind": "x", "attributes": {"key": 1}}
            ],
        },
        {"type": "paragraph", "start_time": {}},
        {"type": "paragraph", "list_level": "bad"},
        {"type": "paragraph", "first_line_indent_em": -1},
        {"type": "paragraph", "text_align": "unbounded-css"},
    ],
)
def test_facts_only_still_consumes_nested_and_omitted_field_validators(tmp_path, block):
    source = tmp_path / "chapter.json"
    source.write_bytes(canonical_json_bytes({"blocks": [block]}))
    with CanonicalFragmentIndex(
        source, tmp_path / "index.sqlite", max_index_bytes=1024**2
    ) as index:
        with pytest.raises(EpubArtifactCodecError):
            inspect_article_blocks(index, bundle_id=BUNDLE_ID, progress_unit="sentence")


def test_facts_only_never_copies_large_validated_text_tokens(tmp_path, monkeypatch):
    source = tmp_path / "chapter.json"
    source.write_bytes(
        canonical_json_bytes(
            {
                "blocks": [
                    {
                        "type": "paragraph",
                        "text": "long text " * 50000,
                        "sentences": ["long sentence " * 50000, ""],
                        "inline_spans": [
                            {
                                "start": 0,
                                "end": 1,
                                "kind": "kind" * 50000,
                                "attributes": {"key" * 50000: "value" * 50000},
                            }
                        ],
                    }
                ]
            }
        )
    )
    with CanonicalFragmentIndex(
        source, tmp_path / "index.sqlite", max_index_bytes=1024**2
    ) as index:

        def forbidden(*args, **kwargs):
            raise AssertionError("facts inspection must not copy content values")

        monkeypatch.setattr(index, "copy", forbidden)
        facts = inspect_article_blocks(
            index, bundle_id=BUNDLE_ID, progress_unit="sentence"
        )
        assert facts.sentence_count == 2 and facts.block_count == 1
        assert (
            facts.progress_total(progress_unit="sentence", content_profile="prose") == 2
        )


@pytest.mark.parametrize(
    "core,include,progress",
    itertools.product([True, False], [True, False], ["sentence", "page", "region"]),
)
def test_block_defaults_enums_coercions_and_anchors_match_current_projection(
    tmp_path, core, include, progress
):
    article = {
        "blocks": [
            {
                "type": "paragraph",
                "block_id": "old",
                "anchor_id": "discarded",
                "text": "A\n文🍀",
                "sentences": ["", "  spaced  ", "Third."],
                "source_fragment": "frag",
                "white_space": "pre",
                "first_line_indent_em": 0.0,
                "text_align": "justify",
                "list_kind": "ordered",
                "list_level": "1",
                "list_index": True,
                "sentence_spans": [
                    {"start": False, "end": "2"},
                    {"start": "2.0", "end": 9.0},
                ],
                "inline_spans": [
                    {
                        "kind": "emphasis",
                        "start": 0,
                        "end": 2,
                        "attributes": {"quoted\nkey": "日本語"},
                        "ignored": [1],
                    }
                ],
                "page_index": "8",
                "unknown": {"arbitrary": [1, 2]},
            },
            {
                "type": "heading",
                "sentences": ["not flattened"],
                "level": "+002",
                "first_line_indent_em": 1.2,
                "text_align": "center",
                "inline_spans": [{"kind": "strong", "start": 0, "end": 0}],
            },
            {
                "type": "image",
                "image_path": "OEBPS/a.png",
                "alt": "",
                "caption": None,
                "image_width": "-1",
                "image_height": 1e4,
                "page_index": 90,
            },
            {"type": "image", "page_index": -1},
            {"type": "subtitle", "page_index": -7},
            {
                "type": "audio_segment",
                "start_time": "NaN",
                "end_time": "Infinity",
                "sentences": ["not flattened"],
            },
        ]
    }
    blocks, sentences, facts = project(
        tmp_path, article, progress=progress, core=core, include=include
    )
    expected = expected_projection(
        article, progress=progress, core=core, include=include
    )
    assert blocks == expected["blocks"]
    assert (blocks[0]["first_line_indent_em"], blocks[0]["text_align"]) == (
        0.0,
        "justify",
    )
    assert (blocks[1]["first_line_indent_em"], blocks[1]["text_align"]) == (
        1.2,
        "center",
    )
    assert sentences == expected.get("sentences")
    assert facts.sentence_count == expected["sentence_count"] == 3
    assert facts.block_count == 6 and facts.image_count == 2
    assert facts.maximum_page_index == (8 if progress == "page" else 90)
    assert facts.progress_total(progress_unit=progress, content_profile="mixed") == (
        9 if progress == "page" else 3
    )


@pytest.mark.parametrize("blocks", [None, False, 0, 0.0, "", {}, []])
def test_falsey_block_values_keep_codec_empty_array_semantics(tmp_path, blocks):
    projected, sentences, facts = project(tmp_path, {"blocks": blocks})
    assert projected == sentences == []
    assert facts.sentence_count == facts.block_count == facts.image_count == 0
    assert (
        facts.progress_total(progress_unit="page", content_profile="fixed_layout") == 1
    )
    assert facts.progress_total(progress_unit="page", content_profile="mixed") == 0


def test_missing_blocks_stays_empty(tmp_path):
    blocks, sentences, facts = project(
        tmp_path, {"full_text": "Do not rebuild or split it here."}
    )
    assert blocks == sentences == [] and facts.sentence_count == 0


@pytest.mark.parametrize(
    "patch",
    [
        {"type": None},
        {"type": "unknown"},
        {"type": 1},
        {"text": 1},
        {"block_id": []},
        {"anchor_id": False},
        {"sentences": None},
        {"sentences": {}},
        {"sentences": [1]},
        {"sentences": [None]},
        {"sentence_spans": None},
        {"inline_spans": {}},
        {"sentence_spans": [None]},
        {"sentence_spans": [{}]},
        {"sentence_spans": [{"start": -1, "end": 1}]},
        {"sentence_spans": [{"start": 2, "end": 1}]},
        {"inline_spans": ["text"]},
        {"inline_spans": [{"start": 0, "end": 1}]},
        {"inline_spans": [{"kind": None, "start": 0, "end": 1}]},
        {"inline_spans": [{"kind": "x", "start": 0, "end": 1, "attributes": None}]},
        {
            "inline_spans": [
                {"kind": "x", "start": 0, "end": 1, "attributes": {"key": 1}}
            ]
        },
        {"white_space": None},
        {"white_space": "inherit"},
        {"list_kind": "custom"},
        {"level": 1.5},
        {"page_index": []},
        {"image_width": "1e2"},
        {"start_time": {}},
        {"end_time": "none"},
    ],
)
def test_invalid_known_fields_fail_even_when_not_emitted(tmp_path, patch):
    article = {"blocks": [{"type": "paragraph", **patch}]}
    with pytest.raises(ValidationError):
        expected_projection(article)
    with pytest.raises(EpubArtifactCodecError):
        project(tmp_path, article, include=False)
    assert not (tmp_path / "index.sqlite").exists()


@pytest.mark.parametrize(
    "collection", [True, 1, "blocks", {"a": []}, [None], [[]], ["text"], [{}]]
)
def test_invalid_blocks_are_not_dropped(tmp_path, collection):
    with pytest.raises((ValidationError, EpubArtifactCodecError)):
        expected_projection({"blocks": collection})
    with pytest.raises(EpubArtifactCodecError):
        project(tmp_path, {"blocks": collection})


@pytest.mark.parametrize(
    "tail",
    [
        "1",
        "-00002",
        "+01.000",
        "1_000",
        "+0_01.0",
        "1.0_0",
        "1.",
        "\uff11",
        "1e3",
        "nan",
        "",
        "+",
        "1__0",
        "1\t0",
        "_1",
    ],
)
def test_long_integer_strings_match_pydantic_without_a_scalar_allocation(
    tmp_path, tail
):
    value = " " * 20000 + tail + "\u0085" * 20000
    article = {"blocks": [{"type": "paragraph", "list_level": value}]}
    try:
        expected = expected_projection(article)
    except ValidationError:
        with pytest.raises(EpubArtifactCodecError):
            project(tmp_path, article)
    else:
        blocks, _, _ = project(tmp_path, article)
        assert blocks == expected["blocks"]


@pytest.mark.parametrize(
    "value",
    [
        "0" * 20000 + "23",
        "0_" * 10000 + "1",
        "1." + "0" * 20000,
        "-" + "0" * 20000,
        "0" * 20000 + ".1",
        "1" * 20000,
        "0" * 20000 + ".",
        "1_" + "0" * 20000,
    ],
)
def test_large_numeric_integer_forms_match_model_acceptance(tmp_path, value):
    article = {"blocks": [{"type": "paragraph", "page_index": value}]}
    try:
        expected = expected_projection(article)
    except ValidationError:
        with pytest.raises(EpubArtifactCodecError):
            project(tmp_path, article)
    else:
        assert project(tmp_path, article)[0] == expected["blocks"]


@pytest.mark.parametrize(
    "tail",
    [
        "1",
        "+Infinity",
        "-NaN",
        "inf",
        "1_000.0",
        "1.",
        ".1",
        "1.e+2",
        "1__0",
        "1._0",
        "1.0_0",
        "1e-0",
        ".",
        "",
        "1e",
        "1e+",
        "1e+0.",
        "0x1",
    ],
)
def test_long_ignored_audio_times_still_validate_like_model(tmp_path, tail):
    article = {"blocks": [{"type": "audio_segment", "end_time": " " * 20000 + tail}]}
    try:
        expected = expected_projection(article)
    except ValidationError:
        with pytest.raises(EpubArtifactCodecError):
            project(tmp_path, article)
    else:
        assert project(tmp_path, article)[0] == expected["blocks"]


@pytest.mark.parametrize(
    "value",
    [
        "1_" + "0" * 18000 + ".0",
        "1." + "0_" * 10000 + "1",
        "1e" + "0_" * 10000 + "1",
        "1e" + "0" * 18000,
        "1e" + "9" * 18000,
        "1e-" + "9" * 18000,
        "1" * 18000,
        "1" * 18000 + "_",
        "1." + "0" * 18000,
    ],
)
def test_long_float_mantissas_and_exponents_validate_without_retention(tmp_path, value):
    article = {"blocks": [{"type": "audio_segment", "start_time": value}]}
    try:
        expected = expected_projection(article)
    except ValidationError:
        with pytest.raises(EpubArtifactCodecError):
            project(tmp_path, article)
    else:
        assert project(tmp_path, article)[0] == expected["blocks"]


@pytest.mark.parametrize("kind,normalize", [(int, _integer), (float, _ignored_float)])
def test_streamed_numeric_normalization_matches_pinned_pydantic(kind, normalize):
    # Exercise the long-scalar path cheaply with short adversarial token shapes.
    # Actual >16 KiB member/index transport is covered separately above.
    class Index:
        def __init__(self, value):
            self.value = value

        def string_chunks(self, span):
            for start in range(0, len(self.value), 3):
                yield self.value[start : start + 3]

    random = Random(417)
    values = itertools.chain(
        (
            "".join(chars)
            for length in range(5)
            for chars in itertools.product("01+-.e_", repeat=length)
        ),
        (
            "".join(
                random.choices(
                    "0129+-.eE_ nNaAiIfFtyTY\t\n\u0085\x1c", k=random.randrange(1, 28)
                )
            )
            for _ in range(10000)
        ),
    )
    adapter = TypeAdapter(kind)
    span = SimpleNamespace(kind="string", size=99999)
    for value in values:
        try:
            expected = adapter.validate_python(value)
            accepted = True
        except ValidationError:
            accepted = False
        try:
            observed = adapter.validate_python(normalize(Index(value), span))
            actual = True
        except (ValidationError, EpubArtifactCodecError):
            actual = False
        assert accepted == actual, ascii(value)
        if kind is int and accepted:
            assert observed == expected, ascii(value)


class DigestSink:
    def __init__(self):
        self.size = 0
        self.digest = hashlib.sha256()

    def write(self, value):
        assert len(value) <= 64 * 1024
        self.size += len(value)
        self.digest.update(value)
        return len(value)


def test_giant_text_sentence_and_inline_attribute_remain_spans(tmp_path, monkeypatch):
    # Build input without first creating a giant Python value. Both huge ignored
    # keys and selected text must stay bounded, not just arrays of small blocks.
    source = tmp_path / "chapter.json"
    part = b"A long sentence. " * 2048
    with source.open("wb") as output:
        output.write(b'{"blocks":[{"inline_spans":[{"attributes":{"')
        for _ in range(128):
            output.write(part)
        output.write(b'":"')
        for _ in range(128):
            output.write(part)
        output.write(b'"},"end":1,"kind":"strong","start":0}],"sentences":["')
        for _ in range(128):
            output.write(part)
        output.write(b'"],"text":"')
        for _ in range(128):
            output.write(part)
        output.write(b'","type":"paragraph"}],"ignored":"')
        for _ in range(128):
            output.write(part)
        output.write(b'"}')
    assert source.stat().st_size > 20 * 1024**2
    blocks, sentences = DigestSink(), DigestSink()
    tracemalloc.start()
    try:
        with CanonicalFragmentIndex(
            source, tmp_path / "index.sqlite", max_index_bytes=1024**2
        ) as index:

            def no_reopens(*args, **kwargs):
                raise AssertionError("projection must reuse the owned source handle")

            monkeypatch.setattr(Path, "open", no_reopens)
            facts = project_article_blocks(
                index,
                bundle_id=BUNDLE_ID,
                progress_unit="sentence",
                blocks=JsonWriter(blocks, maximum=64 * 1024**2),
                sentences=JsonWriter(sentences, maximum=16 * 1024**2),
                core=True,
            )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 4 * 1024**2
    assert blocks.size > 16 * 1024**2 and sentences.size > 4 * 1024**2
    assert facts.sentence_count == facts.block_count == 1
    assert not (tmp_path / "index.sqlite").exists()


@pytest.mark.parametrize("collection", ["blocks", "sentences", "inline_spans"])
def test_large_collections_do_not_accumulate_models_or_array_elements(
    tmp_path, collection
):
    source = tmp_path / "chapter.json"
    count = 6000
    entry = {
        "blocks": b'{"sentences":["A."],"type":"paragraph"}',
        "sentences": b'"A."',
        "inline_spans": b'{"end":1,"kind":"strong","start":0}',
    }[collection]
    with source.open("wb") as output:
        output.write(
            b'{"blocks":['
            if collection == "blocks"
            else b'{"blocks":[{"' + collection.encode() + b'":['
        )
        for ordinal in range(count):
            if ordinal:
                output.write(b",")
            output.write(entry)
        output.write(b"]}" if collection == "blocks" else b'],"type":"paragraph"}]}')
    tracemalloc.start()
    try:
        with CanonicalFragmentIndex(
            source, tmp_path / "index.sqlite", max_index_bytes=32 * 1024**2
        ) as index:
            facts = project_article_blocks(
                index,
                bundle_id=BUNDLE_ID,
                progress_unit="sentence",
                blocks=JsonWriter(DigestSink(), maximum=32 * 1024**2),
                sentences=JsonWriter(DigestSink(), maximum=8 * 1024**2),
                core=False,
            )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 4 * 1024**2
    assert facts.sentence_count == (0 if collection == "inline_spans" else count)
    assert not (tmp_path / "index.sqlite").exists()


def test_output_capacity_and_short_writes_are_not_invalid_content(tmp_path):
    article = {"blocks": [{"type": "paragraph", "text": "x" * 10000}]}
    with pytest.raises(StorageError) as error:
        project(tmp_path, article, maximum=100)
    assert error.value.code == "storage.capacity_exhausted" and error.value.retryable
    assert not (tmp_path / "index.sqlite").exists()

    class Short:
        def write(self, value):
            return len(value) - 1

    with pytest.raises(StorageError) as error:
        JsonWriter(Short(), maximum=100).value("small")
    assert error.value.code == "storage.local_io_failed"


def test_writer_hash_and_size_name_exact_emitted_bytes(tmp_path):
    sink = BytesIO()
    writer = JsonWriter(sink, maximum=100)
    writer.value({"default": [], "unicode": "文"})
    assert writer.size == len(sink.getvalue())
    assert writer.digest.digest() == hashlib.sha256(sink.getvalue()).digest()
