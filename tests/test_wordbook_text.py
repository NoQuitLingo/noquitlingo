"""Streaming wordbook matching preserves the existing whole-text regex semantics."""

import random
import re
import tracemalloc

import pytest

from app.services.learning.wordbook_text import identify_wordbook_words


def oracle(text, candidates):
    tokens = set(re.findall(r"\b[a-zA-Z]+\b", text.lower()))
    return [word for word in candidates if word in tokens]


def chunks(text, size):
    return (text[start : start + size] for start in range(0, len(text), size))


@pytest.mark.parametrize("size", [1, 2, 3, 7, 64, 65536])
@pytest.mark.parametrize(
    "text",
    [
        "APPLE apple, Pear! (apple) BANANA banana.",
        "apple2 2apple _apple apple_ apple٣ Ⅷapple apple文 文apple apple\u0301pear",
        "it's mother's don't take-care hello.world",
        "\u0130 I\u0307 i\u0307 \u0130x x\u0130 \u212aelvin \u017felvin",
        "aΣ Σa ΣΣΣ aΣ'a Σ'a ΟΣ. ΟΣΣ! ΟΣ\u0301Α",
        "apple\x00pear\nApple\tpear\u200cbanana\u200dgrape",
        "a aa aaa aaaa aaaaa aaaaaa; to be OR not to be",
        "",
    ],
)
def test_matches_whole_text_regex_across_character_and_unicode_boundaries(text, size):
    candidates = [
        "",
        "apple",
        "APPLE",
        "pear",
        "banana",
        "apple",
        "it's",
        "s",
        "mother",
        "don",
        "t",
        "take",
        "care",
        "hello",
        "world",
        "i",
        "x",
        "xi",
        "kelvin",
        "ſelvin",
        "a",
        "aa",
        "aaa",
        "aaaaa",
        "to",
        "be",
        "or",
        "not",
    ]
    assert identify_wordbook_words(chunks(text, size), candidates) == oracle(
        text, candidates
    )


def test_long_unmatched_run_never_matches_a_truncated_prefix():
    for size in (1, 2, 7, 8192):
        text = "needle" + "a" * 100000 + " needle needle2 needle_ needle文 needle"
        assert identify_wordbook_words(chunks(text, size), ["needle"] * 2) == [
            "needle",
            "needle",
        ]
        assert identify_wordbook_words(chunks(text[:100006], size), ["needle"]) == []


def test_all_unicode_boundary_and_lowercase_classes_match_python_regex():
    # Every scalar is tested with both ASCII neighbors. Grouping many probes in
    # one string avoids one regex/iterator allocation per code point. The test
    # compares sets per batch, and the randomized test distinguishes positions.
    candidates = ["a", "b", "ab", "aa", "bb", "akb", "aib", "ai", "b", "aab", "abb"]
    for first in range(0, 0x110000, 1024):
        probes = [chr(point) for point in range(first, min(first + 1024, 0x110000))]
        text = " ".join("a" + char + "b " + char + "a b" + char for char in probes)
        assert identify_wordbook_words(chunks(text, 97), candidates) == oracle(
            text, candidates
        )


def test_randomized_chunk_sizes_keep_exact_candidate_order_and_multiplicity():
    rng = random.Random(20260927)
    alphabet = "aAbBcCdDeEiIKkΣΟßſKİ_0123٣文😀'-. \t\n\x00\u0307"
    for _ in range(500):
        text = "".join(rng.choices(alphabet, k=300))
        tokens = sorted(set(re.findall(r"\b[a-zA-Z]+\b", text.lower())))
        candidates = ["absent", *tokens, *reversed(tokens), "ABC", "a b", "K"]
        rng.shuffle(candidates)
        size = rng.randrange(1, 80)
        assert identify_wordbook_words(chunks(text, size), candidates) == oracle(
            text, candidates
        )


def test_giant_unmatched_tokens_and_many_distinct_words_do_not_accumulate_text_tokens():
    def stream():
        yield "needle "
        for _ in range(1024):
            yield "a" * 8192
        yield " needle2 "
        for count in range(20000):
            # Distinct ASCII words without allocating the entire text/token set.
            yield (
                "x"
                + "".join(chr(97 + (count // 26**power) % 26) for power in range(4))
                + " "
            )
        yield " ending"

    tracemalloc.start()
    try:
        assert identify_wordbook_words(stream(), ["needle", "ending", "absent"]) == [
            "needle",
            "ending",
        ]
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 256 * 1024


def test_no_eligible_candidates_do_not_consume_content():
    def forbidden():
        pytest.fail("no candidate can match a lowercased ASCII word")
        yield "never"

    assert (
        identify_wordbook_words(forbidden(), ["", "Mixed", "two words", "123", "文"])
        == []
    )
