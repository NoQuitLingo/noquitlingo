from app.models.learning.practice_schemas import (
    PracticeFeedbackRequest,
    PracticeRecommendRequest,
    PracticeSettingsRead,
    PracticeStepCreate,
)


def test_practice_request_defaults_are_low_pressure():
    recommend = PracticeRecommendRequest()
    assert recommend.quick_action is None
    assert recommend.check_in is None
    assert recommend.timezone == "UTC"

    settings = PracticeSettingsRead(user_id="u1")
    assert settings.feedback_language == "mixed"
    assert settings.difficulty_preference == "auto"
    assert settings.reflection_prompt_enabled is True


def test_step_and_feedback_payloads_accept_minimal_input():
    step = PracticeStepCreate(step_type="user_output", user_input="I feel tired today.")
    assert step.step_type == "user_output"

    feedback = PracticeFeedbackRequest(labels=["useful", "more_like_this"])
    assert feedback.labels == ["useful", "more_like_this"]
