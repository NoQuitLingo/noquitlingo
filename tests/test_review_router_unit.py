from datetime import timedelta

import pytest

from app.api.routers.learning import review as router
from app.core.datetime_utils import utc_now
from app.models.orm import (
    ContentSource,
    ReviewTransition,
    SourceItem,
    SourceItemUnit,
    UserMasteredLexicalItem,
)
from tests.review_test_factory import sentence_review_item


@pytest.mark.asyncio
async def test_queue_random_and_stats_project_mastery_before_limits(db_session):
    now = utc_now()
    db_session.add(
        UserMasteredLexicalItem(
            user_id="u1",
            item_type="word",
            canonical_text="known",
        )
    )
    hidden_lookup = sentence_review_item(
        user_id="u1",
        source_id="manual:hidden",
        sentence_index=0,
        sentence_text="Known.",
        highlighted_items=["known"],
        enrollment_reasons=["lookup"],
        due_at=now - timedelta(days=3),
    )
    persistent_sentence = sentence_review_item(
        user_id="u1",
        source_id="manual:persistent",
        sentence_index=1,
        sentence_text="Known in a difficult sentence.",
        highlighted_items=["known"],
        enrollment_reasons=["explicit_sentence"],
        due_at=now - timedelta(days=2),
    )
    active_lookup = sentence_review_item(
        user_id="u1",
        source_id="manual:active",
        sentence_index=2,
        sentence_text="Fresh.",
        highlighted_items=["fresh"],
        enrollment_reasons=["lookup"],
        due_at=now - timedelta(days=1),
    )
    future_sentence = sentence_review_item(
        user_id="u1",
        source_id="manual:future",
        sentence_index=3,
        sentence_text="Future.",
        enrollment_reasons=["sentence_unclear"],
        due_at=now + timedelta(days=1),
    )
    db_session.add_all(
        [hidden_lookup, persistent_sentence, active_lookup, future_sentence]
    )
    await db_session.flush()
    db_session.add(
        ReviewTransition(
            schedule_id=active_lookup.schedule_id,
            rating="Good",
            answered_at=now - timedelta(days=4),
            rating_mapper_version="sentence-rating-v1",
            scheduler_version="fsrs-v1",
        )
    )
    await db_session.flush()

    queue = await router.get_review_queue(user_id="u1", limit=1, db=db_session)
    assert queue.count == 2
    assert [item.id for item in queue.items] == [persistent_sentence.id]
    assert queue.items[0].highlighted_items == []

    random_items = await router.get_random_review(user_id="u1", limit=20, db=db_session)
    assert random_items.count == 3
    assert hidden_lookup.id not in {item.id for item in random_items.items}

    stats = await router.get_review_stats(user_id="u1", db=db_session)
    assert stats == {"total_items": 3, "due_items": 2, "total_reviews": 1}


@pytest.mark.asyncio
async def test_review_queue_hides_items_without_active_source_unit(db_session):
    now = utc_now()
    source = ContentSource(
        source_id="local-book:test",
        source_type="epub",
        title="Test Book",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    source_item = SourceItem(
        source_db_id=source.id,
        item_id="book",
        title="Test Book",
        cover_url="/api/content/asset?source_id=local-book:book:0&path=cover",
        item_type="book",
        detail_json={
            "local_book_id": "book",
            "cover": {
                "thumbnail_asset_key": "local-book/book/v1-thumb.webp",
                "version": "v1",
            },
        },
        status="active",
    )
    db_session.add(source_item)
    await db_session.flush()
    db_session.add(
        SourceItemUnit(
            source_item_id=source_item.id,
            source_id="epub:book:0",
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=3,
            status="active",
        )
    )
    db_session.add_all(
        [
            sentence_review_item(
                user_id="u1",
                source_id="epub:book:0",
                sentence_index=0,
                sentence_text="Visible sentence.",
                due_at=now,
            ),
            sentence_review_item(
                user_id="u1",
                source_id="epub:missing:0",
                sentence_index=0,
                sentence_text="Stale sentence.",
                due_at=now,
            ),
        ]
    )
    await db_session.flush()

    queue = await router.get_review_queue(user_id="u1", limit=20, db=db_session)

    assert queue.count == 1
    assert [item.source_id for item in queue.items] == ["epub:book:0"]
    assert queue.items[0].source_title == "Test Book"
    assert queue.items[0].chapter_title == "Chapter 1"
    assert (
        queue.items[0].cover_url
        == "/api/content/asset?source_id=local-book:book:0&path=cover-large&v=v1"
    )
