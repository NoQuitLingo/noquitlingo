from datetime import timedelta

import pytest
from httpx import AsyncClient

from app.core.datetime_utils import parse_datetime_string, utc_now
from app.models.orm import ReviewSchedule
from app.services.learning.review_command_service import enroll_sentence_review_item
from tests.review_test_factory import readable_review_source


@pytest.mark.asyncio
async def test_target_workspace_reads_due_time_only_from_shared_schedule(
    client: AsyncClient,
    db_session,
    monkeypatch,
):
    from app.services.learning import review_workspace_service as workspace

    now = utc_now()
    monkeypatch.setattr(workspace, "utc_now", lambda: now)
    for name in ("due", "future"):
        await readable_review_source(
            db_session, source_id=f"plain_text:{name}:0", source_type="plain_text"
        )
    due_enrollment = await enroll_sentence_review_item(
        learning_language="en",
        db=db_session,
        user_id="default_user",
        source_id="plain_text:due:0",
        sentence_index=0,
        sentence_text="Due sentence.",
        highlighted_items=[],
        difficulty_type="meaning",
        enrollment_reasons=["explicit_sentence"],
        enrolled_at=now - timedelta(days=2),
    )
    future_enrollment = await enroll_sentence_review_item(
        learning_language="en",
        db=db_session,
        user_id="default_user",
        source_id="plain_text:future:0",
        sentence_index=1,
        sentence_text="Future sentence.",
        highlighted_items=[],
        difficulty_type="meaning",
        enrollment_reasons=["explicit_sentence"],
        enrolled_at=now,
    )
    (due_target,) = due_enrollment.targets
    (future_target,) = future_enrollment.targets
    due_schedule = await db_session.get(ReviewSchedule, due_target.schedule_id)
    future_schedule = await db_session.get(ReviewSchedule, future_target.schedule_id)
    assert due_schedule is not None and future_schedule is not None
    assert due_schedule.id != future_schedule.id
    assert due_schedule.due_at == now - timedelta(days=1)
    assert future_schedule.due_at == now + timedelta(days=1)
    await db_session.commit()

    response = await client.get("/api/review-workspace/tasks?category=reading&limit=20")
    assert response.status_code == 200
    body = response.json()
    assert body["entry_count"] == 2
    assert body["eligible_task_count"] == body["total_count"] == 1
    (task,) = body["items"]
    assert task["key"] == f"reading_target:{due_target.id}"
    assert task["kind"] == "reading_target"
    assert task["item_id"] == due_target.id
    assert task["unit_id"] == "plain_text:due:0"
    assert task["eligible"] is True
    assert task["cycle"] == 0
    assert parse_datetime_string(task["due_at"]) == due_schedule.due_at
    assert "interval_days" not in task
    assert "repetition" not in task

    entries_response = await client.get(
        "/api/review-workspace/entries?category=reading&limit=20"
    )
    assert entries_response.status_code == 200
    entries = {
        entry["task"]["item_id"]: entry for entry in entries_response.json()["items"]
    }
    assert set(entries) == {due_target.id, future_target.id}
    assert entries[due_target.id]["kind"] == "sentence"
    assert entries[due_target.id]["text"] == "Due sentence."
    future_task = entries[future_target.id]["task"]
    assert future_task["eligible"] is False
    assert parse_datetime_string(future_task["due_at"]) == future_schedule.due_at

    # A schedule-only change, not enrollment age, switches due authority.
    due_schedule.due_at = now + timedelta(days=3)
    future_schedule.due_at = now - timedelta(minutes=1)
    await db_session.commit()
    changed = await client.get("/api/review-workspace/tasks?category=reading&limit=20")
    assert changed.status_code == 200
    (changed_task,) = changed.json()["items"]
    assert changed_task["item_id"] == future_target.id
    assert changed_task["unit_id"] == "plain_text:future:0"
    assert parse_datetime_string(changed_task["due_at"]) == future_schedule.due_at
