from datetime import UTC, date, datetime
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError

from app.api.routers.learning import practice as router
from app.models.learning.practice_schemas import (
    PracticeAIFeedback,
    PracticeAIOutputRequest,
    PracticeCompleteRequest,
    PracticeRecommendRequest,
    PracticeRecommendation,
    PracticeStepCreate,
    PracticeTurnDecision,
    PracticeTurnRequest,
)


class _FakePreferencesService:
    async def read(self, _db, _user_id):
        return SimpleNamespace(preferences={"explanationLocale": "zh-CN"})


@pytest.fixture(autouse=True)
def _stub_preferences_service(monkeypatch):
    monkeypatch.setattr(router, "preferences_service", _FakePreferencesService())


class _FakePracticeService:
    def __init__(self):
        self.last_create_kwargs = None

    async def get_or_create_day(self, _db, user_id, timezone, *, learning_language):
        return SimpleNamespace(
            id=1,
            learning_language=learning_language,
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
            feedback_mode="bilingual",
            difficulty_preference="auto",
            reflection_prompt_enabled=True,
            skeleton_hints_enabled=True,
        )

    async def list_active_memories(self, _db, *, user_id, learning_language, limit=20):
        return []

    async def list_steps_for_session(self, _db, *, user_id, session_id):
        return []

    async def create_session(self, _db, **kwargs):
        self.last_create_kwargs = kwargs
        return SimpleNamespace(
            id=2,
            learning_language="en",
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
            source_session_id=kwargs.get("source_session_id"),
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


class _FailingPracticeAIService(_FailingAIService):
    async def generate_feedback(self, **_kwargs):
        raise AssertionError("existing feedback should be reused")

    async def complete_session_summary(self, _context):
        raise AssertionError("existing completion should be reused")


class _FakeContinuationPracticeService(_FakePracticeService):
    async def get_session(self, _db, *, user_id, session_id):
        return SimpleNamespace(
            id=session_id,
            learning_language="en",
            day_id=1,
            origin="practice_page",
            status="completed",
            title="Old sentence",
            ai_recommended_goal="Old sentence",
            difficulty="core",
            context_snapshot={
                "language_policy": {
                    "learning_language": "en",
                    "explanation_locale": "ja-JP",
                    "feedback_mode": "explanation",
                }
            },
            summary="Old summary",
            suggested_review_points=[],
            user_feedback={},
            started_at=datetime(2026, 5, 11, tzinfo=UTC),
            completed_at=datetime(2026, 5, 11, 0, 5, tzinfo=UTC),
            source_session_id=None,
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
            learning_language="en",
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
            source_session_id=source_session_id,
        )

    async def get_day(self, _db, *, user_id, day_id):
        return SimpleNamespace(
            id=day_id,
            learning_language="en",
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


class _FakeContinuationCollisionPracticeService(
    _FakeExistingContinuationPracticeService
):
    def __init__(self):
        super().__init__()
        self.find_calls = 0

    async def find_active_continuation_for_source(
        self, _db, *, user_id, source_session_id
    ):
        self.find_calls += 1
        if self.find_calls == 1:
            return None
        return await super().find_active_continuation_for_source(
            _db, user_id=user_id, source_session_id=source_session_id
        )

    async def create_session(self, _db, **kwargs):
        raise IntegrityError("insert practice session", {}, Exception("unique"))


class _FakeHistoryPracticeService(_FakePracticeService):
    async def list_days(self, _db, *, user_id, learning_language, limit, offset):
        return [
            SimpleNamespace(
                id=1,
                learning_language="en",
                local_date=date(2026, 5, 12),
                timezone="UTC",
                status="active",
                daily_summary=None,
                daily_memory_summary=None,
                session_count=2,
                total_minutes=0,
            )
        ]

    async def count_days(self, _db, *, user_id, learning_language):
        return 1

    async def list_sessions_for_day(self, _db, *, user_id, day_id):
        return [
            SimpleNamespace(
                id=10,
                learning_language="en",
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
                source_session_id=9,
            ),
            SimpleNamespace(
                id=11,
                learning_language="en",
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
                source_session_id=None,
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


class _NestedSourceContextPracticeService(_FakePracticeService):
    async def get_session(self, _db, *, user_id, session_id):
        return SimpleNamespace(
            id=session_id,
            learning_language="en",
            day_id=1,
            origin="continuation",
            status="completed",
            title="Nested source",
            ai_recommended_goal="Nested source",
            difficulty="core",
            context_snapshot={
                "request": {"check_in": "Work was tiring."},
                "source_session": {"id": 1, "context_snapshot": {"source_session": {}}},
            },
            summary=None,
            suggested_review_points=[],
            user_feedback={},
            started_at=datetime(2026, 5, 11, tzinfo=UTC),
            completed_at=datetime(2026, 5, 11, 0, 5, tzinfo=UTC),
            source_session_id=1,
        )


class _FeedbackOrderPracticeService(_FakePracticeService):
    def __init__(self):
        super().__init__()
        self.appended = []

    async def get_session(self, _db, *, user_id, session_id):
        return SimpleNamespace(
            id=session_id,
            learning_language="en",
            day_id=1,
            origin="practice_page",
            status="active",
            title="Describe today",
            ai_recommended_goal="Describe today",
            difficulty="core",
            context_snapshot={},
            summary=None,
            suggested_review_points=[],
            user_feedback={},
            started_at=datetime(2026, 5, 11, tzinfo=UTC),
            completed_at=None,
            source_session_id=None,
        )

    async def list_steps_for_session(self, _db, *, user_id, session_id):
        return list(self.appended)

    async def append_step(self, _db, *, user_id, session_id, payload):
        step = SimpleNamespace(
            id=len(self.appended) + 1,
            step_order=len(self.appended) + 1,
            step_type=payload.step_type,
            prompt=payload.prompt,
            user_input=payload.user_input,
            ai_response=payload.ai_response,
            feedback_mode=payload.feedback_mode,
            metadata_json=payload.metadata,
            created_at=datetime(2026, 5, 11, tzinfo=UTC),
        )
        self.appended.append(step)
        return step


class _FeedbackOrderAIService(_FakeAIService):
    def __init__(self, practice_service):
        self.practice_service = practice_service

    async def generate_feedback(self, *, user_input, prompt, context):
        assert [step.step_type for step in self.practice_service.appended] == [
            "user_output"
        ]
        return PracticeAIFeedback(
            positive_note="You made a clear attempt.",
            one_priority_fix="Use be before tired.",
            natural_version="I am tired today.",
            revision_prompt="Rewrite it once.",
            suggested_memory_candidates=[],
        )


class _ConversationTurnPracticeService(_FeedbackOrderPracticeService):
    def __init__(self, *, status="completed"):
        super().__init__()
        self.session_status = status
        self.appended = []

    async def get_session(self, _db, *, user_id, session_id):
        return SimpleNamespace(
            id=session_id,
            learning_language="en",
            day_id=1,
            origin="practice_page",
            status=self.session_status,
            title="Describe today",
            ai_recommended_goal="Describe today",
            difficulty="core",
            context_snapshot={"settings": {"feedback_mode": "bilingual"}},
            summary=(
                "Completed a short practice loop."
                if self.session_status == "completed"
                else None
            ),
            suggested_review_points=[],
            user_feedback={},
            started_at=datetime(2026, 5, 11, tzinfo=UTC),
            completed_at=(
                datetime(2026, 5, 11, 0, 5, tzinfo=UTC)
                if self.session_status == "completed"
                else None
            ),
            source_session_id=None,
        )


class _ConversationTurnAIService(_FakeAIService):
    async def generate_conversation_turn(
        self, *, user_message, client_intent, session_context
    ):
        assert user_message == "Can I keep going?"
        assert client_intent is None
        assert session_context["session"]["id"] == 2
        assert session_context["visible_context"]["session_id"] == 2
        return PracticeTurnDecision(
            assistant_message="Yes. Write one more short sentence.",
            next_action="request_revision",
            context_used=["Recent conversation"],
            loop_state={"turn_count": 1},
            suggested_memory_candidates=[],
            session_summary="The user resumed the practice conversation.",
        )


class _ExistingFeedbackPracticeService(_FeedbackOrderPracticeService):
    def __init__(self):
        super().__init__()
        self.appended = [
            SimpleNamespace(
                id=1,
                step_order=1,
                step_type="user_output",
                prompt="Write one sentence.",
                user_input="I tired today.",
                ai_response={},
                feedback_mode=None,
                metadata_json={},
                created_at=datetime(2026, 5, 11, tzinfo=UTC),
            ),
            SimpleNamespace(
                id=2,
                step_order=2,
                step_type="ai_feedback",
                prompt=None,
                user_input=None,
                ai_response={
                    "positive_note": "You made a clear attempt.",
                    "one_priority_fix": "Use be before tired.",
                    "natural_version": "I am tired today.",
                    "revision_prompt": "Rewrite it once.",
                    "suggested_memory_candidates": [],
                },
                feedback_mode="light",
                metadata_json={},
                created_at=datetime(2026, 5, 11, 0, 1, tzinfo=UTC),
            ),
        ]

    async def append_step(self, _db, *, user_id, session_id, payload):
        raise AssertionError("existing feedback should not append duplicate steps")


class _CompletePracticeService(_FeedbackOrderPracticeService):
    def __init__(self, *, status="active", include_revision=True):
        super().__init__()
        self.session_status = status
        self.appended = [
            SimpleNamespace(
                id=1,
                step_order=1,
                step_type="user_output",
                prompt="Write one sentence.",
                user_input="I tired today.",
                ai_response={},
                feedback_mode=None,
                metadata_json={},
                created_at=datetime(2026, 5, 11, tzinfo=UTC),
            ),
            SimpleNamespace(
                id=2,
                step_order=2,
                step_type="ai_feedback",
                prompt=None,
                user_input=None,
                ai_response={
                    "positive_note": "You made a clear attempt.",
                    "one_priority_fix": "Use be before tired.",
                    "natural_version": "I am tired today.",
                    "revision_prompt": "Rewrite it once.",
                    "suggested_memory_candidates": [],
                },
                feedback_mode="light",
                metadata_json={},
                created_at=datetime(2026, 5, 11, 0, 1, tzinfo=UTC),
            ),
        ]
        if include_revision:
            self.appended.append(
                SimpleNamespace(
                    id=3,
                    step_order=3,
                    step_type="revision",
                    prompt="Rewrite it once.",
                    user_input="I am tired today.",
                    ai_response={},
                    feedback_mode=None,
                    metadata_json={},
                    created_at=datetime(2026, 5, 11, 0, 2, tzinfo=UTC),
                )
            )
        if status == "completed":
            self.appended.append(
                SimpleNamespace(
                    id=4,
                    step_order=4,
                    step_type="summary",
                    prompt=None,
                    user_input=None,
                    ai_response={
                        "session_summary": "Completed a short practice loop.",
                        "suggested_review_points": [],
                        "memory_candidates": [],
                    },
                    feedback_mode=None,
                    metadata_json={"source": "practice_completion"},
                    created_at=datetime(2026, 5, 11, 0, 3, tzinfo=UTC),
                )
            )

    async def get_session(self, _db, *, user_id, session_id):
        return SimpleNamespace(
            id=session_id,
            learning_language="en",
            day_id=1,
            origin="practice_page",
            status=self.session_status,
            title="Describe today",
            ai_recommended_goal="Describe today",
            difficulty="core",
            context_snapshot={},
            summary=(
                "Completed a short practice loop."
                if self.session_status == "completed"
                else None
            ),
            suggested_review_points=[],
            user_feedback={},
            started_at=datetime(2026, 5, 11, tzinfo=UTC),
            completed_at=(
                datetime(2026, 5, 11, 0, 5, tzinfo=UTC)
                if self.session_status == "completed"
                else None
            ),
            source_session_id=None,
        )

    async def complete_session(self, _db, **_kwargs):
        raise AssertionError("existing completed session should not complete again")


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
    practice_service = _FakeContinuationPracticeService()
    monkeypatch.setattr(router, "practice_service", practice_service)
    monkeypatch.setattr(router, "practice_ai_service", _FakeAIService())

    response = await router.continue_session(
        2,
        PracticeRecommendRequest(timezone="UTC"),
        db=object(),
        current_user_id="u1",
    )

    assert response.session.id == 4
    assert response.session.steps[0].step_type == "task"
    assert (
        response.session.steps[0].prompt == "Write one sentence from the saved context."
    )
    assert response.session.context_snapshot["language_policy"] == {
        "learning_language": "en",
        "explanation_locale": "ja-JP",
        "feedback_mode": "explanation",
    }
    assert response.session.context_snapshot["request"]["source_session_id"] == 2
    assert response.session.context_snapshot["source_session"]["id"] == 2
    assert practice_service.last_create_kwargs["source_session_id"] == 2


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
async def test_continue_session_reuses_continuation_after_unique_collision(monkeypatch):
    monkeypatch.setattr(
        router,
        "practice_service",
        _FakeContinuationCollisionPracticeService(),
    )
    monkeypatch.setattr(router, "practice_ai_service", _FakeAIService())

    response = await router.continue_session(
        2,
        PracticeRecommendRequest(timezone="UTC"),
        db=object(),
        current_user_id="u1",
    )

    assert response.session.id == 5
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


@pytest.mark.asyncio
async def test_build_context_does_not_nest_source_sessions(monkeypatch):
    monkeypatch.setattr(
        router, "practice_service", _NestedSourceContextPracticeService()
    )

    source = await router.practice_service.get_session(
        object(), user_id="u1", session_id=2
    )
    _, context = await router._build_context(
        object(),
        user_id="u1",
        request=PracticeRecommendRequest(source_session_id=2),
        source_session=source,
    )

    assert context["source_session"]["context_snapshot"] == {
        "request": {"check_in": "Work was tiring."}
    }


@pytest.mark.asyncio
async def test_conversation_turn_continues_completed_session(monkeypatch):
    practice_service = _ConversationTurnPracticeService(status="completed")
    monkeypatch.setattr(router, "practice_service", practice_service)
    monkeypatch.setattr(router, "practice_ai_service", _ConversationTurnAIService())

    response = await router.create_conversation_turn(
        2,
        PracticeTurnRequest(message="Can I keep going?"),
        db=object(),
        current_user_id="u1",
    )

    assert response.session.status == "completed"
    assert response.session.summary == "The user resumed the practice conversation."
    assert response.assistant_step.step_type == "assistant_message"
    assert response.assistant_step.prompt == "Yes. Write one more short sentence."
    assert [step.step_type for step in practice_service.appended] == [
        "user_message",
        "assistant_message",
    ]


@pytest.mark.asyncio
async def test_conversation_turn_rejects_abandoned_session(monkeypatch):
    practice_service = _ConversationTurnPracticeService(status="abandoned")
    monkeypatch.setattr(router, "practice_service", practice_service)
    monkeypatch.setattr(router, "practice_ai_service", _ConversationTurnAIService())

    with pytest.raises(HTTPException) as exc_info:
        await router.create_conversation_turn(
            2,
            PracticeTurnRequest(message="Can I keep going?"),
            db=object(),
            current_user_id="u1",
        )

    assert exc_info.value.status_code == 409
    assert practice_service.appended == []


@pytest.mark.asyncio
async def test_ai_feedback_saves_user_output_before_requesting_ai(monkeypatch):
    practice_service = _FeedbackOrderPracticeService()
    monkeypatch.setattr(router, "practice_service", practice_service)
    monkeypatch.setattr(
        router, "practice_ai_service", _FeedbackOrderAIService(practice_service)
    )

    response = await router.create_ai_feedback(
        2,
        PracticeAIOutputRequest(
            user_input="I tired today.",
            prompt="Write one sentence.",
        ),
        db=object(),
        current_user_id="u1",
    )

    assert response.one_priority_fix == "Use be before tired."
    assert [step.step_type for step in practice_service.appended] == [
        "user_output",
        "ai_feedback",
    ]


@pytest.mark.asyncio
async def test_ai_feedback_reuses_existing_feedback_without_duplicate_steps(
    monkeypatch,
):
    practice_service = _ExistingFeedbackPracticeService()
    monkeypatch.setattr(router, "practice_service", practice_service)
    monkeypatch.setattr(router, "practice_ai_service", _FailingPracticeAIService())

    response = await router.create_ai_feedback(
        2,
        PracticeAIOutputRequest(
            user_input="I tired today.",
            prompt="Write one sentence.",
        ),
        db=object(),
        current_user_id="u1",
    )

    assert response.natural_version == "I am tired today."
    assert [step.step_type for step in practice_service.appended] == [
        "user_output",
        "ai_feedback",
    ]


@pytest.mark.asyncio
async def test_complete_session_reuses_existing_completed_summary(monkeypatch):
    monkeypatch.setattr(
        router,
        "practice_service",
        _CompletePracticeService(status="completed", include_revision=True),
    )
    monkeypatch.setattr(router, "practice_ai_service", _FailingPracticeAIService())

    response = await router.complete_session(
        2,
        PracticeCompleteRequest(),
        db=object(),
        current_user_id="u1",
    )

    assert response.status == "completed"
    assert [step.step_type for step in response.steps] == [
        "user_output",
        "ai_feedback",
        "revision",
        "summary",
    ]


@pytest.mark.asyncio
async def test_complete_session_requires_revision(monkeypatch):
    monkeypatch.setattr(
        router,
        "practice_service",
        _CompletePracticeService(status="active", include_revision=False),
    )
    monkeypatch.setattr(router, "practice_ai_service", _FailingPracticeAIService())

    with pytest.raises(HTTPException) as exc_info:
        await router.complete_session(
            2,
            PracticeCompleteRequest(),
            db=object(),
            current_user_id="u1",
        )

    assert exc_info.value.status_code == 400
    assert exc_info.value.detail == "revision is required"


@pytest.mark.asyncio
async def test_append_step_reuses_existing_revision_on_completed_session(monkeypatch):
    monkeypatch.setattr(
        router,
        "practice_service",
        _CompletePracticeService(status="completed", include_revision=True),
    )

    response = await router.append_step(
        2,
        PracticeStepCreate(step_type="revision", user_input="I am tired today."),
        db=object(),
        current_user_id="u1",
    )

    assert response.step_type == "revision"
    assert response.user_input == "I am tired today."


@pytest.mark.asyncio
async def test_append_step_rejects_new_step_on_completed_session(monkeypatch):
    monkeypatch.setattr(
        router,
        "practice_service",
        _CompletePracticeService(status="completed", include_revision=True),
    )

    with pytest.raises(HTTPException) as exc_info:
        await router.append_step(
            2,
            PracticeStepCreate(step_type="revision", user_input="I feel rested today."),
            db=object(),
            current_user_id="u1",
        )

    assert exc_info.value.status_code == 409


def test_session_response_accepts_string_review_points_from_legacy_ai_payload():
    session = SimpleNamespace(
        id=3,
        learning_language="en",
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
