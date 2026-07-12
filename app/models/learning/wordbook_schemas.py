from datetime import datetime

from pydantic import BaseModel, Field


class WordbookSummary(BaseModel):
    id: int
    name: str
    is_active: bool
    word_count: int = 0
    phrase_count: int = 0
    entry_count: int = 0
    created_at: datetime
    updated_at: datetime


class WordbookListResponse(BaseModel):
    items: list[WordbookSummary] = Field(default_factory=list)


class WordbookSetActiveRequest(BaseModel):
    is_active: bool


class WordbookSetActiveResponse(BaseModel):
    item: WordbookSummary


class WordbookImportResponse(BaseModel):
    item: WordbookSummary
    created: bool
    imported_count: int
    duplicate_count: int
    skipped_count: int
    total_count: int


class WordbookActiveEntriesResponse(BaseModel):
    words: list[str] = Field(default_factory=list)
    phrases: list[str] = Field(default_factory=list)
    total: int = 0
