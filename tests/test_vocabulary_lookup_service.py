from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select

from app.models.orm import VocabLearningLog
from app.services.learning.vocabulary_lookup_service import record_vocabulary_lookup


@pytest.mark.asyncio
async def test_repeated_lookup_reuses_record_after_duplicate_window(db_session):
    first_at = datetime(2026, 7, 29, 10, 0, tzinfo=UTC)
    payload = {
        "user_id": "lookup-user",
        "word": " Pipe   Dream ",
        "source_type": "podcast",
        "source_id": "podcast:22318:467",
        "context_sentence": " Maybe this is just a pipe dream. ",
        "source_title": "Episode 1100",
    }

    first = await record_vocabulary_lookup(db=db_session, now=first_at, **payload)
    duplicate = await record_vocabulary_lookup(
        db=db_session,
        now=first_at + timedelta(seconds=59),
        **payload,
    )
    repeated = await record_vocabulary_lookup(
        db=db_session,
        now=first_at + timedelta(seconds=60),
        **payload,
    )

    assert first.status == "logged"
    assert duplicate.status == "duplicate_skipped"
    assert repeated.status == "repeat_recorded"
    assert first.record_id == duplicate.record_id == repeated.record_id
    assert first.lookup_count == 1
    assert duplicate.lookup_count == 1
    assert repeated.lookup_count == 2
    assert repeated.first_looked_up_at == first_at
    assert repeated.last_looked_up_at == first_at + timedelta(seconds=60)

    row_count = await db_session.scalar(
        select(func.count(VocabLearningLog.id)).where(
            VocabLearningLog.user_id == payload["user_id"]
        )
    )
    assert row_count == 1


@pytest.mark.asyncio
async def test_duplicate_lookup_backfills_missing_titles(db_session):
    now = datetime(2026, 7, 29, 10, 30, tzinfo=UTC)
    payload = {
        "db": db_session,
        "user_id": "title-user",
        "word": "resilient",
        "source_type": "epub",
        "source_id": "epub:0123456789abcdef@u5:1",
        "context_sentence": "A resilient system recovers.",
    }

    first = await record_vocabulary_lookup(now=now, **payload)
    duplicate = await record_vocabulary_lookup(
        now=now + timedelta(seconds=30),
        source_title="Example Book",
        chapter_title="Chapter One",
        **payload,
    )

    assert first.lookup_count == duplicate.lookup_count == 1
    assert duplicate.status == "duplicate_skipped"
    assert duplicate.changed is True

    row = await db_session.get(VocabLearningLog, first.record_id)
    assert row.source_title_snapshot == "Example Book"
    assert row.chapter_title_snapshot == "Chapter One"


@pytest.mark.asyncio
async def test_lookup_record_identity_keeps_distinct_contexts_and_sources(db_session):
    now = datetime(2026, 7, 29, 11, 0, tzinfo=UTC)
    base = {
        "db": db_session,
        "user_id": "identity-user",
        "word": "resilient",
        "source_type": "browser_extension",
        "source_title": "Example",
        "now": now,
    }

    first = await record_vocabulary_lookup(
        **base,
        source_id="https://example.com/article?utm_source=test#part",
        context_sentence="A resilient system recovers.",
    )
    canonical_url_repeat = await record_vocabulary_lookup(
        **{**base, "now": now + timedelta(seconds=60)},
        source_id="https://example.com/article/",
        context_sentence="A  resilient system recovers.",
    )
    different_context = await record_vocabulary_lookup(
        **base,
        source_id="https://example.com/article/",
        context_sentence="Resilient people recover.",
    )
    different_source = await record_vocabulary_lookup(
        **base,
        source_id="https://example.com/other",
        context_sentence="A resilient system recovers.",
    )

    assert canonical_url_repeat.record_id == first.record_id
    assert canonical_url_repeat.status == "repeat_recorded"
    assert different_context.record_id != first.record_id
    assert different_source.record_id != first.record_id

    row_count = await db_session.scalar(
        select(func.count(VocabLearningLog.id)).where(
            VocabLearningLog.user_id == base["user_id"]
        )
    )
    assert row_count == 3
