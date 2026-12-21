"""Optional timing for exact text spans, independent of the ASR provider."""

from collections.abc import Iterable
from typing import Any
import unicodedata

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator


class TranscriptTimedSpan(BaseModel):
    """Half-open ranges: Unicode code points in the owning text, ms on its audio clock."""

    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    text_start: int = Field(ge=0)
    text_end: int = Field(gt=0)
    start_ms: int = Field(ge=0)
    end_ms: int = Field(gt=0)

    @model_validator(mode="after")
    def validate_bounds(self) -> "TranscriptTimedSpan":
        if self.text_end <= self.text_start or self.end_ms <= self.start_ms:
            raise ValueError("Timed span ranges must have positive length")
        return self


def read_timed_spans(
    value: Any,
    text: str,
    *,
    start_ms: int = 0,
    end_ms: int | None = None,
) -> list[TranscriptTimedSpan] | None:
    """Ignore missing or inconsistent optional metadata, not the transcript."""
    if not isinstance(value, (list, tuple)) or not value or len(value) > len(text):
        return None
    spans: list[TranscriptTimedSpan] = []
    text_end = 0
    time_end = start_ms
    for item in value:
        try:
            span = TranscriptTimedSpan.model_validate(item)
        except ValidationError:
            return None
        if (
            span.text_start < text_end
            or span.text_end > len(text)
            or not text[span.text_start : span.text_end].strip()
            or span.start_ms < time_end
            or (end_ms is not None and span.end_ms > end_ms)
        ):
            return None
        spans.append(span)
        text_end, time_end = span.text_end, span.end_ms
    return spans


def timed_spans_from_words(
    text: str, words: Iterable[tuple[str, int, int]], *, end_ms: int | None = None
) -> list[TranscriptTimedSpan] | None:
    """Match timed tokens in order without reassembling the display text.

    Ignore punctuation/spacing in the comparison, not in the transcript. A
    multi-word token stays one span; lexical mismatches do not acquire timing.
    """

    def lexical(char: str) -> bool:
        return unicodedata.category(char)[0] in {"L", "M", "N"}

    offsets: list[int] = []
    folded_parts: list[str] = []
    for index, char in enumerate(text):
        if lexical(char):
            folded = char.casefold()
            folded_parts.append(folded)
            offsets.extend([index] * len(folded))
    folded_text = "".join(folded_parts)
    raw = []
    cursor = 0
    for word, start, end in words:
        folded = "".join(char.casefold() for char in word if lexical(char))
        if not folded:
            continue
        if not folded_text.startswith(folded, cursor):
            return None
        text_start = offsets[cursor]
        cursor += len(folded)
        if start != end:
            raw.append(
                {
                    "text_start": text_start,
                    "text_end": offsets[cursor - 1] + 1,
                    "start_ms": start,
                    "end_ms": end,
                }
            )
    return (
        read_timed_spans(raw, text, end_ms=end_ms)
        if cursor == len(folded_text)
        else None
    )
