from datetime import datetime
from typing import List

from pydantic import BaseModel, Field


class WordbookSummary(BaseModel):
    id: int
    name: str
    is_active: bool
    word_count: int = 0
    created_at: datetime
    updated_at: datetime


class WordbookListResponse(BaseModel):
    items: List[WordbookSummary] = Field(default_factory=list)


class WordbookCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class WordbookCreateResponse(BaseModel):
    item: WordbookSummary


class WordbookSetActiveRequest(BaseModel):
    book_ids: List[int] = Field(default_factory=list)


class WordbookSetActiveResponse(BaseModel):
    active_book_ids: List[int] = Field(default_factory=list)


class WordbookImportResponse(BaseModel):
    book_id: int
    imported_count: int
    total_count: int


class WordbookActiveWordsResponse(BaseModel):
    words: List[str] = Field(default_factory=list)
    total: int = 0
