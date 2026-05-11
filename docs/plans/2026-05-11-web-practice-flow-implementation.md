# Web Practice Flow Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a Web Practice flow that lets users start low-pressure English output practice, complete an AI-assisted feedback loop, recover past sessions from a day-based timeline, and use cross-session memory for future recommendations.

**Architecture:** Add a backend learning subdomain for Practice days, sessions, steps, memories, and settings. The backend owns persistence, AI context assembly, and LLM calls; the Web client owns the stepper interaction, history timeline, and visual integration with existing LumoraLingo navigation and theme tokens.

**Tech Stack:** FastAPI, SQLAlchemy async ORM, Alembic, Pydantic, OpenAI-compatible `llm_service`, React 19, React Router, Tailwind tokens, Vitest, Testing Library.

---

## Implementation Notes

- Follow the approved design in `docs/plans/2026-05-11-web-practice-flow-design.md`.
- Do not add a fixed sentence-pattern library. AI generates tasks from user context.
- Do not write Practice suggestions into the current Review queue.
- Keep routers thin. Put orchestration in `app/services/learning/practice_service.py` and AI prompting in `app/services/learning/practice_ai_service.py`.
- Use `model_dump(mode="json")` before storing Pydantic payloads in JSON columns.
- Use UTC-aware timestamps through `TIMESTAMP(timezone=True)` and `app/core/datetime_utils.py` helpers.
- Commit checkpoint commands below are intended only when the user explicitly asks for commits in that implementation session.

---

### Task 1: Add Practice ORM Models And Migration

**Files:**
- Modify: `app/models/learning/learning_orm.py`
- Create: `alembic/versions/<generated>_add_practice_tables.py`
- Test: `tests/test_practice_models_unit.py`

**Step 1: Write the failing model metadata test**

Create `tests/test_practice_models_unit.py`:

```python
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
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_practice_models_unit.py -v`

Expected: FAIL with import errors for missing Practice ORM classes.

**Step 3: Add ORM classes**

Append to `app/models/learning/learning_orm.py` after `UserWordbookEntry`:

```python
class PracticeDay(Base):
    """Local-day container for practice sessions."""

    __tablename__ = "practice_days"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "local_date",
            "timezone",
            name="uq_practice_days_user_date_timezone",
        ),
        Index("idx_practice_days_user_date", "user_id", "local_date"),
        CheckConstraint(
            "status IN ('active', 'completed')",
            name="ck_practice_days_status",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    local_date: Mapped[date] = mapped_column(Date, nullable=False)
    timezone: Mapped[str] = mapped_column(Text, nullable=False, default="UTC")
    status: Mapped[str] = mapped_column(Text, nullable=False, default="active")
    daily_summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    daily_memory_summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    session_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    total_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class PracticeSession(Base):
    """Recoverable practice scene within a PracticeDay."""

    __tablename__ = "practice_sessions"
    __table_args__ = (
        Index("idx_practice_sessions_user_started", "user_id", "started_at"),
        Index("idx_practice_sessions_day_started", "day_id", "started_at"),
        CheckConstraint(
            "status IN ('active', 'completed', 'abandoned')",
            name="ck_practice_sessions_status",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    day_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("practice_days.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    origin: Mapped[str] = mapped_column(Text, nullable=False, default="practice_page")
    status: Mapped[str] = mapped_column(Text, nullable=False, default="active")
    title: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    ai_recommended_goal: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    difficulty: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    context_snapshot: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    suggested_review_points: Mapped[List[Dict[str, Any]]] = mapped_column(JSON, default=list)
    user_feedback: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    started_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), server_default=func.now()
    )
    completed_at: Mapped[Optional[datetime]] = mapped_column(
        TIMESTAMP(timezone=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class PracticeStep(Base):
    """Ordered user or AI step inside a practice session."""

    __tablename__ = "practice_steps"
    __table_args__ = (
        UniqueConstraint(
            "session_id",
            "step_order",
            name="uq_practice_steps_session_order",
        ),
        Index("idx_practice_steps_session_order", "session_id", "step_order"),
        Index("idx_practice_steps_user_created", "user_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    session_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("practice_sessions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    step_order: Mapped[int] = mapped_column(Integer, nullable=False)
    step_type: Mapped[str] = mapped_column(Text, nullable=False)
    prompt: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    user_input: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    ai_response: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    feedback_mode: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    metadata_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), server_default=func.now()
    )


class PracticeMemory(Base):
    """Compressed cross-session memory for future practice recommendations."""

    __tablename__ = "practice_memories"
    __table_args__ = (
        Index("idx_practice_memories_user_status", "user_id", "status"),
        Index("idx_practice_memories_user_kind", "user_id", "kind"),
        CheckConstraint(
            "status IN ('active', 'archived')",
            name="ck_practice_memories_status",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    evidence_session_ids: Mapped[List[int]] = mapped_column(JSON, default=list)
    confidence: Mapped[float] = mapped_column(Float, nullable=False, default=0.5)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="active")
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class PracticeSettings(Base):
    """Practice defaults for one user."""

    __tablename__ = "practice_settings"
    __table_args__ = (
        UniqueConstraint("user_id", name="uq_practice_settings_user"),
        CheckConstraint(
            "feedback_language IN ('zh', 'en', 'mixed')",
            name="ck_practice_settings_feedback_language",
        ),
        CheckConstraint(
            "difficulty_preference IN ('auto', 'easy', 'core', 'stretch')",
            name="ck_practice_settings_difficulty",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    feedback_language: Mapped[str] = mapped_column(Text, nullable=False, default="mixed")
    difficulty_preference: Mapped[str] = mapped_column(Text, nullable=False, default="auto")
    reflection_prompt_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True
    )
    skeleton_hints_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now()
    )
```

**Step 4: Create migration**

Run: `uv run alembic revision -m "add practice tables"`

Edit the generated file under `alembic/versions/` to create/drop the five tables and indexes from the ORM model. Use `sa.TIMESTAMP(timezone=True)` for all instant columns.

**Step 5: Run test to verify it passes**

Run: `uv run pytest tests/test_practice_models_unit.py -v`

Expected: PASS.

**Step 6: Commit checkpoint**

Only if commits were explicitly requested:

```powershell
git add app/models/learning/learning_orm.py alembic/versions/<generated>_add_practice_tables.py tests/test_practice_models_unit.py
git commit -m "feat: add practice persistence models"
```

---

### Task 2: Add Practice Pydantic Schemas

**Files:**
- Create: `app/models/learning/practice_schemas.py`
- Test: `tests/test_practice_schemas_unit.py`

**Step 1: Write the failing schema test**

Create `tests/test_practice_schemas_unit.py`:

```python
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
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_practice_schemas_unit.py -v`

Expected: FAIL with missing module.

**Step 3: Create schema module**

Create `app/models/learning/practice_schemas.py` with these model groups:

```python
from __future__ import annotations

from datetime import date, datetime
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field

FeedbackLanguage = Literal["zh", "en", "mixed"]
DifficultyPreference = Literal["auto", "easy", "core", "stretch"]
PracticeSessionStatus = Literal["active", "completed", "abandoned"]


class PracticeSettingsRead(BaseModel):
    user_id: str
    feedback_language: FeedbackLanguage = "mixed"
    difficulty_preference: DifficultyPreference = "auto"
    reflection_prompt_enabled: bool = True
    skeleton_hints_enabled: bool = True


class PracticeSettingsUpdate(BaseModel):
    feedback_language: Optional[FeedbackLanguage] = None
    difficulty_preference: Optional[DifficultyPreference] = None
    reflection_prompt_enabled: Optional[bool] = None
    skeleton_hints_enabled: Optional[bool] = None


class PracticeRecommendRequest(BaseModel):
    quick_action: Optional[str] = None
    check_in: Optional[str] = None
    timezone: str = "UTC"
    source_session_id: Optional[int] = None


class PracticeRecommendation(BaseModel):
    goal: str
    why_this_task: str
    starter_prompt: str
    expected_user_action: str
    difficulty: str = "core"
    feedback_style: str = "light"
    next_step_policy: str = "minimum_then_optional"


class PracticeStepCreate(BaseModel):
    step_type: str
    prompt: Optional[str] = None
    user_input: Optional[str] = None
    ai_response: Dict[str, Any] = Field(default_factory=dict)
    feedback_mode: Optional[str] = None
    metadata: Dict[str, Any] = Field(default_factory=dict)


class PracticeStepRead(BaseModel):
    id: int
    step_order: int
    step_type: str
    prompt: Optional[str] = None
    user_input: Optional[str] = None
    ai_response: Dict[str, Any] = Field(default_factory=dict)
    feedback_mode: Optional[str] = None
    metadata: Dict[str, Any] = Field(default_factory=dict)
    created_at: datetime


class PracticeFeedbackRequest(BaseModel):
    labels: List[str] = Field(default_factory=list)
    note: Optional[str] = None


class PracticeAIOutputRequest(BaseModel):
    user_input: str
    prompt: Optional[str] = None


class PracticeAIFeedback(BaseModel):
    positive_note: str
    one_priority_fix: str
    natural_version: str
    revision_prompt: str
    optional_deep_dive: Optional[str] = None
    suggested_memory_candidates: List[Dict[str, Any]] = Field(default_factory=list)


class PracticeCompleteRequest(BaseModel):
    user_feedback: PracticeFeedbackRequest = Field(default_factory=PracticeFeedbackRequest)


class PracticeSessionRead(BaseModel):
    id: int
    day_id: int
    origin: str
    status: PracticeSessionStatus
    title: Optional[str] = None
    ai_recommended_goal: Optional[str] = None
    difficulty: Optional[str] = None
    context_snapshot: Dict[str, Any] = Field(default_factory=dict)
    summary: Optional[str] = None
    suggested_review_points: List[Dict[str, Any]] = Field(default_factory=list)
    user_feedback: Dict[str, Any] = Field(default_factory=dict)
    started_at: datetime
    completed_at: Optional[datetime] = None
    steps: List[PracticeStepRead] = Field(default_factory=list)


class PracticeDayRead(BaseModel):
    id: int
    local_date: date
    timezone: str
    status: str
    daily_summary: Optional[str] = None
    daily_memory_summary: Optional[str] = None
    session_count: int = 0
    total_minutes: int = 0
    sessions: List[PracticeSessionRead] = Field(default_factory=list)


class PracticeTodayResponse(BaseModel):
    day: PracticeDayRead
    settings: PracticeSettingsRead
    active_session: Optional[PracticeSessionRead] = None


class PracticeRecommendResponse(BaseModel):
    day: PracticeDayRead
    session: PracticeSessionRead
    recommendation: PracticeRecommendation


class PracticeDaysResponse(BaseModel):
    items: List[PracticeDayRead] = Field(default_factory=list)
    total: int = 0
    limit: int = 20
    offset: int = 0


class PracticeMemoryRead(BaseModel):
    id: int
    kind: str
    content: str
    evidence_session_ids: List[int] = Field(default_factory=list)
    confidence: float = 0.5
    status: str = "active"
    updated_at: datetime
```

**Step 4: Run schema test**

Run: `uv run pytest tests/test_practice_schemas_unit.py -v`

Expected: PASS.

**Step 5: Commit checkpoint**

Only if commits were explicitly requested:

```powershell
git add app/models/learning/practice_schemas.py tests/test_practice_schemas_unit.py
git commit -m "feat: add practice API schemas"
```

---

### Task 3: Add Practice Service For Days, Sessions, Steps, Settings, And Timeline

**Files:**
- Create: `app/services/learning/practice_service.py`
- Test: `tests/test_practice_service_unit.py`

**Step 1: Write failing service tests for pure mapping helpers**

Create `tests/test_practice_service_unit.py`:

```python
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
```

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_practice_service_unit.py -v`

Expected: FAIL with missing module.

**Step 3: Implement service skeleton and helpers**

Create `app/services/learning/practice_service.py`:

```python
from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Any, Iterable
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.models.learning.learning_orm import (
    PracticeDay,
    PracticeMemory,
    PracticeSession,
    PracticeSettings,
    PracticeStep,
)
from app.models.learning.practice_schemas import (
    PracticeSettingsUpdate,
    PracticeStepCreate,
)


class PracticeService:
    def resolve_local_day(
        self,
        timezone: str | None,
        now: datetime | None = None,
    ) -> tuple[date, str]:
        current = ensure_utc_datetime(now or utc_now()) or utc_now()
        requested = (timezone or "UTC").strip() or "UTC"
        try:
            zone = ZoneInfo(requested)
        except ZoneInfoNotFoundError:
            zone = ZoneInfo("UTC")
            requested = "UTC"
        return current.astimezone(zone).date(), requested

    def build_session_card_summary(self, session: Any) -> dict[str, Any]:
        original_output = None
        revised_output = None
        feedback_preview = None
        for step in getattr(session, "steps", []) or []:
            if step.step_type == "user_output" and not original_output:
                original_output = step.user_input
            elif step.step_type == "revision" and not revised_output:
                revised_output = step.user_input
            elif step.step_type == "ai_feedback" and not feedback_preview:
                response = step.ai_response or {}
                feedback_preview = response.get("one_priority_fix") or response.get(
                    "positive_note"
                )
        return {
            "original_output": original_output,
            "revised_output": revised_output,
            "feedback_preview": feedback_preview,
        }

    async def get_or_create_settings(
        self,
        db: AsyncSession,
        user_id: str,
    ) -> PracticeSettings:
        result = await db.execute(
            select(PracticeSettings).where(PracticeSettings.user_id == user_id)
        )
        settings = result.scalar_one_or_none()
        if settings:
            return settings
        settings = PracticeSettings(user_id=user_id)
        db.add(settings)
        await db.commit()
        await db.refresh(settings)
        return settings

    async def update_settings(
        self,
        db: AsyncSession,
        user_id: str,
        payload: PracticeSettingsUpdate,
    ) -> PracticeSettings:
        settings = await self.get_or_create_settings(db, user_id)
        updates = payload.model_dump(exclude_unset=True)
        for key, value in updates.items():
            setattr(settings, key, value)
        await db.commit()
        await db.refresh(settings)
        return settings

    async def get_or_create_day(
        self,
        db: AsyncSession,
        user_id: str,
        timezone: str | None,
    ) -> PracticeDay:
        local_date, resolved_tz = self.resolve_local_day(timezone)
        result = await db.execute(
            select(PracticeDay).where(
                PracticeDay.user_id == user_id,
                PracticeDay.local_date == local_date,
                PracticeDay.timezone == resolved_tz,
            )
        )
        day = result.scalar_one_or_none()
        if day:
            return day
        day = PracticeDay(
            user_id=user_id,
            local_date=local_date,
            timezone=resolved_tz,
        )
        db.add(day)
        await db.commit()
        await db.refresh(day)
        return day

    async def create_session(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        day: PracticeDay,
        origin: str,
        title: str | None,
        recommendation: dict[str, Any],
        context_snapshot: dict[str, Any],
    ) -> PracticeSession:
        session = PracticeSession(
            user_id=user_id,
            day_id=day.id,
            origin=origin,
            title=title,
            ai_recommended_goal=recommendation.get("goal"),
            difficulty=recommendation.get("difficulty"),
            context_snapshot=context_snapshot,
        )
        db.add(session)
        await db.flush()
        await self.append_step(
            db,
            user_id=user_id,
            session_id=session.id,
            payload=PracticeStepCreate(
                step_type="task",
                prompt=recommendation.get("starter_prompt"),
                ai_response=recommendation,
            ),
            commit=False,
        )
        await db.commit()
        await db.refresh(session)
        return session

    async def append_step(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        session_id: int,
        payload: PracticeStepCreate,
        commit: bool = True,
    ) -> PracticeStep:
        next_order_result = await db.execute(
            select(func.coalesce(func.max(PracticeStep.step_order), 0) + 1).where(
                PracticeStep.session_id == session_id,
                PracticeStep.user_id == user_id,
            )
        )
        next_order = int(next_order_result.scalar() or 1)
        step = PracticeStep(
            user_id=user_id,
            session_id=session_id,
            step_order=next_order,
            step_type=payload.step_type,
            prompt=payload.prompt,
            user_input=payload.user_input,
            ai_response=payload.ai_response,
            feedback_mode=payload.feedback_mode,
            metadata_json=payload.metadata,
        )
        db.add(step)
        if commit:
            await db.commit()
            await db.refresh(step)
        return step

    async def list_days(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        limit: int,
        offset: int,
    ) -> list[PracticeDay]:
        result = await db.execute(
            select(PracticeDay)
            .where(PracticeDay.user_id == user_id)
            .order_by(desc(PracticeDay.local_date))
            .offset(offset)
            .limit(limit)
        )
        return list(result.scalars().all())

    async def list_active_memories(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        limit: int = 20,
    ) -> list[PracticeMemory]:
        result = await db.execute(
            select(PracticeMemory)
            .where(PracticeMemory.user_id == user_id, PracticeMemory.status == "active")
            .order_by(desc(PracticeMemory.updated_at))
            .limit(limit)
        )
        return list(result.scalars().all())


practice_service = PracticeService()
```

**Step 4: Run service helper tests**

Run: `uv run pytest tests/test_practice_service_unit.py -v`

Expected: PASS.

**Step 5: Add DB-path tests only if existing async DB fixtures are straightforward**

If the current test fixture setup supports async DB sessions, add coverage for `get_or_create_day`, `append_step`, and `get_or_create_settings`. If not, keep route tests in Task 5 as the integration boundary.

**Step 6: Commit checkpoint**

Only if commits were explicitly requested:

```powershell
git add app/services/learning/practice_service.py tests/test_practice_service_unit.py
git commit -m "feat: add practice session service"
```

---

### Task 4: Add Practice AI Service With Bounded Context And Fallbacks

**Files:**
- Create: `app/services/learning/practice_ai_service.py`
- Test: `tests/test_practice_ai_service.py`

**Step 1: Write failing AI service tests**

Create `tests/test_practice_ai_service.py`:

```python
import json

import pytest

from app.models.learning.practice_schemas import PracticeRecommendRequest
from app.services.learning.practice_ai_service import PracticeAIService


@pytest.mark.asyncio
async def test_recommendation_uses_llm_json(monkeypatch):
    service = PracticeAIService()

    async def fake_complete(*, messages, max_tokens=None, temperature=None):
        assert "Do not act as a translator" in messages[0]["content"]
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
```

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_practice_ai_service.py -v`

Expected: FAIL with missing module.

**Step 3: Implement AI service**

Create `app/services/learning/practice_ai_service.py`:

```python
from __future__ import annotations

import json
from typing import Any

from pydantic import ValidationError

from app.models.learning.practice_schemas import (
    PracticeAIFeedback,
    PracticeRecommendation,
    PracticeRecommendRequest,
)
from app.services.core.llm import llm_service


PRACTICE_SYSTEM_PROMPT = """
You are an English practice coach inside LumoraLingo.
Do not act as a translator. Ask the user to produce English first when possible.
If the user is stuck, provide skeletons, chunks, or partial frames, not a full answer.
Keep feedback low-pressure by default: praise one useful thing, choose one priority fix, and give one natural version.
Recommend practice from the provided user context. There is no fixed sentence-pattern library.
Return strict JSON only.
""".strip()


class PracticeAIService:
    async def _complete_json(
        self,
        *,
        messages: list[dict[str, str]],
        max_tokens: int | None = None,
        temperature: float | None = None,
    ) -> str:
        return await llm_service.create_primary_json_completion(
            messages=messages,
            max_tokens=max_tokens,
            temperature=temperature,
            empty_content_retries=1,
        )

    async def recommend_task(
        self,
        *,
        request: PracticeRecommendRequest,
        context: dict[str, Any],
    ) -> PracticeRecommendation:
        payload = {
            "quick_action": request.quick_action,
            "check_in": request.check_in,
            "context": context,
            "required_shape": {
                "goal": "string",
                "why_this_task": "string",
                "starter_prompt": "string",
                "expected_user_action": "string",
                "difficulty": "easy|core|stretch",
                "feedback_style": "light",
                "next_step_policy": "minimum_then_optional",
            },
        }
        try:
            content = await self._complete_json(
                messages=[
                    {"role": "system", "content": PRACTICE_SYSTEM_PROMPT},
                    {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
                ],
                max_tokens=800,
                temperature=0.4,
            )
            return PracticeRecommendation.model_validate_json(content)
        except (RuntimeError, ValidationError, json.JSONDecodeError, ValueError):
            return self.fallback_recommendation()

    def fallback_recommendation(self) -> PracticeRecommendation:
        return PracticeRecommendation(
            goal="Write one sentence about today",
            why_this_task="This keeps practice easy to start even when AI is unavailable.",
            starter_prompt="Write one English sentence about something that happened today.",
            expected_user_action="Write one English sentence.",
            difficulty="easy",
            feedback_style="light",
            next_step_policy="minimum_then_optional",
        )

    async def generate_feedback(
        self,
        *,
        user_input: str,
        prompt: str | None,
        context: dict[str, Any],
    ) -> PracticeAIFeedback:
        payload = {
            "prompt": prompt,
            "user_input": user_input,
            "context": context,
            "required_shape": {
                "positive_note": "string",
                "one_priority_fix": "string",
                "natural_version": "string",
                "revision_prompt": "string",
                "optional_deep_dive": "string|null",
                "suggested_memory_candidates": [],
            },
        }
        try:
            content = await self._complete_json(
                messages=[
                    {"role": "system", "content": PRACTICE_SYSTEM_PROMPT},
                    {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
                ],
                max_tokens=1000,
                temperature=0.3,
            )
            return PracticeAIFeedback.model_validate_json(content)
        except (RuntimeError, ValidationError, json.JSONDecodeError, ValueError):
            return PracticeAIFeedback(
                positive_note="You wrote a complete practice attempt.",
                one_priority_fix="Try making the sentence clearer and more complete.",
                natural_version=user_input,
                revision_prompt="Rewrite it once in a clearer way.",
                optional_deep_dive=None,
                suggested_memory_candidates=[],
            )


practice_ai_service = PracticeAIService()
```

**Step 4: Run AI service tests**

Run: `uv run pytest tests/test_practice_ai_service.py -v`

Expected: PASS.

**Step 5: Add completion and memory extraction methods**

Add methods to the same service:

- `complete_session_summary(session_context) -> dict[str, Any]`
- `extract_memory_candidates(session_context) -> list[dict[str, Any]]`

Use the same strict JSON + fallback pattern. Keep tests focused on fallback and shape validation.

**Step 6: Commit checkpoint**

Only if commits were explicitly requested:

```powershell
git add app/services/learning/practice_ai_service.py tests/test_practice_ai_service.py
git commit -m "feat: add practice AI recommendation service"
```

---

### Task 5: Add Practice Router And Unit Tests

**Files:**
- Create: `app/api/routers/learning/practice.py`
- Modify: `app/api/routers/learning/__init__.py`
- Test: `tests/test_practice_router_unit.py`

**Step 1: Write failing router unit test**

Create `tests/test_practice_router_unit.py`:

```python
from datetime import UTC, date, datetime
from types import SimpleNamespace

import pytest

from app.api.routers.learning import practice as router
from app.models.learning.practice_schemas import (
    PracticeRecommendRequest,
    PracticeRecommendation,
    PracticeSettingsRead,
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
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_practice_router_unit.py -v`

Expected: FAIL with missing router module.

**Step 3: Implement router**

Create `app/api/routers/learning/practice.py`:

```python
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.learning.practice_schemas import (
    PracticeAIFeedback,
    PracticeAIOutputRequest,
    PracticeCompleteRequest,
    PracticeDayRead,
    PracticeDaysResponse,
    PracticeFeedbackRequest,
    PracticeRecommendRequest,
    PracticeRecommendResponse,
    PracticeSessionRead,
    PracticeSettingsRead,
    PracticeSettingsUpdate,
    PracticeStepCreate,
    PracticeStepRead,
    PracticeTodayResponse,
)
from app.services.learning.practice_ai_service import practice_ai_service
from app.services.learning.practice_service import practice_service

router = APIRouter(prefix="/api/practice", tags=["practice"])


def _settings_to_read(settings) -> PracticeSettingsRead:
    return PracticeSettingsRead(
        user_id=settings.user_id,
        feedback_language=settings.feedback_language,
        difficulty_preference=settings.difficulty_preference,
        reflection_prompt_enabled=settings.reflection_prompt_enabled,
        skeleton_hints_enabled=settings.skeleton_hints_enabled,
    )


def _step_to_read(step) -> PracticeStepRead:
    return PracticeStepRead(
        id=step.id,
        step_order=step.step_order,
        step_type=step.step_type,
        prompt=step.prompt,
        user_input=step.user_input,
        ai_response=step.ai_response or {},
        feedback_mode=step.feedback_mode,
        metadata=step.metadata_json or {},
        created_at=step.created_at,
    )


def _session_to_read(session, steps=None) -> PracticeSessionRead:
    return PracticeSessionRead(
        id=session.id,
        day_id=session.day_id,
        origin=session.origin,
        status=session.status,
        title=session.title,
        ai_recommended_goal=session.ai_recommended_goal,
        difficulty=session.difficulty,
        context_snapshot=session.context_snapshot or {},
        summary=session.summary,
        suggested_review_points=session.suggested_review_points or [],
        user_feedback=session.user_feedback or {},
        started_at=session.started_at,
        completed_at=session.completed_at,
        steps=[_step_to_read(step) for step in steps or getattr(session, "steps", []) or []],
    )


def _day_to_read(day, sessions=None) -> PracticeDayRead:
    return PracticeDayRead(
        id=day.id,
        local_date=day.local_date,
        timezone=day.timezone,
        status=day.status,
        daily_summary=day.daily_summary,
        daily_memory_summary=day.daily_memory_summary,
        session_count=day.session_count or 0,
        total_minutes=day.total_minutes or 0,
        sessions=[_session_to_read(session) for session in sessions or []],
    )


@router.get("/today", response_model=PracticeTodayResponse)
async def get_today(
    timezone: str = Query(default="UTC"),
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
):
    day = await practice_service.get_or_create_day(db, current_user_id, timezone)
    settings = await practice_service.get_or_create_settings(db, current_user_id)
    return PracticeTodayResponse(
        day=_day_to_read(day),
        settings=_settings_to_read(settings),
        active_session=None,
    )


@router.post("/sessions/recommend", response_model=PracticeRecommendResponse)
async def recommend_session(
    payload: PracticeRecommendRequest,
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
):
    day = await practice_service.get_or_create_day(
        db, current_user_id, payload.timezone
    )
    settings = await practice_service.get_or_create_settings(db, current_user_id)
    memories = await practice_service.list_active_memories(db, user_id=current_user_id)
    context = {
        "settings": _settings_to_read(settings).model_dump(mode="json"),
        "day": _day_to_read(day).model_dump(mode="json"),
        "memories": [
            {
                "kind": memory.kind,
                "content": memory.content,
                "confidence": memory.confidence,
            }
            for memory in memories
        ],
    }
    recommendation = await practice_ai_service.recommend_task(
        request=payload,
        context=context,
    )
    session = await practice_service.create_session(
        db,
        user_id=current_user_id,
        day=day,
        origin="today_card" if payload.quick_action else "practice_page",
        title=recommendation.goal,
        recommendation=recommendation.model_dump(mode="json"),
        context_snapshot=context,
    )
    return PracticeRecommendResponse(
        day=_day_to_read(day),
        session=_session_to_read(session),
        recommendation=recommendation,
    )
```

Then add the remaining thin endpoints:

- `GET /days` returns `PracticeDaysResponse` from `practice_service.list_days`.
- `GET /days/{day_id}` returns a day with sessions.
- `GET /sessions/{session_id}` returns session snapshot with steps.
- `POST /sessions/{session_id}/steps` appends a step.
- `POST /sessions/{session_id}/feedback` appends user output and AI feedback.
- `POST /sessions/{session_id}/complete` stores summary, review suggestions, and memory candidates.
- `POST /sessions/{session_id}/feedback-labels` or `/feedback` stores usefulness labels.
- `POST /sessions/{session_id}/continue` creates a continuation session for the current day.
- `GET/PUT /settings` reads and updates `PracticeSettings`.

Keep endpoint naming aligned with the final frontend client; if using `/feedback` for both AI feedback and user labels becomes ambiguous, use `/ai-feedback` and `/user-feedback`.

**Step 4: Register router**

Modify `app/api/routers/learning/__init__.py`:

```python
from .practice import router as practice_router

router.include_router(practice_router)
```

Place it with other learning routers.

**Step 5: Run router test**

Run: `uv run pytest tests/test_practice_router_unit.py -v`

Expected: PASS.

**Step 6: Commit checkpoint**

Only if commits were explicitly requested:

```powershell
git add app/api/routers/learning/practice.py app/api/routers/learning/__init__.py tests/test_practice_router_unit.py
git commit -m "feat: expose practice API routes"
```

---

### Task 6: Add Web Practice API Client And Types

**Files:**
- Create: `apps/web/src/api/practice.ts`
- Create: `apps/web/src/views/practice/types.ts`
- Test: `apps/web/src/views/practice/practiceApi.test.ts`

**Step 1: Write failing API URL tests**

Create `apps/web/src/views/practice/practiceApi.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
}));

vi.mock("../../api/auth", () => apiMocks);

import {
  getPracticeToday,
  recommendPracticeSession,
  updatePracticeSettings,
} from "../../api/practice";

describe("practice API client", () => {
  beforeEach(() => {
    apiMocks.apiGet.mockReset();
    apiMocks.apiPost.mockReset();
    apiMocks.apiPut.mockReset();
  });

  it("calls the practice today endpoint with timezone", async () => {
    apiMocks.apiGet.mockResolvedValue({});

    await getPracticeToday("Asia/Shanghai");

    expect(apiMocks.apiGet).toHaveBeenCalledWith(
      "/api/practice/today?timezone=Asia%2FShanghai",
    );
  });

  it("posts recommendation and settings payloads", async () => {
    apiMocks.apiPost.mockResolvedValue({});
    apiMocks.apiPut.mockResolvedValue({});

    await recommendPracticeSession({ quick_action: "one_minute" });
    await updatePracticeSettings({ feedback_language: "en" });

    expect(apiMocks.apiPost).toHaveBeenCalledWith(
      "/api/practice/sessions/recommend",
      { quick_action: "one_minute" },
    );
    expect(apiMocks.apiPut).toHaveBeenCalledWith("/api/practice/settings", {
      feedback_language: "en",
    });
  });
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/views/practice/practiceApi.test.ts`

Expected: FAIL with missing module.

**Step 3: Add TypeScript types**

Create `apps/web/src/views/practice/types.ts` mirroring the backend response shape needed by the UI:

```ts
export type PracticeFeedbackLanguage = "zh" | "en" | "mixed";
export type PracticeDifficultyPreference = "auto" | "easy" | "core" | "stretch";

export interface PracticeSettings {
  user_id: string;
  feedback_language: PracticeFeedbackLanguage;
  difficulty_preference: PracticeDifficultyPreference;
  reflection_prompt_enabled: boolean;
  skeleton_hints_enabled: boolean;
}

export interface PracticeRecommendation {
  goal: string;
  why_this_task: string;
  starter_prompt: string;
  expected_user_action: string;
  difficulty: string;
  feedback_style: string;
  next_step_policy: string;
}

export interface PracticeStep {
  id: number;
  step_order: number;
  step_type: string;
  prompt?: string | null;
  user_input?: string | null;
  ai_response: Record<string, unknown>;
  feedback_mode?: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface PracticeSession {
  id: number;
  day_id: number;
  origin: string;
  status: "active" | "completed" | "abandoned";
  title?: string | null;
  ai_recommended_goal?: string | null;
  difficulty?: string | null;
  context_snapshot: Record<string, unknown>;
  summary?: string | null;
  suggested_review_points: Array<Record<string, unknown>>;
  user_feedback: Record<string, unknown>;
  started_at: string;
  completed_at?: string | null;
  steps: PracticeStep[];
}

export interface PracticeDay {
  id: number;
  local_date: string;
  timezone: string;
  status: string;
  daily_summary?: string | null;
  daily_memory_summary?: string | null;
  session_count: number;
  total_minutes: number;
  sessions: PracticeSession[];
}

export interface PracticeTodayResponse {
  day: PracticeDay;
  settings: PracticeSettings;
  active_session?: PracticeSession | null;
}

export interface PracticeRecommendRequest {
  quick_action?: string;
  check_in?: string;
  timezone?: string;
  source_session_id?: number;
}

export interface PracticeRecommendResponse {
  day: PracticeDay;
  session: PracticeSession;
  recommendation: PracticeRecommendation;
}
```

**Step 4: Add API client**

Create `apps/web/src/api/practice.ts`:

```ts
import { apiGet, apiPost, apiPut } from "./auth";
import type {
  PracticeRecommendRequest,
  PracticeRecommendResponse,
  PracticeSettings,
  PracticeTodayResponse,
} from "../views/practice/types";

export const getPracticeToday = async (timezone = "UTC") => {
  const params = new URLSearchParams({ timezone });
  return apiGet(`/api/practice/today?${params.toString()}`) as Promise<PracticeTodayResponse>;
};

export const recommendPracticeSession = async (
  payload: PracticeRecommendRequest,
) => {
  return apiPost(
    "/api/practice/sessions/recommend",
    payload,
  ) as Promise<PracticeRecommendResponse>;
};

export const updatePracticeSettings = async (
  payload: Partial<Pick<PracticeSettings, "feedback_language" | "difficulty_preference" | "reflection_prompt_enabled" | "skeleton_hints_enabled">>,
) => {
  return apiPut("/api/practice/settings", payload) as Promise<PracticeSettings>;
};
```

Add remaining calls as needed by later tasks:

- `getPracticeDays`
- `getPracticeSession`
- `appendPracticeStep`
- `requestPracticeAIFeedback`
- `completePracticeSession`
- `savePracticeUserFeedback`
- `continuePracticeSession`

**Step 5: Run API client test**

Run: `pnpm --filter @lumoralingo/web test -- src/views/practice/practiceApi.test.ts`

Expected: PASS.

**Step 6: Commit checkpoint**

Only if commits were explicitly requested:

```powershell
git add apps/web/src/api/practice.ts apps/web/src/views/practice/types.ts apps/web/src/views/practice/practiceApi.test.ts
git commit -m "feat: add web practice API client"
```

---

### Task 7: Add `/practice` Route, Shell, And Today Startup Flow

**Files:**
- Modify: `apps/web/src/App.tsx`
- Create: `apps/web/src/views/practice/PracticeView.tsx`
- Create: `apps/web/src/views/practice/PracticeToday.tsx`
- Create: `apps/web/src/views/practice/PracticeStepper.tsx`
- Create: `apps/web/src/views/practice/PracticeCoachPanel.tsx`
- Test: `apps/web/src/views/practice/PracticeView.behavior.test.tsx`

**Step 1: Write failing behavior test**

Create `apps/web/src/views/practice/PracticeView.behavior.test.tsx`:

```tsx
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const practiceMocks = vi.hoisted(() => ({
  getPracticeToday: vi.fn(),
  recommendPracticeSession: vi.fn(),
}));

vi.mock("../../api/practice", () => practiceMocks);

vi.mock("../../components/layout/AppTopNav", () => ({
  default: () => <nav aria-label="Primary navigation" />,
}));

import PracticeView from "./PracticeView";

describe("PracticeView", () => {
  beforeEach(() => {
    practiceMocks.getPracticeToday.mockReset();
    practiceMocks.recommendPracticeSession.mockReset();
    practiceMocks.getPracticeToday.mockResolvedValue({
      day: {
        id: 1,
        local_date: "2026-05-11",
        timezone: "UTC",
        status: "active",
        session_count: 0,
        total_minutes: 0,
        sessions: [],
      },
      settings: {
        user_id: "u1",
        feedback_language: "mixed",
        difficulty_preference: "auto",
        reflection_prompt_enabled: true,
        skeleton_hints_enabled: true,
      },
      active_session: null,
    });
    practiceMocks.recommendPracticeSession.mockResolvedValue({
      day: {
        id: 1,
        local_date: "2026-05-11",
        timezone: "UTC",
        status: "active",
        session_count: 1,
        total_minutes: 0,
        sessions: [],
      },
      session: {
        id: 2,
        day_id: 1,
        origin: "practice_page",
        status: "active",
        title: "Write one sentence about today",
        ai_recommended_goal: "Write one sentence about today",
        difficulty: "easy",
        context_snapshot: {},
        suggested_review_points: [],
        user_feedback: {},
        started_at: "2026-05-11T12:00:00Z",
        completed_at: null,
        steps: [],
      },
      recommendation: {
        goal: "Write one sentence about today",
        why_this_task: "It is the easiest start.",
        starter_prompt: "Write one English sentence about today.",
        expected_user_action: "Write one sentence.",
        difficulty: "easy",
        feedback_style: "light",
        next_step_policy: "minimum_then_optional",
      },
    });
  });

  it("starts a low-pressure practice session from a quick action", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <PracticeView />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/you can write one sentence/i)).toBeVisible();

    await user.click(screen.getByRole("button", { name: /1 minute start/i }));

    await waitFor(() => {
      expect(practiceMocks.recommendPracticeSession).toHaveBeenCalledWith(
        expect.objectContaining({ quick_action: "one_minute" }),
      );
    });
    expect(screen.getByText("Write one sentence about today")).toBeVisible();
    expect(screen.getByText("Write one English sentence about today.")).toBeVisible();
  });
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test:ui -- src/views/practice/PracticeView.behavior.test.tsx`

Expected: FAIL with missing component.

**Step 3: Implement route shell**

Modify `apps/web/src/App.tsx`:

```tsx
const PracticeView = lazy(() => import("./views/practice/PracticeView"));
```

Add protected route near other learning routes:

```tsx
<Route
  path="/practice"
  element={
    <ProtectedRoute>
      <PracticeView />
    </ProtectedRoute>
  }
/>
```

**Step 4: Implement PracticeView shell**

Create `apps/web/src/views/practice/PracticeView.tsx`:

```tsx
import { useEffect, useState } from "react";
import AppTopNav from "../../components/layout/AppTopNav";
import { getPracticeToday } from "../../api/practice";
import type { PracticeTodayResponse } from "./types";
import PracticeToday from "./PracticeToday";

type PracticeTab = "today" | "history" | "settings";

export default function PracticeView() {
  const [activeTab, setActiveTab] = useState<PracticeTab>("today");
  const [today, setToday] = useState<PracticeTodayResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getPracticeToday(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC")
      .then((data) => {
        if (!cancelled) setToday(data);
      })
      .catch((err) => {
        console.error("Failed to load practice today", err);
        if (!cancelled) setError("Practice is temporarily unavailable.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="h-safe-viewport overflow-hidden bg-bg-base text-text-primary flex flex-col">
      <AppTopNav activeTab="home" />
      <main className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-4 py-5 md:px-8">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
          <header className="rounded-[2rem] border border-border bg-bg-surface/90 p-5 shadow-sm">
            <p className="text-xs uppercase tracking-[0.28em] text-text-muted">Practice</p>
            <h1 className="mt-2 text-2xl font-semibold text-text-primary">Today Practice</h1>
            <p className="mt-2 max-w-2xl text-sm text-text-secondary">
              Start with one sentence, get light feedback, revise once, and stop whenever that is enough.
            </p>
          </header>

          <div className="flex gap-2 rounded-2xl border border-border bg-bg-surface/80 p-1 text-sm">
            {(["today", "history", "settings"] as const).map((tab) => (
              <button
                key={tab}
                className={`rounded-xl px-4 py-2 font-medium transition-colors ${
                  activeTab === tab
                    ? "bg-bg-elevated text-text-primary shadow-sm"
                    : "text-text-secondary hover:text-text-primary"
                }`}
                onClick={() => setActiveTab(tab)}
              >
                {tab[0].toUpperCase() + tab.slice(1)}
              </button>
            ))}
          </div>

          {loading ? <div className="rounded-2xl border border-border bg-bg-surface p-5 text-sm text-text-secondary">Loading practice...</div> : null}
          {error ? <div className="rounded-2xl border border-border bg-bg-surface p-5 text-sm text-text-secondary">{error}</div> : null}
          {!loading && !error && activeTab === "today" ? <PracticeToday today={today} /> : null}
          {!loading && !error && activeTab === "history" ? <div>History timeline</div> : null}
          {!loading && !error && activeTab === "settings" ? <div>Practice settings</div> : null}
        </div>
      </main>
    </div>
  );
}
```

**Step 5: Implement Today component**

Create `apps/web/src/views/practice/PracticeToday.tsx` with quick action buttons that call `recommendPracticeSession`, then show the task and starter prompt using existing tokenized card styles.

**Step 6: Run behavior test**

Run: `pnpm --filter @lumoralingo/web test:ui -- src/views/practice/PracticeView.behavior.test.tsx`

Expected: PASS.

**Step 7: Commit checkpoint**

Only if commits were explicitly requested:

```powershell
git add apps/web/src/App.tsx apps/web/src/views/practice
git commit -m "feat: add web practice route"
```

---

### Task 8: Implement Minimum Practice Loop

**Files:**
- Modify: `apps/web/src/api/practice.ts`
- Modify: `apps/web/src/views/practice/PracticeToday.tsx`
- Modify: `apps/web/src/views/practice/PracticeStepper.tsx`
- Modify: `apps/web/src/views/practice/PracticeCoachPanel.tsx`
- Test: `apps/web/src/views/practice/PracticeLoop.behavior.test.tsx`

**Step 1: Write failing loop behavior test**

Create `apps/web/src/views/practice/PracticeLoop.behavior.test.tsx`:

```tsx
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  appendPracticeStep: vi.fn(),
  completePracticeSession: vi.fn(),
  requestPracticeAIFeedback: vi.fn(),
}));

vi.mock("../../api/practice", () => api);

import PracticeStepper from "./PracticeStepper";

describe("PracticeStepper", () => {
  beforeEach(() => {
    api.appendPracticeStep.mockReset();
    api.completePracticeSession.mockReset();
    api.requestPracticeAIFeedback.mockReset();
    api.requestPracticeAIFeedback.mockResolvedValue({
      positive_note: "You made a clear attempt.",
      one_priority_fix: "Use be before tired.",
      natural_version: "I am tired today because I slept late.",
      revision_prompt: "Rewrite it once with be before tired.",
      suggested_memory_candidates: [],
    });
    api.appendPracticeStep.mockResolvedValue({});
    api.completePracticeSession.mockResolvedValue({});
  });

  it("requires output, shows light feedback, and asks for one revision", async () => {
    const user = userEvent.setup();
    render(
      <PracticeStepper
        sessionId={2}
        starterPrompt="Write one sentence about today."
      />,
    );

    await user.type(screen.getByLabelText(/your sentence/i), "I tired today because sleep late.");
    await user.click(screen.getByRole("button", { name: /get light feedback/i }));

    expect(await screen.findByText("Use be before tired.")).toBeVisible();
    await user.type(screen.getByLabelText(/revise once/i), "I am tired today because I slept late.");
    await user.click(screen.getByRole("button", { name: /complete today's minimum/i }));

    await waitFor(() => {
      expect(api.completePracticeSession).toHaveBeenCalled();
    });
    expect(screen.getByText(/you've completed today's practice/i)).toBeVisible();
  });
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test:ui -- src/views/practice/PracticeLoop.behavior.test.tsx`

Expected: FAIL with missing component props or behavior.

**Step 3: Add API client functions**

In `apps/web/src/api/practice.ts` add:

```ts
export const appendPracticeStep = async (
  sessionId: number,
  payload: {
    step_type: string;
    prompt?: string;
    user_input?: string;
    ai_response?: Record<string, unknown>;
    feedback_mode?: string;
    metadata?: Record<string, unknown>;
  },
) => apiPost(`/api/practice/sessions/${sessionId}/steps`, payload);

export const requestPracticeAIFeedback = async (
  sessionId: number,
  payload: { user_input: string; prompt?: string },
) => apiPost(`/api/practice/sessions/${sessionId}/ai-feedback`, payload);

export const completePracticeSession = async (
  sessionId: number,
  payload: { user_feedback?: { labels?: string[]; note?: string } } = {},
) => apiPost(`/api/practice/sessions/${sessionId}/complete`, payload);
```

**Step 4: Implement `PracticeStepper`**

Use local state machine:

```ts
type StepperState =
  | "waiting_user_output"
  | "feedback_ready"
  | "waiting_revision"
  | "completed_minimum";
```

Render:

- Starter prompt.
- First textarea labelled `Your sentence`.
- `Get light feedback` button.
- Light feedback card.
- Revision textarea labelled `Revise once`.
- `Complete today's minimum` button.
- Completion card with `Practice one more variation`, `Try another ability`, `End and reflect`, `Deep analysis` buttons.

**Step 5: Add coach panel actions**

Implement a non-blocking `PracticeCoachPanel` with buttons:

- `Help me build a skeleton`
- `Ask me a follow-up`
- `Deep analysis`
- `Alternative expressions`
- `Recommend next`

For first pass, wire only visual states and leave advanced calls to later tasks unless backend endpoints already exist.

**Step 6: Run loop test**

Run: `pnpm --filter @lumoralingo/web test:ui -- src/views/practice/PracticeLoop.behavior.test.tsx`

Expected: PASS.

**Step 7: Commit checkpoint**

Only if commits were explicitly requested:

```powershell
git add apps/web/src/api/practice.ts apps/web/src/views/practice
git commit -m "feat: add practice feedback loop"
```

---

### Task 9: Add History Timeline And Session Recovery

**Files:**
- Create: `apps/web/src/views/practice/PracticeHistoryTimeline.tsx`
- Create: `apps/web/src/views/practice/PracticeSessionRestore.tsx`
- Modify: `apps/web/src/views/practice/PracticeView.tsx`
- Modify: `apps/web/src/api/practice.ts`
- Test: `apps/web/src/views/practice/PracticeHistoryTimeline.behavior.test.tsx`

**Step 1: Write failing timeline behavior test**

Create `apps/web/src/views/practice/PracticeHistoryTimeline.behavior.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getPracticeDays: vi.fn(),
  continuePracticeSession: vi.fn(),
}));

vi.mock("../../api/practice", () => api);

import PracticeHistoryTimeline from "./PracticeHistoryTimeline";

describe("PracticeHistoryTimeline", () => {
  beforeEach(() => {
    api.getPracticeDays.mockReset();
    api.continuePracticeSession.mockReset();
    api.getPracticeDays.mockResolvedValue({
      items: [
        {
          id: 1,
          local_date: "2026-05-11",
          timezone: "UTC",
          status: "active",
          daily_summary: "Practiced reasons and ongoing states.",
          daily_memory_summary: "Skeleton hints worked well.",
          session_count: 1,
          total_minutes: 6,
          sessions: [
            {
              id: 2,
              day_id: 1,
              origin: "practice_page",
              status: "completed",
              title: "Describe today",
              ai_recommended_goal: "Describe today",
              difficulty: "core",
              context_snapshot: {},
              summary: "The user improved the sentence.",
              suggested_review_points: [],
              user_feedback: { labels: ["useful"] },
              started_at: "2026-05-11T12:00:00Z",
              completed_at: "2026-05-11T12:06:00Z",
              steps: [
                { id: 1, step_order: 1, step_type: "user_output", user_input: "I tired today.", ai_response: {}, metadata: {}, created_at: "2026-05-11T12:01:00Z" },
                { id: 2, step_order: 2, step_type: "ai_feedback", ai_response: { one_priority_fix: "Use be before tired." }, metadata: {}, created_at: "2026-05-11T12:02:00Z" },
                { id: 3, step_order: 3, step_type: "revision", user_input: "I am tired today.", ai_response: {}, metadata: {}, created_at: "2026-05-11T12:03:00Z" },
              ],
            },
          ],
        },
      ],
      total: 1,
      limit: 20,
      offset: 0,
    });
  });

  it("shows day summaries and enough session content while scrolling", async () => {
    render(<PracticeHistoryTimeline onRestoreSession={vi.fn()} />);

    expect(await screen.findByText(/Practiced reasons/i)).toBeVisible();
    expect(screen.getByText("I tired today.")).toBeVisible();
    expect(screen.getByText("I am tired today.")).toBeVisible();
    expect(screen.getByText("Use be before tired.")).toBeVisible();
    expect(screen.getByRole("button", { name: /restore scene/i })).toBeVisible();
  });
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test:ui -- src/views/practice/PracticeHistoryTimeline.behavior.test.tsx`

Expected: FAIL with missing component.

**Step 3: Add API functions**

In `apps/web/src/api/practice.ts` add:

```ts
export const getPracticeDays = async (params: { limit?: number; offset?: number; q?: string; filter?: string } = {}) => {
  const query = new URLSearchParams({
    limit: String(params.limit ?? 20),
    offset: String(params.offset ?? 0),
  });
  if (params.q?.trim()) query.set("q", params.q.trim());
  if (params.filter?.trim()) query.set("filter", params.filter.trim());
  return apiGet(`/api/practice/days?${query.toString()}`);
};

export const getPracticeSession = async (sessionId: number) => {
  return apiGet(`/api/practice/sessions/${sessionId}`);
};

export const continuePracticeSession = async (sessionId: number) => {
  return apiPost(`/api/practice/sessions/${sessionId}/continue`, {});
};
```

**Step 4: Implement timeline component**

Create `PracticeHistoryTimeline.tsx` with:

- Search input.
- Filter pills: `All`, `Useful`, `Needs practice`, `Continued`.
- Day group cards.
- Session cards that extract original output, revised output, feedback preview, skill labels, feedback labels.
- `Restore scene` and `Continue variation` buttons.

Use existing theme classes:

```tsx
"rounded-[1.75rem] border border-border bg-bg-surface/90 p-4 shadow-sm"
"text-text-primary"
"text-text-secondary"
"text-text-muted"
"hover:border-accent-primary/40"
```

**Step 5: Add restore behavior**

In `PracticeView.tsx`, read `session_id` with `useSearchParams`. If present, load `getPracticeSession(sessionId)` and render `PracticeSessionRestore` above or instead of Today startup.

`PracticeSessionRestore` should show:

- Original task.
- User output.
- AI feedback.
- Revision.
- Summary and suggested review points.
- Actions: `Continue this session`, `Practice another variation`, `Back to history`.

**Step 6: Run timeline test**

Run: `pnpm --filter @lumoralingo/web test:ui -- src/views/practice/PracticeHistoryTimeline.behavior.test.tsx`

Expected: PASS.

**Step 7: Commit checkpoint**

Only if commits were explicitly requested:

```powershell
git add apps/web/src/api/practice.ts apps/web/src/views/practice
git commit -m "feat: add practice history timeline"
```

---

### Task 10: Add `/nav` Today Practice Card

**Files:**
- Modify: `apps/web/src/api/navDashboard.ts`
- Modify: `apps/web/src/views/NavDashboard.tsx`
- Test: `apps/web/src/views/NavDashboard.behavior.test.tsx`

**Step 1: Extend existing nav behavior test**

In `apps/web/src/views/NavDashboard.behavior.test.tsx`, add `getPracticeToday` mock to `navMocks`, mock it in `../api/navDashboard`, and add an assertion:

```tsx
navMocks.getPracticeToday.mockResolvedValue({
  day: {
    id: 1,
    local_date: "2026-05-11",
    timezone: "UTC",
    status: "active",
    session_count: 0,
    total_minutes: 0,
    sessions: [],
  },
  settings: {
    user_id: "u1",
    feedback_language: "mixed",
    difficulty_preference: "auto",
    reflection_prompt_enabled: true,
    skeleton_hints_enabled: true,
  },
  active_session: null,
});

expect(await screen.findByText("Today Practice")).toBeVisible();
await user.click(screen.getByRole("button", { name: /1 minute start/i }));
expect(navMocks.navigate).toHaveBeenCalledWith("/practice?quick=one_minute");
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test:ui -- src/views/NavDashboard.behavior.test.tsx`

Expected: FAIL because nav does not render the card.

**Step 3: Add nav API function**

Modify `apps/web/src/api/navDashboard.ts`:

```ts
export const getPracticeToday = async () => {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const params = new URLSearchParams({ timezone });
  return apiGet(`/api/practice/today?${params.toString()}`);
};
```

**Step 4: Add card to NavDashboard**

In `NavDashboard.tsx`, fetch practice today during dashboard bootstrap or as a separate best-effort request. If it fails, do not block nav.

Render card near Continue Learning, using existing card language:

```tsx
<section className={`${elevatedCardClass} rounded-[2rem] p-5`}>
  <div className="flex items-start justify-between gap-4">
    <div>
      <p className="text-xs uppercase tracking-[0.28em] text-text-muted">Today Practice</p>
      <h2 className="mt-2 text-xl font-semibold text-text-primary">Start with one sentence</h2>
      <p className="mt-2 text-sm text-text-secondary">
        You can write one sentence about today, describe something nearby, or let AI choose the easiest task.
      </p>
    </div>
  </div>
  <div className="mt-4 flex flex-wrap gap-2">
    <button onClick={() => navigate("/practice?quick=one_minute")}>1 minute start</button>
    <button onClick={() => navigate("/practice?quick=ai_choose")}>AI choose for me</button>
    <button onClick={() => navigate("/practice")}>Open practice</button>
  </div>
</section>
```

Use existing button classes from nearby nav cards; do not introduce a new visual system.

**Step 5: Run nav test**

Run: `pnpm --filter @lumoralingo/web test:ui -- src/views/NavDashboard.behavior.test.tsx`

Expected: PASS.

**Step 6: Commit checkpoint**

Only if commits were explicitly requested:

```powershell
git add apps/web/src/api/navDashboard.ts apps/web/src/views/NavDashboard.tsx apps/web/src/views/NavDashboard.behavior.test.tsx
git commit -m "feat: add today practice nav entry"
```

---

### Task 11: Add Practice Settings UI And Settings Page Parity

**Files:**
- Create: `apps/web/src/views/practice/PracticeSettingsPanel.tsx`
- Modify: `apps/web/src/views/practice/PracticeView.tsx`
- Modify: `apps/web/src/views/SettingsPage.tsx`
- Test: `apps/web/src/views/practice/PracticeSettingsPanel.test.tsx`

**Step 1: Write failing settings component test**

Create `apps/web/src/views/practice/PracticeSettingsPanel.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import PracticeSettingsPanel from "./PracticeSettingsPanel";

describe("PracticeSettingsPanel", () => {
  it("updates feedback language without leaving practice", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    render(
      <PracticeSettingsPanel
        settings={{
          user_id: "u1",
          feedback_language: "mixed",
          difficulty_preference: "auto",
          reflection_prompt_enabled: true,
          skeleton_hints_enabled: true,
        }}
        onChange={onChange}
      />,
    );

    await user.click(screen.getByRole("button", { name: /english immersion/i }));

    expect(onChange).toHaveBeenCalledWith({ feedback_language: "en" });
  });
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/views/practice/PracticeSettingsPanel.test.tsx`

Expected: FAIL with missing component.

**Step 3: Implement PracticeSettingsPanel**

Create a compact settings card with:

- Feedback language: `Chinese support`, `English immersion`, `Mixed`.
- Difficulty: `Auto`, `Easy`, `Core`, `Stretch`.
- Reflection prompt toggle.
- Skeleton hints toggle.

Call `onChange(partialSettings)` and let parent persist through `updatePracticeSettings`.

**Step 4: Add SettingsPage parity**

Add a small `Practice defaults` section to `SettingsPage.tsx` that links to `/practice` settings or embeds the same fields if SettingsPage already has a suitable section pattern. Keep this minimal; Practice page remains the primary settings surface for first version.

**Step 5: Run settings test**

Run: `pnpm --filter @lumoralingo/web test -- src/views/practice/PracticeSettingsPanel.test.tsx`

Expected: PASS.

**Step 6: Commit checkpoint**

Only if commits were explicitly requested:

```powershell
git add apps/web/src/views/practice/PracticeSettingsPanel.tsx apps/web/src/views/practice/PracticeSettingsPanel.test.tsx apps/web/src/views/SettingsPage.tsx
git commit -m "feat: add practice settings controls"
```

---

### Task 12: Generate OpenAPI Types And Verify Full Slice

**Files:**
- Modify: `apps/web/src/types/schema.d.ts`
- Possibly Modify: `packages/api/src/schema.d.ts`

**Step 1: Generate API types**

Run: `pnpm turbo gen:types`

Expected: OpenAPI generation succeeds and practice endpoints appear in generated schema files.

**Step 2: Run backend tests**

Run:

```powershell
uv run pytest tests/test_practice_models_unit.py tests/test_practice_schemas_unit.py tests/test_practice_service_unit.py tests/test_practice_ai_service.py tests/test_practice_router_unit.py -v
```

Expected: PASS.

**Step 3: Run Web tests for Practice and Nav**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/practice/practiceApi.test.ts src/views/practice/PracticeSettingsPanel.test.tsx
pnpm --filter @lumoralingo/web test:ui -- src/views/practice/PracticeView.behavior.test.tsx src/views/practice/PracticeLoop.behavior.test.tsx src/views/practice/PracticeHistoryTimeline.behavior.test.tsx src/views/NavDashboard.behavior.test.tsx
```

Expected: PASS.

**Step 4: Run typecheck and lint**

Run:

```powershell
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web lint
```

Expected: PASS.

**Step 5: Optional broader gate**

Run when time allows:

```powershell
./scripts/test.ps1
```

Expected: JS/Web/Mobile fast gate and backend unit tests pass.

**Step 6: Manual smoke checklist**

Start the app:

```powershell
./scripts/dev.ps1
```

Verify:

- `/nav` shows Today Practice without blocking dashboard loading if Practice API fails.
- `/practice` loads Today with existing AppTopNav and theme tokens.
- `1 minute start` creates an AI-recommended task.
- User can submit output, receive light feedback, revise once, and complete minimum practice.
- Completion offers stop/continue/reflection choices.
- History timeline groups by day and shows original output, revised output, feedback preview, and actions.
- `Restore scene` opens `/practice?session_id=...` and shows the saved session snapshot.
- Practice settings update feedback language and remain persisted.
- No Practice action creates current Review queue items.

**Step 7: Commit checkpoint**

Only if commits were explicitly requested:

```powershell
git add apps/web/src/types/schema.d.ts packages/api/src/schema.d.ts
git commit -m "chore: refresh practice API types"
```

---

## Execution Options

After this plan is approved, execute it with frequent verification. If implementation is done in this same session, use `superpowers:subagent-driven-development` only if the user explicitly allows subagents; otherwise execute tasks directly. If implementation is done in a separate session, start that session with `superpowers:executing-plans` and this file.
