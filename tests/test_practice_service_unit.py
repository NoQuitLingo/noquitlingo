from datetime import UTC, date, datetime
from types import SimpleNamespace

from app.services.learning.practice_service import PracticeService


def test_resolve_local_date_falls_back_to_utc_for_bad_timezone():
    service = PracticeService()
    now = datetime(2026, 5, 11, 16, 30, tzinfo=UTC)

    resolved_date, resolved_tz = service.resolve_local_day("Not/AZone", now)

    assert resolved_date == date(2026, 5, 11)
    assert resolved_tz == "UTC"


def test_session_card_extracts_original_revision_and_feedback():
    service = PracticeService()
    session = SimpleNamespace(
        id=7,
        steps=[
            SimpleNamespace(step_type="user_output", user_input="I tired today.", ai_response={}),
            SimpleNamespace(
                step_type="ai_feedback",
                user_input=None,
                ai_response={"one_priority_fix": "Use be before tired."},
            ),
            SimpleNamespace(step_type="revision", user_input="I am tired today.", ai_response={}),
        ],
    )

    card = service.build_session_card_summary(session)

    assert card["original_output"] == "I tired today."
    assert card["revised_output"] == "I am tired today."
    assert card["feedback_preview"] == "Use be before tired."
