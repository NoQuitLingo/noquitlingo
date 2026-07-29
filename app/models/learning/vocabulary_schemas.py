from datetime import datetime
from typing import List, Literal, Optional

from pydantic import BaseModel, Field


class VocabularyContext(BaseModel):
    id: Optional[int] = None
    source_type: str
    source_id: Optional[str] = None
    source_title: Optional[str] = None
    chapter_title: Optional[str] = None
    source_label: Optional[str] = None
    context_sentence: str
    created_at: datetime
    word: str


class VocabularyLogRequest(BaseModel):
    word: str
    source_type: str = "sentence_study"
    source_id: Optional[str] = None
    context_sentence: Optional[str] = None
    source_title: Optional[str] = Field(default=None, max_length=512)
    chapter_title: Optional[str] = Field(default=None, max_length=512)


class VocabularyLogWriteResponse(BaseModel):
    status: Literal["logged", "repeat_recorded", "duplicate_skipped"]
    id: int
    lookup_count: int
    first_looked_up_at: datetime
    last_looked_up_at: datetime


class VocabularyDeleteResponse(BaseModel):
    status: str
    deleted_log_id: int
    review_item_updated: bool = False
    review_item_deleted: bool = False


class VocabularyLogItem(BaseModel):
    id: int
    word: str
    source_type: str
    source_id: Optional[str] = None
    source_title: Optional[str] = None
    chapter_title: Optional[str] = None
    source_label: Optional[str] = None
    context_sentence: Optional[str] = None
    created_at: datetime
    lookup_count: int = 1
    first_looked_up_at: datetime
    last_looked_up_at: datetime
    is_mastered: bool = False


class DifficultWordsResponse(BaseModel):
    words: List[str]


class UnfamiliarItemContext(BaseModel):
    source_type: str
    source_id: Optional[str] = None
    context_sentence: str
    seen_at: datetime


class UnfamiliarItem(BaseModel):
    text: str
    item_type: Literal["word", "phrase"]
    encounter_count: int
    last_seen_at: Optional[datetime] = None
    source_types: List[str]
    in_review_queue: bool
    next_review_at: Optional[datetime] = None
    review_repetition: int = 0
    difficulty_score: Optional[float] = None
    proficiency_status: Optional[str] = None
    exposure_count: int = 0
    huh_count: int = 0
    sample_contexts: List[UnfamiliarItemContext]


class UnfamiliarItemsResponse(BaseModel):
    items: List[UnfamiliarItem]
    total: int
    limit: int
    offset: int
