# ruff: noqa: F811 -- shared isolated SQL fixture owners
"""Reuse requires exact evidence; migration and SQL boundaries on both dialects."""

import asyncio
from dataclasses import replace
from datetime import timedelta

import pytest
import pytest_asyncio
import sqlalchemy as sa
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.core.datetime_utils import utc_now
from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from app.models.content.audiobook_transcript_orm import (
    AudiobookGeneratedTranscript as Evidence,
    AudiobookTranscriptDocument as Document,
)
from app.services.content.audiobook.generated_transcripts import (
    GeneratedTranscriptIdentity,
    record_generated_transcript,
    reusable_generated_transcript,
)
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptPublicationError,
    ensure_transcript_selection,
    persist_transcript_document,
    selected_transcript,
)
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_normalized_audiobook_transcripts import (
    IDENTITY,
    prepared,
    publish,
    transcripts,  # noqa: F401
)
from tests.test_audiobook_generated_transcripts_migration import (
    EVIDENCE,
    TABLE,
    exercise_conversion,
)

pytestmark = pytest.mark.integration
GENERATION = GeneratedTranscriptIdentity("a" * 64, 8192, "und", "b" * 64)


@pytest_asyncio.fixture(loop_scope="function")
async def generated(transcripts, library_database):
    engine, _ = library_database
    async with engine.begin() as connection:
        await connection.run_sync(Evidence.__table__.create)
    return transcripts


@pytest.mark.asyncio
async def test_evidence_conversion_and_sql_constraints(library_database):
    engine, _ = library_database
    owner = (
        sqlite_schema_transaction(engine)
        if engine.dialect.name == "sqlite"
        else engine.begin()
    )
    async with owner as connection:
        await connection.run_sync(exercise_conversion)
    async with engine.begin() as connection:
        metadata = sa.MetaData()
        await connection.run_sync(metadata.reflect)
        table = metadata.tables[TABLE]
        for changed in (
            {"audio_sha256": "bad"},
            {"audio_size": 0},
            {"coverage_kind": "clipped"},
            {"language": ""},
            {"generation_profile": "bad"},
            {"document_id": "f" * 64},
        ):
            nested = await connection.begin_nested()
            try:
                with pytest.raises(DBAPIError) as caught:
                    await connection.execute(
                        table.insert().values(**{**EVIDENCE, **changed})
                    )
                if engine.dialect.name == "postgresql":
                    assert caught.value.orig.sqlstate == (
                        "23503" if "document_id" in changed else "23514"
                    )
                else:
                    assert isinstance(caught.value, IntegrityError)
            finally:
                await nested.rollback()
        await connection.execute(table.insert().values(**EVIDENCE))
        nested = await connection.begin_nested()
        try:
            with pytest.raises(IntegrityError):
                await connection.execute(
                    metadata.tables[Document.__tablename__].delete()
                )
        finally:
            await nested.rollback()
        assert await connection.scalar(sa.select(table.c.audio_size)) == 2**31 + 1


@pytest.mark.asyncio
async def test_imported_or_historical_publication_is_not_generation_evidence(generated):
    async with generated() as db:
        default = await publish(db, prepared("Imported sidecar"))
        await ensure_transcript_selection(db, user_id="alice", default=default)
        await db.commit()
        assert await reusable_generated_transcript(db, identity=GENERATION) is None
        assert (
            await selected_transcript(db, user_id="alice", identity=IDENTITY) == default
        )


@pytest.mark.asyncio
async def test_concurrent_identical_evidence_converges_without_selecting(generated):
    candidate = prepared("Server engine exact timed text")
    async with generated() as db:
        document = await persist_transcript_document(db, candidate)
        await db.commit()

    async def writer():
        async with generated() as db:
            await record_generated_transcript(
                db, identity=GENERATION, document=document
            )
            await db.commit()
            return await reusable_generated_transcript(db, identity=GENERATION)

    assert await asyncio.gather(writer(), writer(), writer()) == [document] * 3
    async with generated() as db:
        assert await db.scalar(sa.select(sa.func.count()).select_from(Evidence)) == 1
        assert await selected_transcript(db, user_id="alice", identity=IDENTITY) is None
        first_timestamp = await db.scalar(sa.select(Evidence.created_at))
        await record_generated_transcript(db, identity=GENERATION, document=document)
        await db.commit()
        assert await db.scalar(sa.select(Evidence.created_at)) == first_timestamp


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "changes",
    [
        {"audio_sha256": "c" * 64},
        {"audio_size": 8193},
        {"language": "en"},
        {"generation_profile": "d" * 64},
    ],
)
async def test_incompatible_recording_language_or_generation_policy_is_not_reused(
    generated, changes
):
    async with generated() as db:
        document = await persist_transcript_document(db, prepared())
        await record_generated_transcript(db, identity=GENERATION, document=document)
        await db.commit()
        assert (
            await reusable_generated_transcript(
                db, identity=replace(GENERATION, **changes)
            )
            is None
        )


@pytest.mark.asyncio
async def test_new_evidence_changes_only_future_explicit_reuse_not_retained_choices(
    generated,
):
    async with generated() as db:
        first = await publish(db, prepared("Original generated"))
        for user in ("alice", "bob"):
            await ensure_transcript_selection(db, user_id=user, default=first)
        await record_generated_transcript(
            db, identity=GENERATION, document=first.document
        )
        await db.execute(
            sa.update(Evidence).values(created_at=utc_now() - timedelta(days=1))
        )
        replacement = await persist_transcript_document(
            db, prepared("Forced generation")
        )
        await record_generated_transcript(db, identity=GENERATION, document=replacement)
        await db.commit()
        assert (
            await reusable_generated_transcript(db, identity=GENERATION) == replacement
        )
        assert await db.scalar(sa.select(sa.func.count()).select_from(Evidence)) == 2
        for user in ("alice", "bob"):
            assert (
                await selected_transcript(db, user_id=user, identity=IDENTITY) == first
            )


@pytest.mark.asyncio
async def test_failed_domain_fence_rolls_back_evidence_and_never_hydrates_body(
    generated,
):
    async with generated() as db:
        document = await persist_transcript_document(db, prepared())
        await db.commit()
        await record_generated_transcript(db, identity=GENERATION, document=document)
        assert await reusable_generated_transcript(db, identity=GENERATION) == document
        await db.rollback()
        assert await reusable_generated_transcript(db, identity=GENERATION) is None
        with pytest.raises(TranscriptPublicationError):
            await record_generated_transcript(
                db, identity=GENERATION, document=replace(document, segment_count=9)
            )
        await db.rollback()
        with pytest.raises(TranscriptPublicationError, match="incomplete_publication"):
            await record_generated_transcript(
                db, identity=GENERATION, document=replace(document, id="f" * 64)
            )


@pytest.mark.parametrize(
    "changes",
    [
        {"audio_sha256": "hash-only"},
        {"audio_sha256": "A" * 64},
        {"audio_size": True},
        {"audio_size": 0},
        {"audio_size": 2**63},
        {"language": ""},
        {"language": " en "},
        {"generation_profile": "URL-or-user-config"},
        {"coverage_kind": "clipped"},
    ],
)
def test_generation_identity_rejects_incomplete_or_unsupported_evidence(changes):
    with pytest.raises(TranscriptPublicationError):
        replace(GENERATION, **changes)
