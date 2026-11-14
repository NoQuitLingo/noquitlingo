"""Read-only Review browsing. Entries are locations, never additional schedules."""

from datetime import datetime
from typing import Annotated, Generic, Literal, TypeVar

from pydantic import BaseModel, Field
from app.models.learning.podcast_review_schemas import PodcastReviewClipResponse

ReviewCategory = Literal["reading", "podcast"]
ReviewTaskKind = Literal["sentence", "reading", "podcast_clip"]


class ReviewWorkspaceQuery(BaseModel):
    category: ReviewCategory = "reading"
    source_id: str | None = Field(default=None, max_length=256)
    unit_id: str | None = Field(default=None, max_length=512)
    query: str = Field(default="", max_length=200)
    source_query: str = Field(default="", max_length=200)
    initial: str | None = Field(default=None, pattern=r"^[A-Z#]$")
    cursor: str | None = Field(default=None, max_length=512)
    limit: int = Field(default=24, ge=1, le=100)
    probe_task_keys: list[
        Annotated[str, Field(pattern=r"^(sentence|reading|podcast_clip):[1-9]\d*$")]
    ] = Field(default_factory=list, max_length=100)


class ReviewWorkspaceTask(BaseModel):
    key: str
    kind: ReviewTaskKind
    item_id: int
    source_id: str
    unit_id: str
    due_at: datetime | None = None
    eligible: bool
    queue_kind: Literal["due", "new"] | None = None
    # Latest accepted transition; a later due cycle retains this watermark.
    cycle: int = 0


class ReviewWorkspaceEntry(BaseModel):
    id: str
    task: ReviewWorkspaceTask
    kind: Literal["word", "phrase", "sentence", "history", "clip"]
    text: str
    context: str
    sentence_index: int | None = None
    revision: str | None = None
    start_seconds: float | None = None
    end_seconds: float | None = None
    clip: PodcastReviewClipResponse | None = None


class ReviewWorkspaceSource(BaseModel):
    id: str
    title: str
    cover_url: str | None = None
    index_initial: str
    sort_key: str
    unit_count: int
    entry_count: int
    eligible_task_count: int


class ReviewWorkspaceUnit(BaseModel):
    id: str
    source_id: str
    source_title: str
    title: str
    cover_url: str | None = None
    source_type: str
    unit_index: int
    revision: str | None = None
    entry_count: int
    eligible_task_count: int
    preview: str
    episode_id: int | None = None


class ReviewWorkspaceContribution(BaseModel):
    key: str
    counted: bool
    task: ReviewWorkspaceTask | None = None


T = TypeVar("T")


class ReviewWorkspacePage(BaseModel, Generic[T]):
    items: list[T]
    total_count: int
    entry_count: int
    eligible_task_count: int
    next_cursor: str | None = None
    # Membership/order fingerprint, not authority to answer a task.
    version: str
    complete: bool = True
    initials: dict[str, int] = Field(default_factory=dict)
    contributions: list[ReviewWorkspaceContribution] = Field(default_factory=list)
