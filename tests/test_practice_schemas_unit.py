from app.models.learning.practice_schemas import (
    PracticeContextRead,
    PracticeContextSection,
    PracticeFeedbackRequest,
    PracticeRecommendRequest,
    PracticeSettingsRead,
    PracticeStepCreate,
    PracticeTurnDecision,
    PracticeTurnRequest,
)


def test_practice_request_defaults_are_low_pressure():
    recommend = PracticeRecommendRequest()
    assert recommend.quick_action is None
    assert recommend.check_in is None
    assert recommend.timezone == "UTC"

    settings = PracticeSettingsRead(user_id="u1")
    assert settings.feedback_mode == "bilingual"
    assert settings.difficulty_preference == "auto"
    assert settings.reflection_prompt_enabled is True


def test_step_and_feedback_payloads_accept_minimal_input():
    step = PracticeStepCreate(step_type="user_output", user_input="I feel tired today.")
    assert step.step_type == "user_output"

    feedback = PracticeFeedbackRequest(labels=["useful", "more_like_this"])
    assert feedback.labels == ["useful", "more_like_this"]


def test_context_and_turn_payloads_accept_conversation_shapes():
    context = PracticeContextRead(
        session_id=2,
        summary="Practice conversation",
        sections=[
            PracticeContextSection(title="Recent conversation", items=["User: Hi"])
        ],
    )
    request = PracticeTurnRequest(message="Can I say this?")
    decision = PracticeTurnDecision(
        assistant_message="Yes. Try one short sentence.",
        next_action="ask_user",
    )

    assert context.sections[0].title == "Recent conversation"
    assert request.client_intent is None
    assert decision.context_used == []
