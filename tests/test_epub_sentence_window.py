"""Bootstrap filtering/anchor/cache identity without whole-sentence hydration."""

from contextlib import ExitStack
import hashlib
import io
import json
from types import SimpleNamespace
import tracemalloc

import pytest

from app.services.content_providers.epub.artifact_codec import canonical_json_bytes
from app.services.content_providers.epub.block_projection import inspect_article_blocks
from app.services.content_providers.epub.fragment_index import CanonicalFragmentIndex
from app.services.content_providers.epub.sentence_window import write_sentence_window
from app.services.core.managed_storage import StorageError
from app.services.learning.collocation_bootstrap_service import (
    resolve_collocation_bootstrap_anchor,
)
from app.services.learning.sentence_study_service import (
    COLLOCATION_CACHE_SCHEMA_VERSION,
    COLLOCATION_PROMPT_VERSION,
    SentenceStudyService,
)


@pytest.fixture
def service():
    result = SentenceStudyService()
    result.llm = SimpleNamespace(provider=" test-provider ", model_name=" test-model ")
    return result


def old_cache_key(sentence):
    encoded = json.dumps(
        {
            "kind": "collocation",
            "schema_version": COLLOCATION_CACHE_SCHEMA_VERSION,
            "prompt_version": COLLOCATION_PROMPT_VERSION,
            "model_signature": "test-provider:test-model",
            "sentence": sentence,
        },
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode()
    return hashlib.md5(encoded).hexdigest()


@pytest.mark.parametrize("size", [1, 2, 7, 16383, 16384, 20000])
def test_chunked_hash_preserves_existing_json_and_untrimmed_sentence_identity(
    service, size
):
    sentence = (
        '  Leading spaces\0\n\t\r\\" ’🙂界\u2028\u2029' + "x" * 20000 + " trailing  "
    )
    expected = old_cache_key(sentence)
    assert service.get_collocation_cache_key(sentence) == expected
    assert (
        service.get_collocation_cache_key_chunks(
            sentence[offset : offset + size] for offset in range(0, len(sentence), size)
        )
        == expected
    )
    assert service.get_collocation_cache_key(sentence.strip()) != expected
    assert service.get_collocation_cache_key_chunks(()) == old_cache_key("")


def index_article(tmp_path, owners, blocks):
    path = tmp_path / "article"
    path.write_bytes(canonical_json_bytes({"blocks": blocks}))
    index = owners.enter_context(
        CanonicalFragmentIndex(path, tmp_path / "index", max_index_bytes=4 * 1024**2)
    )
    inspect_article_blocks(index, bundle_id="epub:book@u8:0", progress_unit="sentence")
    return index


@pytest.mark.parametrize(
    "anchor,resume",
    [
        (None, None),
        (0, None),
        (17, None),
        (100000, None),
        (-9, None),
        (None, {"kind": "sentence", "index": 12}),
        (None, {"kind": "page", "index": 12}),
        (True, {"kind": "sentence", "index": 100000}),
    ],
)
def test_window_matches_filtered_reader_ordinals_and_anchor_policy(
    tmp_path, service, anchor, resume
):
    sentences = [
        "",
        "\t\u2000",
        *[f" \tSentence {n} 界🙂.\n" for n in range(40)],
        "   ",
        "last",
    ]
    blocks = [
        {"type": "heading", "sentences": ["not learnable"]},
        {"type": "paragraph", "sentences": sentences[:10]},
        {"type": "image", "image_path": "image.png", "sentences": ["not prose"]},
        {"type": "paragraph", "sentences": sentences[10:]},
    ]
    expected = [value.strip() for value in sentences if value.strip()]
    resolved, source = resolve_collocation_bootstrap_anchor(
        sentence_count=len(expected), anchor_hint=anchor, resume_anchor=resume
    )
    start, end = max(0, resolved - 8), min(len(expected) - 1, resolved + 15)
    with ExitStack() as owners:
        index = index_article(tmp_path, owners, blocks)
        output = io.BytesIO()
        window = write_sentence_window(
            index,
            output,
            maximum=16384,
            cache_key_for_chunks=service.get_collocation_cache_key_chunks,
            anchor_hint=anchor,
            resume_anchor=resume,
        )
    assert window.sentence_count == len(expected)
    assert (
        window.anchor_index,
        window.anchor_source,
        window.start_index,
        window.end_index,
    ) == (resolved, source, start, end)
    assert len(window.sentences) <= 24
    encoded = output.getvalue()
    for sentence in window.sentences:
        text = encoded[sentence.offset : sentence.offset + sentence.size].decode()
        assert text == expected[sentence.sentence_index]
        assert sentence.cache_key == old_cache_key(text)
    assert len(encoded) == sum(sentence.size for sentence in window.sentences)


@pytest.mark.parametrize(
    "blocks",
    [
        [],
        [{"type": "paragraph", "sentences": ["", " \n\t"]}],
        [{"type": "heading", "sentences": ["heading"]}],
    ],
)
def test_no_nonblank_paragraph_sentences_has_no_window_or_output(
    tmp_path, service, blocks
):
    with ExitStack() as owners:
        index = index_article(tmp_path, owners, blocks)
        output = io.BytesIO()
        assert (
            write_sentence_window(
                index,
                output,
                maximum=0,
                cache_key_for_chunks=service.get_collocation_cache_key_chunks,
            )
            is None
        )
        assert output.getvalue() == b""


def test_single_giant_sentence_and_whitespace_are_disk_owned_not_retained(
    tmp_path, service
):
    text = '界🙂"word\n' * 100000
    full = "\u2000" * 100000 + text + "\t" * 100000
    with ExitStack() as owners:
        index = index_article(
            tmp_path, owners, [{"type": "paragraph", "sentences": [full]}]
        )
        output = owners.enter_context((tmp_path / "sentences").open("w+b", buffering=0))
        tracemalloc.start()
        try:
            window = write_sentence_window(
                index,
                output,
                maximum=len(full.encode()),
                cache_key_for_chunks=service.get_collocation_cache_key_chunks,
            )
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        assert peak < 4 * 1024**2
        assert len(window.sentences) == 1
        assert window.sentences[0].cache_key == old_cache_key(text.strip())
        output.seek(0)
        assert output.read().decode() == text.strip()


@pytest.mark.parametrize("failure", ["capacity", "short-write", "partial-hasher"])
def test_output_failures_cannot_return_a_successful_window(tmp_path, service, failure):
    class Output(io.BytesIO):
        def write(self, value):
            return super().write(value[:-1] if failure == "short-write" else value)

    with ExitStack() as owners:
        index = index_article(
            tmp_path,
            owners,
            [{"type": "paragraph", "sentences": [" first ", " second "]}],
        )
        output = Output()
        hasher = service.get_collocation_cache_key_chunks
        if failure == "partial-hasher":

            def hasher(chunks):
                return "does-not-consume"

        with pytest.raises(StorageError) as caught:
            write_sentence_window(
                index,
                output,
                maximum=3 if failure == "capacity" else 100,
                cache_key_for_chunks=hasher,
            )
        assert (
            caught.value.code
            == {
                "capacity": "storage.capacity_exhausted",
                "short-write": "storage.local_io_failed",
                "partial-hasher": "storage.integrity_failed",
            }[failure]
        )
        assert len(output.getvalue()) <= (3 if failure == "capacity" else 100)
