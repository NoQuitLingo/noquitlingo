from __future__ import annotations

from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime, parse_datetime_string, utc_now
from app.models.core.local_command_orm import LocalCommandReceipt
from app.models.learning.reading_target_review_orm import (
    ReadingReviewTarget,
    ReadingReviewTargetAttempt,
    ReadingReviewTargetHelp,
)
from app.models.orm import (
    ReadingReviewEvidence,
    ReadingReviewItem,
    ReviewSchedule,
    ReviewTransition,
    SentenceReviewItem,
    VocabLearningLog,
)
from app.services.content.plain_text_local_service import import_plain_text_content
from tests.review_test_factory import readable_review_source


async def _seed_reading_unit(db_session) -> tuple[str, str]:
    imported = await import_plain_text_content(
        db_session,
        user_id="default_user",
        title="Review API Book",
        text="The chapter begins. A rule follows. The rule was opaque.",
    )
    return imported["unit"]["source_id"], imported["bundle"]["metadata"][
        "document_revision"
    ]


@pytest.mark.asyncio
async def test_reading_review_http_flow_is_resumable_and_idempotent(
    client,
    db_session,
):
    # Receipt retries roll back their request, not the outer test transaction.
    db_session.sync_session.join_transaction_mode = "create_savepoint"
    source_id, revision = await _seed_reading_unit(db_session)

    lookup_response = await client.post(
        "/api/vocabulary/log",
        json={
            "operation_id": "reading-lookup",
            "learning_language": "en",
            "item_type": "word",
            "word": "Opaque",
            "content_revision": revision,
            "source_type": "plain_text",
            "source_id": source_id,
            "sentence_index": 2,
            "context_sentence": "The rule was opaque.",
            "source_title": "Review API Book",
        },
    )
    assert lookup_response.status_code == 201

    target = await db_session.scalar(select(ReadingReviewTarget))
    assert target is not None
    target_id, schedule_id = target.id, target.schedule_id
    assert str(UUID(target_id)) == target_id
    schedule = await db_session.get(ReviewSchedule, schedule_id)
    assert schedule is not None
    looked_up_at = parse_datetime_string(lookup_response.json()["last_looked_up_at"])
    assert looked_up_at is not None
    assert ensure_utc_datetime(schedule.due_at) == looked_up_at + timedelta(hours=24)
    assert target.lexical_key == "opaque"
    for model in (ReadingReviewItem, ReadingReviewEvidence, SentenceReviewItem):
        assert await db_session.scalar(select(func.count()).select_from(model)) == 0

    not_due = await client.get("/api/review-workspace/tasks?category=reading&limit=20")
    assert not_due.status_code == 200
    assert not_due.json()["items"] == []
    assert not_due.json()["entry_count"] == 1
    assert not_due.json()["eligible_task_count"] == 0

    schedule.due_at = utc_now() - timedelta(minutes=1)
    await db_session.commit()
    due = await client.get("/api/review-workspace/tasks?category=reading&limit=20")
    assert due.status_code == 200
    assert due.json()["eligible_task_count"] == 1
    task = due.json()["items"][0]
    assert task["key"] == f"reading_target:{target_id}"
    assert task["kind"] == "reading_target"
    assert task["item_id"] == target_id
    assert task["unit_id"] == source_id

    books = await client.get("/api/review-workspace/books?category=reading&limit=1")
    assert books.status_code == 200
    book_page = books.json()
    assert book_page["total_count"] == 1
    assert book_page["next_cursor"] is None
    book = book_page["items"][0]
    assert book["id"] == task["source_id"]
    assert book["title"] == "Review API Book"
    assert book["unit_count"] == 1
    assert book["eligible_task_count"] == 1
    assert [unit["id"] for unit in book["units"]] == [source_id]

    prepared = await client.get(
        f"/api/learning/local/prepare/reading-target/{target_id}"
    )
    assert prepared.status_code == 200, prepared.text
    snapshot = prepared.json()
    assert snapshot["protocol_version"] == 3
    assert snapshot["learning_language"] == task["learning_language"] == "en"
    assert snapshot["domain"] == "reading-target"
    assert snapshot["target"] == target_id
    assert snapshot["data"] == {
        "target": {
            "id": target_id,
            "learning_language": "en",
            "source_id": source_id,
            "source_type": "plain_text",
            "sentence_index": 2,
            "sentence_text": "The rule was opaque.",
            "kind": "word",
            "text": "opaque",
        },
        "cycle": 0,
        "eligible": True,
        "attempt": None,
    }

    attempt_id = str(uuid4())
    start_payload = {
        "protocol_version": 3,
        "learning_language": "en",
        "operation_id": str(uuid4()),
        "domain": "reading-target",
        "target": target_id,
        "content_revision": snapshot["content_revision"],
        "basis": snapshot["basis"],
        "command": {"type": "target.start", "attempt_id": attempt_id},
    }
    started = await client.post("/api/learning/local/evidence", json=start_payload)
    assert started.status_code == 200, started.text
    start_receipt = started.json()
    assert start_receipt["learning_language"] == "en"
    assert start_receipt["protocol_version"] == 3
    assert start_receipt["result"] == {
        "attempt_id": attempt_id,
        "evidence_count": 0,
        "strongest_help": "none",
    }
    retry = await client.post("/api/learning/local/evidence", json=start_payload)
    assert retry.status_code == 200
    assert retry.json() == start_receipt

    restored = await client.get(
        f"/api/learning/local/prepare/reading-target/{target_id}"
    )
    assert restored.status_code == 200
    assert restored.json()["data"]["attempt"] == {
        "id": attempt_id,
        "evidence_count": 0,
        "strongest_help": "none",
    }

    help_payload = {
        **start_payload,
        "operation_id": str(uuid4()),
        "basis": f"after:{start_receipt['operation_id']}",
        "command": {
            "type": "target.help",
            "attempt_id": attempt_id,
            "event_id": str(uuid4()),
            "kind": "hint",
        },
    }
    helped = await client.post("/api/learning/local/evidence", json=help_payload)
    assert helped.status_code == 200, helped.text
    help_receipt = helped.json()
    assert help_receipt["result"] == {
        "attempt_id": attempt_id,
        "evidence_count": 1,
        "strongest_help": "hint",
    }
    retry = await client.post("/api/learning/local/evidence", json=help_payload)
    assert retry.status_code == 200
    assert retry.json() == help_receipt

    complete_payload = {
        **start_payload,
        "operation_id": str(uuid4()),
        "basis": f"after:{help_receipt['operation_id']}",
        "command": {
            "type": "target.complete",
            "attempt_id": attempt_id,
            "evidence_count": help_receipt["result"]["evidence_count"],
        },
    }
    completed = await client.post("/api/learning/local/evidence", json=complete_payload)
    assert completed.status_code == 200, completed.text
    receipt = completed.json()
    retry = await client.post("/api/learning/local/evidence", json=complete_payload)
    assert retry.status_code == 200
    assert retry.json() == receipt
    assert receipt["result"]["target_id"] == target_id
    assert receipt["result"]["attempt_id"] == attempt_id
    assert receipt["result"]["rating"] == "Hard"
    transition = await db_session.scalar(
        select(ReviewTransition).where(ReviewTransition.schedule_id == schedule_id)
    )
    assert transition is not None
    assert receipt["result"]["transition_id"] == transition.id
    assert transition.rating == "Hard"
    assert transition.rating_mapper_version == "reading-target-help-v1"
    for model in (
        ReadingReviewTargetAttempt,
        ReadingReviewTargetHelp,
        ReviewTransition,
    ):
        assert await db_session.scalar(select(func.count()).select_from(model)) == 1
    await db_session.refresh(schedule)
    assert parse_datetime_string(receipt["result"]["next_due_at"]) == schedule.due_at


@pytest.mark.asyncio
async def test_managed_lookup_checks_source_before_effect_but_not_before_exact_retry(
    client, db_session
):
    db_session.sync_session.join_transaction_mode = "create_savepoint"
    source_id = "epub:language:0"
    _, book, _ = await readable_review_source(db_session, source_id=source_id)
    details = dict(book.detail_json)
    book.detail_json = {**details, "content_language": "en-GB"}
    await db_session.commit()
    payload = {
        "operation_id": "first",
        "learning_language": "en",
        "item_type": "word",
        "word": "Pan",
        "source_type": "epub",
        "source_id": source_id,
        "content_revision": "a" * 64,
        "sentence_index": 1,
        "context_sentence": "Pan and lid.",
    }
    url = "/api/vocabulary/log"
    saved = await client.post(url, json=payload)
    assert saved.status_code == 201
    target_id = await db_session.scalar(select(ReadingReviewTarget.id))
    assert target_id
    missing = await client.post(
        url, json={**payload, "operation_id": "missing", "content_revision": None}
    )
    assert missing.status_code == 422
    stale = await client.post(
        url, json={**payload, "operation_id": "stale", "content_revision": "x" * 64}
    )
    assert stale.status_code == 409
    book.detail_json = {**details, "content_language": "es-MX"}
    await db_session.commit()

    # Reclassification cannot change a confirmed operation or an existing task.
    assert (await client.post(url, json=payload)).json() == saved.json()
    prepared = await client.get(
        f"/api/learning/local/prepare/reading-target/{target_id}"
    )
    assert prepared.json()["learning_language"] == "en"
    conflict = await client.post(url, json={**payload, "operation_id": "other"})
    assert conflict.status_code == 409
    assert (
        await db_session.scalar(select(func.count()).select_from(LocalCommandReceipt))
        == 1
    )


@pytest.mark.asyncio
async def test_vocabulary_log_rolls_back_when_reading_enrollment_fails(
    db_engine,
    monkeypatch,
):
    from app.api.routers.learning import vocabulary as vocabulary_router
    from app.models.learning.vocabulary_schemas import VocabularyLogRequest

    record_enrollment = vocabulary_router.record_ordinary_reading_query

    async def fail_reading_enrollment(**kwargs):
        target = await record_enrollment(**kwargs)
        assert target is not None
        assert await kwargs["db"].get(ReviewSchedule, target.schedule_id) is not None
        raise RuntimeError("reading enrollment failed")

    monkeypatch.setattr(
        vocabulary_router,
        "record_ordinary_reading_query",
        fail_reading_enrollment,
    )

    connection = await db_engine.connect()
    # The common SQLite begin hook now also covers SAVEPOINT ownership.
    outer_transaction = await connection.begin()
    db_session = AsyncSession(
        bind=connection,
        expire_on_commit=False,
        join_transaction_mode="create_savepoint",
    )
    try:
        source_id, revision = await _seed_reading_unit(db_session)
        with pytest.raises(RuntimeError, match="reading enrollment failed"):
            await vocabulary_router.log_vocabulary_lookup(
                VocabularyLogRequest(
                    word="opaque",
                    content_revision=revision,
                    operation_id="reading-failure",
                    learning_language="en",
                    item_type="word",
                    source_type="plain_text",
                    source_id=source_id,
                    sentence_index=2,
                    context_sentence="The rule was opaque.",
                ),
                db_session,
                "default_user",
            )

        for model in (
            LocalCommandReceipt,
            VocabLearningLog,
            ReadingReviewTarget,
            ReviewSchedule,
            ReadingReviewItem,
            ReadingReviewEvidence,
            SentenceReviewItem,
        ):
            assert await db_session.scalar(select(func.count()).select_from(model)) == 0
    finally:
        await db_session.close()
        await outer_transaction.rollback()
        await connection.close()


@pytest.mark.asyncio
async def test_openapi_exposes_target_evidence_not_legacy_reading_grading(client):
    response = await client.get("/openapi.json")

    assert response.status_code == 200
    schema = response.json()
    paths = schema["paths"]
    models = schema["components"]["schemas"]
    assert set(paths["/api/vocabulary/mastery"]) == {"put"}
    assert set(models["LexicalMasteryRequest"]["required"]) == {
        "learning_language",
        "item_type",
        "text",
        "mastered",
    }
    assert set(models["LexicalMasteryResponse"]["required"]) == {
        "operation_id",
        "learning_language",
        "item_type",
        "canonical_text",
        "mastered",
    }
    params = paths["/api/learning/highlight-state"]["get"]["parameters"]
    assert any(p["name"] == "learning_language" and p["required"] for p in params)
    assert {"schema_version", "learning_language", "mastered"} <= set(
        models["HighlightStateResponse"]["required"]
    )
    assert set(models["HighlightEntries"]["required"]) == {"words", "phrases"}
    assert {"learning_language", "item_type", "operation_id", "word"} <= set(
        models["VocabularyLogRequest"]["required"]
    )
    assert "operation_id" not in models["ReadingLookupValue"]["properties"]
    for name in (
        "LocalLearningCommand",
        "LocalLearningReceipt",
        "LocalLearningSnapshot",
    ):
        assert "learning_language" in models[name]["required"]
        assert models[name]["properties"]["protocol_version"]["const"] == 3
    multipart = paths["/api/settings/wordbooks/import"]["post"]["requestBody"][
        "content"
    ]["multipart/form-data"]["schema"]
    assert "learning_language" in models[multipart["$ref"].split("/")[-1]]["required"]
    assert "get" in paths["/api/reading-review/queue"]  # Historical read projection.
    assert "get" in paths["/api/review-workspace/tasks"]
    assert "get" in paths["/api/review-workspace/books"]
    book = schema["components"]["schemas"]["ReviewWorkspaceBook"]
    assert "units" in book["required"]
    assert book["properties"]["units"]["items"]["$ref"].endswith("/ReviewWorkspaceUnit")
    prepare = paths["/api/learning/local/prepare/{domain}/{target}"]["get"]
    domain = next(
        parameter
        for parameter in prepare["parameters"]
        if parameter["name"] == "domain"
    )
    assert "reading-target" in domain["schema"]["enum"]
    assert "sentence" not in domain["schema"]["enum"]
    assert "reading" not in domain["schema"]["enum"]
    assert "requestBody" in paths["/api/learning/local/evidence"]["post"]
    commands = schema["components"]["schemas"]["LocalLearningCommand"]["properties"][
        "command"
    ]["discriminator"]["mapping"]
    assert {"target.start", "target.help", "target.complete"} <= commands.keys()
    for removed in (
        "/api/review/complete",
        "/api/review/correct",
        "/api/reading-review/items/{item_id}/sessions",
        "/api/reading-review/sessions/{session_id}/signals",
        "/api/reading-review/sessions/{session_id}/progress",
        "/api/reading-review/sessions/{session_id}/complete",
        "/api/content-review/reading/queue",
    ):
        assert removed not in paths
