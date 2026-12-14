from datetime import UTC, date, datetime
from types import SimpleNamespace

from sqlalchemy.exc import IntegrityError

from app.models.learning.learning_orm import PracticeDay, PracticeMemory
from app.services.learning.practice_service import PracticeService


class _ExecResult:
    def __init__(self, scalar_value=0, rows=None):
        self._scalar_value = scalar_value
        self._rows = rows or []

    def scalar(self):
        return self._scalar_value

    def scalar_one_or_none(self):
        return self._scalar_value

    def scalars(self):
        return self

    def all(self):
        return self._rows


class _CaptureSession:
    def __init__(self, result):
        self.result = result
        self.statement = None

    async def execute(self, stmt):
        self.statement = stmt
        return self.result


class _MemoryCaptureSession:
    def __init__(self):
        self.added = []
        self.committed = False

    def add(self, item):
        self.added.append(item)

    async def commit(self):
        self.committed = True

    async def refresh(self, item):
        return None


class _UniqueRaceSession:
    def __init__(self, existing):
        self.existing = existing
        self.execute_count = 0
        self.added = []
        self.rollback_called = False

    async def execute(self, _stmt):
        self.execute_count += 1
        if self.execute_count == 1:
            return _ExecResult(scalar_value=None)
        return _ExecResult(scalar_value=self.existing)

    def add(self, item):
        self.added.append(item)

    async def commit(self):
        raise IntegrityError("insert practice row", {}, Exception("unique"))

    async def rollback(self):
        self.rollback_called = True

    async def refresh(self, item):
        return None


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
            SimpleNamespace(
                step_type="user_output", user_input="I tired today.", ai_response={}
            ),
            SimpleNamespace(
                step_type="ai_feedback",
                user_input=None,
                ai_response={"one_priority_fix": "Use be before tired."},
            ),
            SimpleNamespace(
                step_type="revision", user_input="I am tired today.", ai_response={}
            ),
        ],
    )

    card = service.build_session_card_summary(session)

    assert card["original_output"] == "I tired today."
    assert card["revised_output"] == "I am tired today."
    assert card["feedback_preview"] == "Use be before tired."


async def test_list_days_filters_to_days_with_written_steps():
    service = PracticeService()
    session = _CaptureSession(_ExecResult(rows=[]))

    await service.list_days(
        session, user_id="u1", learning_language="en", limit=20, offset=0
    )

    statement = str(session.statement)
    assert "practice_sessions" in statement
    assert "practice_steps" in statement
    assert "step_type" in statement
    assert "user_input" in statement


async def test_count_days_filters_to_days_with_written_steps():
    service = PracticeService()
    session = _CaptureSession(_ExecResult(scalar_value=0))

    await service.count_days(session, user_id="u1", learning_language="en")

    statement = str(session.statement)
    assert "practice_sessions" in statement
    assert "practice_steps" in statement
    assert "step_type" in statement
    assert "user_input" in statement


async def test_get_or_create_settings_recovers_from_unique_race():
    service = PracticeService()
    existing = SimpleNamespace(user_id="u1")
    session = _UniqueRaceSession(existing)

    settings = await service.get_or_create_settings(session, "u1")

    assert settings is existing
    assert session.rollback_called is True
    assert session.execute_count == 2


async def test_get_or_create_day_recovers_from_unique_race():
    service = PracticeService()
    existing = SimpleNamespace(
        user_id="u1",
        local_date=date(2026, 5, 11),
        timezone="UTC",
    )
    session = _UniqueRaceSession(existing)

    day = await service.get_or_create_day(session, "u1", "UTC", learning_language="en")

    assert day is existing
    assert session.rollback_called is True
    assert session.execute_count == 2


async def test_day_and_memory_partition_do_not_follow_another_language(db_session):
    service = PracticeService()
    local_date, timezone = service.resolve_local_day("UTC")
    spanish = PracticeDay(
        user_id="u1", learning_language="es", local_date=local_date, timezone=timezone
    )
    db_session.add(spanish)
    await db_session.flush()
    english = await service.get_or_create_day(
        db_session, "u1", "UTC", learning_language="en"
    )
    assert english.id != spanish.id
    assert (english.learning_language, spanish.learning_language) == ("en", "es")
    db_session.add(
        PracticeMemory(
            user_id="u1", learning_language="es", kind="grammar", content="otro"
        )
    )
    await service.save_memory_candidates(
        db_session,
        user_id="u1",
        session_id=9,
        learning_language="en",
        candidates=["example"],
    )
    memories = await service.list_active_memories(
        db_session, user_id="u1", learning_language="en"
    )
    assert [memory.content for memory in memories] == ["example"]


async def test_save_memory_candidates_accepts_string_candidates_from_ai_output():
    service = PracticeService()
    session = _MemoryCaptureSession()

    memories = await service.save_memory_candidates(
        session,
        user_id="u1",
        session_id=9,
        learning_language="en",
        candidates=[
            "Remember to use be before tired.",
            {
                "kind": "grammar",
                "content": "Use I am tired, not I tired.",
                "confidence": "0.8",
            },
        ],
    )

    assert [memory.content for memory in memories] == [
        "Remember to use be before tired.",
        "Use I am tired, not I tired.",
    ]
    assert memories[0].kind == "observation"
    assert memories[1].kind == "grammar"
    assert memories[1].confidence == 0.8
    assert session.committed is True
