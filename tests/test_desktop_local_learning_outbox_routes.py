from datetime import datetime, timezone

import pytest
from sqlalchemy import select

from app.api.routers.learning import content_review as content_review_router
from app.api.routers.learning import wordbooks as wordbooks_router
from app.models.core.local_sync_orm import DesktopLocalMutation
from app.models.learning.content_review_schemas import (
    AbandonContentReviewRequest,
    CompleteContentReviewRequest,
    EnqueuePodcastContentReviewRequest,
    PodcastReviewProgressState,
    UpdateContentReviewProgressRequest,
)
from app.models.orm import SentenceLearningRecord
from app.services import desktop_local_mutation_service


def _enable_desktop_local_outbox(monkeypatch) -> None:
    monkeypatch.setattr(
        desktop_local_mutation_service.settings,
        "LUMORALINGO_LOCAL_DATABASE_PATH",
        "local-test.sqlite",
    )


async def _mutation_rows(db_session, *, user_id: str = "default_user"):
    result = await db_session.execute(
        select(DesktopLocalMutation)
        .where(DesktopLocalMutation.user_id == user_id)
        .order_by(DesktopLocalMutation.id)
    )
    return list(result.scalars().all())


@pytest.mark.asyncio
async def test_vocabulary_lookup_and_delete_record_local_mutations(
    client,
    db_session,
    monkeypatch,
):
    _enable_desktop_local_outbox(monkeypatch)

    logged = await client.post(
        "/api/vocabulary/log",
        json={
            "word": " Example ",
            "source_type": "epub",
            "source_id": "epub:learning-outbox:0",
            "context_sentence": "An example sentence.",
        },
    )
    log_id = logged.json()["id"]
    deleted = await client.delete(f"/api/vocabulary/logs/{log_id}")

    assert logged.status_code == 201
    assert deleted.status_code == 200
    rows = await _mutation_rows(db_session)
    assert [(row.entity_type, row.operation) for row in rows] == [
        ("vocabulary_lookup_log", "upsert"),
        ("vocabulary_lookup_log", "delete"),
    ]
    assert rows[0].mutation_class == "versioned_user_authored_record"
    assert rows[0].payload_json["word"] == "example"
    assert rows[0].payload_json["lookup_count"] == 1
    assert rows[1].mutation_class == "versioned_user_authored_record"


@pytest.mark.asyncio
async def test_wordbook_import_active_and_delete_record_local_mutations(
    client,
    db_session,
    monkeypatch,
):
    _enable_desktop_local_outbox(monkeypatch)
    async def _run_in_test_transaction(db, command):
        return await command(db)

    monkeypatch.setattr(wordbooks_router, "run_wordbook_command", _run_in_test_transaction)

    imported = await client.post(
        "/api/settings/wordbooks/import",
        files={"file": ("Core.txt", b"alpha\nbeta\nalpha\n", "text/plain")},
    )
    book_id = imported.json()["item"]["id"]
    before_deactivation = await client.get("/api/settings/wordbooks/active-entries")
    active = await client.patch(
        f"/api/settings/wordbooks/{book_id}/active",
        json={"is_active": False},
    )
    listed = await client.get("/api/settings/wordbooks")
    after_deactivation = await client.get(
        "/api/settings/wordbooks/active-entries",
        headers={"If-None-Match": before_deactivation.headers["ETag"]},
    )
    deleted = await client.delete(f"/api/settings/wordbooks/{book_id}")

    assert imported.status_code == 200
    assert active.status_code == 200
    assert active.json()["item"]["is_active"] is False
    assert listed.json()["items"][0]["is_active"] is False
    assert after_deactivation.status_code == 200
    assert after_deactivation.json() == {"words": [], "phrases": [], "total": 0}
    assert deleted.status_code == 200
    rows = await _mutation_rows(db_session)
    assert [(row.entity_type, row.operation) for row in rows] == [
        ("wordbook", "import_entries"),
        ("wordbook", "set_active"),
        ("wordbook", "delete"),
    ]
    assert rows[0].payload_json["imported_count"] == 2
    assert rows[1].payload_json["is_active"] is False


@pytest.mark.asyncio
async def test_wordbook_deactivation_persists_without_desktop_local_outbox(
    client,
    monkeypatch,
):
    async def _run_in_test_transaction(db, command):
        return await command(db)

    monkeypatch.setattr(wordbooks_router, "run_wordbook_command", _run_in_test_transaction)
    imported = await client.post(
        "/api/settings/wordbooks/import",
        files={"file": ("Core.txt", b"alpha\nbeta\n", "text/plain")},
    )
    book_id = imported.json()["item"]["id"]
    before_deactivation = await client.get("/api/settings/wordbooks/active-entries")

    active = await client.patch(
        f"/api/settings/wordbooks/{book_id}/active",
        json={"is_active": False},
    )
    listed = await client.get("/api/settings/wordbooks")
    after_deactivation = await client.get(
        "/api/settings/wordbooks/active-entries",
        headers={"If-None-Match": before_deactivation.headers["ETag"]},
    )

    assert active.json()["item"]["is_active"] is False
    assert listed.json()["items"][0]["is_active"] is False
    assert after_deactivation.status_code == 200
    assert after_deactivation.json() == {"words": [], "phrases": [], "total": 0}


@pytest.mark.asyncio
async def test_review_create_complete_and_undo_record_local_mutations(
    client,
    db_session,
    monkeypatch,
):
    _enable_desktop_local_outbox(monkeypatch)

    created = await client.post(
        "/api/review/create",
        json={
            "source_id": "epub:review-outbox:0",
            "sentence_index": 0,
            "sentence_text": "Review me.",
            "highlighted_items": ["review"],
            "difficulty_type": "vocabulary",
            "enrollment_reason": "explicit_sentence",
        },
    )
    item_id = created.json()["id"]
    completed = await client.post(
        "/api/review/complete",
        json={"item_id": item_id, "quality": 3, "duration_ms": 1200},
    )
    undone = await client.post("/api/review/undo")

    assert created.status_code == 200
    assert completed.status_code == 200
    assert undone.status_code == 200
    rows = await _mutation_rows(db_session)
    assert [(row.entity_type, row.operation) for row in rows] == [
        ("review_item", "create"),
        ("review_item", "complete"),
        ("review_item", "undo_last"),
    ]
    assert all(row.mutation_class == "append_only_event" for row in rows)
    assert rows[0].payload_json["request"]["enrollment_reason"] == "explicit_sentence"
    assert rows[1].payload_json["request"]["item_id"] == item_id


@pytest.mark.asyncio
async def test_sentence_study_record_and_review_record_local_mutations(
    client,
    db_session,
    monkeypatch,
):
    _enable_desktop_local_outbox(monkeypatch)

    recorded = await client.post(
        "/api/sentence-study/record",
        json={
            "source_type": "epub",
            "source_id": "epub:sentence-outbox:0",
            "sentence_index": 0,
            "sentence_text": "A sentence to study.",
            "initial_response": "unclear",
            "unclear_choice": "vocabulary",
            "simplified_response": "got_it",
            "word_clicks": ["sentence"],
        },
    )
    record = SentenceLearningRecord(
        user_id="default_user",
        source_type="epub",
        source_id="epub:sentence-outbox:0",
        sentence_index=1,
        sentence_text="A review sentence.",
        initial_response="unclear",
        unclear_choice="vocabulary",
        simplified_response="got_it",
        diagnosed_gap_type="vocabulary",
        diagnosed_patterns=[],
        word_clicks=[],
        phrase_clicks=[],
        interaction_log=[],
        scheduled_review=datetime.now(timezone.utc),
        review_count=0,
    )
    db_session.add(record)
    await db_session.commit()

    reviewed = await client.post(
        "/api/sentence-study/review",
        json={"record_id": record.id, "result": "clear"},
    )

    assert recorded.status_code == 200
    assert reviewed.status_code == 200
    rows = await _mutation_rows(db_session)
    assert [(row.entity_type, row.operation) for row in rows] == [
        ("sentence_study_record", "record"),
        ("sentence_study_review", "complete"),
    ]
    assert rows[0].payload_json["request"]["word_clicks"] == ["sentence"]
    assert rows[1].payload_json["request"]["record_id"] == record.id


@pytest.mark.asyncio
async def test_content_review_routes_record_local_mutations(
    db_session,
    monkeypatch,
):
    _enable_desktop_local_outbox(monkeypatch)

    async def fake_enqueue(**kwargs):
        assert kwargs["episode_id"] == 9
        return 41, True

    async def fake_update_progress(**kwargs):
        assert kwargs["review_session_id"] == 51
        return {
            "review_session_id": 51,
            "progress_state": kwargs["progress_state"],
        }

    async def fake_complete(**kwargs):
        assert kwargs["review_session_id"] == 51
        return {
            "review_item_id": kwargs["item_id"],
            "review_session_id": 51,
            "status": "completed",
            "result_stage": 1,
            "signal_count": kwargs["signal_count"],
            "result_summary": kwargs["result_summary"],
        }

    async def fake_abandon(**kwargs):
        assert kwargs["review_session_id"] == 52
        return {
            "review_item_id": kwargs["item_id"],
            "review_session_id": 52,
            "status": "abandoned",
            "result_stage": None,
            "signal_count": 0,
            "result_summary": kwargs["result_summary"],
        }

    monkeypatch.setattr(
        content_review_router.content_review_service,
        "enqueue_podcast_episode_item",
        fake_enqueue,
    )
    monkeypatch.setattr(
        content_review_router.content_review_service,
        "update_content_review_session_progress",
        fake_update_progress,
    )
    monkeypatch.setattr(
        content_review_router.content_review_service,
        "complete_content_review_session",
        fake_complete,
    )
    monkeypatch.setattr(
        content_review_router.content_review_service,
        "abandon_content_review_session",
        fake_abandon,
    )

    enqueued = await content_review_router.enqueue_podcast_content_review_item(
        episode_id=9,
        req=EnqueuePodcastContentReviewRequest(),
        user_id="default_user",
        db=db_session,
    )
    progress = await content_review_router.update_content_review_session_progress(
        item_id=41,
        session_id=51,
        req=UpdateContentReviewProgressRequest(
            progress_state=PodcastReviewProgressState(
                review_type="podcast_episode",
                active_signal_key="podcast:9:1",
            )
        ),
        user_id="default_user",
        db=db_session,
    )
    completed = await content_review_router.complete_content_review_item(
        item_id=41,
        req=CompleteContentReviewRequest(
            review_session_id=51,
            signal_count=1,
            result_summary={"quality": "ok"},
        ),
        user_id="default_user",
        db=db_session,
    )
    abandoned = await content_review_router.abandon_content_review_item(
        item_id=41,
        req=AbandonContentReviewRequest(
            review_session_id=52,
            result_summary={"reason": "exit"},
        ),
        user_id="default_user",
        db=db_session,
    )

    assert enqueued.item_id == 41
    assert progress.review_session_id == 51
    assert completed.status == "completed"
    assert abandoned.status == "abandoned"
    rows = await _mutation_rows(db_session)
    assert [(row.entity_type, row.operation) for row in rows] == [
        ("content_review_item", "enqueue_podcast"),
        ("content_review_session", "update_progress"),
        ("content_review_session", "complete"),
        ("content_review_session", "abandon"),
    ]
    assert rows[1].mutation_class == "current_position_state"
    assert rows[2].mutation_class == "append_only_event"
