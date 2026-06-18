import json

import pytest

from app.models.learning.practice_schemas import PracticeRecommendRequest
from app.services.learning.practice_ai_service import PracticeAIService


@pytest.mark.asyncio
async def test_recommendation_uses_llm_json(monkeypatch):
    service = PracticeAIService()

    async def fake_complete(
        *, messages, max_tokens=None, temperature=None, json_tool=None
    ):
        assert "Do not act as a translator" in messages[0]["content"]
        assert json_tool["name"] == "return_practice_recommendation"
        return json.dumps(
            {
                "goal": "Practice one sentence about today",
                "why_this_task": "The user asked for a light start.",
                "starter_prompt": "Write one sentence about today.",
                "expected_user_action": "Write one English sentence.",
                "difficulty": "core",
                "feedback_style": "light",
                "next_step_policy": "minimum_then_optional",
            }
        )

    monkeypatch.setattr(service, "_complete_json", fake_complete)

    result = await service.recommend_task(
        request=PracticeRecommendRequest(quick_action="one_minute"),
        context={"settings": {"feedback_language": "mixed"}},
    )

    assert result.goal == "Practice one sentence about today"
    assert result.next_step_policy == "minimum_then_optional"


@pytest.mark.asyncio
async def test_recommendation_falls_back_when_llm_fails(monkeypatch):
    service = PracticeAIService()

    async def fail_complete(**_kwargs):
        raise RuntimeError("missing key")

    monkeypatch.setattr(service, "_complete_json", fail_complete)

    result = await service.recommend_task(
        request=PracticeRecommendRequest(),
        context={},
    )

    assert result.goal == "Write one sentence about today"
    assert "one sentence" in result.starter_prompt.lower()


@pytest.mark.asyncio
async def test_feedback_falls_back_when_llm_fails(monkeypatch):
    service = PracticeAIService()

    async def fail_complete(**_kwargs):
        raise RuntimeError("offline")

    monkeypatch.setattr(service, "_complete_json", fail_complete)

    result = await service.generate_feedback(
        user_input="I tired today.",
        prompt="Write one sentence.",
        context={},
    )

    assert result.positive_note
    assert result.natural_version == "I tired today."
    assert result.suggested_memory_candidates == []


@pytest.mark.asyncio
async def test_completion_summary_falls_back_with_expected_shape(monkeypatch):
    service = PracticeAIService()

    async def fail_complete(**_kwargs):
        raise RuntimeError("offline")

    monkeypatch.setattr(service, "_complete_json", fail_complete)

    result = await service.complete_session_summary({"steps": []})

    assert set(result) >= {
        "session_summary",
        "skills_practiced",
        "usable_expressions",
        "suggested_review_points",
        "next_recommendation",
        "memory_candidates",
    }
    assert result["suggested_review_points"] == []


@pytest.mark.asyncio
async def test_completion_summary_coerces_string_review_points(monkeypatch):
    service = PracticeAIService()

    async def fake_complete(**_kwargs):
        return json.dumps(
            {
                "session_summary": "Completed one sentence.",
                "skills_practiced": [],
                "usable_expressions": [],
                "suggested_review_points": [
                    "past tense irregular verbs (get -> got)",
                    "prepositions: 'in front of' vs 'at'",
                ],
                "next_recommendation": None,
                "memory_candidates": [],
            }
        )

    monkeypatch.setattr(service, "_complete_json", fake_complete)

    result = await service.complete_session_summary({"steps": []})

    assert result["suggested_review_points"] == [
        {"content": "past tense irregular verbs (get -> got)"},
        {"content": "prepositions: 'in front of' vs 'at'"},
    ]


@pytest.mark.asyncio
async def test_memory_extraction_falls_back_to_empty_list(monkeypatch):
    service = PracticeAIService()

    async def fail_complete(**_kwargs):
        raise RuntimeError("offline")

    monkeypatch.setattr(service, "_complete_json", fail_complete)

    result = await service.extract_memory_candidates({"steps": []})

    assert result == []


@pytest.mark.asyncio
async def test_memory_extraction_accepts_tool_items_wrapper(monkeypatch):
    service = PracticeAIService()

    async def fake_complete(**_kwargs):
        return json.dumps(
            {
                "items": [
                    {
                        "kind": "tense_pattern",
                        "content": "Practice past tense narration.",
                        "confidence": 0.8,
                    }
                ]
            }
        )

    monkeypatch.setattr(service, "_complete_json", fake_complete)

    result = await service.extract_memory_candidates({"steps": []})

    assert result == [
        {
            "kind": "tense_pattern",
            "content": "Practice past tense narration.",
            "confidence": 0.8,
        }
    ]
