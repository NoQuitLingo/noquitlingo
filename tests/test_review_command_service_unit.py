from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy.exc import IntegrityError

from app.core.datetime_utils import utc_now
from app.models.learning.review_schemas import (
    CompleteReviewRequest,
    CreateReviewRequest,
)
from app.models.orm import UserMasteredLexicalItem
from app.services.learning import review_command_service


class _ExecResult:
    def __init__(
        self, scalar_one_or_none=None, scalar=None, scalars_all=None, rows=None
    ):
        self._scalar_one_or_none = scalar_one_or_none
        self._scalar = scalar
        self._scalars_all = scalars_all or []
        self._rows = rows or []

    def scalar_one_or_none(self):
        return self._scalar_one_or_none

    def scalar(self):
        return self._scalar

    def scalars(self):
        return SimpleNamespace(all=lambda: list(self._scalars_all))

    def all(self):
        return list(self._rows)


class _FakeDB:
    def __init__(self, results):
        self._results = list(results)
        self.added = []
        self.deleted = []
        self.committed = 0
        self.rolled_back = 0
        self.refreshed = []
        self.get_map = {}

    async def execute(self, _stmt):
        return self._results.pop(0)

    def add(self, obj):
        self.added.append(obj)

    async def get(self, _model, key):
        return self.get_map.get(key)

    async def delete(self, obj):
        self.deleted.append(obj)

    async def commit(self):
        self.committed += 1

    async def rollback(self):
        self.rolled_back += 1

    async def refresh(self, obj):
        self.refreshed.append(obj)


@pytest.mark.asyncio
async def test_complete_review_updates_sm2_and_log(monkeypatch):
    now = datetime.utcnow()
    item = SimpleNamespace(
        id=1,
        easiness_factor=2.5,
        interval_days=1.0,
        repetition=0,
        next_review_at=now,
    )
    db = _FakeDB([_ExecResult(scalar_one_or_none=item)])

    async def _noop_bump(user_id):
        _ = user_id

    monkeypatch.setattr(
        review_command_service,
        "_bump_review_and_vocab_versions",
        _noop_bump,
    )

    result = await review_command_service.complete_review_command(
        db=db,
        user_id="u1",
        req=CompleteReviewRequest(item_id=1, quality=3, duration_ms=120),
        calculate_sm2_fn=lambda **kwargs: {
            "new_ef": 2.7,
            "new_interval": 3.0,
            "new_repetition": 1,
        },
    )

    assert result.interval_days == 3.0
    assert result.repetition == 1
    assert db.committed == 1
    assert len(db.added) == 1


@pytest.mark.asyncio
async def test_create_review_item_is_idempotent_on_conflict(monkeypatch):
    db = _FakeDB(
        [
            _ExecResult(rows=[]),
            _ExecResult(scalar_one_or_none=None),
            _ExecResult(
                scalar_one_or_none=SimpleNamespace(
                    id=88,
                    next_review_at=datetime.utcnow(),
                    highlighted_items=["run"],
                    enrollment_reasons=["lookup"],
                )
            ),
        ]
    )

    async def fake_commit():
        if db.committed == 0:
            db.committed += 1
            raise IntegrityError("stmt", "params", Exception("dup"))
        db.committed += 1

    async def _noop_bump(user_id):
        _ = user_id

    monkeypatch.setattr(
        review_command_service,
        "_bump_review_and_vocab_versions",
        _noop_bump,
    )
    db.commit = fake_commit  # type: ignore[assignment]

    result = await review_command_service.create_review_item_command(
        db=db,
        user_id="u1",
        req=CreateReviewRequest(
            source_id="epub:book:0",
            sentence_index=0,
            sentence_text="text",
            highlighted_items=["Run"],
            enrollment_reason="lookup",
        ),
    )

    assert result.id == 88
    assert db.rolled_back == 1


@pytest.mark.asyncio
async def test_undo_last_review_restores_previous_state(monkeypatch):
    latest_log = SimpleNamespace(
        id=11,
        review_item_id=77,
        interval_at_review=2.0,
        quality=3,
    )
    item = SimpleNamespace(
        id=77,
        source_id="epub:book:0",
        sentence_index=0,
        sentence_text="s",
        highlighted_items=[],
        difficulty_type="vocabulary",
        interval_days=4.0,
        easiness_factor=2.5,
        repetition=2,
        next_review_at=datetime.utcnow(),
        created_at=datetime.utcnow(),
        last_reviewed_at=None,
    )
    history_logs = [
        SimpleNamespace(quality=5, reviewed_at=datetime.utcnow() - timedelta(days=1)),
        SimpleNamespace(quality=4, reviewed_at=datetime.utcnow() - timedelta(days=2)),
        SimpleNamespace(quality=2, reviewed_at=datetime.utcnow() - timedelta(days=3)),
    ]
    db = _FakeDB(
        [
            _ExecResult(scalar_one_or_none=latest_log),
            _ExecResult(scalars_all=history_logs),
            _ExecResult(scalar=datetime.utcnow() - timedelta(days=10)),
        ]
    )
    db.get_map[77] = item

    async def _noop_bump(user_id):
        _ = user_id

    monkeypatch.setattr(
        review_command_service,
        "_bump_review_and_vocab_versions",
        _noop_bump,
    )

    result = await review_command_service.undo_last_review_command(
        db=db,
        user_id="u1",
    )

    assert result.id == 77
    assert db.deleted[0] is latest_log
    assert db.committed == 1


@pytest.mark.asyncio
async def test_review_upsert_canonicalizes_targets_and_merges_reasons(
    db_session, monkeypatch
):
    async def _noop_bump(_user_id):
        return None

    monkeypatch.setattr(
        review_command_service,
        "_bump_review_and_vocab_versions",
        _noop_bump,
    )

    item = await review_command_service.upsert_review_item_command(
        db=db_session,
        user_id="u1",
        source_id="epub:book:0",
        sentence_index=4,
        sentence_text="Run and take care.",
        highlighted_items=[" RUN ", "take\u00a0care"],
        difficulty_type="vocabulary",
        enrollment_reasons=["lookup"],
        next_review_at=utc_now(),
    )
    merged = await review_command_service.upsert_review_item_command(
        db=db_session,
        user_id="u1",
        source_id="epub:book:0",
        sentence_index=4,
        sentence_text="Run and take care.",
        highlighted_items=["run", "Figure Out"],
        difficulty_type="vocabulary",
        enrollment_reasons=["sentence_unclear"],
        next_review_at=utc_now(),
    )

    assert merged.id == item.id
    assert merged.highlighted_items == ["run", "take care", "figure out"]
    assert merged.enrollment_reasons == ["lookup", "sentence_unclear"]


@pytest.mark.asyncio
async def test_review_upsert_does_not_insert_currently_mastered_target(
    db_session, monkeypatch
):
    async def _noop_bump(_user_id):
        return None

    monkeypatch.setattr(
        review_command_service,
        "_bump_review_and_vocab_versions",
        _noop_bump,
    )
    db_session.add(
        UserMasteredLexicalItem(
            user_id="u1",
            item_type="word",
            canonical_text="known",
        )
    )
    await db_session.commit()

    item = await review_command_service.upsert_review_item_command(
        db=db_session,
        user_id="u1",
        source_id="epub:book:0",
        sentence_index=5,
        sentence_text="Known.",
        highlighted_items=["KNOWN"],
        difficulty_type="vocabulary",
        enrollment_reasons=["lookup"],
        next_review_at=utc_now(),
    )

    assert item.highlighted_items == []
    assert item.enrollment_reasons == ["lookup"]
