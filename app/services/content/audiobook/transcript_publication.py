"""Operation-owned file-to-SQL transport without hydrating complete JSON in Python.

The existing import/transcription owner serializes the operation key, owns the
verified input workspace and fences activation. Parts are private SQL scratch,
not another publication/state machine. Only complete documents become visible;
final SQL assembly/removal is atomic. Database-native TEXT aggregation is not a
constant-memory claim and needs separate deployment/concurrency qualification.
"""

import asyncio
from contextlib import closing
import hashlib

from sqlalchemy import LargeBinary, cast, delete, func, literal, select
from sqlalchemy.dialects.postgresql import aggregate_order_by

from app.core.db import open_async_session
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument as Document,
    AudiobookTranscriptStagingPart as Part,
)
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptDocumentReference,
    TranscriptPublicationError,
    _document_reference,
    _insert,
)
from app.services.content.audiobook.transcript_preparation import PreparedTranscriptFile
from app.services.content.audiobook.transcript_spans import iter_transcript_cue_spans
from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.core.managed_storage import StorageError
from app.services.core.storage_work import drain_task

_CHUNK_CHARACTERS = 64 * 1024
_TRANSPORT_RAM = 8 * 1024**2


def _operation(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 120:
        raise StorageError("storage.invalid_request")
    return value


def _scope(operation_key, document_id):
    return (Part.operation_key == operation_key, Part.document_id == document_id)


async def abandon_transcript_preparation(db, *, operation_key: str) -> None:
    """SQL-only cleanup for a fenced terminal/recovered domain operation.

    Never call against an active publisher. No table-wide scan/delete or inferred
    timeout belongs here; the domain's existing durable operation is the owner.
    """
    await db.execute(
        delete(Part).where(Part.operation_key == _operation(operation_key))
    )


def _validate(prepared):
    with closing(iter_transcript_cue_spans(prepared)) as cues:
        for _ in cues:
            pass


class _Input:
    def __init__(self, prepared):
        self.prepared = prepared
        self.digest = hashlib.sha256()
        self.size = 0
        self.stream = prepared.path.open("rt", encoding="utf-8", newline="")

    def read(self):
        value = self.stream.read(_CHUNK_CHARACTERS)
        encoded = value.encode("utf-8")
        self.size += len(encoded)
        self.digest.update(encoded)
        if self.size > self.prepared.size_bytes or (
            not value
            and (
                self.size != self.prepared.size_bytes
                or self.digest.hexdigest() != self.prepared.id
            )
        ):
            raise StorageError("storage.integrity_failed")
        return value

    def close(self):
        self.stream.close()


async def _put_part(session_factory, operation, document_id, ordinal, fragment):
    async with open_async_session(session_factory) as db:
        await db.execute(
            _insert(db, Part)
            .values(
                operation_key=operation,
                document_id=document_id,
                part_index=ordinal,
                content_text=fragment,
            )
            .on_conflict_do_nothing(
                index_elements=[Part.operation_key, Part.document_id, Part.part_index]
            )
        )
        # Replays must match, not overwrite an ambiguous or conflicting prior part.
        if not await db.scalar(
            select(Part.content_text == fragment).where(
                *_scope(operation, document_id), Part.part_index == ordinal
            )
        ):
            raise TranscriptPublicationError()
        await db.commit()


async def _activate(session_factory, operation, reference, part_count):
    async with open_async_session(session_factory) as db:
        scope = _scope(operation, reference.id)
        byte_length = (
            func.octet_length(Part.content_text)
            if db.get_bind().dialect.name == "postgresql"
            else func.length(cast(Part.content_text, LargeBinary))
        )
        counts = (
            await db.execute(
                select(
                    func.count(),
                    func.min(Part.part_index),
                    func.max(Part.part_index),
                    func.sum(byte_length),
                ).where(*scope)
            )
        ).one()
        if tuple(counts) != (part_count, 0, part_count - 1, reference.size_bytes):
            raise TranscriptPublicationError()
        ordered = (
            select(Part.part_index, Part.content_text)
            .where(*scope)
            .order_by(Part.part_index)
            .subquery()
        )
        body = select(
            func.string_agg(
                ordered.c.content_text,
                aggregate_order_by(literal(""), ordered.c.part_index),
            )
            if db.get_bind().dialect.name == "postgresql"
            else func.group_concat(ordered.c.content_text, "")
        ).scalar_subquery()
        await db.execute(
            _insert(db, Document)
            .from_select(
                ["id", "format_version", "content_json", "segment_count", "size_bytes"],
                select(
                    literal(reference.id),
                    literal(reference.format_version),
                    body,
                    literal(reference.segment_count),
                    literal(reference.size_bytes),
                ),
            )
            .on_conflict_do_nothing(index_elements=[Document.id])
        )
        if await _document_reference(db, reference.id) != reference:
            raise TranscriptPublicationError()
        await db.execute(delete(Part).where(*scope))
        await db.commit()
    return reference


async def _persist(files, session_factory, operation, prepared, reference):
    fragment = None
    try:
        await files.work.run(_validate, prepared)
        count = 0
        async with files.work.resource(
            _Input, prepared, close=lambda source: source.close()
        ) as source:
            while True:
                fragment = await files.work.run(source.read)
                if not fragment:
                    fragment = None
                    break
                await _put_part(
                    session_factory, operation, reference.id, count, fragment
                )
                fragment = None
                count += 1
        return await _activate(session_factory, operation, reference, count)
    finally:
        fragment = None
        # Commit may have completed before cancellation/connection failure. Never
        # delete an immutable document here; only this operation's scratch group.
        async with open_async_session(session_factory) as db:
            await db.execute(delete(Part).where(*_scope(operation, reference.id)))
            await db.commit()


async def persist_transcript_file(
    files,
    session_factory,
    *,
    operation_key: str,
    prepared: PreparedTranscriptFile,
) -> TranscriptDocumentReference:
    """Prepare one complete immutable document before short domain activation.

    No session spans file work. One application reservation covers each decoded
    chunk and its driver copies, not the complete output or database working set.
    The caller owns import size/concurrency and input disk admission; this helper
    creates no permanent local export. On restart, the owner may replay identical
    parts or explicitly abandon its recorded operation, never activate a failed
    user upload merely because staged bytes exist.
    """
    operation = _operation(operation_key)
    reference = TranscriptDocumentReference(
        prepared.id,
        prepared.size_bytes,
        prepared.segment_count,
        prepared.format_version,
    )
    with files.read_cache.reserve(_TRANSPORT_RAM):
        task = asyncio.create_task(
            _persist(files, session_factory, operation, prepared, reference)
        )
        try:
            try:
                return await asyncio.shield(task)
            except asyncio.CancelledError:
                task.cancel()  # Exactly once; repeated caller cancels cannot interrupt SQL/file cleanup.
                try:
                    await drain_task(task)
                except BaseException as failure:
                    discard_reader_failure_frames(failure)
                raise
        except BaseException as failure:
            discard_reader_failure_frames(failure)
            raise
