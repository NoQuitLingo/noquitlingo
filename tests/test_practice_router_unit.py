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

    async def list_steps_for_session(self, _db, *, user_id, session_id):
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


class _FakeContinuationPracticeService(_FakePracticeService):
    async def get_session(self, _db, *, user_id, session_id):
        return SimpleNamespace(
            id=session_id,
            day_id=1,
            origin="practice_page",
            status="completed",
            title="Old sentence",
            ai_recommended_goal="Old sentence",
            difficulty="core",
            context_snapshot={},
            summary="Old summary",
            suggested_review_points=[],
            user_feedback={},
            started_at=datetime(2026, 5, 11, tzinfo=UTC),
            completed_at=datetime(2026, 5, 11, 0, 5, tzinfo=UTC),
        )

    async def list_steps_for_session(self, _db, *, user_id, session_id):
        if session_id == 4:
            return [
                SimpleNamespace(
                    id=9,
                    step_order=1,
                    step_type="task",
                    prompt="Write one sentence from the saved context.",
                    user_input=None,
                    ai_response={"goal": "Continue from the saved sentence"},
                    feedback_mode=None,
                    metadata_json={},
                    created_at=datetime(2026, 5, 11, tzinfo=UTC),
                )
            ]
        return []

    async def create_session(self, _db, **kwargs):
        session = await super().create_session(_db, **kwargs)
        session.id = 4
        session.title = kwargs["recommendation"]["goal"]
        session.ai_recommended_goal = kwargs["recommendation"]["goal"]
        session.steps = []
        return session


@pytest.mark.asyncio
async def test_recommend_creates_recoverable_session(monkeypatch):
    monkeypatch.setattr(router, "practice_service", _FakePracticeService())
    monkeypatch.setattr(router, "practice_ai_service", _FakeAIService())

    response = await router.recommend_session(
        PracticeRecommendRequest(
            quick_action="one_minute",
            check_in="I had a tiring workday.",
            timezone="UTC",
        ),
        db=object(),
        current_user_id="u1",
    )

    assert response.session.id == 2
    assert response.recommendation.goal == "Practice one sentence"
    assert response.day.local_date.isoformat() == "2026-05-11"
    assert response.session.context_snapshot["request"] == {
        "quick_action": "one_minute",
        "check_in": "I had a tiring workday.",
        "timezone": "UTC",
    }


@pytest.mark.asyncio
async def test_continue_session_returns_new_task_step(monkeypatch):
    monkeypatch.setattr(router, "practice_service", _FakeContinuationPracticeService())
    monkeypatch.setattr(router, "practice_ai_service", _FakeAIService())

    response = await router.continue_session(
        2,
        PracticeRecommendRequest(timezone="UTC"),
        db=object(),
        current_user_id="u1",
    )

    assert response.session.id == 4
    assert response.session.steps[0].step_type == "task"
    assert response.session.steps[0].prompt == "Write one sentence from the saved context."
    assert response.session.context_snapshot["request"]["source_session_id"] == 2
    assert response.session.context_snapshot["source_session"]["id"] == 2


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
