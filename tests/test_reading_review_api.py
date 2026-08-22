from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime, parse_datetime_string, utc_now
from app.models.orm import (
    ContentSource,
    ReadingReviewEvidence,
    ReadingReviewItem,
    ReadingReviewSessionSignal,
    ReviewSchedule,
    ReviewTransition,
    SourceItem,
    SourceItemUnit,
    VocabLearningLog,
)


async def _seed_reading_unit(db_session) -> None:
    source = ContentSource(
        source_id="builtin:reading:review-api",
        source_type="reading",
        title="Reading",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="review-api-book",
        title="Review API Book",
        item_type="book",
        status="active",
        detail_json={},
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:review-api-book:0",
            source_type="epub",
            unit_index=0,
            title="Chapter One",
            progress_unit="sentence",
            progress_total=10,
            content_profile="prose",
            status="active",
            detail_json={},
        )
    )
    await db_session.commit()


@pytest.mark.asyncio
async def test_reading_review_http_flow_is_resumable_and_idempotent(
    client,
    db_session,
):
    await _seed_reading_unit(db_session)

    lookup_response = await client.post(
        "/api/vocabulary/log",
        json={
            "word": "Opaque",
            "source_type": "epub",
            "source_id": "epub:review-api-book:0",
            "sentence_index": 2,
            "context_sentence": "The rule was opaque.",
            "source_title": "Review API Book",
            "chapter_title": "Chapter One",
        },
    )
    assert lookup_response.status_code == 201

    item = await db_session.scalar(select(ReadingReviewItem))
    assert item is not None
    schedule = await db_session.get(ReviewSchedule, item.schedule_id)
    evidence = await db_session.scalar(select(ReadingReviewEvidence))
    assert schedule is not None
    assert evidence is not None
    looked_up_at = parse_datetime_string(lookup_response.json()["last_looked_up_at"])
    assert looked_up_at is not None
    assert ensure_utc_datetime(schedule.due_at) == looked_up_at + timedelta(hours=24)
    assert evidence.normalized_query == "opaque"

    not_due_queue = await client.get("/api/reading-review/queue?limit=20")
    assert not_due_queue.status_code == 200
    assert not_due_queue.json()["due_count"] == 0

    schedule.due_at = utc_now() - timedelta(minutes=1)
    await db_session.commit()
    due_queue = await client.get("/api/reading-review/queue?limit=20")
    assert due_queue.status_code == 200
    assert due_queue.json()["due_count"] == 1
    assert due_queue.json()["items"][0]["unit_source_id"] == ("epub:review-api-book:0")

    first_start = await client.post(
        f"/api/reading-review/items/{item.id}/sessions",
        json={},
    )
    resumed_start = await client.post(
        f"/api/reading-review/items/{item.id}/sessions",
        json={},
    )
    assert first_start.status_code == 200
    assert resumed_start.status_code == 200
    assert first_start.json()["resumed"] is False
    assert first_start.json()["progress"] == {"sentence_index": 2}
    assert first_start.json()["review_targets"] == [
        {
            "query_type": "word",
            "normalized_query": "opaque",
            "sentence_index": 2,
            "sentence_text": "The rule was opaque.",
        }
    ]
    assert first_start.json()["highlight_sentence_indexes"] == [2]
    assert resumed_start.json()["resumed"] is True
    assert resumed_start.json()["progress"] == {"sentence_index": 2}
    assert (
        resumed_start.json()["review_targets"] == first_start.json()["review_targets"]
    )
    assert resumed_start.json()["highlight_sentence_indexes"] == [2]
    assert resumed_start.json()["session_id"] == first_start.json()["session_id"]
    session_id = first_start.json()["session_id"]

    signal_payload = {
        "unit_source_id": "epub:review-api-book:0",
        "sentence_index": 4,
        "sentence_text": "Another opaque rule appeared.",
        "query": "opaque",
        "metadata": {"client": "test"},
    }
    first_signal = await client.post(
        f"/api/reading-review/sessions/{session_id}/signals",
        json=signal_payload,
    )
    duplicate_signal = await client.post(
        f"/api/reading-review/sessions/{session_id}/signals",
        json=signal_payload,
    )
    assert first_signal.status_code == 200
    assert duplicate_signal.status_code == 200
    assert duplicate_signal.json()["signal_key"] == first_signal.json()["signal_key"]
    signal_count = await db_session.scalar(
        select(func.count()).select_from(ReadingReviewSessionSignal)
    )
    assert signal_count == 1

    progress_response = await client.put(
        f"/api/reading-review/sessions/{session_id}/progress",
        json={"progress": {"sentence_index": 6}},
    )
    assert progress_response.status_code == 200
    assert progress_response.json()["progress"] == {"sentence_index": 6}

    first_complete = await client.post(
        f"/api/reading-review/sessions/{session_id}/complete",
        json={},
    )
    duplicate_complete = await client.post(
        f"/api/reading-review/sessions/{session_id}/complete",
        json={},
    )
    assert first_complete.status_code == 200
    assert duplicate_complete.status_code == 200
    assert duplicate_complete.json() == first_complete.json()
    assert first_complete.json()["signal_count"] == 1
    assert first_complete.json()["rating"] == "Hard"
    transition_count = await db_session.scalar(
        select(func.count())
        .select_from(ReviewTransition)
        .where(ReviewTransition.schedule_id == schedule.id)
    )
    assert transition_count == 1


@pytest.mark.asyncio
async def test_vocabulary_log_rolls_back_when_reading_enrollment_fails(
    db_engine,
    monkeypatch,
):
    from app.api.routers.learning import vocabulary as vocabulary_router
    from app.models.learning.vocabulary_schemas import VocabularyLogRequest

    async def fail_reading_enrollment(**_kwargs):
        raise RuntimeError("reading enrollment failed")

    monkeypatch.setattr(
        vocabulary_router,
        "record_ordinary_reading_query",
        fail_reading_enrollment,
    )

    connection = await db_engine.connect()
    if db_engine.url.get_backend_name() == "sqlite":
        await connection.exec_driver_sql("BEGIN")
        outer_transaction = connection.get_transaction()
        assert outer_transaction is not None
    else:
        outer_transaction = await connection.begin()
    db_session = AsyncSession(
        bind=connection,
        expire_on_commit=False,
        join_transaction_mode="create_savepoint",
    )
    try:
        await _seed_reading_unit(db_session)
        with pytest.raises(RuntimeError, match="reading enrollment failed"):
            await vocabulary_router.log_vocabulary_lookup(
                VocabularyLogRequest(
                    word="opaque",
                    source_type="epub",
                    source_id="epub:review-api-book:0",
                    sentence_index=2,
                    context_sentence="The rule was opaque.",
                ),
                db_session,
                "default_user",
            )

        lookup_count = await db_session.scalar(
            select(func.count()).select_from(VocabLearningLog)
        )
        review_count = await db_session.scalar(
            select(func.count()).select_from(ReadingReviewItem)
        )
        assert lookup_count == 0
        assert review_count == 0
    finally:
        await db_session.close()
        await outer_transaction.rollback()
        await connection.close()


@pytest.mark.asyncio
async def test_openapi_exposes_only_the_dedicated_reading_review_api(client):
    response = await client.get("/openapi.json")

    assert response.status_code == 200
    paths = response.json()["paths"]
    assert "/api/reading-review/queue" in paths
    assert "/api/reading-review/sessions/{session_id}/complete" in paths
    assert "/api/content-review/reading/queue" not in paths
    assert (
        "requestBody"
        not in paths["/api/reading-review/sessions/{session_id}/complete"]["post"]
    )
