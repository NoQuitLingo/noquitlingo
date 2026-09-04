from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.services.learning.sentence_study_service import SentenceStudyService
from scripts.evaluate_collocation_prompt_quality import (
    _has_quality_failures,
    _run_completion,
    build_collocation_prompt,
    evaluate_expectations,
    parse_args,
    structural_flags,
)


def test_candidate_instructions_are_inserted_before_output_directive():
    prompt = build_collocation_prompt(
        "They are doomed to never enjoy the journey.",
        candidate_instructions="Span integrity: never stop at a negating adverb.",
    )

    assert "Span integrity: never stop at a negating adverb." in prompt
    assert prompt.index("Span integrity:") < prompt.index("FINAL CONTRACT")


def test_expectation_scoring_reports_missing_and_forbidden_phrases():
    score = evaluate_expectations(
        [
            {"text": "doomed to never"},
            {"text": "out of reach"},
        ],
        must_include=["doomed to", "out of reach"],
        must_include_any=[["take up the cause", "take up the cause of"]],
        must_exclude=["doomed to never"],
    )

    assert score == {
        "required_total": 2,
        "required_met": 1,
        "missing": ["doomed to"],
        "required_any_total": 1,
        "required_any_met": 0,
        "missing_any": [["take up the cause", "take up the cause of"]],
        "forbidden_total": 1,
        "forbidden_hits": ["doomed to never"],
        "passed": False,
    }


def test_expectation_scoring_checks_forbidden_raw_items():
    score = evaluate_expectations(
        [],
        observed_items=[{"text": "soaked"}],
        must_exclude=["soaked"],
    )

    assert score["forbidden_hits"] == ["soaked"]
    assert score["passed"] is False


def test_structural_flags_detect_dangling_modifier_but_allow_open_frame():
    assert structural_flags({"text": "doomed to never"}) == ["ends_with_modifier"]
    assert structural_flags({"text": "doomed to"}) == []
    assert structural_flags({"text": "look forward to"}) == []
    assert structural_flags({"text": "for internal use only"}) == []


@pytest.mark.asyncio
async def test_model_evaluation_flags_single_token_before_normalization():
    service = SentenceStudyService()
    service.llm = SimpleNamespace(
        create_primary_chat_completion=AsyncMock(
            return_value=SimpleNamespace(
                choices=[
                    SimpleNamespace(message=SimpleNamespace(content="soaked,soaked,1"))
                ]
            )
        )
    )

    output = await _run_completion(
        service=service,
        sentence=(
            "After a half-hour massage, my clothes, down to my underwear, are soaked."
        ),
        instructions="",
        model="benchmark-model",
    )

    assert output["items"] == []
    assert output["raw_items"] == [
        {"text": "soaked", "key_word": "soaked", "difficulty": 1}
    ]
    assert output["structural_flags"] == [
        {"text": "soaked", "flags": ["single_token_text"]}
    ]


def test_quality_gate_fails_expectation_and_structural_regressions():
    healthy = {
        "baseline": {
            "calls": 1,
            "failed_calls": 0,
            "expectation_passes": 1,
            "structural_flag_counts": {},
        }
    }
    missed_expectation = {
        "baseline": {
            **healthy["baseline"],
            "expectation_passes": 0,
        }
    }
    invalid_structure = {
        "baseline": {
            **healthy["baseline"],
            "structural_flag_counts": {"single_token_text": 1},
        }
    }

    assert _has_quality_failures(healthy) is False
    assert _has_quality_failures(missed_expectation) is True
    assert _has_quality_failures(invalid_structure) is True


def test_quality_gate_is_available_as_an_explicit_benchmark_option():
    args = parse_args(["--corpus", "regressions.json", "--assert-quality"])

    assert args.assert_quality is True
