"""Pure normalized transcript representation, independent of storage and access.

Run preparation/validation off the event loop under the caller's memory/work
admission. This codec neither admits arbitrary transcript sizes nor grants access
by digest. Parser policy, publication identity and account choice have separate
owners. In particular, do not repair, reorder or clip the supplied timed text.
"""

from dataclasses import dataclass
import hashlib
import json
from typing import Iterable

from pydantic import ValidationError

from app.models.content.audiobook_transcript_schemas import (
    AudiobookTranscriptDocumentV1,
    AudiobookTranscriptSegment,
)


class InvalidTranscriptDocument(ValueError):
    """The persisted normalized document does not match its declared identity."""


@dataclass(frozen=True)
class PreparedTranscriptDocument:
    id: str
    content_json: str
    size_bytes: int
    segment_count: int
    format_version: int = 1


def _canonical_json(document: AudiobookTranscriptDocumentV1) -> str:
    return json.dumps(
        document.model_dump(mode="json"),
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=True,
        separators=(",", ":"),
    )


def prepare_transcript_document(
    segments: Iterable[AudiobookTranscriptSegment],
) -> PreparedTranscriptDocument:
    """Freeze validated timed text without altering its parser's semantics."""
    document = AudiobookTranscriptDocumentV1(segments=tuple(segments))
    content_json = _canonical_json(document)
    encoded = content_json.encode("utf-8")
    return PreparedTranscriptDocument(
        id=hashlib.sha256(encoded).hexdigest(),
        content_json=content_json,
        size_bytes=len(encoded),
        segment_count=len(document.segments),
    )


def decode_transcript_document(
    prepared: PreparedTranscriptDocument,
) -> AudiobookTranscriptDocumentV1:
    """Verify the exact stored representation before returning immutable cues.

    Reject noncanonical but semantically similar JSON too: a publication digest
    identifies this versioned representation, not whichever text a parser can
    coerce out of it. Callers must not fall back to a file on validation failure.
    """
    if (
        type(prepared.format_version) is not int
        or prepared.format_version != 1
        or type(prepared.size_bytes) is not int
        or prepared.size_bytes <= 0
        or type(prepared.segment_count) is not int
        or prepared.segment_count < 0
        or not isinstance(prepared.content_json, str)
        or not isinstance(prepared.id, str)
    ):
        raise InvalidTranscriptDocument("Invalid transcript document metadata")
    try:
        encoded = prepared.content_json.encode("utf-8")
        if (
            len(encoded) != prepared.size_bytes
            or hashlib.sha256(encoded).hexdigest() != prepared.id
        ):
            raise InvalidTranscriptDocument("Transcript document identity mismatch")
        document = AudiobookTranscriptDocumentV1.model_validate_json(
            prepared.content_json
        )
        if (
            len(document.segments) != prepared.segment_count
            or _canonical_json(document) != prepared.content_json
        ):
            raise InvalidTranscriptDocument("Noncanonical transcript document")
    except (ValidationError, UnicodeError) as exc:
        raise InvalidTranscriptDocument("Invalid transcript document content") from exc
    return document
