from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool

from app.models.core.language_schemas import LearningLanguage


class WordbookScope(BaseModel):
    model_config = ConfigDict(extra="forbid")

    learning_language: LearningLanguage


class WordbookSummary(WordbookScope):
    id: int
    lifetime_id: UUID
    name: str
    is_active: bool
    word_count: int = 0
    phrase_count: int = 0
    entry_count: int = 0
    created_at: datetime
    updated_at: datetime


class WordbookListResponse(WordbookScope):
    items: list[WordbookSummary] = Field(default_factory=list)


class WordbookSetActiveRequest(WordbookScope):
    book_lifetime_id: UUID
    is_active: StrictBool


class WordbookSetActiveResponse(BaseModel):
    item: WordbookSummary


class WordbookImportResponse(BaseModel):
    item: WordbookSummary
    created: bool
    imported_count: int
    duplicate_count: int
    skipped_count: int
    total_count: int


class LocalWordbookCommand(WordbookScope):
    operation_id: str = Field(
        min_length=1, max_length=200, pattern=r"^[a-zA-Z0-9:_-]+$"
    )
    book_id: int = Field(ge=1)
    book_lifetime_id: UUID
    action: Literal["active", "delete"]
    is_active: StrictBool = False


class LocalWordbookResult(WordbookScope):
    operation_id: str
    book_id: int
    book_lifetime_id: UUID
    deleted: bool
    item: WordbookSummary | None = None


class WordbookDeleteResponse(WordbookScope):
    status: Literal["ok"]
    book_id: int
    book_lifetime_id: UUID


class WordbookEntriesPage(WordbookScope):
    book_id: int
    book_lifetime_id: UUID
    revision: str
    words: list[str]
    phrases: list[str]
    next_offset: int | None


class WordbookActiveEntriesResponse(WordbookScope):
    words: list[str] = Field(default_factory=list)
    phrases: list[str] = Field(default_factory=list)
    total: int = 0
