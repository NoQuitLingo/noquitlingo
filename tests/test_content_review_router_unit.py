from datetime import UTC, datetime
from types import SimpleNamespace

import pytest

from app.models.learning.content_review_schemas import (
    AbandonContentReviewRequest,
    CompleteContentReviewRequest,
    UpdateContentReviewProgressRequest,
    EnqueuePodcastContentReviewRequest,
)
from fastapi import HTTPException


def _load_router_module():
    try:
        from app.api.routers.learning import content_review as router
    except Exception as exc:  # pragma: no cover - red phase helper
        pytest.fail(f"content_review router unavailable: {exc}")

    return router


def _make_item(*, item_id: int, review_type: str, title: str) -> SimpleNamespace:
    now = datetime.now(UTC)
    return SimpleNamespace(
        id=item_id,
        user_id="u1",
        review_type=review_type,
        source_type="epub" if review_type == "reading_chapter" else "podcast",
        content_scope_id=f"scope:{item_id}",
        title=title,
        subtitle="Subtitle",
        status="active",
        current_stage=0,
        next_due_at=now,
        last_reviewed_at=None,
        created_at=now,
        updated_at=now,
        metadata_json={"label": title},
    )


def _make_signal(*, signal_id: int) -> SimpleNamespace:
    now = datetime.now(UTC)
    return SimpleNamespace(
        id=signal_id,
        review_item_id=1,
        user_id="u1",
        signal_type="reading_review_token",
        signal_key=f"signal:{signal_id}",
        sentence_index=2,
        sentence_text="Hard sentence",
        signal_text="hard",
        start_time_seconds=None,
        end_time_seconds=None,
        mark_count=1,
        review_fail_count=0,
        last_marked_at=now,
        last_review_failed_at=None,
        metadata_json={},
    )


@pytest.mark.asyncio
async def test_get_reading_queue_returns_due_items(monkeypatch):
    router = _load_router_module()

    async def fake_get_queue(*, user_id, review_type, limit, db):
        assert user_id == "u1"
        assert review_type == "reading_chapter"
        assert limit == 20
        return [_make_item(item_id=1, review_type=review_type, title="Chapter 1")], 1, 4

    monkeypatch.setattr(router.content_review_service, "get_due_queue", fake_get_queue)
    payload = await router.get_reading_content_review_queue(
        user_id="u1", limit=20, db=object()
    )
    assert payload.due_count == 1
    assert payload.total_count == 4
    assert payload.items[0].title == "Chapter 1"
    serialized = payload.model_dump(mode="json", by_alias=True)
    assert "metadata" in serialized["items"][0]
    assert "metadata_json" not in serialized["items"][0]
    assert serialized["items"][0]["metadata"]["label"] == "Chapter 1"


@pytest.mark.asyncio
async def test_get_podcast_queue_returns_due_items(monkeypatch):
    router = _load_router_module()

    async def fake_get_queue(*, user_id, review_type, limit, db):
        assert review_type == "podcast_episode"
        return [_make_item(item_id=2, review_type=review_type, title="Episode 2")], 1, 3

    monkeypatch.setattr(router.content_review_service, "get_due_queue", fake_get_queue)
    payload = await router.get_podcast_content_review_queue(
        user_id="u1", limit=20, db=object()
    )
    assert payload.items[0].title == "Episode 2"
    assert payload.due_count == 1
    assert payload.total_count == 3


@pytest.mark.asyncio
async def test_start_content_review_session_returns_session_and_item(monkeypatch):
    router = _load_router_module()

    async def fake_start(*, user_id, item_id, db):
        assert user_id == "u1"
        assert item_id == 12
        return (
            _make_item(item_id=item_id, review_type="reading_chapter", title="Chapter 12"),
            SimpleNamespace(id=99),
            False,
        )

    monkeypatch.setattr(
        router.content_review_service, "start_content_review_session", fake_start
    )
    payload = await router.start_content_review_session(
        item_id=12, user_id="u1", db=object()
    )
    assert payload.review_session_id == 99
    assert payload.item.id == 12
    assert payload.item.title == "Chapter 12"
    assert payload.resumed is False


@pytest.mark.asyncio
async def test_start_content_review_session_returns_conflict_for_unavailable_item(
    monkeypatch,
):
    router = _load_router_module()

    async def fake_start(*, user_id, item_id, db):
        raise router.content_review_service.ContentReviewItemUnavailableError(
            "Content review item is not currently due"
        )

    monkeypatch.setattr(
        router.content_review_service, "start_content_review_session", fake_start
    )

    with pytest.raises(HTTPException) as exc_info:
        await router.start_content_review_session(item_id=12, user_id="u1", db=object())

    assert exc_info.value.status_code == 409


@pytest.mark.asyncio
async def test_get_content_review_item_and_signals(monkeypatch):
    router = _load_router_module()

    async def fake_get_item(*, db, user_id, item_id):
        assert item_id == 5
        return _make_item(item_id=5, review_type="reading_chapter", title="Chapter 5")

    async def fake_get_signals(*, db, user_id, item_id):
        assert item_id == 5
        return [_make_signal(signal_id=10)]

    monkeypatch.setattr(
        router.content_review_service, "get_content_review_item", fake_get_item
    )
    monkeypatch.setattr(
        router.content_review_service, "get_content_review_signals", fake_get_signals
    )

    item_payload = await router.get_content_review_item(item_id=5, user_id="u1", db=object())
    signals_payload = await router.get_content_review_signals(
        item_id=5, user_id="u1", db=object()
    )

    assert item_payload.id == 5
    assert item_payload.title == "Chapter 5"
    assert signals_payload[0].signal_key == "signal:10"


@pytest.mark.asyncio
async def test_complete_and_abandon_content_review_item(monkeypatch):
    router = _load_router_module()

    async def fake_complete(**kwargs):
        assert kwargs["item_id"] == 7
        assert kwargs["review_session_id"] == 70
        assert kwargs["signal_count"] == 2
        return {
            "review_item_id": 7,
            "review_session_id": 70,
            "status": "completed",
            "result_stage": 2,
            "result_next_due_at": datetime.now(UTC),
            "signal_count": 2,
            "result_summary": {"signal_count": 2},
        }

    async def fake_abandon(**kwargs):
        assert kwargs["item_id"] == 7
        assert kwargs["review_session_id"] == 71
        return {
            "review_item_id": 7,
            "review_session_id": 71,
            "status": "abandoned",
            "result_stage": 0,
            "result_next_due_at": datetime.now(UTC),
            "signal_count": 0,
            "result_summary": {},
        }

    monkeypatch.setattr(
        router.content_review_service,
        "complete_content_review_session",
        fake_complete,
    )
    monkeypatch.setattr(
        router.content_review_service,
        "abandon_content_review_session",
        fake_abandon,
    )

    complete_payload = await router.complete_content_review_item(
        item_id=7,
        req=CompleteContentReviewRequest(review_session_id=70, signal_count=2),
        user_id="u1",
        db=object(),
    )
    abandon_payload = await router.abandon_content_review_item(
        item_id=7,
        req=AbandonContentReviewRequest(review_session_id=71),
        user_id="u1",
        db=object(),
    )

    assert complete_payload.status == "completed"
    assert complete_payload.result_stage == 2
    assert abandon_payload.status == "abandoned"
    assert abandon_payload.result_stage == 0


@pytest.mark.asyncio
async def test_update_content_review_session_progress_route_returns_snapshot(
    monkeypatch,
):
    router = _load_router_module()

    async def fake_update(**kwargs):
        assert kwargs["item_id"] == 16
        assert kwargs["review_session_id"] == 160
        return {
            "review_session_id": 160,
            "progress_state": {
                "review_type": "podcast_episode",
                "active_signal_key": "podcast:16:8",
                "completed_signal_keys": [],
                "session_fail_counts": {},
                "revealed_signal_keys": [],
                "context_visible_signal_keys": [],
                "review_complete": False,
            },
        }

    monkeypatch.setattr(
        router.content_review_service,
        "update_content_review_session_progress",
        fake_update,
    )

    payload = await router.update_content_review_session_progress(
        item_id=16,
        session_id=160,
        req=UpdateContentReviewProgressRequest(
            progress_state={
                "review_type": "podcast_episode",
                "active_signal_key": "podcast:16:8",
            }
        ),
        user_id="u1",
        db=object(),
    )

    assert payload.review_session_id == 160
    assert payload.progress_state.active_signal_key == "podcast:16:8"


@pytest.mark.asyncio
async def test_enqueue_podcast_content_review_item(monkeypatch):
    router = _load_router_module()

    async def fake_enqueue(*, db, user_id, episode_id, unclear_marks):
        assert user_id == "u1"
        assert episode_id == 9
        assert unclear_marks == [
            {
                "sentence": "Hard line",
                "sentence_index": 2,
                "source_id": "podcast:9:2",
                "marked_at_time": 11.5,
                "start_time": 10.0,
                "end_time": 12.0,
                "mark_count": 2,
                "jump_count": 1,
                "last_marked_at": "2026-04-18T12:00:00Z",
                "auto_replay_count_used": 2,
            }
        ]
        return 77, True

    monkeypatch.setattr(
        router.content_review_service,
        "enqueue_podcast_episode_item",
        fake_enqueue,
        raising=False,
    )

    payload = await router.enqueue_podcast_content_review_item(
        episode_id=9,
        req=EnqueuePodcastContentReviewRequest(
            unclear_marks=[
                {
                    "sentence": "Hard line",
                    "sentence_index": 2,
                    "source_id": "podcast:9:2",
                    "marked_at_time": 11.5,
                    "start_time": 10.0,
                    "end_time": 12.0,
                    "mark_count": 2,
                    "jump_count": 1,
                    "last_marked_at": "2026-04-18T12:00:00Z",
                    "auto_replay_count_used": 2,
                }
            ]
        ),
        user_id="u1",
        db=object(),
    )

    assert payload.item_id == 77
    assert payload.created is True


@pytest.mark.asyncio
async def test_content_review_router_passes_json_serializable_payloads(monkeypatch):
    router = _load_router_module()
    captured = {}
    event_time = datetime(2026, 4, 18, 12, 0, tzinfo=UTC)

    async def fake_complete(**kwargs):
        captured["complete"] = kwargs
        return {
            "review_item_id": 7,
            "review_session_id": 70,
            "status": "completed",
            "result_stage": 2,
            "result_next_due_at": datetime.now(UTC),
            "signal_count": 1,
            "result_summary": {},
        }

    async def fake_update(**kwargs):
        captured["update"] = kwargs
        return {
            "review_session_id": kwargs["review_session_id"],
            "progress_state": kwargs["progress_state"],
        }

    monkeypatch.setattr(
        router.content_review_service,
        "complete_content_review_session",
        fake_complete,
    )
    monkeypatch.setattr(
        router.content_review_service,
        "update_content_review_session_progress",
        fake_update,
    )

    await router.complete_content_review_item(
        item_id=7,
        req=CompleteContentReviewRequest(
            review_session_id=70,
            signal_count=1,
            signals=[
                {
                    "signal_type": "podcast_unclear_sentence",
                    "signal_key": "podcast:7:1",
                    "sentence_index": 1,
                    "sentence_text": "Hard line",
                    "metadata": {"reviewed_at": event_time},
                }
            ],
        ),
        user_id="u1",
        db=object(),
    )
    await router.update_content_review_session_progress(
        item_id=7,
        session_id=70,
        req=UpdateContentReviewProgressRequest(
            progress_state={"review_type": "podcast_episode"}
        ),
        user_id="u1",
        db=object(),
    )

    assert captured["complete"]["signals"][0]["metadata"]["reviewed_at"] == (
        "2026-04-18T12:00:00Z"
    )
    assert captured["update"]["progress_state"] == {
        "review_type": "podcast_episode",
        "active_signal_key": None,
        "completed_signal_keys": [],
        "session_fail_counts": {},
        "revealed_signal_keys": [],
        "context_visible_signal_keys": [],
        "review_complete": False,
    }
