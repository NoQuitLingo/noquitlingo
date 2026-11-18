from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field


class WordbookSummary(BaseModel):
    id: int
    lifetime_id: UUID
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
    book_lifetime_id: UUID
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


class LocalWordbookCommand(BaseModel):
    operation_id: str = Field(
        min_length=1, max_length=200, pattern=r"^[a-zA-Z0-9:_-]+$"
    )
    book_id: int = Field(ge=1)
    book_lifetime_id: UUID
    action: Literal["active", "delete"]
    is_active: bool = False


class LocalWordbookResult(BaseModel):
    operation_id: str
    book_id: int
    book_lifetime_id: UUID
    deleted: bool
    item: WordbookSummary | None = None


class WordbookDeleteResponse(BaseModel):
    status: Literal["ok"]
    book_id: int
    book_lifetime_id: UUID


class WordbookEntriesPage(BaseModel):
    book_id: int
    book_lifetime_id: UUID
    revision: str
    words: list[str]
    phrases: list[str]
    next_offset: int | None


class WordbookActiveEntriesResponse(BaseModel):
    words: list[str] = Field(default_factory=list)
    phrases: list[str] = Field(default_factory=list)
    total: int = 0
