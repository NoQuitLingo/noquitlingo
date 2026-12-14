"""Versioned evidence, never client-authored schedules or arbitrary HTTP replay."""

from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.core.language_schemas import LearningLanguage
from app.models.learning.content_review_schemas import (
    ContentReviewSignalUpsert,
    PodcastReviewProgressState,
)
from app.models.learning.reading_target_review_schemas import (
    TargetStart,
    TargetHelp,
    TargetComplete,
    canonical_uuid,
)
from app.models.learning.sentence_study_schemas import (
    RecordRequest,
    SentenceReviewEvidenceRequest,
)
from app.models.learning.vocabulary_schemas import VocabularyLookupFields

LearningDomain = Literal["study", "reading-target", "podcast"]
ContentRevision = Annotated[str, Field(min_length=1, max_length=200)]
EvidenceBasis = Annotated[str, Field(pattern=r"^sha256:[a-f0-9]{64}$")]
ReceiptReference = Annotated[int, Field(gt=0, strict=True)] | UUID


class StrictEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")


class StudyRecordValue(RecordRequest):
    learning_language: LearningLanguage
    model_config = ConfigDict(extra="forbid")
    source_type: Literal["epub", "plain_text"]
    sentence_index: int = Field(ge=0)
    sentence_text: str = Field(min_length=1, max_length=100_000)
    initial_response: Literal["clear", "unclear"]
    dwell_time_ms: int = Field(default=0, ge=0)
    word_count: int = Field(default=0, ge=0)
    max_simplify_stage: int | None = Field(default=None, ge=1, le=4)
    word_clicks: list[str] = Field(default_factory=list, max_length=500)
    phrase_clicks: list[str] = Field(default_factory=list, max_length=500)
    interaction_events: list[dict[str, Any]] = Field(
        default_factory=list, max_length=1000
    )


class StudyRecord(StrictEvidence):
    type: Literal["study.record"]
    value: StudyRecordValue


class StudyEnrollmentValue(SentenceReviewEvidenceRequest):
    model_config = ConfigDict(extra="forbid")
    learning_language: LearningLanguage


class StudyEnrollment(StrictEvidence):
    type: Literal["study.enroll"]
    value: StudyEnrollmentValue


class ReadingLookupValue(VocabularyLookupFields):
    model_config = ConfigDict(extra="forbid")
    source_type: Literal["epub", "plain_text"]
    source_id: str = Field(min_length=1, max_length=500)
    sentence_index: int = Field(ge=0)
    context_sentence: str = Field(min_length=1, max_length=100_000)


class ReadingLookup(StrictEvidence):
    type: Literal["reading.lookup"]
    value: ReadingLookupValue


class ReviewStart(StrictEvidence):
    type: Literal["podcast.start"]


class PodcastProgress(StrictEvidence):
    type: Literal["podcast.progress"]
    session: ReceiptReference
    value: PodcastReviewProgressState


class PodcastComplete(StrictEvidence):
    type: Literal["podcast.complete", "podcast.abandon"]
    session: ReceiptReference
    signals: list[ContentReviewSignalUpsert] = Field(
        default_factory=list, max_length=500
    )
    result_summary: dict[str, Any] = Field(default_factory=dict)


LearningEvidence = Annotated[
    StudyRecord
    | StudyEnrollment
    | ReadingLookup
    | TargetStart
    | TargetHelp
    | TargetComplete
    | ReviewStart
    | PodcastProgress
    | PodcastComplete,
    Field(discriminator="type"),
]


class LocalLearningCommand(StrictEvidence):
    protocol_version: Literal[3]
    learning_language: LearningLanguage
    operation_id: UUID
    domain: LearningDomain
    target: str = Field(min_length=1, max_length=500)
    content_revision: ContentRevision
    # A prepared version, or the exact preceding command on this subject.
    basis: str = Field(pattern=r"^(sha256:[a-f0-9]{64}|after:[a-f0-9-]{36})$")
    command: LearningEvidence

    @model_validator(mode="after")
    def validate_subject(self):
        allowed = {
            "study": {"study.record", "study.enroll", "reading.lookup"},
            "reading-target": {"target.start", "target.help", "target.complete"},
            "podcast": {
                "podcast.start",
                "podcast.progress",
                "podcast.complete",
                "podcast.abandon",
            },
        }
        if self.domain == "reading-target":
            canonical_uuid(self.target)
        if self.command.type not in allowed[self.domain]:
            raise ValueError("Evidence does not belong to this domain")
        if self.basis.startswith("after:"):
            predecessor = UUID(self.basis[6:])
            if str(predecessor) != self.basis[6:] or predecessor == self.operation_id:
                raise ValueError("Invalid predecessor")
        if self.domain == "podcast" and (
            not self.target.isascii()
            or not self.target.isdigit()
            or str(int(self.target)) != self.target
            or int(self.target) < 1
        ):
            raise ValueError("Invalid review item")
        return self


class LocalLearningSnapshot(StrictEvidence):
    protocol_version: Literal[3]
    learning_language: LearningLanguage
    domain: LearningDomain
    target: str
    basis: EvidenceBasis
    content_revision: ContentRevision
    data: dict[str, Any]


class LocalLearningReceipt(StrictEvidence):
    protocol_version: Literal[3]
    learning_language: LearningLanguage
    operation_id: str
    domain: LearningDomain
    target: str
    content_revision: ContentRevision
    command_type: str
    basis: EvidenceBasis
    result: dict[str, Any]
