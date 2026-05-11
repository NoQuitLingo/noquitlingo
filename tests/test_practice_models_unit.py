from app.models.learning.learning_orm import (
    PracticeDay,
    PracticeMemory,
    PracticeSession,
    PracticeSettings,
    PracticeStep,
)


def test_practice_tables_are_named_and_indexed():
    assert PracticeDay.__tablename__ == "practice_days"
    assert PracticeSession.__tablename__ == "practice_sessions"
    assert PracticeStep.__tablename__ == "practice_steps"
    assert PracticeMemory.__tablename__ == "practice_memories"
    assert PracticeSettings.__tablename__ == "practice_settings"

    day_index_names = {idx.name for idx in PracticeDay.__table__.indexes}
    assert "idx_practice_days_user_date" in day_index_names

    session_index_names = {idx.name for idx in PracticeSession.__table__.indexes}
    assert "idx_practice_sessions_user_started" in session_index_names

    memory_index_names = {idx.name for idx in PracticeMemory.__table__.indexes}
    assert "idx_practice_memories_user_status" in memory_index_names
