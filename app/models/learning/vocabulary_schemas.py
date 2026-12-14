from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.language_core import resolve_language_context
from app.models.core.language_schemas import LearningLanguage


class VocabularyIdentity(BaseModel):
    learning_language: LearningLanguage
    item_type: Literal["word", "phrase"]
    canonical_text: str


class VocabularyContext(VocabularyIdentity):
    id: Optional[int] = None
    source_type: str
    source_id: Optional[str] = None
    source_title: Optional[str] = None
    chapter_title: Optional[str] = None
    source_label: Optional[str] = None
    context_sentence: str
    created_at: datetime
    word: str


class VocabularyLookupFields(BaseModel):
    model_config = ConfigDict(extra="forbid")

    learning_language: LearningLanguage
    item_type: Literal["word", "phrase"]
    content_language: str | None = Field(default=None, min_length=1, max_length=64)
    word: str = Field(min_length=1, max_length=2048)
    source_type: str = "sentence_study"
    source_id: Optional[str] = None
    context_sentence: Optional[str] = None
    source_title: Optional[str] = Field(default=None, max_length=512)
    chapter_title: Optional[str] = Field(default=None, max_length=512)
    sentence_index: Optional[int] = Field(default=None, ge=0)

    @model_validator(mode="after")
    def validate_content_language(self):
        if self.content_language is not None:
            context = resolve_language_context(
                self.content_language, self.learning_language
            )
            if context.content_language == "und" and self.content_language != "und":
                raise ValueError("Malformed content language")
            if context.learning_language != self.learning_language:
                raise ValueError(
                    "Content language does not match the learning language"
                )
        return self


class VocabularyLogRequest(VocabularyLookupFields):
    operation_id: str = Field(
        min_length=1, max_length=200, pattern=r"^[a-zA-Z0-9:_-]+$"
    )
    content_revision: str | None = Field(
        default=None,
        min_length=1,
        max_length=256,
        description="Required for server-managed EPUB and plain-text sources.",
    )


class VocabularyLogWriteResponse(VocabularyIdentity):
    operation_id: str
    status: Literal["logged", "repeat_recorded", "duplicate_skipped"]
    id: int
    lookup_count: int
    first_looked_up_at: datetime
    last_looked_up_at: datetime


class VocabularyDeleteResponse(VocabularyIdentity):
    status: str
    deleted_log_id: int
    review_item_updated: bool = False
    review_item_deleted: bool = False


class VocabularyLogItem(VocabularyIdentity):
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
