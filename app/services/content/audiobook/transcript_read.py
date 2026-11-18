"""Bounded SQL-to-file transport for one admitted normalized transcript document.

The caller owns live domain admission and the destination workspace/disk lease.
Only immutable document metadata enters here; no account state enters a shared
cache. SQL sessions close between bounded text slices and before file/CPU work.
The completed file still needs schema/projection validation before HTTP delivery.
"""

import hashlib
from pathlib import Path

from sqlalchemy import func, select

from app.core.db import open_async_session
from app.models.content.audiobook_transcript_orm import AudiobookTranscriptDocument
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptDocumentReference,
)
from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.core.managed_storage import StorageError

_CHUNK_CHARACTERS = 64 * 1024
_READ_RAM = 8 * 1024**2  # Driver/Unicode copies and one <=256 KiB UTF-8 write.


class _TranscriptSink:
    def __init__(self, destination: Path, document: TranscriptDocumentReference):
        self.path = destination
        self.document = document
        self.size = 0
        self.digest = hashlib.sha256()
        self.complete = False
        self.output = destination.open("xb")

    def append(self, value: str):
        encoded = value.encode("utf-8")
        if self.size + len(encoded) > self.document.size_bytes:
            raise StorageError("storage.integrity_failed")
        for offset in range(0, len(encoded), 64 * 1024):
            chunk = encoded[offset : offset + 64 * 1024]
            if self.output.write(chunk) != len(chunk):
                raise StorageError("storage.local_io_failed")
            self.digest.update(chunk)
            self.size += len(chunk)

    def finish(self):
        if (
            self.size != self.document.size_bytes
            or self.digest.hexdigest() != self.document.id
        ):
            raise StorageError("storage.integrity_failed")
        self.output.close()

    def close(self):
        if self.complete:
            return  # The caller's workspace owns this validated, closed file.
        try:
            self.output.close()
        finally:
            self.path.unlink(missing_ok=True)


async def spool_transcript_document(
    files,
    session_factory,
    document: TranscriptDocumentReference,
    destination: Path,
    *,
    maximum: int,
) -> int:
    """Copy exact canonical bytes without hydrating the complete SQL TEXT value.

    This is transport/integrity verification, not access or schema validation.
    SQL substring lengths are characters; byte size and SHA-256 are independently
    verified on the emitted UTF-8. The caller must reclaim its workspace even if
    cancellation arrives after validated close but before this function returns.
    """
    if type(maximum) is not int or maximum < 0:
        raise StorageError("storage.invalid_request")
    if document.size_bytes > maximum:
        raise StorageError("storage.capacity_exhausted", retryable=True)
    fragment = None
    failure = None
    with files.read_cache.reserve(_READ_RAM):
        try:
            async with files.work.resource(
                _TranscriptSink, destination, document, close=lambda sink: sink.close()
            ) as sink:
                try:
                    character_offset = 1
                    while True:
                        async with open_async_session(session_factory) as db:
                            fragment = await db.scalar(
                                select(
                                    func.substr(
                                        AudiobookTranscriptDocument.content_json,
                                        character_offset,
                                        _CHUNK_CHARACTERS,
                                    )
                                ).where(
                                    AudiobookTranscriptDocument.id == document.id,
                                    AudiobookTranscriptDocument.format_version
                                    == document.format_version,
                                    AudiobookTranscriptDocument.size_bytes
                                    == document.size_bytes,
                                    AudiobookTranscriptDocument.segment_count
                                    == document.segment_count,
                                )
                            )
                        if (
                            not isinstance(fragment, str)
                            or len(fragment) > _CHUNK_CHARACTERS
                        ):
                            raise StorageError("storage.integrity_failed")
                        if not fragment:
                            fragment = None
                            break
                        character_offset += len(fragment)
                        await files.work.run(sink.append, fragment)
                        fragment = None
                    await files.work.run(sink.finish)
                    sink.complete = True
                except BaseException as exc:
                    failure = exc
                    raise
        except BaseException as exc:
            fragment = None
            discard_reader_failure_frames(failure if failure is not None else exc)
            if failure is not None:
                raise failure
            raise
    return document.size_bytes
