"""Frozen Clip selection and comprehension evidence; scheduling stays server-owned."""

from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import Field, model_validator

from app.language_core import LearningLanguage
from app.models.learning.local_learning_schemas import (
    StrictEvidence,
    EvidenceBasis,
    ContentRevision,
)
from app.models.learning.podcast_review_schemas import (
    PodcastReviewClipResponse,
    PodcastReviewInventoryResponse,
)


class PodcastClipBasis(StrictEvidence):
    learning_language: LearningLanguage
    transcript_revision: str | None = Field(default=None, min_length=1, max_length=160)
    clip_id: int = Field(gt=0)
    basis: EvidenceBasis
    content_revision: ContentRevision


class PodcastClipPrepared(PodcastClipBasis):
    clip: PodcastReviewClipResponse


class PodcastClipPreparation(StrictEvidence):
    protocol_version: Literal[1] = 1
    queue_kind: Literal["new", "due"]
    prepared_at: datetime
    session_id: int | None = None
    episode_id: int | None = Field(default=None, gt=0)
    inventory: PodcastReviewInventoryResponse
    items: list[PodcastClipPrepared]


class PodcastClipLocalStart(StrictEvidence):
    type: Literal["clip.start"]
    queue_kind: Literal["new", "due"]
    expected_session_id: int | None = Field(default=None, gt=0)
    episode_id: int | None = Field(default=None, gt=0)
    selection: list[PodcastClipBasis] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def unique_selection(self):
        if len({item.clip_id for item in self.selection}) != len(self.selection):
            raise ValueError("Duplicate Clip selection")
        return self


class PodcastClipLocalAnswer(StrictEvidence):
    type: Literal["clip.answer"]
    session: UUID
    subject: PodcastClipBasis
    outcome: Literal["understood", "still_unclear"]
    assistance: dict[str, bool] = Field(default_factory=dict, max_length=20)


class PodcastClipLocalCommand(StrictEvidence):
    protocol_version: Literal[1]
    operation_id: UUID
    command: Annotated[
        PodcastClipLocalStart | PodcastClipLocalAnswer, Field(discriminator="type")
    ]


class PodcastClipLocalReceipt(StrictEvidence):
    protocol_version: Literal[1] = 1
    operation_id: str
    command_type: Literal["clip.start", "clip.answer"]
    result: dict[str, Any]
