from __future__ import annotations

from scripts.evaluate_collocation_prompt_quality import (
    build_collocation_prompt,
    evaluate_expectations,
    structural_flags,
)


def test_candidate_instructions_are_inserted_before_output_directive():
    prompt = build_collocation_prompt(
        "They are doomed to never enjoy the journey.",
        candidate_instructions="Span integrity: never stop at a negating adverb.",
    )

    assert "Span integrity: never stop at a negating adverb." in prompt
    assert prompt.index("Span integrity:") < prompt.index("Return ONLY valid JSON")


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


def test_structural_flags_detect_dangling_modifier_but_allow_open_frame():
    assert structural_flags({"text": "doomed to never"}) == ["ends_with_modifier"]
    assert structural_flags({"text": "doomed to"}) == []
    assert structural_flags({"text": "look forward to"}) == []
    assert structural_flags({"text": "for internal use only"}) == []
