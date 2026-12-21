from __future__ import annotations

from datetime import date, datetime
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from app.models.core.language_schemas import FeedbackMode, LearningLanguage

DifficultyPreference = Literal["auto", "easy", "core", "stretch"]
PracticeSessionStatus = Literal["active", "completed", "abandoned"]


def normalize_suggested_review_points(value: Any) -> List[Dict[str, Any]]:
    if not isinstance(value, list):
        return []
    normalized: List[Dict[str, Any]] = []
    for item in value:
        if isinstance(item, dict):
            normalized.append(item)
            continue
        if isinstance(item, str):
            content = item.strip()
            if content:
                normalized.append({"content": content})
    return normalized


class PracticeSettingsRead(BaseModel):
    user_id: str
    feedback_mode: FeedbackMode = "bilingual"
    difficulty_preference: DifficultyPreference = "auto"
    reflection_prompt_enabled: bool = True
    skeleton_hints_enabled: bool = True


class PracticeSettingsUpdate(BaseModel):
    feedback_mode: Optional[FeedbackMode] = None
    difficulty_preference: Optional[DifficultyPreference] = None
    reflection_prompt_enabled: Optional[bool] = None
    skeleton_hints_enabled: Optional[bool] = None


class PracticeRecommendRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    learning_language: LearningLanguage | None = None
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
    model_config = ConfigDict(extra="forbid")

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
    model_config = ConfigDict(extra="forbid")

    labels: List[str] = Field(default_factory=list)
    note: Optional[str] = None


class PracticeAIOutputRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user_input: str
    prompt: Optional[str] = None


class PracticeAIFeedback(BaseModel):
    positive_note: str
    one_priority_fix: str
    natural_version: str
    revision_prompt: str
    optional_deep_dive: Optional[str] = None
    suggested_memory_candidates: List[Dict[str, Any]] = Field(default_factory=list)


class PracticeContextSection(BaseModel):
    title: str
    items: List[str] = Field(default_factory=list)


class PracticeContextRead(BaseModel):
    session_id: int
    summary: str
    sections: List[PracticeContextSection] = Field(default_factory=list)


class PracticeTurnRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: str
    client_intent: Optional[str] = None


class PracticeTurnDecision(BaseModel):
    assistant_message: str
    next_action: str = "ask_user"
    context_used: List[str] = Field(default_factory=list)
    loop_state: Dict[str, Any] = Field(default_factory=dict)
    suggested_memory_candidates: List[Dict[str, Any]] = Field(default_factory=list)
    session_summary: Optional[str] = None


class PracticeCompleteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user_feedback: PracticeFeedbackRequest = Field(
        default_factory=PracticeFeedbackRequest
    )


class PracticeSessionRead(BaseModel):
    learning_language: LearningLanguage
    id: int
    day_id: int
    origin: str
    status: PracticeSessionStatus
    source_session_id: Optional[int] = None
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
    learning_language: LearningLanguage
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


class PracticeTurnResponse(BaseModel):
    session: PracticeSessionRead
    assistant_step: PracticeStepRead
    context: PracticeContextRead
    turn: PracticeTurnDecision


class PracticeDaysResponse(BaseModel):
    items: List[PracticeDayRead] = Field(default_factory=list)
    total: int = 0
    limit: int = 20
    offset: int = 0


class PracticeMemoryRead(BaseModel):
    learning_language: LearningLanguage
    id: int
    kind: str
    content: str
    evidence_session_ids: List[int] = Field(default_factory=list)
    confidence: float = 0.5
    status: str = "active"
    updated_at: datetime
