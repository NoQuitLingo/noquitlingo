from datetime import timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select

from app.core.datetime_utils import utc_now
from app.models.orm import ReviewTransition
from app.services.learning.review_command_service import enroll_sentence_review_item
from tests.review_test_factory import readable_review_source


@pytest.mark.asyncio
async def test_sentence_review_api_answers_and_corrects_the_same_transition(
    client: AsyncClient,
    db_session,
):
    item = await enroll_sentence_review_item(
        db=db_session,
        user_id="default_user",
        source_id="test:sentence-review",
        sentence_index=0,
        sentence_text="Test sentence.",
        highlighted_items=["test"],
        difficulty_type="vocabulary",
        enrollment_reasons=["explicit_sentence"],
        enrolled_at=utc_now() - timedelta(days=2),
    )
    await db_session.commit()

    completed = await client.post(
        "/api/review/complete",
        json={"item_id": item.id, "action": "remembered"},
    )
    assert completed.status_code == 200
    completed_body = completed.json()
    assert completed_body["item_id"] == item.id
    assert completed_body["rating"] == "Good"
    assert completed_body["transition_id"] > 0
    assert completed_body["next_due_at"]

    corrected = await client.post(
        "/api/review/correct",
        json={
            "item_id": item.id,
            "transition_id": completed_body["transition_id"],
            "action": "easy",
        },
    )
    assert corrected.status_code == 200
    corrected_body = corrected.json()
    assert corrected_body["transition_id"] == completed_body["transition_id"]
    assert corrected_body["rating"] == "Easy"

    transition_count = await db_session.scalar(
        select(func.count()).select_from(ReviewTransition)
    )
    assert transition_count == 1


@pytest.mark.asyncio
async def test_sentence_review_api_rejects_numeric_quality_contract(
    client: AsyncClient,
):
    response = await client.post(
        "/api/review/complete",
        json={"item_id": 1, "quality": 3},
    )

    assert response.status_code == 422


@pytest.mark.asyncio
async def test_sentence_queue_reads_due_time_only_from_shared_schedule(
    client: AsyncClient,
    db_session,
):
    for name in ("due", "future"):
        await readable_review_source(
            db_session, source_id=f"plain_text:{name}:0", source_type="plain_text"
        )
    due_item = await enroll_sentence_review_item(
        db=db_session,
        user_id="default_user",
        source_id="plain_text:due:0",
        sentence_index=0,
        sentence_text="Due sentence.",
        highlighted_items=[],
        difficulty_type="meaning",
        enrollment_reasons=["explicit_sentence"],
        enrolled_at=utc_now() - timedelta(days=2),
    )
    await enroll_sentence_review_item(
        db=db_session,
        user_id="default_user",
        source_id="plain_text:future:0",
        sentence_index=1,
        sentence_text="Future sentence.",
        highlighted_items=[],
        difficulty_type="meaning",
        enrollment_reasons=["explicit_sentence"],
        enrolled_at=utc_now(),
    )
    await db_session.commit()

    response = await client.get("/api/review/queue?limit=20")

    assert response.status_code == 200
    body = response.json()
    returned_by_id = {item["id"]: item for item in body["items"]}
    assert due_item.id in returned_by_id
    assert all(item["source_id"] != "plain_text:future:0" for item in body["items"])
    assert returned_by_id[due_item.id]["is_first_review"] is True
    assert returned_by_id[due_item.id]["due_at"]
    assert "interval_days" not in returned_by_id[due_item.id]
    assert "repetition" not in returned_by_id[due_item.id]
