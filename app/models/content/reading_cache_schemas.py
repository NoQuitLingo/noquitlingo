"""Separate persisted Reading content from live, user-owned decorations."""

from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field

from app.models.content.content_schemas import (
    CollocationBootstrapSnapshot,
    ContentAnchor,
    ContentBlock,
    ReaderBootstrap,
)


class ReadingCoreSentence(BaseModel):
    index: int = Field(ge=0)
    text: str
    anchor_id: str | None = None
    block_id: str | None = None
    block_sentence_index: int | None = Field(default=None, ge=0)


class ReadingCoreResponse(BaseModel):
    requested_source_id: str
    id: str
    source_type: Literal["epub", "plain_text"]
    core_revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    title: str
    full_text: str
    sentence_count: int = Field(ge=0)
    blocks: list[ContentBlock]
    sentences: list[ReadingCoreSentence] | None = None
    metadata: dict[str, Any]


class ReadingUnclearSentence(BaseModel):
    sentence_index: int = Field(ge=0)
    unclear_choice: str | None = None
    max_simplify_stage: int = Field(ge=0)


class ReadingStateMetadata(BaseModel):
    resume_anchor: ContentAnchor | None = None
    resume_progress_current: int | None = Field(default=None, ge=0)
    resume_progress_total: int | None = Field(default=None, ge=0)


class ReadingStateResponse(BaseModel):
    requested_source_id: str
    id: str
    source_type: Literal["epub", "plain_text"]
    core_revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    study_highlights: list[str]
    lookup_highlight_indices: list[Annotated[int, Field(ge=0)]] | None = Field(
        default=None,
        description="Ordered positions of active study highlights backed by chapter lookups.",
    )
    unclear_sentences: list[ReadingUnclearSentence]
    metadata: ReadingStateMetadata
    reader_bootstrap: ReaderBootstrap
    collocation_bootstrap: CollocationBootstrapSnapshot | None = None
