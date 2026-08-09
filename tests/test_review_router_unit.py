from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError

from app.api.routers.learning import review as router
from app.core.datetime_utils import utc_now
from app.models.content.content_schemas import (
    BlockType,
    ContentBlock,
    ContentBundle,
    SourceType,
)
from app.models.orm import (
    ContentSource,
    ReviewItem,
    ReviewLog,
    SourceItem,
    SourceItemUnit,
    UserMasteredLexicalItem,
)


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
async def test_queue_random_and_stats_apply_mastery_projection_before_limits(
    db_session,
):
    now = utc_now()
    db_session.add(
        UserMasteredLexicalItem(
            user_id="u1",
            item_type="word",
            canonical_text="known",
        )
    )
    hidden_lookup = ReviewItem(
        user_id="u1",
        source_id="manual:hidden",
        sentence_index=0,
        sentence_text="Known.",
        highlighted_items=["known"],
        enrollment_reasons=["lookup"],
        next_review_at=now - timedelta(days=3),
    )
    persistent_sentence = ReviewItem(
        user_id="u1",
        source_id="manual:persistent",
        sentence_index=1,
        sentence_text="Known in a difficult sentence.",
        highlighted_items=["known"],
        enrollment_reasons=["explicit_sentence"],
        next_review_at=now - timedelta(days=2),
    )
    active_lookup = ReviewItem(
        user_id="u1",
        source_id="manual:active",
        sentence_index=2,
        sentence_text="Fresh.",
        highlighted_items=["fresh"],
        enrollment_reasons=["lookup"],
        next_review_at=now - timedelta(days=1),
    )
    future_sentence = ReviewItem(
        user_id="u1",
        source_id="manual:future",
        sentence_index=3,
        sentence_text="Future.",
        highlighted_items=[],
        enrollment_reasons=["sentence_unclear"],
        next_review_at=now + timedelta(days=1),
    )
    db_session.add_all(
        [hidden_lookup, persistent_sentence, active_lookup, future_sentence]
    )
    await db_session.flush()
    db_session.add_all(
        [
            ReviewLog(
                review_item_id=hidden_lookup.id,
                quality=3,
                interval_at_review=1.0,
            ),
            ReviewLog(
                review_item_id=active_lookup.id,
                quality=3,
                interval_at_review=1.0,
            ),
        ]
    )
    await db_session.commit()

    queue = await router.get_review_queue(user_id="u1", limit=1, db=db_session)
    assert queue.count == 2
    assert [item.id for item in queue.items] == [persistent_sentence.id]
    assert queue.items[0].highlighted_items == []

    random_items = await router.get_random_review(
        user_id="u1", limit=20, db=db_session
    )
    assert random_items.count == 3
    assert hidden_lookup.id not in {item.id for item in random_items.items}

    stats = await router.get_review_stats(user_id="u1", db=db_session)
    assert stats["total_items"] == 3
    assert stats["due_items"] == 2
    assert stats["total_reviews"] == 1
    assert stats["average_easiness_factor"] == 2.5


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
    item = SourceItem(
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
    db_session.add(item)
    await db_session.flush()
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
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
            ReviewItem(
                user_id="u1",
                source_id="epub:book:0",
                sentence_index=0,
                sentence_text="Visible sentence.",
                next_review_at=now,
            ),
            ReviewItem(
                user_id="u1",
                source_id="epub:missing:0",
                sentence_index=0,
                sentence_text="Stale sentence.",
                next_review_at=now,
            ),
        ]
    )
    await db_session.commit()

    queue = await router.get_review_queue(user_id="u1", limit=20, db=db_session)

    assert queue.count == 1
    assert [item.source_id for item in queue.items] == ["epub:book:0"]
    assert queue.items[0].source_title == "Test Book"
    assert queue.items[0].chapter_title == "Chapter 1"
    assert (
        queue.items[0].cover_url
        == "/api/content/asset?source_id=local-book:book:0&path=cover-large&v=v1"
    )


@pytest.mark.asyncio
async def test_complete_review_validation_not_found_and_success(monkeypatch):
    with pytest.raises(HTTPException) as exc:
        await router.complete_review(
            router.CompleteReviewRequest(item_id=1, quality=4),
            user_id="u1",
            db=_FakeDB([]),
        )
    assert exc.value.status_code == 400

    db_not_found = _FakeDB([_ExecResult(scalar_one_or_none=None)])
    with pytest.raises(HTTPException) as exc2:
        await router.complete_review(
            router.CompleteReviewRequest(item_id=1, quality=3),
            user_id="u1",
            db=db_not_found,
        )
    assert exc2.value.status_code == 404

    now = datetime.utcnow()
    item = SimpleNamespace(
        id=1,
        easiness_factor=2.5,
        interval_days=1.0,
        repetition=0,
        next_review_at=now,
    )
    db = _FakeDB([_ExecResult(scalar_one_or_none=item)])
    monkeypatch.setattr(
        router,
        "calculate_sm2",
        lambda quality, ef, interval, repetition: {
            "new_ef": 2.6,
            "new_interval": 3.0,
            "new_repetition": 1,
        },
    )
    out = await router.complete_review(
        router.CompleteReviewRequest(item_id=1, quality=3, duration_ms=123),
        user_id="u1",
        db=db,
    )
    assert out.new_interval == 3.0
    assert db.committed == 1
    assert len(db.added) == 1


@pytest.mark.asyncio
async def test_create_review_item_existing_new_and_conflict(monkeypatch):
    now = datetime.utcnow()
    existing = SimpleNamespace(
        id=7,
        highlighted_items=["old"],
        enrollment_reasons=["lookup"],
        next_review_at=now,
    )

    db_existing = _FakeDB(
        [
            _ExecResult(rows=[]),
            _ExecResult(scalar_one_or_none=existing),
        ]
    )
    req = router.CreateReviewRequest(
        source_id="epub:book:0",
        sentence_index=0,
        sentence_text="text",
        highlighted_items=["new"],
        enrollment_reason="lookup",
    )
    out = await router.create_review_item(req, user_id="u1", db=db_existing)
    assert out.id == 7
    assert set(existing.highlighted_items) == {"old", "new"}
    assert db_existing.committed == 1

    db_new = _FakeDB(
        [
            _ExecResult(rows=[]),
            _ExecResult(scalar_one_or_none=None),
        ]
    )

    async def _refresh_assign_id(obj):
        obj.id = 99

    db_new.refresh = _refresh_assign_id  # type: ignore[assignment]
    out2 = await router.create_review_item(
        router.CreateReviewRequest(
            source_id="epub:book:1",
            sentence_index=1,
            sentence_text="text",
            enrollment_reason="explicit_sentence",
        ),
        user_id="u1",
        db=db_new,
    )
    assert out2.id == 99
    assert db_new.committed == 1

    db_conflict = _FakeDB(
        [
            _ExecResult(rows=[]),
            _ExecResult(scalar_one_or_none=None),
            _ExecResult(
                scalar_one_or_none=SimpleNamespace(
                    id=88,
                    next_review_at=datetime.utcnow(),
                    highlighted_items=[],
                    enrollment_reasons=["explicit_sentence"],
                )
            ),
        ]
    )

    async def _conflict_commit():
        if db_conflict.committed == 0:
            db_conflict.committed += 1
            raise IntegrityError("stmt", "params", Exception("dup"))
        db_conflict.committed += 1

    db_conflict.commit = _conflict_commit  # type: ignore[assignment]
    out3 = await router.create_review_item(
        router.CreateReviewRequest(
            source_id="epub:book:2",
            sentence_index=2,
            sentence_text="text",
            enrollment_reason="explicit_sentence",
        ),
        user_id="u1",
        db=db_conflict,
    )
    assert out3.id == 88
    assert db_conflict.rolled_back == 1


@pytest.mark.asyncio
async def test_get_memory_curve_and_context_and_undo(monkeypatch):
    async def _curve_data(_user_id):
        return {
            "ebbinghaus": [{"day": 1, "retention": 0.6}],
            "actual": [{"day": 2, "retention": None}],
            "total_reviews": 4,
            "successful_reviews": 3,
        }

    import app.database as db_module

    monkeypatch.setattr(db_module, "get_memory_curve_data", _curve_data)
    monkeypatch.setattr(router, "calculate_theoretical_retention", lambda day: 0.5)
    curve = await router.get_memory_curve(user_id="u1", db=object())
    assert curve.theoretical[0].retention_rate == 60.0
    assert curve.actual[0].retention_rate == 50.0

    db_no_item = _FakeDB([_ExecResult(scalar_one_or_none=None)])
    with pytest.raises(HTTPException) as exc:
        await router.get_review_context(item_id=1, user_id="u1", db=db_no_item)
    assert exc.value.status_code == 404

    item_non_epub = SimpleNamespace(
        source_id="podcast:1:2", sentence_text="T", sentence_index=0
    )
    db_non_epub = _FakeDB([_ExecResult(scalar_one_or_none=item_non_epub)])
    monkeypatch.setattr(router, "parse_epub_source_id", lambda _sid: None)
    ctx = await router.get_review_context(item_id=1, user_id="u1", db=db_non_epub)
    assert ctx.target_sentence == "T"

    item_epub = SimpleNamespace(
        source_id="epub:book:0", sentence_text="target", sentence_index=999
    )
    db_epub = _FakeDB([_ExecResult(scalar_one_or_none=item_epub)])
    monkeypatch.setattr(router, "parse_epub_source_id", lambda _sid: ("book", 0))

    bundle = ContentBundle(
        id="epub:book:0",
        source_type=SourceType.EPUB,
        title="Chapter",
        blocks=[
            ContentBlock(
                type=BlockType.PARAGRAPH, text="", sentences=["prev", "target", "next"]
            )
        ],
        metadata={"filename": "book.epub"},
    )

    import app.services.content.core.content_service as content_service_module

    async def _get_content(**_kwargs):
        return bundle

    monkeypatch.setattr(
        content_service_module.content_service, "get_content", _get_content
    )
    ctx2 = await router.get_review_context(item_id=1, user_id="u1", db=db_epub)
    assert ctx2.previous_sentence == "prev"
    assert ctx2.next_sentence == "next"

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
        enrollment_reasons=["legacy"],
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
    db_undo = _FakeDB(
        [
            _ExecResult(scalar_one_or_none=latest_log),
            _ExecResult(scalars_all=history_logs),
            _ExecResult(scalar=datetime.utcnow() - timedelta(days=10)),
            _ExecResult(rows=[]),
        ]
    )
    db_undo.get_map[77] = item
    undone = await router.undo_last_review(user_id="u1", db=db_undo)
    assert undone.id == 77
    assert db_undo.deleted[0] is latest_log
    assert db_undo.committed == 1

    db_no_log = _FakeDB([_ExecResult(scalar_one_or_none=None)])
    with pytest.raises(HTTPException) as exc2:
        await router.undo_last_review(user_id="u1", db=db_no_log)
    assert exc2.value.status_code == 404
