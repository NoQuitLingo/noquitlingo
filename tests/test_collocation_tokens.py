"""Pure token projection, not collocation normalization or reader integration."""

from collections.abc import Iterable, Iterator, Sequence
from itertools import repeat
from random import Random
import re
import sys
import tracemalloc
import unicodedata

import pytest

from app.services.learning import sentence_study_service as sentence_domain
from app.services.learning import collocation_tokens
from app.services.learning.collocation_tokens import (
    SentenceTokenMatch,
    matching_sentence_tokens,
)


_REFERENCE = sentence_domain.sentence_study_service
_CHUNK_SIZES = (1, 2, 3, 4, 5, 7, 8, 11, 16, 31, 64, 127, 1024)


def _reference_matches(
    sentence: str, candidates: Sequence[str]
) -> list[SentenceTokenMatch]:
    """Use the whole original regex token for BOTH independent domain methods."""
    matches = []
    for index, raw in enumerate(sentence_domain.WORD_TOKEN_REGEX.findall(sentence)):
        normalized = _REFERENCE._normalize_word_token(raw)
        matches.append(
            SentenceTokenMatch(
                index,
                normalized if normalized in candidates else None,
                _REFERENCE._is_english_candidate_word(raw),
            )
        )
    return matches


def _all_candidates(sentence: str) -> tuple[str, ...]:
    return tuple(
        dict.fromkeys(
            _REFERENCE._normalize_word_token(raw)
            for raw in sentence_domain.WORD_TOKEN_REGEX.findall(sentence)
        )
    )


def _chunks(sentence: str, size: int) -> Iterator[str]:
    # A one-shot iterable, including empty chunks at every possible state.
    yield ""
    for offset in range(0, len(sentence), size):
        yield sentence[offset : offset + size]
        yield ""


def _assert_reference(
    sentence: str, chunks: Iterable[str], candidates: Sequence[str]
) -> None:
    assert list(matching_sentence_tokens(chunks, candidates)) == _reference_matches(
        sentence, candidates
    ), repr(sentence)


@pytest.mark.parametrize(
    ("name", "legacy"),
    [
        (
            "WORD_TOKEN_REGEX",
            re.compile(r"[^\W_]+(?:['’-][^\W_]+)*", flags=re.UNICODE),
        ),
        ("LATIN_LETTER_REGEX", re.compile(r"[A-Za-z]")),
        (
            "CJK_TOKEN_REGEX",
            re.compile(
                r"[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF"
                r"\uF900-\uFAFF\U00020000-\U0002CEAF]"
            ),
        ),
    ],
)
def test_relocated_regex_constants_preserve_domain_contract(name, legacy):
    actual = getattr(collocation_tokens, name)
    assert getattr(sentence_domain, name) is actual
    assert (actual.pattern, actual.flags) == (legacy.pattern, legacy.flags)


def test_regex_keeps_unicode_alnum_and_single_internal_connectors():
    assert collocation_tokens.WORD_TOKEN_REGEX.findall(
        "_007__abc9 é １２ ² Ⅷ ʰ 中文 𐐀 A'B C’D E-F G--H I-'J K’'L tail'"
    ) == [
        "007",
        "abc9",
        "é",
        "１２",
        "²",
        "Ⅷ",
        "ʰ",
        "中文",
        "𐐀",
        "A'B",
        "C’D",
        "E-F",
        "G",
        "H",
        "I",
        "J",
        "K",
        "L",
        "tail",
    ]


@pytest.mark.parametrize("chunk_size", _CHUNK_SIZES)
@pytest.mark.parametrize(
    "sentence",
    [
        pytest.param("", id="empty"),
        pytest.param("_ -- ’' \n\t\x00🙂\u0307\u200d", id="no-tokens"),
        pytest.param("GO_123 中 Can't--GO İAAAA中 İ Σ é 𐐀 GO", id="ordinals"),
        pytest.param(
            "'Rock'n’ROLL' co-op rock--solid a-'b a’'b a’’b a'''b -END’",
            id="connectors",
        ),
        pytest.param("0_00__A1 １２ ² Ⅷ ½ 1-2 123'4 A_中文_B", id="numbers"),
        pytest.param(
            "İ İAAAA İAAAA中 İ000A İʰᵃ中 I i I\u0307 ı ẞ ß ﬃ K Ａ É",
            id="lower-not-casefold-or-nfkc",
        ),
        pytest.param(
            "AΣ AΣA ΣA Σ AΣ-A AΣ’A AΣ'9 AΣ' AΣ--A AΣ_A AΣ0A A'Σ A-Σ",
            id="sigma-context-and-word-boundaries",
        ),
        pytest.param(
            "AΣ\u0301A A\u0345Σ AΣ\u0345A AΣ\u200dA AΣ.A AΣ:A AΣ・A",
            id="ignorable-nonword-delimiters",
        ),
        pytest.param(
            "AΣʰᵃʹB AΣʰᵃʹ0 AΣʰᵃʹ AʰΣ 0ʰΣ ʰΣ AΣʰΣ AΣʰİ AΣʰ-İ",
            id="cased-and-ignorable-alnum",
        ),
        pytest.param(
            "café naïve Ελληνικά Русский עברית العربية ไทย १२३ 한글 ひらがな "
            "カタカナ 汉字 A中 中A A𠀀 𠀀A A𰀀 K 𐐀 𞤀",
            id="scripts-and-astral-letters",
        ),
        pytest.param("one two three one-two three'four fifth-sixth'", id="plain"),
    ],
)
def test_chunked_tokens_equal_full_regex_and_domain_methods(sentence, chunk_size):
    candidates = _all_candidates(sentence)
    for selected in ((), ("absent-candidate",), candidates, candidates[::2]):
        _assert_reference(sentence, _chunks(sentence, chunk_size), selected)


def test_nonmatches_and_nonenglish_tokens_keep_their_original_ordinals():
    candidates = ["go", "123", "i", "go", ""]
    actual = list(
        matching_sentence_tokens(
            _chunks("GO_123 中 Can't--GO İAAAA中 İ Σ é 𐐀 GO", 2), candidates
        )
    )
    assert actual == [
        SentenceTokenMatch(0, "go", True),
        SentenceTokenMatch(1, "123", False),
        SentenceTokenMatch(2, None, False),
        SentenceTokenMatch(3, None, True),
        SentenceTokenMatch(4, "go", True),
        SentenceTokenMatch(5, "i", False),
        # The normalized ASCII i is NOT evidence that raw İ contains ASCII Latin.
        SentenceTokenMatch(6, "i", False),
        SentenceTokenMatch(7, None, False),
        SentenceTokenMatch(8, None, False),
        SentenceTokenMatch(9, None, False),
        SentenceTokenMatch(10, "go", True),
    ]
    assert candidates == ["go", "123", "i", "go", ""]


@pytest.mark.parametrize("chunk_size", _CHUNK_SIZES)
def test_candidate_prefixes_are_not_matches_except_after_lowercase_expansion(
    chunk_size,
):
    sentence = "can canter CAN'T CAN'TER co co-op i iiii İAAAA"
    candidates = ("can", "can't", "co", "i")
    assert list(
        matching_sentence_tokens(_chunks(sentence, chunk_size), candidates)
    ) == [
        SentenceTokenMatch(index, word, True)
        for index, word in enumerate(
            ("can", None, "can't", None, "co", None, "i", None, "i")
        )
    ]


@pytest.mark.parametrize(
    "sentence",
    ["AΣ’ʰİ_AΣ-Σ--A", "AΣᵃ'İ-AΣᵃ--Σ", "'x’'y-z-'", "İ中--İ000A’"],
)
def test_every_pair_of_chunk_cuts_preserves_pending_connectors_and_sigma(sentence):
    candidates = _all_candidates(sentence)
    expected = _reference_matches(sentence, candidates)
    for first in range(len(sentence) + 1):
        for second in range(first, len(sentence) + 1):
            chunks = iter(
                (sentence[:first], "", sentence[first:second], "", sentence[second:])
            )
            assert list(matching_sentence_tokens(chunks, candidates)) == expected, (
                repr(sentence),
                first,
                second,
            )


@pytest.mark.parametrize("ignorable", ["ʰ", "ᵃ", "ʹ"])
@pytest.mark.parametrize("run_length", [1, 31, 257, 2049])
def test_sigma_context_crosses_long_case_ignorable_alnum_runs(ignorable, run_length):
    # Modifier letters can be cased AND case-ignorable; cased must not win.
    run = ignorable * run_length
    sentence = " ".join(
        f"AΣ{run}{ending}" for ending in ("", "A", "0", "İ", "Σ", "-A", "'A", "’A")
    )
    sentence += f" 0{run}Σ A{run}Σ {run}Σ"
    candidates = _all_candidates(sentence)
    for size in (1, 7, 64, len(sentence) + 1):
        _assert_reference(sentence, _chunks(sentence, size), candidates)


@pytest.mark.parametrize(
    ("start", "end"),
    [
        (0x3040, 0x30FF),
        (0x3400, 0x4DBF),
        (0x4E00, 0x9FFF),
        (0xAC00, 0xD7AF),
        (0xF900, 0xFAFF),
        (0x20000, 0x2CEAF),
    ],
)
def test_cjk_range_boundaries_apply_only_to_complete_original_tokens(start, end):
    sentence = " ".join(
        f"A{chr(codepoint)} İ000{chr(codepoint)} {chr(codepoint)}A"
        for codepoint in (start - 1, start, start + 1, end - 1, end, end + 1)
    )
    candidates = _all_candidates(sentence)
    for size in (1, 2, 7, 31):
        _assert_reference(sentence, _chunks(sentence, size), candidates)


@pytest.mark.parametrize("seed", [20260824, 731, 0x51A9])
def test_seeded_random_unicode_and_random_chunk_boundaries(seed):
    rng = Random(seed)
    # Uniform scalars alone mostly hit unassigned characters. Bias toward the
    # token/lowercase seams while still sampling all Unicode planes.
    seams = "AaZz09_ '’-Σσςİıʰᵃʹ中한カ𠀀𐐀éßẞKﬃ²Ⅷ１\u0301\u0345\u200d.\n🙂"
    broad = tuple(chr(rng.randrange(sys.maxunicode + 1)) for _ in range(1024))
    for case in range(80):
        sentence = "".join(
            rng.choice(seams if rng.randrange(4) else broad)
            for _ in range(rng.randrange(160))
        )
        all_candidates = _all_candidates(sentence)
        selected = tuple(word for word in all_candidates if rng.randrange(2))
        candidates = all_candidates if case % 2 else selected + ("absent",)
        for size in (1, 2, 5, 17, len(sentence) + 1):
            _assert_reference(sentence, _chunks(sentence, size), candidates)
        cuts = sorted(
            [0, len(sentence)] + [rng.randrange(len(sentence) + 1) for _ in range(12)]
        )
        _assert_reference(
            sentence,
            (sentence[left:right] for left, right in zip(cuts, cuts[1:])),
            candidates,
        )


def test_broad_unicode_lowercase_context_samples_match_domain():
    # All interpreter-known cased characters and modifier letters, plus sparse
    # uncased alnum from across Unicode. No external Unicode-version tables or
    # category-based imitation of Python's contextual lowercase in the oracle.
    for codepoint in range(sys.maxunicode + 1):
        character = chr(codepoint)
        if not (
            character.islower()
            or character.isupper()
            or character.istitle()
            or unicodedata.category(character) == "Lm"
            or (codepoint % 257 == 0 and character.isalnum())
        ):
            continue
        sentence = " ".join(
            (
                f"{character}Σ",
                f"A{character}Σ",
                f"AΣ{character}",
                f"AΣ{character}A",
                f"AΣ{character}0",
                f"AΣ{character}Σ",
                f"AΣ{character}İ",
            )
        )
        candidates = _all_candidates(sentence)
        expected = _reference_matches(sentence, candidates)
        for size in (1, 3, 7, len(sentence) + 1):
            actual = list(matching_sentence_tokens(_chunks(sentence, size), candidates))
            assert actual == expected, f"U+{codepoint:04X}, chunk size {size}"


def _giant_token_chunks(prefix: str, block: str, suffix: str) -> Iterator[str]:
    yield "go "
    yield prefix
    # Retaining either all characters OR all chunk references must exceed the
    # memory budget. The generator itself retains only this tiny repeated block.
    yield from repeat(block, (512 * 1024 + len(block) - 1) // len(block))
    yield suffix


@pytest.mark.parametrize(
    ("prefix", "unit", "suffix", "normalized", "english"),
    [
        pytest.param("", "X", "", None, True, id="unmatched-ascii"),
        pytest.param("İ", "A", "", "i", True, id="tiny-dotted-i-prefix"),
        pytest.param("İ", "A", "中", "i", False, id="late-cjk-veto"),
        pytest.param("A", "0", "𠀀", None, False, id="late-cjk-after-nonmatch"),
        pytest.param("İ", "0", "A", "i", True, id="late-latin-after-prefix-ended"),
        pytest.param("İ", "0", "", "i", False, id="no-raw-latin"),
        pytest.param("İ中", "0", "A", "i", False, id="late-latin-cannot-undo-cjk"),
        pytest.param("AΣ", "ʰᵃʹ", "", None, True, id="deferred-sigma-eof"),
        pytest.param("AΣ", "ʰᵃʹ", "A", None, True, id="deferred-sigma-cased"),
        pytest.param("AΣ", "ʰᵃʹ", "0", None, True, id="deferred-sigma-uncased"),
        pytest.param("İAΣ", "ʰᵃʹ", "中", "i", False, id="sigma-after-prefix-ended"),
    ],
)
def test_giant_tokens_use_bounded_traced_python_memory(
    prefix, unit, suffix, normalized, english
):
    # At least 512 Ki characters with candidates <= 2 characters. Build only a
    # <= 12-character reusable block, outside tracing; never build the input
    # or run the whole-string reference oracle within the measured region.
    block = unit * 4
    candidates = ("go", "i")
    expected = [
        SentenceTokenMatch(0, "go", True),
        SentenceTokenMatch(1, normalized, english),
    ]
    # No suffix exercises EOF with a pending raw token/sigma. Late flags also
    # exercise recovery into the next token after an overlong or truncated word.
    if suffix:
        suffix += "_go"
        expected.append(SentenceTokenMatch(2, "go", True))

    tracemalloc.start()
    try:
        actual = list(
            matching_sentence_tokens(
                _giant_token_chunks(prefix, block, suffix), candidates
            )
        )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert actual == expected
    # This is a Python-allocation regression budget, NOT whole-process RSS or
    # a claim about complete collocation normalization/reader admission.
    assert peak < 128 * 1024, f"token scanner allocated {peak:,} traced peak bytes"
