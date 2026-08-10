from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy.exc import IntegrityError


def _load_compute_next_stage():
    try:
        from app.services.learning.content_review_service import compute_next_stage
    except Exception as exc:  # pragma: no cover - red phase helper
        pytest.fail(f"compute_next_stage unavailable: {exc}")

    return compute_next_stage


def _load_build_podcast_signal_seed():
    try:
        from app.services.learning.content_review_service import (
            build_podcast_signal_seed,
        )
    except Exception as exc:  # pragma: no cover - red phase helper
        pytest.fail(f"build_podcast_signal_seed unavailable: {exc}")

    return build_podcast_signal_seed


def _load_build_podcast_signal_upserts():
    try:
        from app.services.learning.content_review_service import (
            build_podcast_signal_upserts,
        )
    except Exception as exc:  # pragma: no cover - red phase helper
        pytest.fail(f"build_podcast_signal_upserts unavailable: {exc}")

    return build_podcast_signal_upserts


def _load_build_review_cover_metadata():
    try:
        from app.services.learning.content_review_service import (
            build_review_cover_metadata,
        )
    except Exception as exc:  # pragma: no cover - red phase helper
        pytest.fail(f"build_review_cover_metadata unavailable: {exc}")

    return build_review_cover_metadata


def _load_service_module():
    try:
        from app.services.learning import content_review_service as module
    except Exception as exc:  # pragma: no cover - red phase helper
        pytest.fail(f"content_review_service module unavailable: {exc}")

    return module


@pytest.mark.asyncio
async def test_reading_review_queue_excludes_page_based_and_unindexed_epub_items(
    db_session,
):
    from app.models.orm import (
        ContentReviewItem,
        ContentSource,
        SourceItem,
        SourceItemUnit,
    )

    service = _load_service_module()
    now = datetime.now(UTC)
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Reading",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="book-id",
        title="Book",
        cover_url="https://example.com/book-cover.jpg",
        item_type="book",
        status="active",
        detail_json={
            "indexed_epub_book_id": "book-id",
            "local_book_id": "book-id",
            "cover": {
                "thumbnail_asset_key": "local-book/book-id/v1-thumb.webp",
                "version": "v1",
            },
        },
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add_all(
        [
            SourceItemUnit(
                source_item_id=item.id,
                source_id="epub:book-id:0",
                source_type="epub",
                unit_index=0,
                title="Readable Chapter",
                progress_unit="sentence",
                progress_total=12,
                content_profile="prose",
                status="active",
                detail_json={},
            ),
            SourceItemUnit(
                source_item_id=item.id,
                source_id="epub:book-id:1",
                source_type="epub",
                unit_index=1,
                title="Image Page",
                progress_unit="page",
                progress_total=1,
                content_profile="image_pages",
                status="active",
                detail_json={},
            ),
        ]
    )
    db_session.add_all(
        [
            ContentReviewItem(
                user_id="u1",
                review_type="reading_chapter",
                source_type="epub",
                content_scope_id="epub:book-id:0",
                title="Readable Chapter",
                subtitle="book-id",
                status="active",
                current_stage=0,
                next_due_at=now - timedelta(days=1),
                metadata_json={"total_sentences": 12},
            ),
            ContentReviewItem(
                user_id="u1",
                review_type="reading_chapter",
                source_type="epub",
                content_scope_id="epub:book-id:1",
                title="Image Page",
                status="active",
                current_stage=0,
                next_due_at=now - timedelta(days=1),
                metadata_json={"total_sentences": 1},
            ),
            ContentReviewItem(
                user_id="u1",
                review_type="reading_chapter",
                source_type="epub",
                content_scope_id="epub:stale-alias:0",
                title="Stale Alias",
                status="active",
                current_stage=0,
                next_due_at=now - timedelta(days=1),
                metadata_json={"total_sentences": 12},
            ),
        ]
    )
    await db_session.commit()

    items, due_count, total_count = await service.get_due_queue(
        db=db_session,
        user_id="u1",
        review_type="reading_chapter",
        limit=20,
    )

    assert [item.content_scope_id for item in items] == ["epub:book-id:0"]
    assert items[0].subtitle == "Book"
    assert items[0].metadata_json["image_url"] == (
        "/api/content/asset?source_id=local-book:book-id:0&path=cover-large&v=v1"
    )
    assert items[0].metadata_json["thumbnail_url"] == (
        "/api/content/asset?source_id=local-book:book-id:0&path=cover-thumb&v=v1"
    )
    assert items[0].metadata_json["cover_url"] == "https://example.com/book-cover.jpg"
    assert due_count == 1
    assert total_count == 1


@pytest.mark.asyncio
async def test_podcast_review_metadata_uses_cached_large_artwork(db_session):
    from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
    from app.models.orm import ContentReviewItem

    service = _load_service_module()
    feed = PodcastFeed(
        rss_url="https://example.com/feed.xml",
        title="Feed",
        description=None,
        author=None,
        image_url="https://cdn.example.com/feed.jpg",
    )
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid="episode-guid",
        title="Episode",
        description=None,
        audio_url="https://cdn.example.com/episode.mp3",
        duration_seconds=120,
        image_url="https://cdn.example.com/episode.jpg",
        published_at=datetime.now(UTC),
    )
    db_session.add(episode)
    await db_session.flush()

    item_id, created = await service.enqueue_podcast_episode_item(
        db=db_session,
        user_id="u1",
        episode_id=episode.id,
        unclear_marks=[
            {
                "sentence_index": 2,
                "source_id": f"podcast:{episode.id}:2",
                "sentence": "A sentence that needs review.",
                "start_time": 10.0,
                "end_time": 12.0,
                "mark_count": 1,
            }
        ],
    )

    item = await db_session.get(ContentReviewItem, item_id)

    assert created is True
    assert item is not None
    assert item.metadata_json["thumbnail_url"] == (
        f"/api/podcast/episode/{episode.id}/artwork?variant=thumb"
    )
    assert item.metadata_json["image_url"] == (
        f"/api/podcast/episode/{episode.id}/artwork?variant=large"
    )
    assert item.metadata_json["cover_url"] == "https://cdn.example.com/episode.jpg"


class _FakeScalarResult:
    def __init__(self, value):
        self._value = value

    def scalar_one_or_none(self):
        return self._value


class _FakeListResult:
    def __init__(self, values):
        self._values = list(values)

    def scalars(self):
        return self

    def all(self):
        return list(self._values)


class _FakeDb:
    def __init__(self, execute_results):
        self._execute_results = list(execute_results)
        self.rollback_calls = 0
        self.commit_calls = 0
        self.flush_calls = 0
        self.added = []
        self.refreshed = []

    async def execute(self, _stmt):
        if not self._execute_results:
            raise AssertionError("No fake execute result configured")
        return self._execute_results.pop(0)

    def add(self, instance):
        self.added.append(instance)

    async def rollback(self):
        self.rollback_calls += 1

    async def commit(self):
        self.commit_calls += 1

    async def flush(self):
        self.flush_calls += 1

    async def refresh(self, instance):
        self.refreshed.append(instance)


def test_compute_next_stage_for_reading():
    compute_next_stage = _load_compute_next_stage()

    assert (
        compute_next_stage(
            "reading_chapter", current_stage=0, outcome="completed", signal_count=0
        )
        == 1
    )
    assert (
        compute_next_stage(
            "reading_chapter", current_stage=2, outcome="completed", signal_count=1
        )
        == 2
    )
    assert (
        compute_next_stage(
            "reading_chapter", current_stage=2, outcome="completed", signal_count=3
        )
        == 1
    )


def test_compute_next_stage_for_interrupted_session():
    compute_next_stage = _load_compute_next_stage()

    assert (
        compute_next_stage(
            "reading_chapter", current_stage=4, outcome="interrupted", signal_count=0
        )
        == 4
    )


def test_compute_next_stage_for_abandoned_session():
    compute_next_stage = _load_compute_next_stage()

    assert (
        compute_next_stage(
            "reading_chapter", current_stage=4, outcome="abandoned", signal_count=0
        )
        == 0
    )


def test_compute_next_stage_for_podcast():
    compute_next_stage = _load_compute_next_stage()

    assert (
        compute_next_stage(
            "podcast_episode", current_stage=1, outcome="completed", signal_count=0
        )
        == 2
    )
    assert (
        compute_next_stage(
            "podcast_episode", current_stage=1, outcome="completed", signal_count=2
        )
        == 1
    )
    assert (
        compute_next_stage(
            "podcast_episode", current_stage=1, outcome="completed", signal_count=4
        )
        == 0
    )


def test_build_podcast_signal_seed_dedupes_and_merges_mark_count():
    build_podcast_signal_seed = _load_build_podcast_signal_seed()

    unclear_marks = [
        {
            "sentence": "A",
            "sentence_index": 2,
            "source_id": "podcast:9:2",
            "start_time": 10.0,
            "end_time": 12.0,
            "mark_count": 2,
        },
        {
            "sentence": "A",
            "sentence_index": 2,
            "source_id": "podcast:9:2",
            "start_time": 10.0,
            "end_time": 12.0,
            "mark_count": 1,
        },
    ]

    seeded = build_podcast_signal_seed(unclear_marks)

    assert len(seeded) == 1
    assert seeded[0]["signal_key"] == "podcast:9:2"
    assert seeded[0]["sentence_index"] == 2
    assert seeded[0]["mark_count"] == 3


def test_build_podcast_signal_upserts_only_adds_new_mark_count():
    build_podcast_signal_upserts = _load_build_podcast_signal_upserts()

    existing_signals = [
        SimpleNamespace(signal_key="podcast:9:2", mark_count=3),
    ]
    seeds = [
        {
            "signal_type": "podcast_unclear_sentence",
            "signal_key": "podcast:9:2",
            "sentence_index": 2,
            "sentence_text": "A",
            "signal_text": None,
            "start_time_seconds": 10.0,
            "end_time_seconds": 12.0,
            "mark_count": 4,
            "review_fail_count": 0,
            "metadata": {},
        },
        {
            "signal_type": "podcast_unclear_sentence",
            "signal_key": "podcast:9:4",
            "sentence_index": 4,
            "sentence_text": "B",
            "signal_text": None,
            "start_time_seconds": 20.0,
            "end_time_seconds": 22.0,
            "mark_count": 2,
            "review_fail_count": 0,
            "metadata": {},
        },
    ]

    upserts = build_podcast_signal_upserts(existing_signals, seeds)
    upserts_by_key = {item["signal_key"]: item for item in upserts}

    assert upserts_by_key["podcast:9:2"]["mark_count"] == 1
    assert upserts_by_key["podcast:9:4"]["mark_count"] == 2


def test_build_review_cover_metadata_prefers_thumbnail_then_cover_url():
    build_review_cover_metadata = _load_build_review_cover_metadata()

    metadata = build_review_cover_metadata(
        existing={"label": "Chapter"},
        cover={
            "thumbnail_url": "/api/content/asset?source_id=local-book:abc:0&path=cover-thumb",
            "image_url": "https://example.com/full.jpg",
        },
        cover_url="https://example.com/original.jpg",
    )

    assert metadata["label"] == "Chapter"
    assert metadata["thumbnail_url"] == (
        "/api/content/asset?source_id=local-book:abc:0&path=cover-thumb"
    )
    assert metadata["image_url"] == "https://example.com/full.jpg"
    assert metadata["cover_url"] == "https://example.com/original.jpg"


def test_build_review_cover_metadata_keeps_existing_without_new_candidates():
    build_review_cover_metadata = _load_build_review_cover_metadata()

    metadata = build_review_cover_metadata(
        existing={"thumbnail_url": "https://example.com/existing-thumb.jpg"},
        cover=None,
        cover_url=None,
    )

    assert metadata == {"thumbnail_url": "https://example.com/existing-thumb.jpg"}


def test_build_session_result_payload_normalizes_naive_result_next_due_at():
    service = _load_service_module()
    naive_next_due_at = datetime(2026, 7, 3, 8, 30)
    session = SimpleNamespace(
        id=700,
        status="completed",
        result_stage=2,
        result_next_due_at=naive_next_due_at,
        signal_count=1,
        result_summary={},
    )

    payload = service.build_session_result_payload(session=session, review_item_id=7)

    assert payload["result_next_due_at"].tzinfo is not None
    assert payload["result_next_due_at"].utcoffset().total_seconds() == 0


@pytest.mark.asyncio
async def test_complete_content_review_session_derives_signal_count_from_signals(
    monkeypatch,
):
    service = _load_service_module()
    now = datetime.now(UTC)
    item = SimpleNamespace(
        id=7,
        review_type="reading_chapter",
        current_stage=1,
        next_due_at=now,
        last_reviewed_at=None,
    )
    session = SimpleNamespace(
        id=70,
        review_item_id=7,
        user_id="u1",
        status="active",
        ended_at=None,
        signal_count=None,
        result_stage=None,
        result_next_due_at=None,
        result_summary=None,
    )
    db = _FakeDb([_FakeScalarResult(session)])
    upsert_calls = []

    async def fake_get_item(*, db, user_id, item_id):
        assert user_id == "u1"
        assert item_id == 7
        return item

    async def fake_upsert(**kwargs):
        upsert_calls.append(kwargs)
        return SimpleNamespace(), True

    monkeypatch.setattr(service, "get_content_review_item", fake_get_item)
    monkeypatch.setattr(service, "upsert_content_review_signal", fake_upsert)

    payload = await service.complete_content_review_session(
        db=db,
        user_id="u1",
        item_id=7,
        review_session_id=70,
        signal_count=0,
        signals=[
            {
                "signal_type": "reading_review_token",
                "signal_key": "epub:book:0:hard",
                "sentence_index": 2,
                "sentence_text": "Hard sentence",
                "signal_text": "hard",
                "mark_count": 1,
                "review_fail_count": 0,
                "metadata": {},
            }
        ],
    )

    assert upsert_calls
    assert payload["signal_count"] == 1
    assert item.current_stage == 1


@pytest.mark.asyncio
async def test_complete_content_review_session_preserves_explicit_aggregate_signal_count(
    monkeypatch,
):
    service = _load_service_module()
    now = datetime.now(UTC)
    item = SimpleNamespace(
        id=8,
        review_type="podcast_episode",
        current_stage=1,
        next_due_at=now,
        last_reviewed_at=None,
    )
    session = SimpleNamespace(
        id=80,
        review_item_id=8,
        user_id="u1",
        status="active",
        ended_at=None,
        signal_count=None,
        result_stage=None,
        result_next_due_at=None,
        result_summary=None,
    )
    db = _FakeDb([_FakeScalarResult(session)])

    async def fake_get_item(*, db, user_id, item_id):
        return item

    async def fake_upsert(**kwargs):
        return SimpleNamespace(), True

    monkeypatch.setattr(service, "get_content_review_item", fake_get_item)
    monkeypatch.setattr(service, "upsert_content_review_signal", fake_upsert)

    payload = await service.complete_content_review_session(
        db=db,
        user_id="u1",
        item_id=8,
        review_session_id=80,
        signal_count=3,
        signals=[
            {
                "signal_type": "podcast_unclear_sentence",
                "signal_key": "podcast:8:2",
                "sentence_index": 2,
                "sentence_text": "Hard sentence",
                "review_fail_count": 2,
                "mark_count": 0,
                "metadata": {},
            }
        ],
    )

    assert payload["signal_count"] == 3
    assert item.current_stage == 0


@pytest.mark.asyncio
async def test_complete_podcast_review_session_keeps_zero_high_difficulty_count(
    monkeypatch,
):
    service = _load_service_module()
    now = datetime.now(UTC)
    item = SimpleNamespace(
        id=10,
        review_type="podcast_episode",
        current_stage=1,
        next_due_at=now,
        last_reviewed_at=None,
    )
    session = SimpleNamespace(
        id=100,
        review_item_id=10,
        user_id="u1",
        status="active",
        ended_at=None,
        signal_count=None,
        result_stage=None,
        result_next_due_at=None,
        result_summary=None,
    )
    db = _FakeDb([_FakeScalarResult(session)])

    async def fake_get_item(*, db, user_id, item_id):
        return item

    async def fake_upsert(**kwargs):
        return SimpleNamespace(), True

    monkeypatch.setattr(service, "get_content_review_item", fake_get_item)
    monkeypatch.setattr(service, "upsert_content_review_signal", fake_upsert)

    payload = await service.complete_content_review_session(
        db=db,
        user_id="u1",
        item_id=10,
        review_session_id=100,
        signal_count=0,
        signals=[
            {
                "signal_type": "podcast_unclear_sentence",
                "signal_key": "podcast:10:2",
                "sentence_index": 2,
                "sentence_text": "Needs one replay",
                "review_fail_count": 1,
                "mark_count": 0,
                "metadata": {},
            }
        ],
    )

    assert payload["signal_count"] == 0
    assert item.current_stage == 2


@pytest.mark.asyncio
async def test_start_content_review_session_rejects_unavailable_items(monkeypatch):
    service = _load_service_module()
    now = datetime.now(UTC)

    async def fake_get_item(*, db, user_id, item_id):
        return SimpleNamespace(
            id=item_id,
            user_id=user_id,
            review_type="reading_chapter",
            current_stage=0,
            next_due_at=now + timedelta(days=1),
            status="active",
        )

    monkeypatch.setattr(service, "get_content_review_item", fake_get_item)

    with pytest.raises(service.ContentReviewItemUnavailableError):
        await service.start_content_review_session(
            db=_FakeDb([_FakeListResult([])]),
            user_id="u1",
            item_id=9,
        )


@pytest.mark.asyncio
async def test_start_content_review_session_accepts_sqlite_naive_due_timestamp(
    db_session,
):
    from app.models.orm import ContentReviewItem

    service = _load_service_module()
    item = ContentReviewItem(
        user_id="u1",
        review_type="reading_chapter",
        source_type="epub",
        content_scope_id="epub:sqlite-book:0",
        title="SQLite Chapter",
        status="active",
        current_stage=0,
        next_due_at=(datetime.now(UTC) - timedelta(minutes=5)).replace(tzinfo=None),
        metadata_json={"total_sentences": 3},
    )
    db_session.add(item)
    await db_session.flush()
    item_id = item.id
    await db_session.commit()
    db_session.expunge_all()

    returned_item, session, resumed = await service.start_content_review_session(
        db=db_session,
        user_id="u1",
        item_id=item_id,
        commit=False,
    )

    assert returned_item.id == item_id
    assert returned_item.next_due_at.tzinfo is not None
    assert session.status == "active"
    assert resumed is False


@pytest.mark.asyncio
async def test_start_content_review_session_recovers_from_duplicate_session_insert(
    monkeypatch,
):
    service = _load_service_module()
    now = datetime.now(UTC)
    item = SimpleNamespace(
        id=12,
        user_id="u1",
        review_type="reading_chapter",
        current_stage=0,
        next_due_at=now,
        status="active",
    )
    existing_session = SimpleNamespace(
        id=99,
        review_item_id=12,
        user_id="u1",
        review_type="reading_chapter",
        status="active",
        ended_at=None,
        signal_count=None,
        result_stage=None,
        result_next_due_at=None,
        result_summary=None,
        progress_state=None,
    )
    db = _FakeDb(
        [
            _FakeScalarResult(None),
            _FakeScalarResult(None),
            _FakeScalarResult(existing_session),
        ]
    )
    finalize_calls = 0

    async def fake_get_item(*, db, user_id, item_id):
        return item

    async def fake_finalize(db, instance, *, commit):
        nonlocal finalize_calls
        finalize_calls += 1
        raise IntegrityError("insert", {}, Exception("duplicate active session"))

    monkeypatch.setattr(service, "get_content_review_item", fake_get_item)
    monkeypatch.setattr(service, "_finalize_write", fake_finalize)

    (
        returned_item,
        returned_session,
        resumed,
    ) = await service.start_content_review_session(
        db=db,
        user_id="u1",
        item_id=12,
    )

    assert finalize_calls == 1
    assert db.rollback_calls == 1
    assert returned_item is item
    assert returned_session is existing_session
    assert resumed is True


@pytest.mark.asyncio
async def test_start_content_review_session_returns_existing_active_session(
    monkeypatch,
):
    service = _load_service_module()
    now = datetime.now(UTC)
    item = SimpleNamespace(
        id=14,
        user_id="u1",
        review_type="podcast_episode",
        current_stage=1,
        next_due_at=now,
        status="active",
    )
    active_session = SimpleNamespace(
        id=140,
        review_item_id=14,
        user_id="u1",
        review_type="podcast_episode",
        status="active",
        progress_state={
            "review_type": "podcast_episode",
            "active_signal_key": "podcast:14:5",
        },
    )
    db = _FakeDb([_FakeScalarResult(active_session)])

    async def fake_get_item(*, db, user_id, item_id):
        return item

    monkeypatch.setattr(service, "get_content_review_item", fake_get_item)

    (
        returned_item,
        returned_session,
        resumed,
    ) = await service.start_content_review_session(
        db=db,
        user_id="u1",
        item_id=14,
    )

    assert returned_item is item
    assert returned_session is active_session
    assert resumed is True
    assert db.added == []


@pytest.mark.asyncio
async def test_start_content_review_session_seeds_new_session_from_interrupted_progress(
    monkeypatch,
):
    service = _load_service_module()
    now = datetime.now(UTC)
    item = SimpleNamespace(
        id=15,
        user_id="u1",
        review_type="podcast_episode",
        current_stage=1,
        next_due_at=now,
        status="active",
    )
    interrupted_session = SimpleNamespace(
        id=141,
        review_item_id=15,
        user_id="u1",
        review_type="podcast_episode",
        status="interrupted",
        progress_state={
            "review_type": "podcast_episode",
            "active_signal_key": "podcast:15:7",
            "completed_signal_keys": ["podcast:15:2"],
        },
    )
    db = _FakeDb(
        [
            _FakeScalarResult(None),
            _FakeScalarResult(interrupted_session),
        ]
    )

    async def fake_get_item(*, db, user_id, item_id):
        return item

    monkeypatch.setattr(service, "get_content_review_item", fake_get_item)

    (
        returned_item,
        returned_session,
        resumed,
    ) = await service.start_content_review_session(
        db=db,
        user_id="u1",
        item_id=15,
        commit=False,
    )

    assert returned_item is item
    assert returned_session.review_item_id == 15
    assert returned_session.status == "active"
    assert returned_session.progress_state == interrupted_session.progress_state
    assert resumed is True


@pytest.mark.asyncio
async def test_update_content_review_session_progress_persists_snapshot(monkeypatch):
    service = _load_service_module()
    session = SimpleNamespace(
        id=160,
        review_item_id=16,
        user_id="u1",
        review_type="podcast_episode",
        status="active",
        progress_state=None,
        progress_updated_at=None,
    )
    db = _FakeDb([_FakeScalarResult(session)])

    async def fake_get_item(*, db, user_id, item_id):
        return SimpleNamespace(id=item_id, user_id=user_id)

    monkeypatch.setattr(service, "get_content_review_item", fake_get_item)

    payload = await service.update_content_review_session_progress(
        db=db,
        user_id="u1",
        item_id=16,
        review_session_id=160,
        progress_state={
            "review_type": "podcast_episode",
            "active_signal_key": "podcast:16:8",
            "completed_signal_keys": ["podcast:16:2"],
            "session_fail_counts": {"podcast:16:8": 1},
            "revealed_signal_keys": ["podcast:16:8"],
            "context_visible_signal_keys": ["podcast:16:8"],
            "review_complete": False,
        },
        commit=False,
    )

    assert payload["progress_state"]["active_signal_key"] == "podcast:16:8"
    assert payload["progress_state"]["completed_signal_keys"] == ["podcast:16:2"]
    assert session.progress_updated_at is not None
