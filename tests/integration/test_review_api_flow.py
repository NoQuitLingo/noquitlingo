from __future__ import annotations

from datetime import datetime, timedelta

import pytest
from sqlalchemy import select

from app.core.datetime_utils import utc_now
from app.database.performance_aggregations import (
    fetch_daily_study_data,
    fetch_overall_totals,
)
from app.models.learning.reading_target_review_orm import ReadingReviewTarget
from app.models.orm import ReviewSchedule, UserActionEvent, UserMasteredLexicalItem
from tests.review_test_factory import readable_review_source

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_review_time_keeps_unmigrated_history_without_double_counting_copies(
    db_session,
):
    occurred_at = utc_now() - timedelta(minutes=1)

    def event(
        *,
        content_id: str,
        action: str,
        source: str,
        duration_ms: int,
        dedupe_key: str,
    ) -> UserActionEvent:
        return UserActionEvent(
            user_id="default_user",
            event_name="review_submit",
            module="review",
            action=action,
            source=source,
            source_type="review",
            content_id=content_id,
            duration_ms=duration_ms,
            dedupe_key=dedupe_key,
            attributes={},
            occurred_at=occurred_at,
            received_at=occurred_at,
        )

    db_session.add_all(
        [
            event(
                content_id="with-copy",
                action="rate",
                source="web",
                duration_ms=1_100,
                dedupe_key="legacy-with-copy",
            ),
            event(
                content_id="with-copy",
                action="rate",
                source="sentence-review-migration",
                duration_ms=1_100,
                dedupe_key="migration-copy",
            ),
            event(
                content_id="legacy-only",
                action="rate",
                source="web",
                duration_ms=2_200,
                dedupe_key="legacy-only",
            ),
            event(
                content_id="new-answer",
                action="remembered",
                source="web",
                duration_ms=3_300,
                dedupe_key="new-answer",
            ),
            UserActionEvent(
                user_id="default_user",
                event_name="review_active_delta",
                event_version=2,
                module="review",
                action="active_delta",
                source="web",
                source_type="review",
                content_id="active-item",
                session_id="review-session-1",
                duration_ms=4_400,
                client_event_id="review-active-v2:review-session-1:1",
                dedupe_key="review-active-v2:review-session-1:1",
                attributes={
                    "sequence": 1,
                    "timing_authority": "review_active_v2",
                },
                occurred_at=occurred_at,
                received_at=occurred_at,
            ),
            UserActionEvent(
                user_id="default_user",
                event_name="review_active_delta",
                event_version=2,
                module="review",
                action="active_delta",
                source="mobile",
                source_type="review",
                source_id="epub:article:1",
                content_id="article-item",
                session_id="review-session-article",
                duration_ms=2_500,
                client_event_id="review-active-v2:review-session-article:1",
                dedupe_key="review-active-v2:review-session-article:1",
                attributes={
                    "sequence": 1,
                    "review_kind": "article",
                    "review_session_id": "article-domain-session-1",
                    "source_type": "epub",
                    "source_id": "epub:article:1",
                    "timing_authority": "review_active_v2",
                },
                occurred_at=occurred_at,
                received_at=occurred_at,
            ),
            UserActionEvent(
                user_id="default_user",
                event_name="review_submit",
                event_version=2,
                module="review",
                action="remembered",
                source="web",
                source_type="review",
                content_id="active-item",
                duration_ms=None,
                dedupe_key="new-answer-with-active-authority",
                attributes={"timing_authority": "review_active_v2"},
                occurred_at=occurred_at,
                received_at=occurred_at,
            ),
        ]
    )
    await db_session.flush()

    totals = await fetch_overall_totals(
        db_session,
        cutoff=occurred_at - timedelta(minutes=1),
        user_id="default_user",
    )

    assert totals["sentence_review_seconds"] == 11
    assert totals["article_review_seconds"] == 2
    assert totals["review_seconds"] == 13

    daily = await fetch_daily_study_data(
        db_session,
        cutoff=occurred_at - timedelta(minutes=1),
        user_id="default_user",
        timezone="UTC",
    )
    review_day = next(
        row for row in daily["daily"] if row["date"] == occurred_at.date().isoformat()
    )
    assert review_day["sentence_review"] == 11
    assert review_day["article_review"] == 2
    assert review_day["review"] == 13


@pytest.mark.asyncio
async def test_review_active_delta_ingest_is_idempotent_and_bounded(
    client,
    db_session,
):
    occurred_at = utc_now()
    event = {
        "event_name": "review_active_delta",
        "event_version": 2,
        "module": "review",
        "action": "active_delta",
        "source": "web",
        "source_type": "review",
        "content_id": "101",
        "session_id": "review-session-ingest",
        "duration_ms": 5_000,
        "client_event_id": "review-active-v2:review-session-ingest:1",
        "dedupe_key": "review-active-v2:review-session-ingest:1",
        "attributes": {
            "sequence": 1,
            "review_mode": "due",
            "flush_reason": "heartbeat",
            "foreground": True,
            "idle": False,
            "timing_authority": "review_active_v2",
        },
        "occurred_at": occurred_at.isoformat(),
    }

    first = await client.post("/api/analytics/events/batch", json={"events": [event]})
    retry = await client.post("/api/analytics/events/batch", json={"events": [event]})
    invalid = await client.post(
        "/api/analytics/events/batch",
        json={"events": [{**event, "duration_ms": 60_001}]},
    )

    assert first.status_code == 200
    assert first.json() == {
        "accepted": 1,
        "deduped": 0,
        "rejected": 0,
        "errors": [],
    }
    assert retry.status_code == 200
    assert retry.json()["accepted"] == 0
    assert retry.json()["deduped"] == 1
    assert invalid.status_code == 200
    assert invalid.json()["rejected"] == 1

    rows = list(
        (
            await db_session.scalars(
                select(UserActionEvent).where(
                    UserActionEvent.user_id == "default_user",
                    UserActionEvent.event_name == "review_active_delta",
                    UserActionEvent.session_id == "review-session-ingest",
                )
            )
        ).all()
    )
    assert len(rows) == 1
    assert rows[0].duration_ms == 5_000


@pytest.mark.asyncio
async def test_review_create_exposes_sentence_and_word_targets(client, db_session):
    await readable_review_source(
        db_session,
        source_id="plain_text:integration-review:0",
        source_type="plain_text",
    )
    create_response = await client.post(
        "/api/review/create",
        json={
            "learning_language": "en",
            "source_id": "plain_text:integration-review:0",
            "sentence_index": 0,
            "sentence_text": "Integration tests protect review behavior.",
            "highlighted_items": ["protect"],
            "difficulty_type": "vocabulary",
            "enrollment_reason": "explicit_sentence",
        },
    )
    assert create_response.status_code == 200
    created = create_response.json()
    targets = (await db_session.scalars(select(ReadingReviewTarget))).all()
    assert {(item.kind, item.lexical_key) for item in targets} == {
        ("sentence", ""),
        ("word", "protect"),
    }
    item = next(item for item in targets if item.id == created["id"])
    schedule = await db_session.get(ReviewSchedule, item.schedule_id)
    assert schedule.due_at == datetime.fromisoformat(created["due_at"])

    uri = "/api/review-workspace/tasks?category=reading&limit=10"
    not_due = await client.get(uri)
    assert not_due.status_code == 200
    assert not_due.json()["items"] == []
    schedule.due_at = utc_now() - timedelta(minutes=1)
    await db_session.flush()

    due = await client.get(uri)
    assert due.status_code == 200
    assert [task["item_id"] for task in due.json()["items"]] == [item.id]
    prepared = await client.get(f"/api/learning/local/prepare/reading-target/{item.id}")
    assert prepared.status_code == 200
    assert prepared.json()["data"]["eligible"] is True
    target = prepared.json()["data"]["target"]
    assert (target["source_id"], target["source_type"]) == (
        "plain_text:integration-review:0",
        "plain_text",
    )


@pytest.mark.asyncio
async def test_duplicate_review_create_keeps_existing_target_and_adds_new_one(
    client, db_session
):
    await readable_review_source(
        db_session,
        source_id="plain_text:integration-review-merge:0",
        source_type="plain_text",
    )
    first_response = await client.post(
        "/api/review/create",
        json={
            "learning_language": "en",
            "source_id": "plain_text:integration-review-merge:0",
            "sentence_index": 7,
            "sentence_text": "Review tests protect this behavior.",
            "highlighted_items": ["Protect", " protect "],
            "difficulty_type": "vocabulary",
            "enrollment_reason": "lookup",
        },
    )
    assert first_response.status_code == 200
    item_id = first_response.json()["id"]

    duplicate_response = await client.post(
        "/api/review/create",
        json={
            "learning_language": "en",
            "source_id": "plain_text:integration-review-merge:0",
            "sentence_index": 7,
            "sentence_text": "Review tests protect this behavior.",
            "highlighted_items": ["behavior", "protect"],
            "difficulty_type": "vocabulary",
            "enrollment_reason": "lookup",
        },
    )
    assert duplicate_response.status_code == 200
    targets = (await db_session.scalars(select(ReadingReviewTarget))).all()
    by_text = {target.lexical_key: target for target in targets}
    assert set(by_text) == {"protect", "behavior"}
    assert len({target.schedule_id for target in targets}) == 2
    assert by_text["protect"].id == item_id
    schedule = await db_session.get(ReviewSchedule, by_text["protect"].schedule_id)
    assert schedule.due_at == datetime.fromisoformat(first_response.json()["due_at"])


@pytest.mark.asyncio
async def test_sentence_study_evidence_enrolls_before_the_sentence_is_completed(
    client,
    db_session,
):
    await readable_review_source(db_session, source_id="epub:sentence-study-evidence:0")
    first_response = await client.post(
        "/api/sentence-study/review-evidence",
        json={
            "learning_language": "en",
            "source_id": "epub:sentence-study-evidence:0",
            "sentence_index": 2,
            "sentence_text": "The learner requests help before moving on.",
            "reason": "lookup",
            "highlighted_items": ["requests"],
            "difficulty_type": "vocabulary",
        },
    )
    assert first_response.status_code == 200
    word_id = first_response.json()["id"]

    second_response = await client.post(
        "/api/sentence-study/review-evidence",
        json={
            "learning_language": "en",
            "source_id": "epub:sentence-study-evidence:0",
            "sentence_index": 2,
            "sentence_text": "The learner requests help before moving on.",
            "reason": "sentence_unclear",
            "highlighted_items": [],
            "difficulty_type": "meaning",
        },
    )

    assert second_response.status_code == 200
    sentence_id = second_response.json()["id"]
    targets = (await db_session.scalars(select(ReadingReviewTarget))).all()
    assert {(target.id, target.kind, target.lexical_key) for target in targets} == {
        (word_id, "word", "requests"),
        (sentence_id, "sentence", ""),
    }
    assert len({target.schedule_id for target in targets}) == 2


@pytest.mark.asyncio
async def test_mastered_target_is_excluded_from_due_workspace(client, db_session):
    await readable_review_source(
        db_session,
        source_id="plain_text:integration-review-mastered:0",
        source_type="plain_text",
    )
    db_session.add(
        UserMasteredLexicalItem(
            user_id="default_user",
            item_type="word",
            canonical_text="known",
        )
    )
    await db_session.flush()

    create_response = await client.post(
        "/api/review/create",
        json={
            "learning_language": "en",
            "source_id": "plain_text:integration-review-mastered:0",
            "sentence_index": 3,
            "sentence_text": "Known and fresh words occur together.",
            "highlighted_items": ["known", "fresh"],
            "difficulty_type": "vocabulary",
            "enrollment_reason": "lookup",
        },
    )
    assert create_response.status_code == 200
    targets = (await db_session.scalars(select(ReadingReviewTarget))).all()
    for target in targets:
        schedule = await db_session.get(ReviewSchedule, target.schedule_id)
        schedule.due_at = utc_now() - timedelta(minutes=1)
    await db_session.flush()

    due = await client.get("/api/review-workspace/tasks?category=reading&limit=20")
    assert due.status_code == 200
    assert [task["item_id"] for task in due.json()["items"]] == [
        next(target.id for target in targets if target.lexical_key == "fresh")
    ]


@pytest.mark.asyncio
async def test_complete_review_no_longer_accepts_legacy_sentence_actions(client):
    response = await client.post(
        "/api/review/complete", json={"item_id": 1, "action": "remembered"}
    )
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_create_review_rejects_synthetic_negative_locator(client):
    response = await client.post(
        "/api/review/create",
        json={
            "learning_language": "en",
            "source_id": "manual:synthetic",
            "sentence_index": -1,
            "sentence_text": "A word lookup is not a sentence locator.",
            "highlighted_items": ["lookup"],
            "difficulty_type": "vocabulary",
            "enrollment_reason": "lookup",
        },
    )

    assert response.status_code == 422
