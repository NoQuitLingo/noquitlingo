"""Exact overlapping/repair span parity without a complete sentence token list."""

from contextlib import closing
import tracemalloc

import pytest

from app.services.core.managed_storage import StorageError
from app.services.learning import collocation_span_source as spans
from app.services.learning.sentence_study_service import (
    sentence_study_service as service,
)


def chunks(text, size):
    return (text[offset : offset + size] for offset in range(0, len(text), size))


@pytest.mark.parametrize("chunk_size", [1, 2, 7, 64 * 1024])
@pytest.mark.parametrize(
    "text, phrase",
    [
        ("Take care then TAKE care and take care.", "take care"),
        ("a a a a a a a", "a a a"),
        ("a a b a a a b a a b", "a a b"),
        ("İA take care i take care İ文 take care", "i take care"),
        ("ΟΣ's take care οσ’s take care ος-s take care", "ος's take"),
        ("all--right all-right all’-right ALL’RIGHT", "all-right"),
        ("123_abc 123 abc, 123 abc", "123 abc"),
        ("界 文 alpha beta gamma", "alpha beta"),
        ("nothing here", "absent phrase"),
        ("", "two tokens"),
    ],
)
@pytest.mark.parametrize(
    "requested", [None, (0, 1), (1, 9), (4, 5), (-10, -3), (999, 1000)]
)
def test_span_resolution_preserves_overlaps_and_explicit_repair_order(
    chunk_size, text, phrase, requested
):
    words = service._tokenize_sentence_words(text)
    raw_phrase = service._tokenize_sentence_words(phrase)
    pattern = [service._normalize_word_token(word) for word in raw_phrase]
    expected = service._find_phrase_spans(words, raw_phrase)
    if requested is not None:
        expected = (
            [requested]
            if requested in expected
            else sorted(expected, key=lambda span: abs(span[0] - requested[0]))[:1]
        )
    assert list(
        spans.resolve_phrase_spans(
            chunks(text, chunk_size), pattern, requested_span=requested
        )
    ) == [
        spans.MatchedPhraseSpan(
            start,
            end,
            all(
                service._is_english_candidate_word(word)
                for word in words[start : end + 1]
            ),
        )
        for start, end in expected
    ]


def test_explicit_unrenderable_match_is_not_replaced_by_an_english_alternative():
    value = list(
        spans.resolve_phrase_spans(
            ["İ文 take i take"], ["i", "take"], requested_span=(0, 1)
        )
    )
    assert value == [spans.MatchedPhraseSpan(0, 1, False)]


@pytest.mark.parametrize("chunk_size", [1, 3, 17, 64 * 1024])
def test_file_extent_is_exact_and_closes_before_return(
    tmp_path, monkeypatch, chunk_size
):
    monkeypatch.setattr(spans, "_CHUNK", chunk_size)
    value = "İA take care, take care".encode("utf-8")
    path = tmp_path / "sentences"
    path.write_bytes(b"not part " + value + b" also not part")
    assert list(
        spans.resolve_extent_phrase_spans(
            path, offset=9, size=len(value), phrase=["take", "care"]
        )
    ) == [spans.MatchedPhraseSpan(1, 2, True), spans.MatchedPhraseSpan(3, 4, True)]
    path.rename(path.with_suffix(".closed"))


@pytest.mark.parametrize("suffix", [b"", b"\xff", b"\xf0\x9f"])
@pytest.mark.parametrize("phrase", [["take", "care"], []])
def test_complete_extent_validation_continues_after_exact_match_or_empty_phrase(
    tmp_path, suffix, phrase
):
    path = tmp_path / "sentences"
    path.write_bytes(b"take care " + suffix)
    size = path.stat().st_size + (1 if not suffix else 0)
    with pytest.raises(StorageError) as caught:
        list(
            spans.resolve_extent_phrase_spans(
                path, offset=0, size=size, phrase=phrase, requested_span=(0, 1)
            )
        )
    assert caught.value.code == "storage.integrity_failed"
    path.unlink()


def test_early_iterator_close_releases_its_file_before_owner_teardown(tmp_path):
    path = tmp_path / "sentences"
    value = b"take care " * 10000
    path.write_bytes(value)
    with closing(
        spans.resolve_extent_phrase_spans(
            path, offset=0, size=len(value), phrase=["take", "care"]
        )
    ) as matches:
        assert next(matches) == spans.MatchedPhraseSpan(0, 1, True)
    path.unlink()


def test_giant_nonmatching_token_does_not_become_an_unbounded_word_buffer(tmp_path):
    path = tmp_path / "sentences"
    with path.open("wb") as destination:
        for _ in range(256):
            destination.write(b"q" * 4096)
        destination.write(b" take care take care")
    tracemalloc.start()
    try:
        result = list(
            spans.resolve_extent_phrase_spans(
                path, offset=0, size=path.stat().st_size, phrase=["take", "care"]
            )
        )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert result == [
        spans.MatchedPhraseSpan(1, 2, True),
        spans.MatchedPhraseSpan(3, 4, True),
    ]
    assert peak < 512 * 1024


@pytest.mark.parametrize("chunk_size", [1, 7, 65536])
@pytest.mark.parametrize(
    "text",
    [
        "Take care, take care. The good thing comes up at the expense of a good plan.",
        "İ文 take İA take i take. AΣ's take care AΣ’Σ take care.",
        "the good thing and the good thing, the need to just go, come up here",
        "a a a a take care a a a a the good thing",
    ],
)
@pytest.mark.parametrize(
    "positions",
    [
        {},
        {"start_word_idx": 0, "end_word_idx": 1},
        {"start_word_idx": 7, "end_word_idx": 99},
        {"start_word_idx": -100, "end_word_idx": -2},
        {"start_word_idx": "bad", "end_word_idx": 2},
        {"start_word_idx": 3},
    ],
)
def test_streamed_resolved_items_share_complete_existing_normalization_policy(
    text, positions, chunk_size
):
    items = [
        None,
        "ignored",
        {},
        *(
            {"text": phrase, **positions}
            for phrase in [
                "take care",
                "i take",
                "a a a",
                "a a",
                "the good thing",
                "to just",
                "界 take",
                "single",
            ]
        ),
        {
            "text": "take care",
            "key_word": "taking",
            "reasoning": " why \n\t " * 100,
            "difficulty": "bad",
            "confidence": 4,
            **positions,
        },
        {"text": "take care", "difficulty": 3, **positions},
        {"text": "the good thing", "difficulty": 1, **positions},
        {"text": "good thing", "difficulty": 3, **positions},
        {
            "text": "comes up",
            "key_word": "comes",
            "difficulty": 2,
            "confidence": -1,
            **positions,
        },
        {
            "text": "at the expense of",
            "difficulty": 0,
            "confidence": "bad",
            **positions,
        },
    ]
    expected = service.normalize_cached_collocations(text, items)

    def resolve(pattern, *, requested_span):
        return spans.resolve_phrase_spans(
            chunks(text, chunk_size), pattern, requested_span=requested_span
        )

    candidates = list(service.iter_cached_collocations_for_spans(items, resolve))
    assert service._remove_nested_collocation_noise(candidates) == expected
