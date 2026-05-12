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


class _FailingAIService:
    async def recommend_task(self, *, request, context):
        raise AssertionError("existing continuation should not request a new task")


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

    async def find_active_continuation_for_source(
        self, _db, *, user_id, source_session_id
    ):
        return None


class _FakeExistingContinuationPracticeService(_FakeContinuationPracticeService):
    async def find_active_continuation_for_source(
        self, _db, *, user_id, source_session_id
    ):
        return SimpleNamespace(
            id=5,
            day_id=1,
            origin="continuation",
            status="active",
            title="Continue from the saved sentence",
            ai_recommended_goal="Continue from the saved sentence",
            difficulty="easy",
            context_snapshot={"request": {"source_session_id": source_session_id}},
            summary=None,
            suggested_review_points=[],
            user_feedback={},
            started_at=datetime(2026, 5, 11, 0, 10, tzinfo=UTC),
            completed_at=None,
        )

    async def get_day(self, _db, *, user_id, day_id):
        return SimpleNamespace(
            id=day_id,
            local_date=date(2026, 5, 11),
            timezone="UTC",
            status="active",
            daily_summary=None,
            daily_memory_summary=None,
            session_count=1,
            total_minutes=0,
        )

    async def list_steps_for_session(self, _db, *, user_id, session_id):
        if session_id == 5:
            return [
                SimpleNamespace(
                    id=30,
                    step_order=1,
                    step_type="task",
                    prompt="Write one sentence from the saved context.",
                    user_input=None,
                    ai_response={
                        "goal": "Continue from the saved sentence",
                        "why_this_task": "It builds on your last revision.",
                        "starter_prompt": "Write one sentence from the saved context.",
                        "expected_user_action": "Write in English.",
                        "difficulty": "easy",
                        "feedback_style": "light",
                        "next_step_policy": "minimum_then_optional",
                    },
                    feedback_mode=None,
                    metadata_json={},
                    created_at=datetime(2026, 5, 11, 0, 10, tzinfo=UTC),
                )
            ]
        return await super().list_steps_for_session(
            _db, user_id=user_id, session_id=session_id
        )

    async def create_session(self, _db, **kwargs):
        raise AssertionError("existing continuation should be reused")


class _FakeHistoryPracticeService(_FakePracticeService):
    async def list_days(self, _db, *, user_id, limit, offset):
        return [
            SimpleNamespace(
                id=1,
                local_date=date(2026, 5, 12),
                timezone="UTC",
                status="active",
                daily_summary=None,
                daily_memory_summary=None,
                session_count=2,
                total_minutes=0,
            )
        ]

    async def count_days(self, _db, *, user_id):
        return 1

    async def list_sessions_for_day(self, _db, *, user_id, day_id):
        return [
            SimpleNamespace(
                id=10,
                day_id=day_id,
                origin="continuation",
                status="active",
                title="Empty continuation",
                ai_recommended_goal="Empty continuation",
                difficulty="easy",
                context_snapshot={},
                summary=None,
                suggested_review_points=[],
                user_feedback={},
                started_at=datetime(2026, 5, 12, 9, 0, tzinfo=UTC),
                completed_at=None,
            ),
            SimpleNamespace(
                id=11,
                day_id=day_id,
                origin="practice_page",
                status="completed",
                title="Real sentence",
                ai_recommended_goal="Real sentence",
                difficulty="core",
                context_snapshot={},
                summary="The user wrote a sentence.",
                suggested_review_points=[],
                user_feedback={},
                started_at=datetime(2026, 5, 12, 9, 5, tzinfo=UTC),
                completed_at=datetime(2026, 5, 12, 9, 10, tzinfo=UTC),
            ),
        ]

    async def list_steps_for_session(self, _db, *, user_id, session_id):
        if session_id == 10:
            return [
                SimpleNamespace(
                    id=20,
                    step_order=1,
                    step_type="task",
                    prompt="Write one sentence from the saved context.",
                    user_input=None,
                    ai_response={},
                    feedback_mode=None,
                    metadata_json={},
                    created_at=datetime(2026, 5, 12, 9, 0, tzinfo=UTC),
                )
            ]
        return [
            SimpleNamespace(
                id=21,
                step_order=1,
                step_type="user_output",
                prompt=None,
                user_input="I am tired today.",
                ai_response={},
                feedback_mode=None,
                metadata_json={},
                created_at=datetime(2026, 5, 12, 9, 6, tzinfo=UTC),
            )
        ]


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


@pytest.mark.asyncio
async def test_continue_session_reuses_existing_active_continuation(monkeypatch):
    monkeypatch.setattr(
        router, "practice_service", _FakeExistingContinuationPracticeService()
    )
    monkeypatch.setattr(router, "practice_ai_service", _FailingAIService())

    response = await router.continue_session(
        2,
        PracticeRecommendRequest(timezone="UTC"),
        db=object(),
        current_user_id="u1",
    )

    assert response.session.id == 5
    assert response.session.steps[0].step_type == "task"
    assert response.recommendation.goal == "Continue from the saved sentence"


@pytest.mark.asyncio
async def test_list_days_omits_task_only_continuation_sessions(monkeypatch):
    monkeypatch.setattr(router, "practice_service", _FakeHistoryPracticeService())

    response = await router.list_days(
        limit=20,
        offset=0,
        db=object(),
        current_user_id="u1",
    )

    assert response.total == 1
    assert response.items[0].session_count == 1
    assert [session.id for session in response.items[0].sessions] == [11]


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
