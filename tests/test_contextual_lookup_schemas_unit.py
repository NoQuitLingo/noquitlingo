from __future__ import annotations

import copy

import pytest
from pydantic import ValidationError

from app.models.learning.contextual_lookup_schemas import ContextualLookupTurnRequest


def valid_payload() -> dict:
    return {
        "learning_language": "en",
        "explanation_locale": "zh-CN",
        "context": {
            "version": 1,
            "target": {
                "text": "bulk up",
                "key_word": "bulk",
                "lookup_origin": {
                    "source_term": "bulk",
                    "relation": "phrasal_verb",
                },
            },
            "source": {
                "type": "podcast",
                "id": "42",
                "locator_id": "podcast:42:18",
                "title": "Episode",
            },
            "selection": {
                "sentence": "Use vegetables to bulk up the omelette.",
                "segment_index": 18,
                "start_seconds": 72.1,
                "end_seconds": 76.4,
                "position_seconds": 73.0,
            },
            "scene": {
                "kind": "podcast",
                "snippets": [
                    {
                        "index": 18,
                        "start_seconds": 72.1,
                        "end_seconds": 76.4,
                        "text": "Use vegetables to bulk up the omelette.",
                    }
                ],
            },
        },
        "dictionary_source_ids": ["free_ecdict"],
        "initial_explanation": "In this context, bulk up means add volume.",
        "history": [
            {"role": "user", "content": "这里是什么语气？"},
            {"role": "assistant", "content": "语气是中性的。"},
        ],
        "question": "可以换成 enlarge 吗？",
    }


def test_contextual_lookup_schema_accepts_and_normalizes_valid_request():
    payload = valid_payload()
    payload["dictionary_source_ids"] = ["free_ecdict", "free_ecdict"]

    request = ContextualLookupTurnRequest.model_validate(payload)

    assert request.question == "可以换成 enlarge 吗？"
    assert request.dictionary_source_ids == ["free_ecdict"]
    assert request.context.scene.kind == "podcast"


@pytest.mark.parametrize(
    ("mutate", "expected"),
    [
        (lambda p: p.update(question=" "), "question"),
        (lambda p: p.update(question="x" * 1001), "question"),
        (
            lambda p: p["context"]["target"].update(text="x"),
            "text",
        ),
        (
            lambda p: p["context"]["selection"].update(start_seconds=5, end_seconds=4),
            "end_seconds",
        ),
        (
            lambda p: p["context"]["scene"].update(
                snippets=[{"text": str(i)} for i in range(8)]
            ),
            "at most 7",
        ),
        (
            lambda p: p.update(
                history=[
                    {"role": "assistant", "content": "wrong"},
                    {"role": "user", "content": "wrong"},
                ]
            ),
            "alternate",
        ),
        (
            lambda p: p.update(history=[{"role": "user", "content": "unfinished"}]),
            "end with",
        ),
        (
            lambda p: p.update(
                history=[
                    {"role": "user", "content": "same"},
                    {"role": "assistant", "content": "answer"},
                ],
                question="same",
            ),
            "already",
        ),
        (
            lambda p: p.update(dictionary_source_ids=["invalid/source"]),
            "source id",
        ),
        (
            lambda p: p["context"].update(metadata={"raw_html": "bad"}),
            "extra",
        ),
        (
            lambda p: p.update(dictionary_evidence=[{"raw_html": "<p>private</p>"}]),
            "extra",
        ),
        (
            lambda p: p["context"]["source"].update(
                asset={"url": "https://example.test/private"}
            ),
            "extra",
        ),
        (
            lambda p: p["context"]["scene"]["snippets"][0].update(
                metadata={"provider": "private"}
            ),
            "extra",
        ),
    ],
)
def test_contextual_lookup_schema_rejects_invalid_contracts(mutate, expected):
    payload = copy.deepcopy(valid_payload())
    mutate(payload)

    with pytest.raises(ValidationError) as exc_info:
        ContextualLookupTurnRequest.model_validate(payload)

    assert expected.lower() in str(exc_info.value).lower()


def test_contextual_lookup_schema_enforces_history_and_request_text_budgets():
    payload = valid_payload()
    payload["history"] = [
        {"role": "user", "content": "q" * 4001},
        {"role": "assistant", "content": "a" * 4000},
    ]
    with pytest.raises(ValidationError, match="8000"):
        ContextualLookupTurnRequest.model_validate(payload)

    payload = valid_payload()
    payload["context"]["scene"]["snippets"] = [
        {"index": index, "text": chr(65 + index) * 600} for index in range(7)
    ]
    with pytest.raises(ValidationError, match="4000"):
        ContextualLookupTurnRequest.model_validate(payload)


def test_contextual_lookup_schema_enforces_total_request_text_budget():
    payload = valid_payload()
    payload["context"]["selection"]["sentence"] = "s" * 1200
    payload["context"]["scene"]["snippets"] = [
        {"index": index, "text": chr(65 + index) * 500} for index in range(7)
    ]
    payload["context"]["source"]["title"] = "t" * 600
    payload["context"]["source"]["chapter_title"] = "c" * 600
    payload["initial_explanation"] = "i" * 3000
    payload["history"] = []
    for index in range(5):
        payload["history"].extend(
            [
                {
                    "role": "user",
                    "content": f"q{index}" + "u" * 798,
                },
                {"role": "assistant", "content": "a" * 800},
            ]
        )
    payload["question"] = "z" * 1000

    with pytest.raises(ValidationError, match="16000"):
        ContextualLookupTurnRequest.model_validate(payload)


def test_contextual_lookup_schema_allows_ten_turns_but_rejects_eleventh():
    payload = valid_payload()
    payload["history"] = []
    for index in range(9):
        payload["history"].extend(
            [
                {"role": "user", "content": f"question {index}"},
                {"role": "assistant", "content": f"answer {index}"},
            ]
        )
    request = ContextualLookupTurnRequest.model_validate(payload)
    assert len(request.history) == 18

    payload["history"].extend(
        [
            {"role": "user", "content": "question 9"},
            {"role": "assistant", "content": "answer 9"},
        ]
    )
    with pytest.raises(ValidationError):
        ContextualLookupTurnRequest.model_validate(payload)
