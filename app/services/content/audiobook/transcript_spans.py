"""One-pass v1 schema/identity validation without loading cue text or a cue list.

Run in the owning file worker. Fully consume (and close) the iterator before
publishing any output; errors can be discovered at EOF. Inputs remain immutable
and workspace-owned through every consumer. Spans are UTF-8 byte offsets, not
character indices. No persistent index or second transcript authority is created.
"""

from dataclasses import dataclass
import hashlib
import re
from typing import Iterator

from app.services.content.audiobook.transcript_document import InvalidTranscriptDocument
from app.services.content.audiobook.transcript_preparation import PreparedTranscriptFile
from app.services.content.core.canonical_json_stream import (
    CanonicalJsonReader,
    canonical_json_bytes,
)


def _invalid():
    return InvalidTranscriptDocument("Invalid canonical transcript document")


@dataclass(frozen=True)
class TranscriptCueSpan:
    start_time: float
    end_time: float
    text_start: int
    text_end: int

    @property
    def has_text(self):
        return self.text_end - self.text_start > 2  # Empty canonical string is '""'.


def _time(reader: CanonicalJsonReader) -> float:
    token = reader.number()
    if token is None:
        raise _invalid()
    value = float(token)
    # v1 schema fields are finite floats; e.g. JSON 1 must not silently become 1.0.
    if canonical_json_bytes(value) != token.encode("ascii"):
        raise _invalid()
    return value


def iter_transcript_cue_spans(
    prepared: PreparedTranscriptFile,
) -> Iterator[TranscriptCueSpan]:
    if (
        type(prepared.format_version) is not int
        or prepared.format_version != 1
        or type(prepared.size_bytes) is not int
        or prepared.size_bytes <= 0
        or type(prepared.segment_count) is not int
        or prepared.segment_count < 0
        or not isinstance(prepared.id, str)
        or re.fullmatch(r"[0-9a-f]{64}", prepared.id) is None
    ):
        raise _invalid()
    count = 0
    digest = hashlib.sha256()
    try:
        with prepared.path.open("rt", encoding="utf-8", newline="") as stream:
            reader = CanonicalJsonReader(stream, invalid=_invalid, digest=digest)
            reader.expect('{"format_version":1,"segments":[')
            while reader.peek() != "]":
                if count:
                    reader.expect(",")
                reader.expect('{"end_time":')
                end_time = _time(reader)
                reader.expect(',"start_time":')
                start_time = _time(reader)
                reader.expect(',"text":')
                start, end, _ = reader.string()
                reader.expect("}")
                count += 1
                if (
                    count > prepared.segment_count
                    or reader.position > prepared.size_bytes
                ):
                    raise _invalid()
                yield TranscriptCueSpan(start_time, end_time, start, end)
            reader.expect("]}")
            if (
                reader.peek()
                or reader.position != prepared.size_bytes
                or count != prepared.segment_count
                or digest.hexdigest() != prepared.id
            ):
                raise _invalid()
    except (UnicodeError, OverflowError) as exc:
        raise _invalid() from exc
