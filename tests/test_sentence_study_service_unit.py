from __future__ import annotations

import asyncio
import json
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.config import settings
from app.services.learning import sentence_study_service as ss_mod


LEARNING_LANGUAGE = "en"
EXPLANATION_LOCALE = "zh-CN"


class _ScalarList:
    def __init__(self, values):
        self._values = values

    def all(self):
        return self._values


class _ExecResult:
    def __init__(self, *, scalar_one_or_none=None, scalars_all=None, rowcount=None):
        self._scalar_one_or_none = scalar_one_or_none
        self._scalars_all = scalars_all or []
        self.rowcount = rowcount

    def scalar_one_or_none(self):
        return self._scalar_one_or_none

    def scalar(self):
        return self._scalar_one_or_none

    def scalars(self):
        return _ScalarList(self._scalars_all)


class _FakeDB:
    def __init__(self, results):
        self._results = list(results)
        self.added = []
        self.commits = 0
        self.rollbacks = 0

    async def execute(self, _stmt):
        if not self._results:
            raise AssertionError("No queued db result")
        return self._results.pop(0)

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        self.commits += 1

    async def rollback(self):
        self.rollbacks += 1


def _chunk(content):
    return SimpleNamespace(
        choices=[SimpleNamespace(delta=SimpleNamespace(content=content))]
    )


def _chat_response(content):
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content=content))]
    )


class _AsyncStream:
    def __init__(self, chunks):
        self._chunks = chunks

    def __aiter__(self):
        async def _gen():
            for ch in self._chunks:
                yield ch

        return _gen()


@pytest.fixture(autouse=True)
def _clear_caches():
    ss_mod._simplify_cache.clear()
    ss_mod._explain_cache.clear()
    ss_mod._collocation_cache.clear()


def test_collocation_normalization_and_json_helpers():
    service = ss_mod.SentenceStudyService()
    words = "look forward to it".split()

    fixed = service._normalize_collocation_item(
        {
            "text": "look forward to",
            "start_word_idx": 0,
            "end_word_idx": 2,
            "difficulty": 9,
            "confidence": "1.7",
            "reasoning": "  useful phrase  ",
        },
        words,
    )
    assert fixed["difficulty"] == 2
    assert fixed["key_word"] == "look"
    assert fixed["confidence"] == 1.0
    assert fixed["reasoning"] == "useful phrase"

    assert service._normalize_collocation_item({"text": ""}, words) is None
    assert service._normalize_collocation_list([None, {"text": "x"}], words) == []

    block = service._extract_first_json_block('prefix {"a": [1,2,{"x":"}"}]} tail')
    assert block.startswith('{"a"')

    parsed = service._parse_collocation_payload(
        '```json\n{"collocations": [{"text":"a b"}]}\n```'
    )
    assert parsed[0]["text"] == "a b"
    assert service._parse_collocation_payload("bad payload") is None


def test_compact_collocation_parser_accepts_exact_lines_and_empty_sentinel():
    service = ss_mod.SentenceStudyService()

    parsed = service._parse_compact_collocation_payload(
        "<think>discard this</think>\r\n"
        "well, in fact,fact,2\r\n"
        "state-of-the-art,state-of-the-art,3\r\n"
        "don't give up,don't,3"
    )

    assert parsed == [
        {"text": "well, in fact", "key_word": "fact", "difficulty": 2},
        {
            "text": "state-of-the-art",
            "key_word": "state-of-the-art",
            "difficulty": 3,
        },
        {"text": "don't give up", "key_word": "don't", "difficulty": 3},
    ]
    assert service._parse_compact_collocation_payload(" - \n") == []
    assert service._parse_compact_collocation_payload("\ufeffend up,end,3") == [
        {"text": "end up", "key_word": "end", "difficulty": 3}
    ]


@pytest.mark.parametrize(
    "payload",
    [
        "",
        "   ",
        "text,key_word,difficulty",
        "end up,end",
        "end up,,2",
        "end up,end word,2",
        "end up,end,0",
        "end up,end,4",
        "end up,end,02",
        "end up,end,two",
        "end up,end,2,extra",
        "end up,end,2\n-",
        "end up,end,2\nbroken row",
        "end up,end,2\n\nlook forward to,look,2",
        "```text\nend up,end,2\n```",
        '{"collocations": []}',
        '"end up","end",2',
        '"end up,end,2',
        "# Collocations\nend up,end,2",
        "- end up,end,2",
        "1. end up,end,2",
        "end up,end,2\ufffd",
        "end up,end,2\x1b",
        "a b,a,1\nc d,c,1\ne f,e,1\ng h,g,1\ni j,i,1",
    ],
)
def test_compact_collocation_parser_rejects_malformed_payloads(payload):
    service = ss_mod.SentenceStudyService()

    assert service._parse_compact_collocation_payload(payload) is None


def test_collocation_normalization_repairs_weak_and_preserves_legacy_lemma():
    service = ss_mod.SentenceStudyService()

    not_sure = service._normalize_collocation_list(
        [{"text": "I'm not sure", "key_word": "not", "difficulty": 2}],
        service._tokenize_sentence_words("I'm not sure what happened."),
    )
    ruled_out = service._normalize_collocation_list(
        [{"text": "ruled out", "key_word": "rule", "difficulty": 3}],
        service._tokenize_sentence_words("They ruled out that option."),
    )

    assert not_sure[0]["key_word"] == "sure"
    assert ruled_out[0]["key_word"] == "rule"


def test_compact_collocation_text_with_commas_still_resolves_exact_span():
    service = ss_mod.SentenceStudyService()
    sentence = "Well, in fact, they already knew."
    parsed = service._parse_compact_collocation_payload("Well, in fact,fact,2")

    normalized = service._normalize_collocation_list(
        parsed, service._tokenize_sentence_words(sentence)
    )

    assert normalized[0]["text"] == "Well, in fact"
    assert (normalized[0]["start_word_idx"], normalized[0]["end_word_idx"]) == (0, 2)


def test_compact_collocation_duplicate_rows_are_deduplicated_by_span():
    service = ss_mod.SentenceStudyService()
    sentence = "They end up at home."
    parsed = service._parse_compact_collocation_payload("end up,end,3\nend up,end,3")

    normalized = service._normalize_collocation_list(
        parsed, service._tokenize_sentence_words(sentence)
    )

    assert [(item["text"], item["start_word_idx"]) for item in normalized] == [
        ("end up", 1)
    ]


def test_collocation_normalization_derives_every_exact_phrase_span():
    service = ss_mod.SentenceStudyService()
    words = service._tokenize_sentence_words(
        "We look forward to spring and look forward to summer."
    )

    normalized = service._normalize_collocation_list(
        [{"text": "look forward to", "key_word": "look", "difficulty": 2}],
        words,
    )

    assert [
        (item["text"], item["start_word_idx"], item["end_word_idx"])
        for item in normalized
    ] == [
        ("look forward to", 1, 3),
        ("look forward to", 6, 8),
    ]


def test_collocation_normalization_matches_case_and_apostrophe_variants():
    service = ss_mod.SentenceStudyService()
    words = service._tokenize_sentence_words(
        "She said, ‘Don’t give up’—and DON'T give up."
    )

    normalized = service._normalize_collocation_list(
        [{"text": "don't give up", "key_word": "give", "difficulty": 3}],
        words,
    )

    assert [(item["start_word_idx"], item["end_word_idx"]) for item in normalized] == [
        (2, 4),
        (6, 8),
    ]


def test_collocation_normalization_rejects_text_absent_from_sentence():
    service = ss_mod.SentenceStudyService()
    words = service._tokenize_sentence_words("They look forward to spring.")

    normalized = service._normalize_collocation_list(
        [{"text": "look forward toward", "key_word": "look", "difficulty": 2}],
        words,
    )

    assert normalized == []


def test_collocation_normalization_does_not_bridge_non_english_tokens():
    service = ss_mod.SentenceStudyService()
    words = service._tokenize_sentence_words(
        "They take 中文 notes and make a decision."
    )

    normalized = service._normalize_collocation_list(
        [
            {"text": "take notes", "key_word": "take", "difficulty": 2},
            {
                "text": "make a decision",
                "key_word": "make",
                "difficulty": 2,
            },
        ],
        words,
    )

    assert [item["text"] for item in normalized] == ["make a decision"]
    assert normalized[0]["start_word_idx"] == 5
    assert normalized[0]["end_word_idx"] == 7


def test_collocation_normalization_keeps_legacy_indexed_occurrence():
    service = ss_mod.SentenceStudyService()
    words = service._tokenize_sentence_words(
        "We look forward to spring and look forward to summer."
    )

    normalized = service._normalize_collocation_list(
        [
            {
                "text": "look forward to",
                "key_word": "look",
                "start_word_idx": 6,
                "end_word_idx": 8,
                "difficulty": 2,
            }
        ],
        words,
    )

    assert len(normalized) == 1
    assert normalized[0]["start_word_idx"] == 6
    assert normalized[0]["end_word_idx"] == 8


def test_collocation_normalization_prefers_to_infinitive_key_word():
    service = ss_mod.SentenceStudyService()
    words = "has the power to coerce reluctant institutions".split()

    missing_key_word = service._normalize_collocation_item(
        {
            "text": "power to coerce",
            "start_word_idx": 2,
            "end_word_idx": 4,
            "difficulty": 2,
        },
        words,
    )
    explicit_weak_key_word = service._normalize_collocation_item(
        {
            "text": "power to coerce",
            "key_word": "power",
            "start_word_idx": 2,
            "end_word_idx": 4,
            "difficulty": 2,
        },
        words,
    )

    assert missing_key_word is not None
    assert explicit_weak_key_word is not None
    assert missing_key_word["key_word"] == "coerce"
    assert explicit_weak_key_word["key_word"] == "coerce"


def test_collocation_cache_key_includes_prompt_and_model_signature(monkeypatch):
    service = ss_mod.SentenceStudyService()
    service.llm = SimpleNamespace(provider="deepseek", model_name="model-a")
    sentence = "A sentence with a reusable expression."

    original_key = service.get_collocation_cache_key(sentence)
    original_prompt_version = ss_mod.COLLOCATION_PROMPT_VERSION

    assert service.get_collocation_cache_key(sentence) == original_key
    monkeypatch.setattr(
        ss_mod,
        "COLLOCATION_PROMPT_VERSION",
        original_prompt_version + 1,
    )
    assert service.get_collocation_cache_key(sentence) != original_key

    monkeypatch.setattr(
        ss_mod,
        "COLLOCATION_PROMPT_VERSION",
        original_prompt_version,
    )
    service.llm.model_name = "model-b"
    assert service.get_collocation_cache_key(sentence) != original_key


@pytest.mark.asyncio
async def test_collocation_cached_results_drop_dangling_to_modifier():
    service = ss_mod.SentenceStudyService()
    sentence = "Are we doomed to never enjoy the journey, which is not much fun?"
    cache_key = service.get_collocation_cache_key(sentence)
    db_cache = SimpleNamespace(
        collocations=[
            {
                "text": "doomed to never",
                "key_word": "doomed",
                "start_word_idx": 2,
                "end_word_idx": 4,
                "difficulty": 2,
            },
            {
                "text": "doomed to",
                "key_word": "doomed",
                "start_word_idx": 2,
                "end_word_idx": 3,
                "difficulty": 2,
            },
            {
                "text": "not much fun",
                "key_word": "fun",
                "start_word_idx": 10,
                "end_word_idx": 12,
                "difficulty": 2,
            },
        ],
        sentence_hash=cache_key,
    )
    db = _FakeDB([_ExecResult(scalar_one_or_none=db_cache)])

    result = await service.load_collocations_from_db(db, sentence)

    assert [item["text"] for item in result] == ["doomed to", "not much fun"]
    assert db.commits == 1


@pytest.mark.asyncio
async def test_load_cached_collocations_batch_preserves_hit_empty_and_miss(monkeypatch):
    service = ss_mod.SentenceStudyService()
    generate_collocations = AsyncMock()
    monkeypatch.setattr(service, "generate_collocations", generate_collocations)
    memory_sentence = "We look forward to weekends."
    empty_sentence = "This sentence has no cached phrase."
    missing_sentence = "This sentence was never detected."
    memory_key = service.get_collocation_cache_key(memory_sentence)
    empty_key = service.get_collocation_cache_key(empty_sentence)
    ss_mod._collocation_cache[memory_key] = [
        {
            "text": "look forward to",
            "start_word_idx": 1,
            "end_word_idx": 3,
            "difficulty": 2,
        }
    ]
    db = _FakeDB(
        [
            _ExecResult(
                scalars_all=[
                    SimpleNamespace(
                        sentence_hash=empty_key,
                        collocations=[],
                    )
                ]
            )
        ]
    )

    result = await service.load_cached_collocations_batch(
        db,
        [memory_sentence, empty_sentence, missing_sentence, empty_sentence],
    )

    assert result[0] and result[0][0]["text"] == "look forward to"
    assert result[1] == []
    assert result[2] is None
    assert result[3] == []
    assert db.commits == 0
    assert db._results == []
    generate_collocations.assert_not_awaited()


def test_collocation_normalization_realigns_shifted_word_indices():
    service = ss_mod.SentenceStudyService()
    sentence = (
        "The company is also developing an AI-driven game, Zhaoyang Legend , "
        "set in a fantasy realm where players must ascend to the throne "
        "as a young crown prince and manage a kingdom."
    )
    words = service._tokenize_sentence_words(sentence)
    assert words[25:28] == ["crown", "prince", "and"]

    fixed = service._normalize_collocation_item(
        {
            "text": "crown prince",
            "start_word_idx": 26,
            "end_word_idx": 27,
            "difficulty": 2,
        },
        words,
    )

    assert fixed is not None
    assert fixed["start_word_idx"] == 25
    assert fixed["end_word_idx"] == 26
    assert words[fixed["start_word_idx"] : fixed["end_word_idx"] + 1] == [
        "crown",
        "prince",
    ]


def test_collocation_normalization_filters_low_value_plain_noun_phrases():
    service = ss_mod.SentenceStudyService()
    words = service._tokenize_sentence_words(
        "She made a difficult decision after taking into account all the evidence."
    )

    normalized = service._normalize_collocation_list(
        [
            {
                "text": "made a difficult decision",
                "key_word": "decision",
                "start_word_idx": 1,
                "end_word_idx": 4,
                "difficulty": 3,
            },
            {
                "text": "taking into account",
                "key_word": "account",
                "start_word_idx": 6,
                "end_word_idx": 8,
                "difficulty": 2,
            },
            {
                "text": "all the evidence",
                "key_word": "evidence",
                "start_word_idx": 9,
                "end_word_idx": 11,
                "difficulty": 1,
            },
        ],
        words,
    )

    assert [item["text"] for item in normalized] == [
        "made a difficult decision",
        "taking into account",
    ]


def test_collocation_normalization_rejects_text_span_mismatches():
    service = ss_mod.SentenceStudyService()
    words = service._tokenize_sentence_words(
        "Given scarcity, you look at the choices you face, evaluate, and then choose."
    )

    normalized = service._normalize_collocation_list(
        [
            {
                "text": "face choices",
                "key_word": "face",
                "start_word_idx": 8,
                "end_word_idx": 8,
                "difficulty": 2,
            },
            {
                "text": "look at",
                "key_word": "look",
                "start_word_idx": 3,
                "end_word_idx": 4,
                "difficulty": 2,
            },
        ],
        words,
    )

    assert [item["text"] for item in normalized] == ["look at"]


def test_collocation_normalization_rejects_single_token_items():
    service = ss_mod.SentenceStudyService()
    words = service._tokenize_sentence_words(
        "The long-serving official joined the rate-setting committee."
    )

    normalized = service._normalize_collocation_list(
        [
            {
                "text": "long-serving",
                "key_word": "long-serving",
                "start_word_idx": 1,
                "end_word_idx": 1,
                "difficulty": 2,
            },
            {
                "text": "rate-setting committee",
                "key_word": "committee",
                "start_word_idx": 5,
                "end_word_idx": 6,
                "difficulty": 2,
            },
        ],
        words,
    )

    assert [item["text"] for item in normalized] == ["rate-setting committee"]


def test_collocation_normalization_preserves_model_visibility_priority():
    service = ss_mod.SentenceStudyService()
    words = service._tokenize_sentence_words(
        "One of the most interesting things about exceptions is scope."
    )

    fixed = service._normalize_collocation_item(
        {
            "text": "one of the most interesting things",
            "key_word": "things",
            "start_word_idx": 0,
            "end_word_idx": 5,
            "difficulty": 1,
        },
        words,
    )

    assert fixed is not None
    assert fixed["difficulty"] == 1


def test_collocation_normalization_prefers_shorter_nested_expression():
    service = ss_mod.SentenceStudyService()
    words = service._tokenize_sentence_words(
        "You faced then and there a difficult choice."
    )

    normalized = service._normalize_collocation_list(
        [
            {
                "text": "faced then and there",
                "key_word": "faced",
                "start_word_idx": 1,
                "end_word_idx": 4,
                "difficulty": 2,
            },
            {
                "text": "then and there",
                "key_word": "there",
                "start_word_idx": 2,
                "end_word_idx": 4,
                "difficulty": 3,
            },
        ],
        words,
    )

    assert [item["text"] for item in normalized] == ["then and there"]


def test_collocation_normalization_keeps_broader_expression_at_equal_priority():
    service = ss_mod.SentenceStudyService()
    words = service._tokenize_sentence_words(
        "They take advantage of every opportunity."
    )

    normalized = service._normalize_collocation_list(
        [
            {
                "text": "take advantage of",
                "key_word": "advantage",
                "start_word_idx": 1,
                "end_word_idx": 3,
                "difficulty": 2,
            },
            {
                "text": "advantage of",
                "key_word": "advantage",
                "start_word_idx": 2,
                "end_word_idx": 3,
                "difficulty": 2,
            },
        ],
        words,
    )

    assert "take advantage of" in [item["text"] for item in normalized]


def test_collocation_prompts_define_visibility_layer_contract():
    from app.services.learning.sentence_study_prompts import (
        COLLOCATION_PROMPT,
        COLLOCATION_RETRY_PROMPT,
    )

    combined = f"{COLLOCATION_PROMPT}\n{COLLOCATION_RETRY_PROMPT}".lower()

    assert "display" in combined
    assert "core" in combined
    assert "full-only" in combined
    assert "0-3 items" in combined
    assert "when unsure" in combined
    assert "if no useful dictionary headword exists, omit the item" in combined
    assert "prefer no item over noise" in combined
    assert "phrasal/prepositional verbs, choose the verb" not in combined
    assert "look to" not in combined
    assert "start_word_idx" not in combined
    assert "end_word_idx" not in combined
    assert "text,key_word,difficulty" in combined
    assert "exactly two separator commas" in combined
    assert "use - for no items" in combined
    assert "no headings, bullets, quotes, json" in combined
    for prompt in (COLLOCATION_PROMPT, COLLOCATION_RETRY_PROMPT):
        lowered = prompt.lower()
        assert "exact contiguous" in lowered
        assert "at least two listed tokens" in lowered
        assert "never return a single word" in lowered
        assert '"doomed to never enjoy" -> "doomed to"' in lowered
        assert 'ordinary verb + "to" grammar' in lowered


def test_default_collocation_prompt_encodes_calibrated_selection_before_target():
    from app.services.learning.sentence_study_prompts import COLLOCATION_PROMPT

    assert COLLOCATION_PROMPT.index("CALIBRATION") < COLLOCATION_PROMPT.index(
        "TARGET SENTENCE"
    )
    assert 'Sentence: "{sentence}"' in COLLOCATION_PROMPT
    assert (
        'omit familiar units such as "have access to", "end up", and "thinking about"'
        in COLLOCATION_PROMPT
    )
    for phrase in (
        "consistency checks",
        "tight hug",
        "hung up",
        "as full of",
        "by dint of",
        "poked her head out of",
    ):
        assert phrase in COLLOCATION_PROMPT
    assert "never echo or repeat the input sentence" in COLLOCATION_PROMPT
    assert "complete recognizable expression" in COLLOCATION_PROMPT


@pytest.mark.asyncio
async def test_stream_simplification_close_retires_its_upstream():
    service = ss_mod.SentenceStudyService()
    upstream = _AsyncStream([_chunk("partial"), _chunk("remaining")])
    upstream.aclose = AsyncMock()
    service.llm = SimpleNamespace(
        model_name="m", create_primary_chat_completion=AsyncMock(return_value=upstream)
    )
    stream = service.stream_simplification(
        "A test sentence",
        "normal",
        "reading",
        1,
        LEARNING_LANGUAGE,
        EXPLANATION_LOCALE,
    )
    assert json.loads(await anext(stream))["content"] == "partial"
    await stream.aclose()
    upstream.aclose.assert_awaited_once()


@pytest.mark.asyncio
async def test_stream_simplification_cached_and_error_paths(monkeypatch):
    service = ss_mod.SentenceStudyService()

    key = service.get_simplify_cache_key(
        "Sentence",
        "vocab",
        "sentence_study",
        2,
        LEARNING_LANGUAGE,
        EXPLANATION_LOCALE,
    )
    ss_mod._simplify_cache[key] = "cached text"
    cached_events = [
        json.loads(x)
        async for x in service.stream_simplification(
            "Sentence",
            "vocab",
            "sentence_study",
            2,
            LEARNING_LANGUAGE,
            EXPLANATION_LOCALE,
        )
    ]
    assert cached_events[0]["content"] == "cached text"
    assert cached_events[-1]["cached"] is True

    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=AsyncMock(side_effect=RuntimeError("llm down")),
    )
    events = [
        json.loads(x)
        async for x in service.stream_simplification(
            "S",
            "vocab",
            "sentence_study",
            4,
            LEARNING_LANGUAGE,
            EXPLANATION_LOCALE,
            prev_sentence="P",
            next_sentence="N",
        )
    ]
    assert events[-1]["type"] == "error"


@pytest.mark.asyncio
async def test_sentence_assistance_stage_language_contracts():
    service = ss_mod.SentenceStudyService()
    captured_prompts: list[str] = []

    async def create_completion(**kwargs):
        captured_prompts.append(kwargs["messages"][0]["content"])
        return _AsyncStream([_chunk("ok")])

    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=AsyncMock(side_effect=create_completion),
    )
    ss_mod._simplify_cache.clear()

    async for _ in service.stream_simplification(
        "A complex sentence.",
        "normal",
        "sentence_study",
        3,
        LEARNING_LANGUAGE,
        EXPLANATION_LOCALE,
    ):
        pass
    async for _ in service.stream_simplification(
        "Another complex sentence.",
        "normal",
        "reading",
        3,
        LEARNING_LANGUAGE,
        EXPLANATION_LOCALE,
    ):
        pass

    assert "in English" in captured_prompts[0]
    assert "American English" not in captured_prompts[0]
    assert "Simplified Chinese (zh-CN)" in captured_prompts[1]


@pytest.mark.asyncio
async def test_review_lookup_uses_canonical_context_and_the_mode_language():
    service = ss_mod.SentenceStudyService()
    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=AsyncMock(
            side_effect=lambda **_: _AsyncStream([_chunk("ok")])
        ),
    )
    previous = "Maya put on her coat."
    sentence = "“I’ll be back shortly,” she said."
    following = "She was only going to the corner shop."
    modes = [
        # Prime the legacy hint cache without changing what older clients receive.
        ("meaning", 1, "difficult words or phrases", "English"),
        ("contextual", 1, "whole selected sentence", "English"),
        ("meaning", 3, "Rewrite the whole sentence in simple", "English"),
        ("meaning", 4, "Explain the whole sentence", "Simplified Chinese (zh-CN)"),
    ]
    for simplify_type, stage, _, _ in modes:
        async for _ in service.stream_simplification(
            sentence, simplify_type, "review", stage, "en", "zh-CN", previous, following
        ):
            pass

    requests = service.llm.create_primary_chat_completion.await_args_list
    assert len(requests) == len(modes)
    for request, (_, _, task, language) in zip(requests, modes, strict=True):
        prompt = request.kwargs["messages"][0]["content"]
        assert task in prompt
        assert language in prompt
        if language == "English":
            assert "Chinese" not in prompt
        assert (
            f'Previous sentence: "{previous}"\nCurrent sentence: "{sentence}"\nNext sentence: "{following}"'
            in prompt
        )


@pytest.mark.asyncio
async def test_stream_word_explanation_and_sync(monkeypatch):
    service = ss_mod.SentenceStudyService()
    monkeypatch.setattr(settings, "ENABLE_IMAGE_GENERATION", False)

    stream = _AsyncStream([_chunk("hello "), _chunk("world")])
    response = SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content="full response"))]
    )

    async def _chat_completion(**kwargs):
        if kwargs.get("stream"):
            return stream
        return response

    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=AsyncMock(side_effect=_chat_completion),
    )

    chunks = [
        json.loads(x)
        async for x in service.stream_word_explanation(
            "run",
            "I run daily.",
            style="default",
            learning_language=LEARNING_LANGUAGE,
            explanation_locale=EXPLANATION_LOCALE,
            prev_sentence="before",
            next_sentence="after",
        )
    ]
    assert chunks[0]["type"] == "chunk"
    assert chunks[-1]["type"] == "done"
    assert sum(event["type"] == "done" for event in chunks) == 1
    assert ss_mod._explain_cache

    cached = [
        json.loads(x)
        async for x in service.stream_word_explanation(
            "run",
            "I run daily.",
            style="default",
            learning_language=LEARNING_LANGUAGE,
            explanation_locale=EXPLANATION_LOCALE,
            prev_sentence="before",
            next_sentence="after",
        )
    ]
    assert cached[-1]["type"] == "done"
    assert sum(event["type"] == "done" for event in cached) == 1

    text = await service.explain_word_sync(
        "look up",
        "Please look up this word.",
        style="brief",
        learning_language=LEARNING_LANGUAGE,
        explanation_locale=EXPLANATION_LOCALE,
    )
    assert text == "full response"


@pytest.mark.asyncio
async def test_stream_word_explanation_includes_lookup_origin(monkeypatch):
    service = ss_mod.SentenceStudyService()
    monkeypatch.setattr(settings, "ENABLE_IMAGE_GENERATION", False)

    captured_prompt = ""

    async def _chat_completion(**kwargs):
        nonlocal captured_prompt
        captured_prompt = kwargs["messages"][0]["content"]
        return _AsyncStream([_chunk("ok")])

    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=AsyncMock(side_effect=_chat_completion),
    )

    events = [
        json.loads(x)
        async for x in service.stream_word_explanation(
            "bulk up",
            "Use extra vegetables to bulk up the omelette.",
            style="default",
            learning_language=LEARNING_LANGUAGE,
            explanation_locale=EXPLANATION_LOCALE,
            lookup_origin={"source_term": "bulk", "relation": "phrasal_verb"},
        )
    ]

    assert events[0] == {"type": "chunk", "content": "ok"}
    assert 'opened this entry from "bulk" via phrasal_verb' in captured_prompt
    assert "The target entry may not appear in the sentence" in captured_prompt
    assert "Do not force the target entry into the sentence context" in captured_prompt


def test_word_explanation_style_selects_target_or_support_language():
    service = ss_mod.SentenceStudyService()

    default_prompt, _ = service._build_explain_prompt(
        text="opaque",
        context='Current: "It is opaque."',
        style="default",
        learning_language=LEARNING_LANGUAGE,
        explanation_locale=EXPLANATION_LOCALE,
    )
    deep_prompt, _ = service._build_explain_prompt(
        text="opaque",
        context='Current: "It is opaque."',
        style="deep",
        learning_language=LEARNING_LANGUAGE,
        explanation_locale=EXPLANATION_LOCALE,
    )

    assert "simple, colloquial English" in default_prompt
    assert "Simplified Chinese (zh-CN)" in deep_prompt


def test_explain_cache_key_includes_adjacent_prompt_context():
    service = ss_mod.SentenceStudyService()
    common = {
        "text": "run",
        "sentence": "I run daily.",
        "style": "default",
        "model_signature": "m",
        "prompt_version": ss_mod.EXPLAIN_PROMPT_VERSION,
        "learning_language": LEARNING_LANGUAGE,
        "explanation_locale": EXPLANATION_LOCALE,
    }

    first = service.get_explain_cache_key(
        **common,
        prev_sentence="Before one.",
        next_sentence="After one.",
    )
    same = service.get_explain_cache_key(
        **common,
        prev_sentence="Before one.",
        next_sentence="After one.",
    )
    changed_prev = service.get_explain_cache_key(
        **common,
        prev_sentence="Before two.",
        next_sentence="After one.",
    )
    changed_next = service.get_explain_cache_key(
        **common,
        prev_sentence="Before one.",
        next_sentence="After two.",
    )

    assert first == same
    assert first != changed_prev
    assert first != changed_next
    assert ss_mod.EXPLAIN_PROMPT_VERSION == 6


@pytest.mark.asyncio
async def test_stream_word_explanation_db_cache_has_exactly_one_done(monkeypatch):
    service = ss_mod.SentenceStudyService()
    monkeypatch.setattr(settings, "ENABLE_IMAGE_GENERATION", False)
    service.llm = SimpleNamespace(model_name="m")
    db = _FakeDB(
        [_ExecResult(scalar_one_or_none=SimpleNamespace(explanation="from db"))]
    )
    identity = service.build_explanation_cache_identity(
        text="run",
        sentence="I run daily.",
        style="default",
        learning_language=LEARNING_LANGUAGE,
        explanation_locale=EXPLANATION_LOCALE,
        prev_sentence="Before.",
        next_sentence="After.",
    )
    cached = await service.load_explanation_from_db(db, identity.cache_key)

    events = [
        json.loads(item)
        async for item in service.stream_word_explanation(
            "run",
            "I run daily.",
            style="default",
            learning_language=LEARNING_LANGUAGE,
            explanation_locale=EXPLANATION_LOCALE,
            prev_sentence="Before.",
            next_sentence="After.",
            identity=identity,
            cached_explanation=cached,
        )
    ]

    assert events[0] == {"type": "chunk", "content": "from db"}
    assert sum(event["type"] == "done" for event in events) == 1


@pytest.mark.asyncio
async def test_stream_word_explanation_close_cancels_image_task(monkeypatch):
    service = ss_mod.SentenceStudyService()
    monkeypatch.setattr(settings, "ENABLE_IMAGE_GENERATION", True)
    image_started = asyncio.Event()
    image_finalized = asyncio.Event()
    never = asyncio.Event()

    async def detect_image(*_args, **_kwargs):
        try:
            image_started.set()
            await never.wait()
            return {"suitable": False, "image_prompt": None}
        finally:
            image_finalized.set()

    async def upstream():
        yield _chunk("first")
        await never.wait()

    service.detect_image_suitability = detect_image
    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=AsyncMock(return_value=upstream()),
    )
    stream = service.stream_word_explanation(
        "run",
        "I run daily.",
        style="default",
        learning_language=LEARNING_LANGUAGE,
        explanation_locale=EXPLANATION_LOCALE,
    )

    first = json.loads(await anext(stream))
    await image_started.wait()
    await stream.aclose()
    await asyncio.wait_for(image_finalized.wait(), timeout=1)

    assert first == {"type": "chunk", "content": "first"}


@pytest.mark.asyncio
async def test_stream_word_explanation_retries_empty_stream_before_caching(monkeypatch):
    service = ss_mod.SentenceStudyService()
    monkeypatch.setattr(settings, "ENABLE_IMAGE_GENERATION", False)

    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=AsyncMock(
            side_effect=[
                _AsyncStream([_chunk(""), _chunk(None)]),
                _AsyncStream([_chunk("retry ok")]),
            ]
        ),
    )
    db = _FakeDB([_ExecResult(scalar_one_or_none=None)])

    async def persist(identity, explanation):
        return await service.persist_explanation_to_db(
            db=db,
            cache_key=identity.cache_key,
            text="make a killing",
            sentence="They make a killing.",
            style=identity.style,
            model_signature=identity.model_signature,
            prompt_version=identity.prompt_version,
            explanation=explanation,
        )

    events = [
        json.loads(x)
        async for x in service.stream_word_explanation(
            "make a killing",
            "They make a killing.",
            style="default",
            learning_language=LEARNING_LANGUAGE,
            explanation_locale=EXPLANATION_LOCALE,
            persist_complete=persist,
        )
    ]

    assert events[0] == {"type": "chunk", "content": "retry ok"}
    assert events[-1]["type"] == "done"
    assert sum(event["type"] == "done" for event in events) == 1
    assert service.llm.create_primary_chat_completion.await_count == 2
    assert ss_mod._explain_cache
    assert db.added
    assert db.commits == 1


@pytest.mark.asyncio
async def test_stream_word_explanation_terminal_failures_have_exactly_one_done(
    monkeypatch,
):
    monkeypatch.setattr(settings, "ENABLE_IMAGE_GENERATION", False)

    error_service = ss_mod.SentenceStudyService()
    error_service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=AsyncMock(
            side_effect=[RuntimeError("down one"), RuntimeError("down two")]
        ),
    )
    error_events = [
        json.loads(item)
        async for item in error_service.stream_word_explanation(
            "run",
            "I run daily.",
            style="default",
            learning_language=LEARNING_LANGUAGE,
            explanation_locale=EXPLANATION_LOCALE,
        )
    ]
    assert any(event["type"] == "error" for event in error_events)
    assert sum(event["type"] == "done" for event in error_events) == 1

    empty_service = ss_mod.SentenceStudyService()
    empty_service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=AsyncMock(
            side_effect=[_AsyncStream([]), _AsyncStream([])]
        ),
    )
    empty_events = [
        json.loads(item)
        async for item in empty_service.stream_word_explanation(
            "jump",
            "They jump.",
            style="default",
            learning_language=LEARNING_LANGUAGE,
            explanation_locale=EXPLANATION_LOCALE,
        )
    ]
    assert any(event["type"] == "error" for event in empty_events)
    assert sum(event["type"] == "done" for event in empty_events) == 1


@pytest.mark.asyncio
async def test_stream_word_explanation_retries_upstream_error(monkeypatch):
    service = ss_mod.SentenceStudyService()
    monkeypatch.setattr(settings, "ENABLE_IMAGE_GENERATION", False)

    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=AsyncMock(
            side_effect=[
                RuntimeError("upstream down"),
                _AsyncStream([_chunk("after retry")]),
            ]
        ),
    )
    events = [
        json.loads(x)
        async for x in service.stream_word_explanation(
            "fair",
            "This is fair.",
            style="default",
            learning_language=LEARNING_LANGUAGE,
            explanation_locale=EXPLANATION_LOCALE,
        )
    ]

    assert events[0] == {"type": "chunk", "content": "after retry"}
    assert not any(event["type"] == "error" for event in events)
    assert sum(event["type"] == "done" for event in events) == 1
    assert service.llm.create_primary_chat_completion.await_count == 2


@pytest.mark.asyncio
async def test_explain_word_sync_db_cache_and_persist():
    service = ss_mod.SentenceStudyService()

    cache_key = service.get_explain_cache_key(
        text="run",
        sentence="I run daily.",
        style="default",
        model_signature="m",
        prompt_version=ss_mod.EXPLAIN_PROMPT_VERSION,
        learning_language=LEARNING_LANGUAGE,
        explanation_locale=EXPLANATION_LOCALE,
    )

    db_cache = _FakeDB(
        [
            _ExecResult(
                scalar_one_or_none=SimpleNamespace(
                    cache_key=cache_key,
                    explanation="persisted explanation",
                )
            )
        ]
    )
    service.llm = SimpleNamespace(model_name="m")
    identity = service.build_explanation_cache_identity(
        text="run",
        sentence="I run daily.",
        style="default",
        learning_language=LEARNING_LANGUAGE,
        explanation_locale=EXPLANATION_LOCALE,
    )
    cached = await service.load_explanation_from_db(db_cache, identity.cache_key)
    from_db = await service.explain_word_sync(
        "run",
        "I run daily.",
        style="default",
        learning_language=LEARNING_LANGUAGE,
        explanation_locale=EXPLANATION_LOCALE,
        identity=identity,
        cached_explanation=cached,
    )
    assert from_db == "persisted explanation"

    response = SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content="fresh explanation"))]
    )
    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=AsyncMock(return_value=response),
    )
    db_miss_then_write = _FakeDB([_ExecResult(scalar_one_or_none=None)])

    async def persist(identity, explanation):
        return await service.persist_explanation_to_db(
            db=db_miss_then_write,
            cache_key=identity.cache_key,
            text="jump",
            sentence="They jump high.",
            style=identity.style,
            model_signature=identity.model_signature,
            prompt_version=identity.prompt_version,
            explanation=explanation,
        )

    generated = await service.explain_word_sync(
        "jump",
        "They jump high.",
        style="simple",
        learning_language=LEARNING_LANGUAGE,
        explanation_locale=EXPLANATION_LOCALE,
        persist_complete=persist,
    )
    assert generated == "fresh explanation"
    assert db_miss_then_write.commits == 1
    assert db_miss_then_write.added


@pytest.mark.asyncio
async def test_cleanup_stale_explain_cache_returns_deleted_count():
    service = ss_mod.SentenceStudyService()
    db = _FakeDB(
        [
            _ExecResult(scalar_one_or_none=4),
            _ExecResult(rowcount=4),
        ]
    )

    deleted = await service.cleanup_stale_explain_cache(db, retention_days=14)

    assert deleted == 4
    assert db.commits == 1
    assert db.rollbacks == 0


@pytest.mark.asyncio
async def test_detect_image_suitability_success_and_parse_failure():
    service = ss_mod.SentenceStudyService()
    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_json_completion=AsyncMock(
            return_value='{"reasoning":"visual","suitable":true,"image_prompt":"A runner"}'
        ),
    )

    ok = await service.detect_image_suitability("run", "I run.")
    assert ok["suitable"] is True

    service.llm.create_primary_json_completion = AsyncMock(return_value="not json")
    bad = await service.detect_image_suitability("x", "y")
    assert bad == {"suitable": False, "image_prompt": None}


@pytest.mark.asyncio
async def test_collocation_detection_memory_db_and_generate(monkeypatch):
    service = ss_mod.SentenceStudyService()
    sentence = "I look forward to weekends"
    key = service.get_collocation_cache_key(sentence)

    ss_mod._collocation_cache[key] = [
        {"text": "look forward to", "start_word_idx": 1, "end_word_idx": 3}
    ]
    memory = service.get_collocations_from_memory(sentence)
    assert memory and memory[0]["difficulty"] in {1, 2, 3}

    ss_mod._collocation_cache.clear()
    db_cache = SimpleNamespace(
        collocations=[
            {"text": "look forward to", "start_word_idx": 1, "end_word_idx": 3}
        ],
        sentence_hash=key,
    )
    db = _FakeDB([_ExecResult(scalar_one_or_none=db_cache)])
    from_db = await service.load_collocations_from_db(db, sentence)
    assert from_db[0]["text"] == "look forward to"

    ss_mod._collocation_cache.clear()
    completion = AsyncMock(return_value=_chat_response("look forward to,look,2"))
    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=completion,
    )
    db2 = _FakeDB([])
    generated = await service.generate_collocations(sentence)
    generated = await service.persist_collocations(db2, sentence, generated)
    assert generated[0]["text"] == "look forward to"
    assert generated[0]["start_word_idx"] == 1
    assert generated[0]["end_word_idx"] == 3
    assert db2.commits == 1

    request = completion.await_args.kwargs
    assert request["temperature"] == 0.0
    assert request["max_tokens"] == 160
    assert "tools" not in request
    assert "tool_choice" not in request
    assert "response_format" not in request


@pytest.mark.asyncio
async def test_collocation_detection_uses_only_english_candidates_for_mixed_text():
    service = ss_mod.SentenceStudyService()
    sentence = "我喜欢 take notes，也会 make a decision。"
    captured_prompts = []

    async def _chat_completion(**kwargs):
        captured_prompts.append(kwargs["messages"][0]["content"])
        return _chat_response("take notes,take,1\nmake a decision,make,2")

    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=AsyncMock(side_effect=_chat_completion),
    )
    generated = await service.generate_collocations(sentence)

    assert captured_prompts
    prompt = captured_prompts[0]
    assert "我喜欢" not in prompt
    assert "也会" not in prompt
    assert "1: take" in prompt
    assert "4: make" in prompt
    assert [item["text"] for item in generated] == [
        "take notes",
        "make a decision",
    ]
    assert generated[0]["start_word_idx"] == 1
    assert generated[1]["start_word_idx"] == 4


@pytest.mark.asyncio
async def test_collocation_generation_retries_malformed_or_unmatched_text():
    service = ss_mod.SentenceStudyService()
    completion = AsyncMock(
        side_effect=[
            _chat_response("heading\nend up,end,3"),
            _chat_response("end up,end,3"),
        ]
    )
    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=completion,
    )

    generated = await service.generate_collocations("They end up at home.")

    assert [item["text"] for item in generated] == ["end up"]
    assert completion.await_count == 2
    assert completion.await_args_list[1].kwargs["max_tokens"] == 96

    completion.reset_mock()
    completion.side_effect = [
        _chat_response("not in sentence,not,2"),
        _chat_response("-"),
    ]
    assert await service.generate_collocations("They end up at home.") == []
    assert completion.await_count == 2


@pytest.mark.asyncio
async def test_collocation_generation_retries_single_word_with_specific_guidance():
    service = ss_mod.SentenceStudyService()
    sentence = (
        "After a half-hour massage, my clothes, down to my underwear, are soaked."
    )
    completion = AsyncMock(
        side_effect=[
            _chat_response("soaked,soaked,1"),
            _chat_response("soaked,soaked,3"),
        ]
    )
    service.llm = SimpleNamespace(
        provider="deepseek",
        model_name="m",
        create_primary_chat_completion=completion,
    )

    with pytest.raises(ss_mod.CollocationGenerationError) as exc:
        await service.generate_collocations(sentence)

    assert exc.value.reason == ss_mod.CollocationFailureReason.SINGLE_TOKEN_OUTPUT
    assert exc.value.diagnostic_fields["initial_failure_reason"] == (
        "single_token_output"
    )
    retry_prompt = completion.await_args_list[1].kwargs["messages"][0]["content"]
    assert "previous output" in retry_prompt.casefold()
    assert "single word" in retry_prompt.casefold()
    assert "at least two" in retry_prompt.casefold()


@pytest.mark.asyncio
async def test_collocation_generation_keeps_valid_rows_when_another_span_is_absent():
    service = ss_mod.SentenceStudyService()
    completion = AsyncMock(
        return_value=_chat_response("end up,end,3\nnot in this sentence,not,2")
    )
    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=completion,
    )

    generated = await service.generate_collocations("They end up at home.")

    assert [item["text"] for item in generated] == ["end up"]
    assert completion.await_count == 1


@pytest.mark.asyncio
async def test_collocation_generation_returns_explicit_empty_without_retry():
    service = ss_mod.SentenceStudyService()
    completion = AsyncMock(return_value=_chat_response("-"))
    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=completion,
    )

    assert await service.generate_collocations("The red book is here.") == []
    assert completion.await_count == 1


@pytest.mark.asyncio
async def test_collocation_generation_accepts_legacy_json_provider_payload():
    service = ss_mod.SentenceStudyService()
    completion = AsyncMock(
        return_value=_chat_response(
            '{"collocations":[{"text":"end up","key_word":"end","difficulty":3}]}'
        )
    )
    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=completion,
    )

    generated = await service.generate_collocations("They end up at home.")

    assert [item["text"] for item in generated] == ["end up"]
    assert completion.await_count == 1


@pytest.mark.asyncio
async def test_collocation_generation_raises_after_two_invalid_payloads():
    service = ss_mod.SentenceStudyService()
    completion = AsyncMock(
        side_effect=[_chat_response(""), _chat_response("still malformed")]
    )
    service.llm = SimpleNamespace(
        model_name="m",
        create_primary_chat_completion=completion,
    )

    with pytest.raises(ss_mod.CollocationGenerationError) as exc:
        await service.generate_collocations("They end up at home.")

    assert completion.await_count == 2
    assert exc.value.reason == "malformed_output"
    assert exc.value.diagnostic_fields["attempts"] == 2
    assert exc.value.diagnostic_fields["model"] == "m"
    assert exc.value.diagnostic_fields["sentence_hash"]
    assert exc.value.diagnostic_fields["final_response_chars"] == len("still malformed")
    assert "still malformed" not in str(exc.value.diagnostic_fields)


@pytest.mark.asyncio
async def test_collocation_generation_classifies_provider_timeout_safely():
    service = ss_mod.SentenceStudyService()
    service.llm = SimpleNamespace(
        provider="deepseek",
        model_name="m",
        create_primary_chat_completion=AsyncMock(
            side_effect=TimeoutError("token=private provider timeout")
        ),
    )

    with pytest.raises(ss_mod.CollocationGenerationError) as exc:
        await service.generate_collocations("They end up at home.")

    assert exc.value.reason == "timeout"
    assert exc.value.diagnostic_fields["provider"] == "deepseek"
    assert exc.value.diagnostic_fields["attempts"] == 1
    assert exc.value.diagnostic_fields["provider_error_type"] == "TimeoutError"
    assert "private" not in str(exc.value.diagnostic_fields)


@pytest.mark.asyncio
async def test_analyze_history_diagnosis_profile_and_intervals(monkeypatch):
    service = ss_mod.SentenceStudyService()

    records = [
        SimpleNamespace(
            diagnosed_gap_type="vocabulary", word_count=10, created_at=datetime.utcnow()
        )
        for _ in range(7)
    ]
    db = _FakeDB([_ExecResult(scalars_all=records)])
    hist = await service.analyze_user_history(db, "u1")
    assert hist["common_gap"] == "vocabulary"

    async def _history(_db, _user_id):
        return {"common_gap": "structure"}

    monkeypatch.setattr(service, "analyze_user_history", _history)
    diagnosis = await service.perform_deep_diagnosis(
        db=_FakeDB([]),
        user_id="u1",
        initial="unclear",
        choice="both",
        simplified="still_unclear",
        word_clicks=["token"],
        phrase_clicks=["look up"],
        interactions=[{"text": "multi word", "style": "simple"}],
        dwell_ms=50000,
        word_count=30,
        max_simplify_stage=3,
    )
    assert diagnosis["gap_type"] == "structure"
    assert "long_sentence_struggle" in diagnosis["patterns"]

    profile = SimpleNamespace(
        user_id="u1",
        vocabulary_score=1.0,
        grammar_score=1.0,
        overall_score=0.5,
        weak_vocabulary_topics=["old"],
        common_grammar_gaps=[],
    )
    db_profile = _FakeDB([_ExecResult(scalar_one_or_none=profile)])
    await service.update_user_profile_deep(
        db_profile,
        "u1",
        diagnosis={"gap_type": "vocabulary", "patterns": ["p1", "p2"]},
        word_clicks=["newword", "otherword"],
    )
    assert profile.vocabulary_score == pytest.approx(0.9)
    assert "newword" in profile.weak_vocabulary_topics
    assert profile.common_grammar_gaps[-2:] == ["p1", "p2"]
    assert db_profile.added == []

    assert service.calculate_review_interval(0).days == 1
    assert service.calculate_review_interval(3, "collocation").days == 7
    assert service.calculate_review_interval(2, "meaning").days == 5
