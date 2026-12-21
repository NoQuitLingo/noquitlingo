"""Protocol 3 contextual Reading review: disclosure facts, never client ratings."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from app.models.core.language_schemas import LearningLanguage


def canonical_uuid(value: str) -> str:
    if str(UUID(value)) != value:
        raise ValueError("Expected a canonical UUID")
    return value


TargetUUID = Annotated[str, AfterValidator(canonical_uuid)]
TargetKind = Literal["word", "phrase", "sentence"]
HelpKind = Literal["hint", "full_meaning", "follow_up", "still_unclear"]
StrongestHelp = Literal["none", "hint", "full_meaning", "follow_up", "still_unclear"]


class TargetEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TargetStart(TargetEvidence):
    type: Literal["target.start"]
    attempt_id: TargetUUID


class TargetHelp(TargetEvidence):
    type: Literal["target.help"]
    attempt_id: TargetUUID
    event_id: TargetUUID
    kind: HelpKind


class TargetComplete(TargetEvidence):
    type: Literal["target.complete"]
    attempt_id: TargetUUID
    evidence_count: int = Field(ge=0, strict=True)


class ReadingTarget(TargetEvidence):
    learning_language: LearningLanguage
    id: TargetUUID
    source_id: str
    source_type: str
    sentence_index: int = Field(ge=0)
    sentence_text: str
    kind: TargetKind
    text: str


class TargetAttempt(TargetEvidence):
    id: TargetUUID
    evidence_count: int = Field(ge=0)
    strongest_help: StrongestHelp


class ReadingTargetSnapshotData(TargetEvidence):
    target: ReadingTarget
    cycle: int = Field(ge=0)
    eligible: bool
    attempt: TargetAttempt | None


class TargetEvidenceResult(TargetEvidence):
    attempt_id: TargetUUID
    evidence_count: int = Field(ge=0)
    strongest_help: StrongestHelp


class TargetCompletionResult(TargetEvidence):
    attempt_id: TargetUUID
    target_id: TargetUUID
    rating: Literal["Good", "Hard", "Again"]
    transition_id: int = Field(gt=0)
    next_due_at: datetime
    answered_at: datetime
