"""Startup-only retirement of normalized ASR jobs and attributable SQL scratch.

Run after the previous App and domain publishers stopped, before accepting new
work or resuming uploads. This is not a timeout sweep or distributed job lease.
Complete documents, publications, imported defaults and private choices are never
changed here; only interrupted jobs and exact recognized staging rows retire.
"""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
import re

from sqlalchemy import delete, or_, select, tuple_, update

from app.core.datetime_utils import utc_now
from app.db.pragmas import begin_sqlite_write
from app.models.content.audiobook_orm import AudiobookTranscriptionJob as Job
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptStagingPart as Part,
)
from app.services.core.storage_work import drain_task

_TOKEN = r"(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})"
_PART_OWNER = re.compile(rf"(asr|upload):({_TOKEN})|rebuild:([0-9a-f]{{32}})")
_OWNED_KINDS = ("managed", "rss")
_ACTIVE = ("queued", "running")


@dataclass(frozen=True)
class TranscriptRecovery:
    interrupted_jobs: int = 0
    scanned_parts: int = 0
    removed_parts: int = 0


async def _phase(sessions, operation):
    async def owned():
        async with sessions() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            result = await operation(db)
            await db.commit()
            return result

    task = asyncio.create_task(owned())
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        # Own provisional driver checkout, mutation and session exit together.
        await drain_task(task)
        raise


async def _jobs_page(db, after, limit):
    ids = list(
        await db.scalars(
            select(Job.id)
            .where(
                Job.id > after,
                Job.source_kind.in_(_OWNED_KINDS),
                Job.status.in_(_ACTIVE),
            )
            .order_by(Job.id)
            .limit(limit)
        )
    )
    if ids:
        now = utc_now()
        await db.execute(
            update(Job)
            .where(
                Job.id.in_(ids),
                Job.source_kind.in_(_OWNED_KINDS),
                Job.status.in_(_ACTIVE),
            )
            .values(
                status="failed",
                error_code="interrupted",
                updated_at=now,
                completed_at=now,
            )
        )
    return ids


async def _parts_page(db, after, limit):
    identity = tuple_(Part.operation_key, Part.document_id, Part.part_index)
    query = select(Part.operation_key, Part.document_id, Part.part_index).where(
        or_(
            *(
                Part.operation_key.startswith(prefix)
                for prefix in ("asr:", "upload:", "rebuild:")
            )
        )
    )
    if after is not None:
        query = query.where(identity > after)
    rows = (
        await db.execute(
            query.order_by(
                Part.operation_key,
                Part.document_id,
                Part.part_index,
            ).limit(limit)
        )
    ).all()
    owners = {
        row.operation_key: match
        for row in rows
        if (match := _PART_OWNER.fullmatch(row.operation_key)) is not None
    }
    asr_ids = {match[2] for match in owners.values() if match[1] == "asr"}
    # Missing jobs may have been pruned after terminal work. A retained foreign
    # or active owner, however, is not permission to destroy its staging rows.
    protected = (
        set(
            await db.scalars(
                select(Job.id).where(
                    Job.id.in_(asr_ids),
                    or_(Job.source_kind.not_in(_OWNED_KINDS), Job.status.in_(_ACTIVE)),
                )
            )
        )
        if asr_ids
        else set()
    )
    keys = [
        tuple(row)
        for row in rows
        if row.operation_key in owners
        and not (
            owners[row.operation_key][1] == "asr"
            and owners[row.operation_key][2] in protected
        )
    ]
    if keys:
        await db.execute(delete(Part).where(identity.in_(keys)))
    return (tuple(rows[-1]) if rows else None), len(rows), len(keys)


async def recover_transcript_work(
    session_factory,
    *,
    should_stop: Callable[[], bool] = lambda: False,
    page_size: int = 128,
) -> TranscriptRecovery:
    """Bounded metadata-only keyset phases; never hydrate or guess transcript text.

    Recognized upload/rebuild parts are disposable SQL transport, not resumable
    input bytes. Those existing owners can reconstruct them from retained receipts
    after recovery. Unknown/operator/migration keys stay untouched. Orphan complete
    documents remain immutable and reusable; lack of a current selection is not
    evidence that their text should be deleted.
    """
    if type(page_size) is not int or not 1 <= page_size <= 256:
        raise ValueError("Invalid transcript recovery page")
    interrupted = scanned = removed = 0
    after_job = ""
    while not should_stop():
        ids = await _phase(
            session_factory, lambda db: _jobs_page(db, after_job, page_size)
        )
        interrupted += len(ids)
        if not ids:
            break
        after_job = ids[-1]
    after_part = None
    while not should_stop():
        cursor, count, retired = await _phase(
            session_factory, lambda db: _parts_page(db, after_part, page_size)
        )
        scanned += count
        removed += retired
        if cursor is None:
            break
        after_part = cursor
    return TranscriptRecovery(interrupted, scanned, removed)
