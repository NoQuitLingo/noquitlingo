from datetime import UTC, datetime, timedelta
from hashlib import sha256

import pytest
from sqlalchemy import func, select

from app.models.orm import VocabLearningLog
from app.services.learning.vocabulary_lookup_service import (
    build_vocabulary_lookup_key,
    record_vocabulary_lookup,
    read_vocabulary_lookup_ranking,
)


def test_lookup_key_v2_hashes_utf8_identity_and_normalized_context():
    digest = build_vocabulary_lookup_key(
        learning_language="en",
        item_type="word",
        canonical_text="café",
        source_type=" Browser_Extension ",
        source_id="https://Example.org/news/?utm_source=x#hash",
        context_sentence="The   CAFÉ opens.  ",
    )
    expected = '["v2","en","word","café","browser_extension","https://example.org/news","the café opens."]'
    assert digest == sha256(expected.encode("utf-8")).hexdigest()


@pytest.mark.asyncio
async def test_ranking_groups_by_stored_identity_not_display_word(db_session):
    for language, word, count in [("en", "Pan", 2), ("en", "PAN", 3), ("es", "pan", 9)]:
        db_session.add(
            VocabLearningLog(
                user_id="rank",
                word=word,
                learning_language=language,
                item_type="word",
                canonical_text="pan",
                lookup_count=count,
                lookup_key=f"{language}:{word}",
                source_type="web",
            )
        )
    await db_session.flush()
    (item,) = await read_vocabulary_lookup_ranking(
        db_session, "rank", learning_language="en", source_id=None, after=None, limit=10
    )
    assert (item.word, item.item_type, item.lookup_count) == ("pan", "word", 5)


@pytest.mark.asyncio
async def test_repeated_lookup_reuses_record_after_duplicate_window(db_session):
    first_at = datetime(2026, 7, 29, 10, 0, tzinfo=UTC)
    payload = {
        "user_id": "lookup-user",
        "learning_language": "en",
        "item_type": "phrase",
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

    row = await db_session.get(VocabLearningLog, first.record_id)
    assert (row.word, row.context_sentence) == (
        payload["word"],
        payload["context_sentence"],
    )
    assert (row.learning_language, row.item_type, row.canonical_text) == (
        "en",
        "phrase",
        "pipe dream",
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
        "learning_language": "en",
        "item_type": "word",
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
async def test_internal_epub_title_hint_is_discarded_and_can_be_backfilled(db_session):
    now = datetime(2026, 8, 27, 10, 0, tzinfo=UTC)
    payload = {
        "db": db_session,
        "user_id": "internal-title-user",
        "learning_language": "en",
        "item_type": "word",
        "word": "odometer",
        "source_type": "epub",
        "source_id": "epub:64d50c7705d006b6@u8:3",
        "context_sentence": "I checked the odometer.",
        "chapter_title": "Chapter Three",
    }

    first = await record_vocabulary_lookup(
        now=now,
        source_title=(
            "local-cache/what-i-talk-about-when-i-talk-about-running-3fb26c13.epub"
        ),
        **payload,
    )

    assert first.source_title is None
    row = await db_session.get(VocabLearningLog, first.record_id)
    assert row.source_title_snapshot is None

    duplicate = await record_vocabulary_lookup(
        now=now + timedelta(seconds=30),
        source_title="What I Talk About When I Talk About Running",
        **payload,
    )

    assert duplicate.source_title == "What I Talk About When I Talk About Running"
    assert duplicate.changed is True
    assert row.source_title_snapshot == "What I Talk About When I Talk About Running"


@pytest.mark.asyncio
async def test_legitimate_epub_title_named_local_cache_is_preserved(db_session):
    result = await record_vocabulary_lookup(
        db=db_session,
        user_id="legitimate-title-user",
        word="cache",
        learning_language="en",
        item_type="word",
        source_type="epub",
        source_id="epub:0123456789abcdef@u8:1",
        context_sentence="The book is titled Local Cache.",
        source_title="Local Cache",
        now=datetime(2026, 8, 27, 10, 10, tzinfo=UTC),
    )

    assert result.source_title == "Local Cache"


@pytest.mark.asyncio
async def test_duplicate_lookup_replaces_existing_internal_epub_title(db_session):
    now = datetime(2026, 8, 27, 10, 20, tzinfo=UTC)
    payload = {
        "db": db_session,
        "user_id": "dirty-title-user",
        "learning_language": "en",
        "item_type": "word",
        "word": "odometer",
        "source_type": "epub",
        "source_id": "epub:64d50c7705d006b6@u8:3",
        "context_sentence": "I checked the odometer.",
        "chapter_title": "Chapter Three",
    }
    first = await record_vocabulary_lookup(
        now=now,
        source_title="Temporary Book Title",
        **payload,
    )
    row = await db_session.get(VocabLearningLog, first.record_id)
    row.source_title_snapshot = (
        "local-cache/what-i-talk-about-when-i-talk-about-running-3fb26c13.epub"
    )
    await db_session.flush()

    duplicate = await record_vocabulary_lookup(
        now=now + timedelta(seconds=30),
        source_title="What I Talk About When I Talk About Running",
        **payload,
    )

    assert duplicate.source_title == "What I Talk About When I Talk About Running"
    assert duplicate.changed is True
    assert row.source_title_snapshot == "What I Talk About When I Talk About Running"


@pytest.mark.asyncio
async def test_lookup_record_identity_keeps_distinct_contexts_and_sources(db_session):
    now = datetime(2026, 7, 29, 11, 0, tzinfo=UTC)
    base = {
        "db": db_session,
        "user_id": "identity-user",
        "learning_language": "en",
        "item_type": "word",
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
