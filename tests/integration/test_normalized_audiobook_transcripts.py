# ruff: noqa: F811 -- shared isolated SQLite/PostgreSQL fixture owner
"""Immutable normalized bindings and private compare-and-set choices on real SQL."""

import asyncio
from dataclasses import replace
import gc
import weakref

import pytest
import pytest_asyncio
from sqlalchemy import event, func, select, update

from app.models.content.audiobook_orm import AudiobookPreparedTranscript as Publication
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument as Document,
    AudiobookTranscriptSelection as Selection,
)
from app.models.content.audiobook_transcript_schemas import AudiobookTranscriptSegment
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptIdentity,
    TranscriptPublicationError,
    ensure_transcript_selection,
    persist_transcript_document,
    publish_normalized_transcript,
    replace_transcript_selection,
    selected_transcript,
)
from app.services.content.audiobook.transcript_document import (
    prepare_transcript_document,
)
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration

IDENTITY = TranscriptIdentity("managed-book", "stable-chapter", "a" * 64)


@pytest_asyncio.fixture(loop_scope="function")
async def transcripts(library_database):
    engine, sessions = library_database
    async with engine.begin() as connection:
        for model in (Document, Publication, Selection):
            await connection.run_sync(model.__table__.create)

    def no_body_hydration(_connection, _cursor, statement, *_args):
        if statement.lstrip().upper().startswith("SELECT"):
            assert "content_json" not in statement
            assert "storage_key" not in statement

    event.listen(engine.sync_engine, "before_cursor_execute", no_body_hydration)
    try:
        yield sessions
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", no_body_hydration)


def prepared(text="First", *, empty=False):
    return prepare_transcript_document(
        []
        if empty
        else [AudiobookTranscriptSegment(text=text, start_time=7.0, end_time=2.0)]
    )


async def publish(db, candidate, *, identity=IDENTITY, language="und"):
    document = await persist_transcript_document(db, candidate)
    return await publish_normalized_transcript(
        db, identity=identity, language=language, document=document
    )


async def counts(db):
    return tuple(
        [
            await db.scalar(select(func.count()).select_from(model))
            for model in (Document, Publication, Selection)
        ]
    )


@pytest.mark.asyncio
async def test_concurrent_equal_publication_and_same_account_initialization_converge(
    transcripts,
):
    candidate = prepared()

    async def writer():
        async with transcripts() as db:
            publication = await publish(db, candidate)
            chosen = await ensure_transcript_selection(
                db, user_id="alice", default=publication
            )
            await db.commit()
            return chosen

    results = await asyncio.gather(writer(), writer(), writer())
    assert results[0] == results[1] == results[2]
    assert results[0].document.id == candidate.id
    async with transcripts() as db:
        assert await counts(db) == (1, 1, 1)
        assert await selected_transcript(db, user_id="bob", identity=IDENTITY) is None


@pytest.mark.asyncio
async def test_regeneration_only_changes_requester_and_reinclude_never_resets_choice(
    transcripts,
):
    original, regenerated = prepared(), prepared("Replacement")
    async with transcripts() as db:
        default = await publish(db, original)
        for user in ("alice", "bob"):
            assert (
                await ensure_transcript_selection(db, user_id=user, default=default)
                == default
            )
        await db.commit()
    async with transcripts() as db:
        replacement = await publish(db, regenerated, language="en")
        assert (
            await selected_transcript(db, user_id="alice", identity=IDENTITY) == default
        )
        await replace_transcript_selection(
            db,
            user_id="alice",
            publication=replacement,
            expected_publication_id=default.id,
        )
        await db.commit()
    async with transcripts() as db:
        for user, expected in (
            ("alice", replacement),
            ("bob", default),
            ("new-subscriber", default),
        ):
            # Inclusion and the first admitted read supply the FIXED imported
            # default; publishing a newer generated result never changes it.
            assert (
                await ensure_transcript_selection(db, user_id=user, default=default)
                == expected
            )
        await db.commit()
        assert await counts(db) == (2, 2, 3)


@pytest.mark.asyncio
async def test_chapters_and_books_share_only_document_bytes_not_publication_scope(
    transcripts,
):
    candidate = prepared()
    identities = [
        IDENTITY,
        replace(IDENTITY, track_id="another-m4b-chapter"),
        replace(IDENTITY, book_id="another-book"),
        replace(IDENTITY, source_revision="b" * 64),
    ]
    async with transcripts() as db:
        publications = [
            await publish(db, candidate, identity=identity) for identity in identities
        ]
        for publication in publications:
            await ensure_transcript_selection(db, user_id="alice", default=publication)
        await db.commit()
        assert await counts(db) == (1, 4, 4)
        assert len({publication.id for publication in publications}) == 4
        assert {publication.document.id for publication in publications} == {
            candidate.id
        }
        for identity, expected in zip(identities, publications, strict=True):
            assert (
                await selected_transcript(db, user_id="alice", identity=identity)
                == expected
            )


@pytest.mark.asyncio
async def test_competing_completions_use_selection_basis_not_last_writer_wins(
    transcripts,
):
    original, second, third = (
        prepared(value) for value in ("Original", "Second", "Third")
    )
    async with transcripts() as db:
        default = await publish(db, original)
        alternatives = [await publish(db, candidate) for candidate in (second, third)]
        await ensure_transcript_selection(db, user_id="alice", default=default)
        await db.commit()

    async def complete(publication):
        async with transcripts() as db:
            result = await replace_transcript_selection(
                db,
                user_id="alice",
                publication=publication,
                expected_publication_id=default.id,
            )
            await db.commit()
            return result

    outcomes = await asyncio.gather(
        *(complete(value) for value in alternatives), return_exceptions=True
    )
    failures = [
        result for result in outcomes if isinstance(result, TranscriptPublicationError)
    ]
    assert len(failures) == 1
    assert failures[0].code == "audiobook.transcript.selection_changed"
    winner = next(
        result for result in outcomes if not isinstance(result, BaseException)
    )
    async with transcripts() as db:
        assert (
            await selected_transcript(db, user_id="alice", identity=IDENTITY) == winner
        )
        before = (await db.execute(select(Selection.updated_at))).scalar_one()
        # A late duplicate completion is idempotent even after its basis changed.
        assert (
            await replace_transcript_selection(
                db,
                user_id="alice",
                publication=winner,
                expected_publication_id=default.id,
            )
            == winner
        )
        await db.commit()
        assert (await db.execute(select(Selection.updated_at))).scalar_one() == before


@pytest.mark.asyncio
async def test_initial_choice_conflict_and_stale_removed_choice_are_not_overwritten(
    transcripts,
):
    async with transcripts() as db:
        first = await publish(db, prepared("First"))
        replacement = await publish(db, prepared("Second"))
        await replace_transcript_selection(
            db, user_id="alice", publication=first, expected_publication_id=None
        )
        await db.commit()
    for expected in (None, "missing-basis"):
        async with transcripts() as db:
            with pytest.raises(TranscriptPublicationError, match="selection_changed"):
                await replace_transcript_selection(
                    db,
                    user_id="alice",
                    publication=replacement,
                    expected_publication_id=expected,
                )
            await db.rollback()
    async with transcripts() as db:
        with pytest.raises(TranscriptPublicationError, match="selection_changed"):
            await replace_transcript_selection(
                db,
                user_id="bob",
                publication=replacement,
                expected_publication_id=first.id,
            )
        await db.rollback()
        assert (
            await selected_transcript(db, user_id="alice", identity=IDENTITY) == first
        )
        assert await selected_transcript(db, user_id="bob", identity=IDENTITY) is None


@pytest.mark.asyncio
async def test_caller_rollback_covers_documents_bindings_and_choices(transcripts):
    async with transcripts() as db:
        publication = await publish(db, prepared())
        await ensure_transcript_selection(db, user_id="alice", default=publication)
        assert await counts(db) == (1, 1, 1)
        await db.rollback()
    async with transcripts() as db:
        assert await counts(db) == (0, 0, 0)


@pytest.mark.asyncio
async def test_empty_imported_document_is_a_present_publication_not_missing(
    transcripts,
):
    async with transcripts() as db:
        publication = await publish(db, prepared(empty=True))
        assert publication.document.segment_count == 0
        assert publication.transcript_revision != "missing"
        await ensure_transcript_selection(db, user_id="alice", default=publication)
        await db.commit()
        assert (
            await selected_transcript(db, user_id="alice", identity=IDENTITY)
            == publication
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "mutation",
    ["document_count", "publication_count", "legacy_binding", "forged_scope"],
)
async def test_inconsistent_existing_data_never_becomes_a_new_default(
    transcripts, mutation
):
    candidate = prepared()
    async with transcripts() as db:
        publication = await publish(db, candidate)
        await ensure_transcript_selection(db, user_id="alice", default=publication)
        if mutation == "document_count":
            await db.execute(update(Document).values(segment_count=2))
        elif mutation == "publication_count":
            await db.execute(update(Publication).values(segment_count=2))
        elif mutation == "legacy_binding":
            await db.execute(
                update(Publication).values(
                    document_id=None, storage_key="private/old.srt"
                )
            )
        await db.commit()
    async with transcripts() as db:
        with pytest.raises(TranscriptPublicationError):
            if mutation == "forged_scope":
                forged = replace(
                    publication, identity=replace(IDENTITY, book_id="not-this-book")
                )
                await ensure_transcript_selection(db, user_id="bob", default=forged)
            else:
                await publish(db, candidate)
        await db.rollback()
        if mutation != "forged_scope":
            with pytest.raises(TranscriptPublicationError):
                await selected_transcript(db, user_id="alice", identity=IDENTITY)
        assert await db.scalar(select(func.count()).select_from(Selection)) == 1


@pytest.mark.asyncio
async def test_completed_insert_does_not_pin_candidate_in_compiled_statement_cache(
    transcripts,
):
    class TrackedText(str):
        pass

    candidate = prepared()
    body = TrackedText(candidate.content_json)
    retained = weakref.ref(body)
    candidate = replace(candidate, content_json=body)
    async with transcripts() as db:
        await persist_transcript_document(db, candidate)
        await db.commit()
    candidate = body = None
    gc.collect()
    assert retained() is None, "SQL compilation retained the retired transcript payload"


@pytest.mark.asyncio
async def test_converted_history_may_keep_its_original_public_revision(transcripts):
    async with transcripts() as db:
        publication = await publish(db, prepared())
        await ensure_transcript_selection(db, user_id="alice", default=publication)
        # An explicit historical conversion keeps a known revision while binding
        # its exact normalized document; ordinary runtime publication never edits it.
        await db.execute(update(Publication).values(transcript_revision="f" * 64))
        await db.commit()
        selected = await selected_transcript(db, user_id="alice", identity=IDENTITY)
        assert selected.transcript_revision == "f" * 64
        assert selected.document == publication.document
