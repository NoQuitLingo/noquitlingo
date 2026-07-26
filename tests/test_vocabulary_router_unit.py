from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy.dialects import postgresql

from app.api.routers.learning import vocabulary as router
from app.models.learning.vocabulary_schemas import (
    UnfamiliarItem,
    UnfamiliarItemsResponse,
    VocabularyContext,
)
from app.models.orm import VocabLearningLog


class _ExecResult:
    def __init__(self, rows=None, scalar_one_or_none=None, scalars_all=None):
        self._rows = rows or []
        self._scalar_one_or_none = scalar_one_or_none
        self._scalars_all = scalars_all or []

    def all(self):
        return list(self._rows)

    def scalar_one_or_none(self):
        return self._scalar_one_or_none

    def scalars(self):
        return SimpleNamespace(all=lambda: list(self._scalars_all))


class _FakeDB:
    def __init__(self, results):
        self._results = list(results)
        self.statements = []
        self.added = []
        self.deleted = []
        self.commits = 0

    async def execute(self, _stmt):
        self.statements.append(_stmt)
        return self._results.pop(0)

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        self.commits += 1

    async def delete(self, obj):
        self.deleted.append(obj)


@pytest.mark.asyncio
async def test_log_vocabulary_lookup_duplicate_and_create(monkeypatch):
    user = SimpleNamespace(user_id_str="u1")
    narrow_calls = []
    broad_calls = []

    async def _invalidate_lookup_log_write(user_id):
        narrow_calls.append(user_id)

    async def _invalidate_vocab_and_content(user_id):
        broad_calls.append(user_id)

    monkeypatch.setattr(
        router,
        "invalidate_lookup_log_write",
        _invalidate_lookup_log_write,
        raising=False,
    )
    monkeypatch.setattr(
        router,
        "invalidate_vocab_and_content",
        _invalidate_vocab_and_content,
        raising=False,
    )

    duplicate = SimpleNamespace(id=11)
    db_dup = _FakeDB([_ExecResult(scalar_one_or_none=duplicate)])
    out = await router.log_vocabulary_lookup(
        router.VocabularyLogRequest(
            word=" Hello ",
            source_type="epub",
            source_id="epub:a:0",
            context_sentence=" A sentence ",
        ),
        db=db_dup,
        user_id=user.user_id_str,
    )
    assert out == {"status": "duplicate_skipped", "id": 11}
    assert db_dup.commits == 0
    assert narrow_calls == []
    assert broad_calls == []
    duplicate_sql = str(db_dup.statements[0].compile(dialect=postgresql.dialect()))
    assert "vocab_learning_logs.source_type =" in duplicate_sql
    assert "vocab_learning_logs.source_id =" in duplicate_sql
    assert (
        "ORDER BY vocab_learning_logs.created_at DESC, vocab_learning_logs.id DESC"
        in duplicate_sql
    )
    assert "LIMIT" in duplicate_sql

    db_new = _FakeDB([_ExecResult(scalar_one_or_none=None)])
    out2 = await router.log_vocabulary_lookup(
        router.VocabularyLogRequest(
            word=" Hello ",
            source_type="epub",
            source_id="epub:a:0",
            context_sentence=" A sentence ",
            source_title=" Example Book ",
            chapter_title=" Chapter One ",
        ),
        db=db_new,
        user_id=user.user_id_str,
    )
    assert out2["status"] == "logged"
    assert db_new.commits == 1
    assert db_new.added[0].word == "hello"
    assert db_new.added[0].context_sentence == "A sentence"
    assert db_new.added[0].source_title_snapshot == "Example Book"
    assert db_new.added[0].chapter_title_snapshot == "Chapter One"
    assert narrow_calls == ["u1"]
    assert broad_calls == []


@pytest.mark.asyncio
async def test_log_vocabulary_lookup_backfills_duplicate_snapshot(monkeypatch):
    invalidations = []
    mutations = []

    async def _invalidate_lookup_log_write(user_id):
        invalidations.append(user_id)

    async def _record_mutation(db, **kwargs):
        _ = db
        mutations.append(kwargs)

    monkeypatch.setattr(
        router,
        "invalidate_lookup_log_write",
        _invalidate_lookup_log_write,
    )
    monkeypatch.setattr(
        router,
        "record_desktop_local_mutation_if_enabled",
        _record_mutation,
    )
    duplicate = SimpleNamespace(
        id=12,
        source_type="epub",
        source_id="epub:a:0",
        source_title_snapshot=None,
        chapter_title_snapshot=None,
    )
    db = _FakeDB([_ExecResult(scalar_one_or_none=duplicate)])

    out = await router.log_vocabulary_lookup(
        router.VocabularyLogRequest(
            word="hello",
            source_type="epub",
            source_id="epub:a:0",
            context_sentence="A sentence",
            source_title="Example Book",
            chapter_title="Chapter One",
        ),
        db=db,
        user_id="u1",
    )

    assert out == {"status": "duplicate_skipped", "id": 12}
    assert duplicate.source_title_snapshot == "Example Book"
    assert duplicate.chapter_title_snapshot == "Chapter One"
    assert db.commits == 1
    assert invalidations == ["u1"]
    assert mutations[0]["payload"]["source_title"] == "Example Book"
    assert mutations[0]["payload"]["chapter_title"] == "Chapter One"


@pytest.mark.asyncio
async def test_log_vocabulary_lookup_allows_identical_context_across_sources(
    monkeypatch,
):
    invalidations = []

    async def _invalidate_lookup_log_write(user_id):
        invalidations.append(user_id)

    monkeypatch.setattr(
        router,
        "invalidate_lookup_log_write",
        _invalidate_lookup_log_write,
    )
    db = _FakeDB([_ExecResult(scalar_one_or_none=None)])

    out = await router.log_vocabulary_lookup(
        router.VocabularyLogRequest(
            word="hello",
            source_type="epub",
            source_id="epub:new:0",
            context_sentence="A sentence",
            source_title="New Book",
            chapter_title="New Chapter",
        ),
        db=db,
        user_id="u1",
    )

    assert out["status"] == "logged"
    assert db.commits == 1
    assert db.added[0].source_type == "epub"
    assert db.added[0].source_id == "epub:new:0"
    assert db.added[0].source_title_snapshot == "New Book"
    assert db.added[0].chapter_title_snapshot == "New Chapter"
    assert invalidations == ["u1"]


@pytest.mark.asyncio
async def test_word_contexts_and_usages_delegate(monkeypatch):
    user = SimpleNamespace(user_id_str="u1")

    async def _contexts(**kwargs):
        assert kwargs["word"] == "run"
        return [SimpleNamespace(id=3, word="run")]

    async def _usages(**kwargs):
        assert kwargs["exclude_sentence"] == "skip"
        assert kwargs["source_type"] == "epub"
        assert kwargs["source_id"] == "epub:book-a@u2:3"
        assert kwargs["scope"] == "current_book"
        return [
            VocabularyContext(
                source_type="epub",
                source_id="epub:book:1",
                source_title="Book",
                source_label="Book",
                context_sentence="I run daily.",
                created_at=datetime.utcnow(),
                word="run",
            )
        ]

    monkeypatch.setattr(router, "fetch_word_contexts", _contexts)
    monkeypatch.setattr(router, "fetch_word_usages", _usages)

    class _FakeCache:
        async def get_version(self, *_args):
            return 1

        def namespaced(self, *parts):
            return ":".join(parts)

        async def get(self, _key):
            return None

        async def set(self, *_args, **_kwargs):
            return None

    monkeypatch.setattr(router, "cache_service", _FakeCache())

    c = await router.get_word_contexts(
        "run", limit=5, db=object(), user_id=user.user_id_str
    )
    u = await router.get_word_usages(
        "run",
        limit=3,
        exclude_sentence="skip",
        source_type="epub",
        source_id="epub:book-a@u2:3",
        scope="current_book",
        db=object(),
        user_id=user.user_id_str,
    )
    assert len(c) == 1
    assert c[0].id == 3
    assert len(u) == 1


@pytest.mark.asyncio
async def test_delete_lookup_log_not_found():
    user = SimpleNamespace(user_id_str="u1")
    db = _FakeDB([_ExecResult(scalar_one_or_none=None)])

    with pytest.raises(HTTPException) as exc:
        await router.delete_lookup_log(log_id=999, db=db, user_id=user.user_id_str)

    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_delete_lookup_log_removes_scoped_review_highlight():
    user = SimpleNamespace(user_id_str="u1")
    log = SimpleNamespace(
        id=10,
        source_id="epub:book:0",
        context_sentence="A sample sentence.",
        word=" Apple ",
    )
    review = SimpleNamespace(
        highlighted_items=["apple", "kick off"],
    )
    db = _FakeDB(
        [
            _ExecResult(scalar_one_or_none=log),
            _ExecResult(scalars_all=[review]),
        ]
    )

    out = await router.delete_lookup_log(log_id=10, db=db, user_id=user.user_id_str)

    assert out.status == "deleted"
    assert out.review_item_updated is True
    assert out.review_item_deleted is False
    assert review.highlighted_items == ["kick off"]
    assert log in db.deleted
    assert db.commits == 1


@pytest.mark.asyncio
async def test_delete_lookup_log_deletes_review_item_when_empty():
    user = SimpleNamespace(user_id_str="u1")
    log = SimpleNamespace(
        id=11,
        source_id="epub:book:0",
        context_sentence="A sample sentence.",
        word="apple",
    )
    review = SimpleNamespace(highlighted_items=["apple"])
    db = _FakeDB(
        [
            _ExecResult(scalar_one_or_none=log),
            _ExecResult(scalars_all=[review]),
        ]
    )

    out = await router.delete_lookup_log(log_id=11, db=db, user_id=user.user_id_str)

    assert out.review_item_updated is False
    assert out.review_item_deleted is True
    assert review in db.deleted
    assert log in db.deleted
    assert db.commits == 1


@pytest.mark.asyncio
async def test_delete_historical_lookup_updates_migrated_review_highlight():
    artifact_id = "0123456789abcdef"
    log = SimpleNamespace(
        id=12,
        source_id=f"epub:{artifact_id}@u3:2",
        context_sentence="A retained sentence.",
        word="retained",
    )
    review = SimpleNamespace(highlighted_items=["retained", "other"])
    db = _FakeDB(
        [
            _ExecResult(scalar_one_or_none=log),
            _ExecResult(scalars_all=[review]),
        ]
    )

    out = await router.delete_lookup_log(
        log_id=12,
        current_source_id=f"epub:{artifact_id}@u4:7",
        current_sentence_index=4,
        db=db,
        user_id="u1",
    )

    assert out.review_item_updated is True
    assert out.review_item_deleted is False
    assert review.highlighted_items == ["other"]
    assert log in db.deleted
    review_sql = str(db.statements[1].compile(dialect=postgresql.dialect()))
    assert "review_items.sentence_index =" in review_sql


@pytest.mark.asyncio
async def test_delete_lookup_log_leaves_ambiguous_review_items_unchanged():
    log = SimpleNamespace(
        id=13,
        source_id="epub:book:0",
        context_sentence="Repeated sentence.",
        word="repeated",
    )
    reviews = [
        SimpleNamespace(highlighted_items=["repeated"]),
        SimpleNamespace(highlighted_items=["repeated", "other"]),
    ]
    db = _FakeDB(
        [
            _ExecResult(scalar_one_or_none=log),
            _ExecResult(scalars_all=reviews),
        ]
    )

    out = await router.delete_lookup_log(log_id=13, db=db, user_id="u1")

    assert out.review_item_updated is False
    assert out.review_item_deleted is False
    assert [review.highlighted_items for review in reviews] == [
        ["repeated"],
        ["repeated", "other"],
    ]
    assert db.deleted == [log]


@pytest.mark.asyncio
async def test_delete_lookup_log_skips_review_sync_for_unresolved_reading_item():
    log = SimpleNamespace(
        id=14,
        source_id="epub:book:0",
        context_sentence="Unresolved sentence.",
        word="unresolved",
    )
    db = _FakeDB([_ExecResult(scalar_one_or_none=log)])

    out = await router.delete_lookup_log(
        log_id=14,
        current_source_id="epub:book:0",
        db=db,
        user_id="u1",
    )

    assert out.review_item_updated is False
    assert out.review_item_deleted is False
    assert db.deleted == [log]
    assert len(db.statements) == 1


@pytest.mark.asyncio
async def test_get_lookup_logs_filters_by_source_id_and_maps_rows():
    user = SimpleNamespace(user_id_str="u1")
    rows = [
        SimpleNamespace(
            id=1,
            word="apple",
            source_type="epub",
            source_id="epub:book:0",
            source_title_snapshot="Example Book",
            chapter_title_snapshot="Chapter One",
            context_sentence="A sentence",
            created_at=datetime.utcnow(),
        )
    ]
    db = _FakeDB([_ExecResult(scalars_all=rows), _ExecResult(rows=[("apple",)])])

    out = await router.get_lookup_logs(
        source_id="epub:book:0",
        limit=20,
        db=db,
        user_id=user.user_id_str,
    )

    assert len(out) == 1
    assert out[0].id == 1
    assert out[0].word == "apple"
    assert out[0].source_title == "Example Book"
    assert out[0].chapter_title == "Chapter One"
    assert out[0].source_label == "Chapter One"
    assert out[0].is_mastered is True


@pytest.mark.asyncio
async def test_get_lookup_logs_resolves_missing_podcast_title_snapshot():
    row = SimpleNamespace(
        id=2,
        word="hindsight",
        source_type="podcast",
        source_id="podcast:22318:312",
        source_title_snapshot=None,
        chapter_title_snapshot=None,
        context_sentence="It is clearer with the benefit of hindsight.",
        created_at=datetime.utcnow(),
    )
    db = _FakeDB(
        [
            _ExecResult(scalars_all=[row]),
            _ExecResult(rows=[]),
            _ExecResult(rows=[(22318, "The Knowledge Project")]),
        ]
    )

    out = await router.get_lookup_logs(
        source_id="",
        limit=20,
        db=db,
        user_id="u1",
    )

    assert len(out) == 1
    assert out[0].source_title == "The Knowledge Project"
    assert out[0].source_label == "The Knowledge Project"
    assert "podcast_episodes" in str(db.statements[-1])


@pytest.mark.asyncio
async def test_get_lookup_logs_supports_offset_param():
    user = SimpleNamespace(user_id_str="u1")
    db = _FakeDB([_ExecResult(scalars_all=[])])

    out = await router.get_lookup_logs(
        source_id="epub:book:0",
        limit=20,
        offset=40,
        db=db,
        user_id=user.user_id_str,
    )

    assert out == []


@pytest.mark.asyncio
async def test_get_lookup_logs_supports_stable_keyset_cursor_without_offset():
    cursor_time = datetime(2026, 7, 24, 12, 0)
    db = _FakeDB([_ExecResult(scalars_all=[])])

    out = await router.get_lookup_logs(
        source_id="",
        limit=20,
        offset=0,
        before_created_at=cursor_time,
        before_id=42,
        db=db,
        user_id="u1",
    )

    assert out == []
    compiled = db.statements[0].compile(dialect=postgresql.dialect())
    sql = str(compiled)
    assert "(vocab_learning_logs.created_at, vocab_learning_logs.id) <" in sql
    assert (
        "ORDER BY vocab_learning_logs.created_at DESC, vocab_learning_logs.id DESC"
        in sql
    )
    assert " OFFSET " not in sql
    assert 42 in compiled.params.values()


@pytest.mark.asyncio
async def test_get_lookup_logs_requires_complete_keyset_cursor_pair():
    with pytest.raises(HTTPException) as exc_info:
        await router.get_lookup_logs(
            source_id="",
            limit=20,
            offset=0,
            before_created_at=datetime(2026, 7, 24, 12, 0),
            before_id=None,
            db=_FakeDB([]),
            user_id="u1",
        )

    assert exc_info.value.status_code == 422
    assert "must be provided together" in exc_info.value.detail


@pytest.mark.asyncio
async def test_get_lookup_logs_rejects_cursor_with_legacy_offset():
    with pytest.raises(HTTPException) as exc_info:
        await router.get_lookup_logs(
            source_id="",
            limit=20,
            offset=20,
            before_created_at=datetime(2026, 7, 24, 12, 0),
            before_id=42,
            db=_FakeDB([]),
            user_id="u1",
        )

    assert exc_info.value.status_code == 422
    assert "offset cannot be combined" in exc_info.value.detail


@pytest.mark.asyncio
async def test_get_lookup_logs_keyset_pages_tied_timestamps_without_gaps(db_session):
    timestamp = datetime(2026, 7, 24, 12, 0)
    db_session.add_all(
        [
            VocabLearningLog(
                user_id="u-keyset-history",
                word=word,
                source_type="web",
                source_id="https://example.test/article",
                created_at=created_at,
            )
            for word, created_at in [
                ("oldest", datetime(2026, 7, 23, 12, 0)),
                ("tie-one", timestamp),
                ("tie-two", timestamp),
                ("tie-three", timestamp),
            ]
        ]
    )
    await db_session.flush()

    first_page = await router.get_lookup_logs(
        source_id="",
        limit=2,
        offset=0,
        before_created_at=None,
        before_id=None,
        db=db_session,
        user_id="u-keyset-history",
    )
    second_page = await router.get_lookup_logs(
        source_id="",
        limit=2,
        offset=0,
        before_created_at=first_page[-1].created_at,
        before_id=first_page[-1].id,
        db=db_session,
        user_id="u-keyset-history",
    )

    combined = first_page + second_page
    assert [item.word for item in combined] == [
        "tie-three",
        "tie-two",
        "tie-one",
        "oldest",
    ]
    assert len({item.id for item in combined}) == 4


@pytest.mark.asyncio
async def test_get_lookup_logs_current_book_includes_prior_epub_unit_models(
    db_session,
):
    artifact_id = "0123456789abcdef"
    db_session.add_all(
        [
            VocabLearningLog(
                user_id="u-epub-history",
                word="legacy",
                source_type="epub",
                source_id=f"epub:{artifact_id}@u3:2",
                context_sentence="Legacy lookup remains in this chapter.",
                created_at=datetime(2026, 7, 1, 10, 0),
            ),
            VocabLearningLog(
                user_id="u-epub-history",
                word="other",
                source_type="epub",
                source_id="epub:fedcba9876543210@u3:2",
                context_sentence="Lookup from another book.",
                created_at=datetime(2026, 7, 1, 9, 0),
            ),
            VocabLearningLog(
                user_id="u-epub-history",
                word="mismatch",
                source_type="reading",
                source_id=f"epub:{artifact_id}@u3:3",
                context_sentence="Mismatched source type.",
                created_at=datetime(2026, 7, 1, 11, 0),
            ),
        ]
    )
    await db_session.flush()

    exact_unit = await router.get_lookup_logs(
        source_id=f"epub:{artifact_id}@u4:7",
        scope="unit",
        limit=100,
        offset=0,
        db=db_session,
        user_id="u-epub-history",
    )
    out = await router.get_lookup_logs(
        source_id=f"epub:{artifact_id}@u4:7",
        scope="current_book",
        limit=100,
        offset=0,
        db=db_session,
        user_id="u-epub-history",
    )

    assert exact_unit == []
    assert [item.word for item in out] == ["mismatch", "legacy"]
    assert {item.source_id for item in out} == {
        f"epub:{artifact_id}@u3:2",
        f"epub:{artifact_id}@u3:3",
    }


@pytest.mark.asyncio
async def test_get_lookup_logs_current_book_scans_past_invalid_candidate_batch():
    artifact_id = "0123456789abcdef"
    invalid_rows = [
        SimpleNamespace(
            id=index,
            word="invalid",
            source_type="epub",
            source_id=f"epub:{artifact_id}@u3:{index}:extra",
            context_sentence="Malformed candidate.",
            created_at=datetime(2026, 7, 1, 12, 0),
        )
        for index in range(500)
    ]
    valid_row = SimpleNamespace(
        id=501,
        word="legacy",
        source_type="epub",
        source_id=f"epub:{artifact_id}@u3:2",
        context_sentence="Valid historical lookup.",
        created_at=datetime(2026, 7, 1, 10, 0),
    )
    db = _FakeDB(
        [
            _ExecResult(scalars_all=invalid_rows),
            _ExecResult(scalars_all=[valid_row]),
            _ExecResult(rows=[]),
        ]
    )

    out = await router.get_lookup_logs(
        source_id=f"epub:{artifact_id}@u4:7",
        scope="current_book",
        limit=1,
        offset=0,
        db=db,
        user_id="u1",
    )

    assert [item.word for item in out] == ["legacy"]
    assert len(db.statements) == 3
    candidate_sql = str(db.statements[1].compile(dialect=postgresql.dialect()))
    assert "(vocab_learning_logs.created_at, vocab_learning_logs.id) <" in candidate_sql
    assert " OFFSET " not in candidate_sql


@pytest.mark.asyncio
async def test_get_difficult_words_projects_canonical_unfamiliar_items(monkeypatch):
    user = SimpleNamespace(user_id_str="u1")
    calls = []

    async def _fetch_unfamiliar_items(**kwargs):
        calls.append(kwargs)
        return UnfamiliarItemsResponse(
            items=[
                UnfamiliarItem(
                    text="hard",
                    item_type="word",
                    encounter_count=3,
                    source_types=["epub"],
                    in_review_queue=True,
                    sample_contexts=[],
                ),
                UnfamiliarItem(
                    text="phrase one",
                    item_type="phrase",
                    encounter_count=1,
                    source_types=["sentence_study"],
                    in_review_queue=False,
                    sample_contexts=[],
                ),
            ],
            total=2,
            limit=100,
            offset=0,
        )

    monkeypatch.setattr(router, "fetch_unfamiliar_items", _fetch_unfamiliar_items)

    db = _FakeDB([])

    out = await router.get_difficult_words(
        db=db,
        user_id=user.user_id_str,
    )

    assert out.words == ["hard", "phrase one"]
    assert len(calls) == 1
    assert calls[0]["db"] is db
    assert calls[0]["user_id"] == "u1"
    assert calls[0]["limit"] == 100
    assert calls[0]["offset"] == 0
    assert calls[0]["item_type"] == "all"
    assert calls[0]["sort"] == "recent"
    assert calls[0]["q"] is None


def _build_unfamiliar_db():
    now = datetime.utcnow()

    slr_rows = [
        SimpleNamespace(
            word_clicks=["Apple", 123],
            phrase_clicks=["kick off", "Apple"],
            source_type="epub",
            source_id="epub:book:0",
            sentence_text="Apple can kick off growth.",
            updated_at=now,
        ),
        SimpleNamespace(
            word_clicks=["apple"],
            phrase_clicks=[],
            source_type="podcast",
            source_id="podcast:1:2",
            sentence_text="Apple appears again.",
            updated_at=now - timedelta(minutes=1),
        ),
    ]

    vocab_rows = [
        SimpleNamespace(
            word="Apple",
            source_type="epub",
            source_id="epub:book:0",
            context_sentence="Apple context",
            created_at=now - timedelta(minutes=2),
        ),
        SimpleNamespace(
            word="coming to the conclusion",
            source_type="podcast",
            source_id="podcast:20599:79",
            context_sentence="I am coming to the conclusion that you need to quit.",
            created_at=now - timedelta(minutes=2, seconds=30),
        ),
    ]

    review_rows = [
        SimpleNamespace(
            highlighted_items=["apple", "kick off"],
            next_review_at=now + timedelta(hours=1),
            repetition=2,
            source_id="epub:book:0",
            sentence_text="Review sentence",
            created_at=now - timedelta(minutes=3),
        )
    ]

    prof_rows = [
        SimpleNamespace(
            word="apple",
            difficulty_score=0.7,
            status="learning",
            exposure_count=5,
            huh_count=2,
            last_seen_at=now - timedelta(minutes=4),
        )
    ]

    return _FakeDB(
        [
            _ExecResult(rows=slr_rows),
            _ExecResult(rows=vocab_rows),
            _ExecResult(rows=review_rows),
            _ExecResult(rows=prof_rows),
        ]
    )


@pytest.mark.asyncio
async def test_get_unfamiliar_items_aggregation_and_sorting():
    user = SimpleNamespace(user_id_str="u1")

    recent = await router.get_unfamiliar_items(
        limit=100,
        offset=0,
        item_type="all",
        sort="recent",
        q=None,
        db=_build_unfamiliar_db(),
        user_id=user.user_id_str,
    )
    assert recent.total >= 3
    apple = next(item for item in recent.items if item.text == "apple")
    phrase = next(item for item in recent.items if item.text == "kick off")
    vocab_phrase = next(
        item for item in recent.items if item.text == "coming to the conclusion"
    )
    assert apple.in_review_queue is True
    assert apple.huh_count == 2
    assert apple.difficulty_score == 0.7
    assert len(apple.sample_contexts) <= 3
    assert phrase.item_type == "phrase"
    assert vocab_phrase.item_type == "phrase"

    by_count = await router.get_unfamiliar_items(
        limit=10,
        offset=0,
        item_type="all",
        sort="count",
        q=None,
        db=_build_unfamiliar_db(),
        user_id=user.user_id_str,
    )
    assert by_count.items[0].encounter_count >= by_count.items[-1].encounter_count

    by_difficulty = await router.get_unfamiliar_items(
        limit=10,
        offset=0,
        item_type="all",
        sort="difficulty",
        q=None,
        db=_build_unfamiliar_db(),
        user_id=user.user_id_str,
    )
    assert by_difficulty.items[0].difficulty_score >= (
        by_difficulty.items[-1].difficulty_score or 0.0
    )

    filtered_phrase = await router.get_unfamiliar_items(
        limit=10,
        offset=0,
        item_type="phrase",
        sort="recent",
        q="kick",
        db=_build_unfamiliar_db(),
        user_id=user.user_id_str,
    )
    assert filtered_phrase.total == 1
    assert filtered_phrase.items[0].text == "kick off"
