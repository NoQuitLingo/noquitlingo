"""Worker-owned normalized transcript files, temporary inputs to SQL publication.

This is not another transcript authority or a reader fallback. The caller owns a
reserved workspace and a bounded native import worker through completion and
cleanup. Each existing accepted sidecar is at most 8 MiB; processing keeps that
one input plus one cue's expansion, never all timed-text models or all sidecars.
No SQL session belongs here. The downstream SQL transport must also stay bounded.
"""

from collections.abc import Iterable
from contextlib import closing, nullcontext
from dataclasses import dataclass
import hashlib
from pathlib import Path
import re

from app.models.content.audiobook_transcript_schemas import AudiobookTranscriptSegment
from app.services.content.audiobook.subtitle_codec import iter_subtitle_text
from app.services.content.audiobook.transcript_document import (
    iter_transcript_document_json,
)
from app.services.core.managed_storage import StorageError

_MAX_IMPORTED_SUBTITLE_BYTES = 8 * 1024**2
_WRITE_CHARACTERS = 16 * 1024  # At most 64 KiB UTF-8 per write/hash update.


@dataclass(frozen=True)
class PreparedTranscriptFile:
    path: Path
    id: str
    size_bytes: int
    segment_count: int
    format_version: int = 1


def write_transcript_document(
    destination: Path,
    segments: Iterable[AudiobookTranscriptSegment],
    *,
    maximum: int,
) -> PreparedTranscriptFile:
    """Write exact canonical v1 JSON inside the caller's reserved disk capacity.

    Consume/close the supplied iterator. Failure removes only a newly created
    output, after closing its writer. ``maximum`` is an admission reservation,
    not a supported transcript-size limit. Cancellation of the native owner must
    drain it before releasing the workspace, including a successfully closed file.
    """
    if type(maximum) is not int or maximum < 0:
        raise StorageError("storage.invalid_request")
    created = False
    digest = hashlib.sha256()
    size = count = 0
    segments = iter(segments)

    def counted():
        nonlocal count
        for segment in segments:
            count += 1
            yield segment

    try:
        with closing(segments) if hasattr(segments, "close") else nullcontext(segments):
            with destination.open("xb") as stream:
                created = True
                with closing(iter_transcript_document_json(counted())) as fragments:
                    for fragment in fragments:
                        for start in range(0, len(fragment), _WRITE_CHARACTERS):
                            chunk = fragment[start : start + _WRITE_CHARACTERS].encode(
                                "utf-8"
                            )
                            if size + len(chunk) > maximum:
                                raise StorageError(
                                    "storage.capacity_exhausted", retryable=True
                                )
                            if stream.write(chunk) != len(chunk):
                                raise OSError("Incomplete transcript scratch write")
                            digest.update(chunk)
                            size += len(chunk)
        return PreparedTranscriptFile(destination, digest.hexdigest(), size, count)
    except BaseException:
        if created:
            try:
                destination.unlink(missing_ok=True)
            except OSError:
                pass  # The workspace retains cleanup ownership; preserve the cause.
        raise


def prepare_imported_transcript(
    source: Path,
    destination: Path,
    *,
    expected_sha256: str,
    expected_size: int,
    extension: str,
    maximum_output: int,
) -> PreparedTranscriptFile:
    """Normalize one original's verified bytes using the unchanged provider policy."""
    if (
        type(expected_size) is not int
        or not 0 <= expected_size <= _MAX_IMPORTED_SUBTITLE_BYTES
        or not isinstance(expected_sha256, str)
        or re.fullmatch(r"[0-9a-f]{64}", expected_sha256) is None
        or extension not in {".srt", ".vtt", ".lrc"}
    ):
        raise StorageError("storage.invalid_request")
    with source.open("rb") as stream:
        encoded = stream.read(expected_size + 1)
    if (
        len(encoded) != expected_size
        or hashlib.sha256(encoded).hexdigest() != expected_sha256
    ):
        raise StorageError("storage.integrity_failed")
    # Match Path.read_text(encoding='utf-8'): strict UTF-8, universal newlines,
    # format-specific BOM handling. Do not use the forgiving RSS parser here.
    content = encoded.decode("utf-8").replace("\r\n", "\n").replace("\r", "\n")
    encoded = None
    with closing(iter_subtitle_text(content, extension=extension)) as blocks:
        return write_transcript_document(
            destination,
            (
                AudiobookTranscriptSegment(
                    text=block.text,
                    start_time=block.start_time,
                    end_time=block.end_time,
                )
                for block in blocks
            ),
            maximum=maximum_output,
        )
