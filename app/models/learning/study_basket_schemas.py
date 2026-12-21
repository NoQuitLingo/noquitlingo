import json
from datetime import datetime
from typing import List, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.language_core import LearningLanguage, canonicalize_text, classify_item


# A selection can expand under NFKC/case folding, then be JSON-escaped.
_MAX_LOOKUP_KEY = 16_384


def _lookup_key(language: str, kind: str, canonical: str) -> str:
    return json.dumps(
        ["v2", language, kind, canonical], ensure_ascii=False, separators=(",", ":")
    )


class StudyBasketReference(BaseModel):
    model_config = ConfigDict(extra="forbid")
    chapter_id: str | None = Field(default=None, max_length=160)
    media_revision: str | None = Field(default=None, max_length=160)
    transcript_revision: str | None = Field(default=None, max_length=160)
    start_time: float | None = Field(default=None, ge=0)
    end_time: float | None = Field(default=None, ge=0)


class StudyBasketLookupItem(StudyBasketReference):
    key: str = Field(min_length=1, max_length=_MAX_LOOKUP_KEY)
    learning_language: LearningLanguage
    canonical_text: str = Field(min_length=1, max_length=_MAX_LOOKUP_KEY)
    kind: Literal["word", "phrase"]
    text: str = Field(min_length=1, max_length=500)
    sentence: str = Field(default="", max_length=20_000)
    sentence_index: int = Field(default=0, ge=0)
    source_id: str = Field(min_length=1, max_length=2000)
    count: int = Field(default=1, ge=1)

    @model_validator(mode="after")
    def verify_identity(self) -> "StudyBasketLookupItem":
        canonical = canonicalize_text(self.text, self.learning_language)
        if (
            canonical != self.canonical_text
            or self.kind != classify_item(self.text, self.learning_language)
            or self.key != _lookup_key(self.learning_language, self.kind, canonical)
        ):
            raise ValueError("Invalid Study Basket lexical identity")
        return self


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
    model_config = ConfigDict(extra="forbid")
    collection: Literal["lookup_items", "bookmarked_sentences", "unclear_marks"]
    key: str = Field(min_length=1, max_length=_MAX_LOOKUP_KEY)

    @model_validator(mode="after")
    def verify_reference(self) -> "StudyBasketItemReference":
        if self.collection == "lookup_items":
            parts = json.loads(self.key)
            if (
                not isinstance(parts, list)
                or len(parts) != 4
                or not all(isinstance(part, str) for part in parts)
            ):
                raise ValueError("Invalid Study Basket lookup reference")
            _, language, kind, canonical = parts
            if (
                canonical != canonicalize_text(canonical, language)
                or kind != classify_item(canonical, language)
                or self.key != _lookup_key(language, kind, canonical)
            ):
                raise ValueError("Invalid Study Basket lookup reference")
        return self


class StudyBasketPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")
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

    @model_validator(mode="after")
    def unique_lookups(self) -> "StudyBasketPayload":
        if len({item.key for item in self.lookup_items}) != len(self.lookup_items):
            raise ValueError("Duplicate Study Basket lexical identity")
        return self


class StudyBasketResponse(StudyBasketPayload):
    source_type: Literal["podcast", "audiobook"]
    content_id: str
    version: int = 0
    updated_at: datetime | None = None
