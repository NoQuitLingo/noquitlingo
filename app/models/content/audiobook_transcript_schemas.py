"""Internal normalized timed-text format; not a transcript-selection API."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class AudiobookTranscriptSegment(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    text: str
    start_time: float = Field(allow_inf_nan=False)
    end_time: float = Field(allow_inf_nan=False)


class AudiobookTranscriptDocumentV1(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    format_version: Literal[1] = 1
    # Ordering, repeated/empty cues, and equal/reversed timing are existing
    # subtitle semantics, not validation errors or an invitation to repair text.
    segments: tuple[AudiobookTranscriptSegment, ...]
