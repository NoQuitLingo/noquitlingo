from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import func, select

from app.models.orm import ReadingReviewTarget, ReviewSchedule, UserMasteredLexicalItem
from app.services.learning import reading_target_review_service as targets
from tests.review_test_factory import readable_review_source

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_lexical_mastery_http_api_is_canonical_and_idempotent(
    client,
    db_session,
):
    first_response = await client.put(
        "/api/vocabulary/mastery",
        json={
            "learning_language": "en",
            "item_type": "phrase",
            "text": "  ＤＯＮ’T\u00a0STOP  ",
            "mastered": True,
        },
    )
    assert first_response.status_code == 200
    assert first_response.json() == {
        "operation_id": None,
        "learning_language": "en",
        "canonical_text": "don't stop",
        "item_type": "phrase",
        "mastered": True,
    }

    repeated_response = await client.put(
        "/api/vocabulary/mastery",
        json={
            "learning_language": "en",
            "item_type": "phrase",
            "text": "DON'T\tSTOP",
            "mastered": True,
        },
    )
    assert repeated_response.status_code == 200
    assert repeated_response.json() == first_response.json()

    row_count = await db_session.scalar(
        select(func.count())
        .select_from(UserMasteredLexicalItem)
        .where(
            UserMasteredLexicalItem.user_id == "default_user",
            UserMasteredLexicalItem.item_type == "phrase",
            UserMasteredLexicalItem.canonical_text == "don't stop",
        )
    )
    assert row_count == 1

    removed_response = await client.put(
        "/api/vocabulary/mastery",
        json={
            "learning_language": "en",
            "item_type": "phrase",
            "text": "don't stop",
            "mastered": False,
        },
    )
    assert removed_response.status_code == 200
    assert removed_response.json()["mastered"] is False

    repeated_remove_response = await client.put(
        "/api/vocabulary/mastery",
        json={
            "learning_language": "en",
            "item_type": "phrase",
            "text": "don't stop",
            "mastered": False,
        },
    )
    assert repeated_remove_response.status_code == 200
    assert repeated_remove_response.json() == removed_response.json()

    remaining_count = await db_session.scalar(
        select(func.count()).select_from(UserMasteredLexicalItem)
    )
    assert remaining_count == 0


@pytest.mark.asyncio
async def test_add_to_review_restores_only_the_exact_reading_target(
    client, db_session, monkeypatch
):
    source_id = "epub:fixture:0"
    await readable_review_source(db_session, source_id=source_id)
    enrolled = datetime(2026, 1, 1, tzinfo=UTC)
    history = enrolled + timedelta(days=2)
    sentence = "The lantern stands on the terrace."
    first, second = [
        await targets.enroll_target(
            learning_language="en",
            db=db_session,
            user_id="default_user",
            source_id=source_id,
            sentence_index=index,
            sentence_text=text,
            kind="word",
            text="terrace",
            enrolled_at=enrolled,
        )
        for index, text in ((4, sentence), (5, "The terrace is quiet."))
    ]
    selected = await db_session.get(ReviewSchedule, first.schedule_id)
    other = await db_session.get(ReviewSchedule, second.schedule_id)
    selected.fsrs_state = "review"
    selected.fsrs_step = None
    selected.fsrs_stability = 8.25
    selected.last_review_at = history
    await db_session.commit()
    path = "/api/vocabulary/mastery"
    assert (
        await client.put(
            path,
            json={
                "learning_language": "en",
                "item_type": "word",
                "text": "terrace",
                "mastered": True,
            },
        )
    ).status_code == 200
    reading_target = {
        "source_id": source_id,
        "content_revision": "a" * 64,
        "sentence_index": 4,
        "sentence_text": sentence,
    }
    payload = {
        "learning_language": "en",
        "item_type": "word",
        "text": "Terrace",
        "mastered": False,
        "reading_target": reading_target,
    }
    for stale in (
        {"content_revision": "z" * 64},
        {"sentence_text": "A different terrace."},
    ):
        response = await client.put(
            path, json={**payload, "reading_target": {**reading_target, **stale}}
        )
        assert response.status_code == 200
        await db_session.refresh(selected)
        assert selected.status == "paused"

    now = enrolled + timedelta(days=5)
    monkeypatch.setattr(targets, "utc_now", lambda: now)
    operation = {**payload, "operation_id": str(uuid4())}
    response = await client.put(path, json=operation)
    assert response.status_code == 200
    assert response.json()["mastered"] is False
    await db_session.refresh(selected)
    await db_session.refresh(other)
    assert (selected.status, selected.due_at) == ("active", now + timedelta(days=1))
    assert (selected.fsrs_state, selected.fsrs_stability, selected.last_review_at) == (
        "review",
        8.25,
        history,
    )
    assert (other.status, other.due_at) == ("paused", enrolled + timedelta(days=1))
    assert (
        await db_session.scalar(select(func.count()).select_from(ReadingReviewTarget))
        == 2
    )

    monkeypatch.setattr(targets, "utc_now", lambda: now + timedelta(hours=1))
    assert (await client.put(path, json=operation)).json() == response.json()
    assert response.json()["operation_id"] == operation["operation_id"]
    assert (await client.put(path, json=payload)).json() == {
        **response.json(),
        "operation_id": None,
    }
    await db_session.refresh(selected)
    assert selected.due_at == now + timedelta(days=1)


@pytest.mark.asyncio
async def test_lexical_mastery_http_api_rejects_empty_canonical_text(client):
    response = await client.put(
        "/api/vocabulary/mastery",
        json={
            "learning_language": "en",
            "item_type": "word",
            "text": "\u2003\u00a0",
            "mastered": True,
        },
    )

    assert response.status_code == 422
    error = response.json()
    assert error["error"] == "request.validation"
    assert error["message"] == "Request validation failed."
    assert "Lexical item text must not be empty" not in response.text
