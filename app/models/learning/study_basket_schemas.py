from datetime import datetime
from typing import List, Literal

from pydantic import BaseModel, Field


class StudyBasketReference(BaseModel):
    chapter_id: str | None = Field(default=None, max_length=160)
    media_revision: str | None = Field(default=None, max_length=160)
    transcript_revision: str | None = Field(default=None, max_length=160)
    start_time: float | None = Field(default=None, ge=0)
    end_time: float | None = Field(default=None, ge=0)


class StudyBasketLookupItem(StudyBasketReference):
    key: str = Field(min_length=1, max_length=500)
    kind: Literal["word", "phrase"]
    text: str = Field(min_length=1, max_length=500)
    sentence: str = Field(default="", max_length=20_000)
    sentence_index: int = Field(default=0, ge=0)
    source_id: str = Field(min_length=1, max_length=2000)
    count: int = Field(default=1, ge=1)


class StudyBasketSentenceItem(StudyBasketReference):
    key: str = Field(min_length=1, max_length=500)
    sentence: str = Field(max_length=20_000)
    sentence_index: int = Field(ge=0)
    source_id: str = Field(min_length=1, max_length=2000)


class StudyBasketUnclearMarkItem(StudyBasketReference):
    key: str = Field(min_length=1, max_length=500)
    sentence: str = Field(default="", max_length=20_000)
    sentence_index: int = Field(ge=0)
    source_id: str = Field(min_length=1, max_length=2000)
    marked_at_time: float | None = Field(default=None, ge=0)
    start_time: float
    end_time: float
    mark_count: int = Field(default=1, ge=1)
    jump_count: int = Field(default=0, ge=0)
    last_marked_at: datetime | None = None
    auto_replay_count_used: int = Field(default=2, ge=0)


class StudyBasketItemReference(BaseModel):
    collection: Literal["lookup_items", "bookmarked_sentences", "unclear_marks"]
    key: str = Field(min_length=1, max_length=500)


class StudyBasketPayload(BaseModel):
    lookup_items: List[StudyBasketLookupItem] = Field(
        default_factory=list, max_length=5000
    )
    bookmarked_sentences: List[StudyBasketSentenceItem] = Field(
        default_factory=list, max_length=5000
    )
    unclear_marks: List[StudyBasketUnclearMarkItem] = Field(
        default_factory=list, max_length=5000
    )
    base_version: int | None = Field(default=None, ge=0)
    mutation_id: str | None = Field(default=None, min_length=1, max_length=80)
    removed_items: List[StudyBasketItemReference] = Field(
        default_factory=list, max_length=15000
    )
    revived_items: List[StudyBasketItemReference] = Field(
        default_factory=list, max_length=15000
    )


class StudyBasketResponse(StudyBasketPayload):
    source_type: Literal["podcast", "audiobook"]
    content_id: str
    version: int = 0
    updated_at: datetime | None = None
