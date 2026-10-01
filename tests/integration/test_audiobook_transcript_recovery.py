# ruff: noqa: F811 -- shared SQLite/PostgreSQL fixture
"""Startup owns exact SQL scratch, never shared text or account choices."""

import asyncio
from datetime import datetime, timezone

import pytest
import pytest_asyncio
from sqlalchemy import event, select

from app.models.content.audiobook_orm import (
    AudiobookPreparedTranscript as Publication,
    AudiobookTranscriptionJob as Job,
)
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument as Document,
    AudiobookTranscriptSelection as Selection,
    AudiobookTranscriptStagingPart as Part,
)
from app.services.content.audiobook import transcript_recovery as recovery
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def database(library_database):
    engine, sessions = library_database
    async with engine.begin() as connection:
        for table in (
            Job.__table__,
            Document.__table__,
            Publication.__table__,
            Selection.__table__,
            Part.__table__,
        ):
            await connection.run_sync(table.create)
    return engine, sessions


def job(index, *, kind="managed", status="running"):
    return Job(
        id=f"{index:032x}",
        user_id="owner",
        book_id="book",
        track_index=0,
        track_id="track",
        media_revision="a" * 64,
        source_kind=kind,
        resource_key=f"{index:064x}",
        status=status,
        error_code="transcription_failed" if status == "failed" else None,
        # No age inference: even future-dated work belongs to the stopped owner.
        created_at=datetime(2025, 1, 1, tzinfo=timezone.utc),
        updated_at=datetime(2099, 1, 1, tzinfo=timezone.utc),
    )


def part(operation, ordinal=0, *, document="b" * 64):
    return Part(
        operation_key=operation,
        document_id=document,
        part_index=ordinal,
        content_text="private normalized scratch",
    )


async def seed_retained(sessions):
    async with sessions() as db:
        db.add_all(
            [
                Document(
                    id=digest * 64,
                    format_version=1,
                    size_bytes=35,
                    segment_count=0,
                    content_json='{"format_version":1,"segments":[]}',
                )
                for digest in ("a", "b")
            ]
        )
        await db.flush()
        db.add(
            Publication(
                id="retained",
                book_id="book",
                track_id="track",
                source_revision="a" * 64,
                transcript_revision="a" * 64,
                document_id="a" * 64,
                language="und",
                segment_count=0,
            )
        )
        db.add(
            Publication(
                id="historical",
                book_id="book",
                track_id="track",
                source_revision="a" * 64,
                transcript_revision="c" * 64,
                storage_key="historical-preserved.srt",
                language="und",
            )
        )
        await db.flush()
        db.add(
            Selection(
                user_id="owner",
                book_id="book",
                track_id="track",
                source_revision="a" * 64,
                language="und",
                publication_id="retained",
            )
        )
        await db.commit()


async def retained(sessions):
    async with sessions() as db:
        return (
            (
                await db.execute(
                    select(
                        Document.id, Document.content_json, Document.created_at
                    ).order_by(Document.id)
                )
            ).all(),
            (
                await db.execute(
                    select(
                        Publication.id,
                        Publication.document_id,
                        Publication.storage_key,
                        Publication.transcript_revision,
                        Publication.updated_at,
                    ).order_by(Publication.id)
                )
            ).all(),
            (
                await db.execute(select(Selection.publication_id, Selection.updated_at))
            ).all(),
        )


@pytest.mark.asyncio
async def test_exact_jobs_and_parts_retire_without_selecting_or_deleting_shared_text(
    database,
):
    engine, sessions = database
    await seed_retained(sessions)
    protected = [
        f"asr:{3:032x}",  # Retained legacy local job is outside this owner.
        "upload:operator-owned",
        "upload:" + "a" * 32 + ":component",
        "rebuild:" + "z" * 32,
        "migration:" + "c" * 32,
    ]
    known = [
        f"asr:{1:032x}",
        f"asr:{2:032x}",
        f"asr:{999:032x}",
        "upload:00000000-0000-0000-0000-000000000001",
        "rebuild:" + "c" * 32,
    ]
    async with sessions() as db:
        db.add_all(
            [
                job(1),
                job(2, kind="rss", status="queued"),
                job(3, kind="local"),
                job(4, status="completed"),
                job(5, status="failed"),
            ]
        )
        db.add_all(part(key) for key in protected + known)
        await db.commit()
    before = await retained(sessions)
    statements = []

    def checked(_conn, _cursor, statement, _params, _context, _many):
        if statement.lstrip().upper().startswith("SELECT"):
            statements.append(statement)
            assert "content_text" not in statement and "content_json" not in statement

    event.listen(engine.sync_engine, "before_cursor_execute", checked)
    try:
        result = await recovery.recover_transcript_work(sessions, page_size=2)
        assert result.interrupted_jobs == 2 and result.removed_parts == len(known)
        assert (
            result.scanned_parts == len(known) + len(protected) - 1
        )  # migration prefix not visited
        assert await recovery.recover_transcript_work(
            sessions, page_size=2
        ) == recovery.TranscriptRecovery(0, len(protected) - 1, 0)
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", checked)
    assert statements and await retained(sessions) == before
    async with sessions() as db:
        jobs = {row.id: row for row in await db.scalars(select(Job))}
        for index in (1, 2):
            assert jobs[f"{index:032x}"].status == "failed"
            assert jobs[f"{index:032x}"].error_code == "interrupted"
            assert jobs[f"{index:032x}"].completed_at is not None
        assert jobs[f"{3:032x}"].status == "running"
        assert jobs[f"{4:032x}"].status == "completed"
        assert jobs[f"{5:032x}"].error_code == "transcription_failed"
        assert set(await db.scalars(select(Part.operation_key))) == set(protected)
    assert engine.pool.checkedout() == 0


@pytest.mark.asyncio
async def test_keyset_bounds_every_statement_and_advances_over_unknown_keys(
    database, monkeypatch
):
    engine, sessions = database
    async with sessions() as db:
        db.add_all(job(i, kind="rss" if i % 2 else "managed") for i in range(1, 10))
        db.add_all(
            part("upload:" + f"{i:032x}", index, document=digest * 64)
            for i in range(5)
            for digest in ("a", "b")
            for index in range(3)
        )
        db.add_all(
            part("upload:" + name) for name in ("000-unknown", "001-unknown", "z-final")
        )
        await db.commit()
    jobs, parts = recovery._jobs_page, recovery._parts_page
    pages = []

    async def counted_jobs(db, after, limit):
        assert limit == 2
        values = await jobs(db, after, limit)
        assert len(values) <= 2
        pages.append(("jobs", len(values)))
        return values

    async def counted_parts(db, after, limit):
        assert limit == 2
        result = await parts(db, after, limit)
        assert result[1] <= 2
        pages.append(("parts", result[1]))
        return result

    monkeypatch.setattr(recovery, "_jobs_page", counted_jobs)
    monkeypatch.setattr(recovery, "_parts_page", counted_parts)
    assert await recovery.recover_transcript_work(
        sessions, page_size=2
    ) == recovery.TranscriptRecovery(9, 33, 30)
    assert len(pages) > 10 and engine.pool.checkedout() == 0
    async with sessions() as db:
        assert set(await db.scalars(select(Part.operation_key))) == {
            "upload:000-unknown",
            "upload:001-unknown",
            "upload:z-final",
        }


@pytest.mark.asyncio
async def test_repeated_cancel_drains_current_sql_phase_without_starting_another(
    database, monkeypatch
):
    engine, sessions = database
    async with sessions() as db:
        db.add_all([job(1), job(2), part(f"asr:{1:032x}")])
        await db.commit()
    entered, release = asyncio.Event(), asyncio.Event()
    real = recovery._jobs_page

    async def blocked(*args):
        result = await real(*args)
        entered.set()
        await release.wait()
        return result

    monkeypatch.setattr(recovery, "_jobs_page", blocked)
    task = asyncio.create_task(recovery.recover_transcript_work(sessions, page_size=1))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done() and engine.pool.checkedout() == 1
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert engine.pool.checkedout() == 0
    async with sessions() as db:
        assert (await db.get(Job, f"{1:032x}")).status == "failed"
        assert (await db.get(Job, f"{2:032x}")).status == "running"
        assert (await db.scalars(select(Part.operation_key))).one() == f"asr:{1:032x}"


@pytest.mark.asyncio
async def test_stop_after_phase_preserves_later_jobs_and_parts(database, monkeypatch):
    engine, sessions = database
    async with sessions() as db:
        db.add_all([job(1), job(2), part(f"asr:{1:032x}")])
        await db.commit()
    stopping = False
    real = recovery._jobs_page

    async def stop_after(*args):
        nonlocal stopping
        result = await real(*args)
        stopping = True
        return result

    monkeypatch.setattr(recovery, "_jobs_page", stop_after)
    result = await recovery.recover_transcript_work(
        sessions, page_size=1, should_stop=lambda: stopping
    )
    assert result == recovery.TranscriptRecovery(1, 0, 0)
    assert engine.pool.checkedout() == 0
    async with sessions() as db:
        assert (await db.get(Job, f"{2:032x}")).status == "running"
        assert (await db.scalars(select(Part.operation_key))).one() == f"asr:{1:032x}"


@pytest.mark.asyncio
async def test_database_failure_propagates_and_does_not_touch_parts(
    database, monkeypatch
):
    _, sessions = database
    async with sessions() as db:
        db.add(part("rebuild:" + "a" * 32))
        await db.commit()

    async def failed(*args):
        raise RuntimeError("owned synthetic database failure")

    monkeypatch.setattr(recovery, "_jobs_page", failed)
    with pytest.raises(RuntimeError, match="synthetic database"):
        await recovery.recover_transcript_work(sessions)
    async with sessions() as db:
        assert (
            await db.scalars(select(Part.operation_key))
        ).one() == "rebuild:" + "a" * 32


@pytest.mark.asyncio
@pytest.mark.parametrize("limit", [0, -1, True, 257, 1.5])
async def test_invalid_admission_never_checks_out_sql(limit):
    def forbidden():
        pytest.fail("invalid page must not open a session")

    with pytest.raises(ValueError):
        await recovery.recover_transcript_work(forbidden, page_size=limit)
