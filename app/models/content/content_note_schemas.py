from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)


CONTENT_NOTE_BODY_MAX_LENGTH = 20_000
CONTENT_NOTE_SENTENCE_MAX_LENGTH = 20_000
CONTENT_NOTE_RENDER_HINT_MAX_LENGTH = 2_048
ContentNoteSourceType = Literal["epub", "plain_text"]
ContentNoteScope = Literal["unit", "item"]


class _StrictContentNoteModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ContentNoteRenderHint(_StrictContentNoteModel):
    """Non-authoritative renderer coordinates used only as a fast-path hint."""

    block_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=CONTENT_NOTE_RENDER_HINT_MAX_LENGTH,
    )
    anchor_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=CONTENT_NOTE_RENDER_HINT_MAX_LENGTH,
    )
    source_fragment: str | None = Field(
        default=None,
        min_length=1,
        max_length=CONTENT_NOTE_RENDER_HINT_MAX_LENGTH,
    )

    @model_validator(mode="after")
    def require_at_least_one_hint(self) -> "ContentNoteRenderHint":
        if not any((self.block_id, self.anchor_id, self.source_fragment)):
            raise ValueError("At least one render hint is required")
        return self


class ContentNoteChapterAnchorInput(_StrictContentNoteModel):
    kind: Literal["chapter"]
    render_hint: ContentNoteRenderHint | None = None


class ContentNoteSentenceAnchorInput(_StrictContentNoteModel):
    kind: Literal["sentence"]
    sentence_index: int = Field(ge=0)
    sentence_text: str = Field(
        min_length=1,
        max_length=CONTENT_NOTE_SENTENCE_MAX_LENGTH,
    )
    render_hint: ContentNoteRenderHint | None = None

    @field_validator("sentence_text")
    @classmethod
    def validate_sentence_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Sentence text cannot be blank")
        return value


class ContentNoteTextRangeAnchorInput(ContentNoteSentenceAnchorInput):
    kind: Literal["text_range"]
    start_offset: int = Field(ge=0)
    end_offset: int = Field(gt=0)
    offset_unit: Literal["unicode_code_point"] = "unicode_code_point"

    @model_validator(mode="after")
    def validate_text_range(self) -> "ContentNoteTextRangeAnchorInput":
        if self.end_offset <= self.start_offset:
            raise ValueError("Text range end_offset must be greater than start_offset")
        if self.end_offset > len(self.sentence_text):
            raise ValueError("Text range is outside sentence_text")
        if not self.sentence_text[self.start_offset : self.end_offset].strip():
            raise ValueError("Selected text cannot be blank")
        return self


ContentNoteAnchorInput = Annotated[
    ContentNoteChapterAnchorInput
    | ContentNoteSentenceAnchorInput
    | ContentNoteTextRangeAnchorInput,
    Field(discriminator="kind"),
]


class _ContentNoteLocatorContext(_StrictContentNoteModel):
    version: Literal[1] = 1
    document_path: str | None = None
    href: str | None = None
    toc_href: str | None = None
    start_fragment: str | None = None
    end_fragment: str | None = None
    physical_sentence_index: int | None = Field(default=None, ge=0)
    render_hint: ContentNoteRenderHint | None = None


class ContentNoteChapterLocator(_ContentNoteLocatorContext):
    kind: Literal["chapter"]


class ContentNoteSentenceLocator(_ContentNoteLocatorContext):
    kind: Literal["sentence"]
    sentence_index: int = Field(ge=0)
    total_sentences: int = Field(gt=0)
    sentence_text: str = Field(
        min_length=1,
        max_length=CONTENT_NOTE_SENTENCE_MAX_LENGTH,
    )

    @model_validator(mode="after")
    def validate_sentence_anchor(self) -> "ContentNoteSentenceLocator":
        if self.sentence_index >= self.total_sentences:
            raise ValueError("Sentence index is outside total_sentences")
        if not self.sentence_text.strip():
            raise ValueError("Sentence text cannot be blank")
        return self


class ContentNoteTextRangeLocator(_ContentNoteLocatorContext):
    kind: Literal["text_range"]
    sentence_index: int = Field(ge=0)
    total_sentences: int = Field(gt=0)
    sentence_text: str = Field(
        min_length=1,
        max_length=CONTENT_NOTE_SENTENCE_MAX_LENGTH,
    )
    start_offset: int = Field(ge=0)
    end_offset: int = Field(gt=0)
    offset_unit: Literal["unicode_code_point"] = "unicode_code_point"
    exact: str = Field(min_length=1, max_length=CONTENT_NOTE_SENTENCE_MAX_LENGTH)
    prefix: str | None = Field(default=None, max_length=64)
    suffix: str | None = Field(default=None, max_length=64)

    @model_validator(mode="after")
    def validate_selector(self) -> "ContentNoteTextRangeLocator":
        if self.sentence_index >= self.total_sentences:
            raise ValueError("Sentence index is outside total_sentences")
        if not self.sentence_text.strip():
            raise ValueError("Sentence text cannot be blank")
        if self.end_offset <= self.start_offset:
            raise ValueError("Text range end_offset must be greater than start_offset")
        if self.end_offset > len(self.sentence_text):
            raise ValueError("Text range is outside sentence_text")
        if self.sentence_text[self.start_offset : self.end_offset] != self.exact:
            raise ValueError("Text range offsets must match exact selector text")
        return self


ContentNoteLocator = Annotated[
    ContentNoteChapterLocator
    | ContentNoteSentenceLocator
    | ContentNoteTextRangeLocator,
    Field(discriminator="kind"),
]


class ContentNoteCreateRequest(_StrictContentNoteModel):
    id: UUID | None = None
    source_type: ContentNoteSourceType
    source_id: str = Field(min_length=1, max_length=512)
    body: str = Field(min_length=1, max_length=CONTENT_NOTE_BODY_MAX_LENGTH)
    anchor: ContentNoteAnchorInput

    @field_validator("source_id", "body")
    @classmethod
    def strip_nonempty_text(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Value cannot be blank")
        return normalized


class ContentNoteUpdateRequest(_StrictContentNoteModel):
    expected_version: int = Field(ge=1)
    body: str = Field(min_length=1, max_length=CONTENT_NOTE_BODY_MAX_LENGTH)

    @field_validator("body")
    @classmethod
    def strip_body(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Note body cannot be blank")
        return normalized


class ContentNoteResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    user_id: str
    source_type: ContentNoteSourceType
    source_id: str
    item_id: str
    body: str
    quote: str | None = None
    locator: ContentNoteLocator
    version: int
    created_at: datetime
    updated_at: datetime


class ContentNoteListResponse(BaseModel):
    scope: ContentNoteScope
    resolved_source_id: str
    item_id: str
    total: int
    limit: int
    offset: int
    items: list[ContentNoteResponse]


class ContentNoteDeleteResponse(BaseModel):
    id: UUID
    version: int
    deleted_at: datetime


class ContentNoteSyncRow(BaseModel):
    id: UUID
    source_type: ContentNoteSourceType
    source_id: str
    version: int
    note: ContentNoteResponse | None = None
    deleted_at: datetime | None = None


class ContentNoteSyncPage(BaseModel):
    items: list[ContentNoteSyncRow]
    next_id: str | None = None


class LocalNoteCreate(_StrictContentNoteModel):
    action: Literal["create"]
    value: ContentNoteCreateRequest


class LocalNoteUpdate(_StrictContentNoteModel):
    action: Literal["update"]
    note_id: UUID
    value: ContentNoteUpdateRequest


class LocalNoteDelete(_StrictContentNoteModel):
    action: Literal["delete"]
    note_id: UUID
    expected_version: int = Field(ge=1)


class LocalNoteCommand(_StrictContentNoteModel):
    operation_id: str = Field(
        min_length=1, max_length=200, pattern=r"^[a-zA-Z0-9:_-]+$"
    )
    command: Annotated[
        LocalNoteCreate | LocalNoteUpdate | LocalNoteDelete,
        Field(discriminator="action"),
    ]


class LocalNoteReceipt(BaseModel):
    operation_id: str
    note: ContentNoteResponse | None = None
    tombstone: ContentNoteDeleteResponse | None = None
