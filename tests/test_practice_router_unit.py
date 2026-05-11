from datetime import UTC, date, datetime
from types import SimpleNamespace

import pytest

from app.api.routers.learning import practice as router
from app.models.learning.practice_schemas import (
    PracticeRecommendRequest,
    PracticeRecommendation,
)


class _FakePracticeService:
    async def get_or_create_day(self, _db, user_id, timezone):
        return SimpleNamespace(
            id=1,
            local_date=date(2026, 5, 11),
            timezone=timezone,
            status="active",
            daily_summary=None,
            daily_memory_summary=None,
            session_count=0,
            total_minutes=0,
        )

    async def get_or_create_settings(self, _db, user_id):
        return SimpleNamespace(
            user_id=user_id,
            feedback_language="mixed",
            difficulty_preference="auto",
            reflection_prompt_enabled=True,
            skeleton_hints_enabled=True,
        )

    async def list_active_memories(self, _db, *, user_id, limit=20):
        return []

    async def create_session(self, _db, **kwargs):
        return SimpleNamespace(
            id=2,
            day_id=1,
            origin=kwargs["origin"],
            status="active",
            title="Practice one sentence",
            ai_recommended_goal=kwargs["recommendation"]["goal"],
            difficulty="easy",
            context_snapshot=kwargs["context_snapshot"],
            summary=None,
            suggested_review_points=[],
            user_feedback={},
            started_at=datetime(2026, 5, 11, tzinfo=UTC),
            completed_at=None,
            steps=[],
        )


class _FakeAIService:
    async def recommend_task(self, *, request, context):
        return PracticeRecommendation(
            goal="Practice one sentence",
            why_this_task="Low pressure start.",
            starter_prompt="Write one sentence.",
            expected_user_action="Write in English.",
            difficulty="easy",
            feedback_style="light",
            next_step_policy="minimum_then_optional",
        )


@pytest.mark.asyncio
async def test_recommend_creates_recoverable_session(monkeypatch):
    monkeypatch.setattr(router, "practice_service", _FakePracticeService())
    monkeypatch.setattr(router, "practice_ai_service", _FakeAIService())

    response = await router.recommend_session(
        PracticeRecommendRequest(quick_action="one_minute", timezone="UTC"),
        db=object(),
        current_user_id="u1",
    )

    assert response.session.id == 2
    assert response.recommendation.goal == "Practice one sentence"
    assert response.day.local_date.isoformat() == "2026-05-11"


def test_session_response_accepts_string_review_points_from_legacy_ai_payload():
    session = SimpleNamespace(
        id=3,
        day_id=1,
        origin="practice_page",
        status="completed",
        title="Practice one sentence",
        ai_recommended_goal="Practice one sentence",
        difficulty="easy",
        context_snapshot={},
        summary="Completed a short practice loop.",
        suggested_review_points=[
            "past tense irregular verbs (get -> got)",
            "prepositions: 'in front of' vs 'at'",
        ],
        user_feedback={},
        started_at=datetime(2026, 5, 11, tzinfo=UTC),
        completed_at=datetime(2026, 5, 11, 0, 5, tzinfo=UTC),
    )

    response = router._session_to_read(session, [])

    assert response.suggested_review_points == [
        {"content": "past tense irregular verbs (get -> got)"},
        {"content": "prepositions: 'in front of' vs 'at'"},
    ]
