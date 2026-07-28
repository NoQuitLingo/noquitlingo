from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.api.routers.learning import sentence_study as router
from app.services.core import cache_invalidation


class _ExecResult:
    def __init__(self, scalar_one_or_none=None, first=None, one=None, scalars_all=None):
        self._scalar_one_or_none = scalar_one_or_none
        self._first = first
        self._one = one
        self._scalars_all = scalars_all or []

    def scalar_one_or_none(self):
        return self._scalar_one_or_none

    def first(self):
        return self._first

    def one(self):
        return self._one

    def scalars(self):
        return SimpleNamespace(all=lambda: list(self._scalars_all))


class _FakeDB:
    def __init__(self, results):
        self._results = list(results)
        self.commits = 0
        self.added = []
        self.flushed = 0
        self.refreshed = []

    async def execute(self, _stmt):
        return self._results.pop(0)

    def add(self, obj):
        self.added.append(obj)

    async def flush(self):
        self.flushed += 1
        for idx, obj in enumerate(self.added, start=1):
            if getattr(obj, "id", None) is None:
                obj.id = 5000 + idx

    async def refresh(self, obj):
        if getattr(obj, "id", None) is None:
            obj.id = 1000 + len(self.refreshed)
        self.refreshed.append(obj)

    async def commit(self):
        self.commits += 1


@pytest.mark.asyncio
async def test_last_session_progress_and_review_paths(monkeypatch):
    now = datetime.utcnow()
    record = SimpleNamespace(
        source_id="epub:book:1",
        source_type="epub",
        created_at=now,
    )
    db_last = _FakeDB([_ExecResult(scalar_one_or_none=record)])
    out = await router.get_last_session(user_id="u1", db=db_last)
    assert out.source_id == "epub:book:1"

    db_none = _FakeDB([_ExecResult(scalar_one_or_none=None)])
    out_none = await router.get_last_session(user_id="u1", db=db_none)
    assert out_none is None

    progress_row = SimpleNamespace(total=3, clear_count=2)
    last_row = SimpleNamespace(sentence_index=5)
    db_prog = _FakeDB([_ExecResult(first=progress_row), _ExecResult(first=last_row)])
    prog = await router.get_study_progress("epub:book:1", user_id="u1", db=db_prog)
    assert prog.studied_count == 3
    assert prog.current_index == 6

    review_record = SimpleNamespace(
        id=5,
        user_id="u1",
        review_count=0,
        diagnosed_gap_type="vocabulary",
        scheduled_review=now,
    )
    db_review = _FakeDB([_ExecResult(scalar_one_or_none=review_record)])
    monkeypatch.setattr(
        router.sentence_study_service,
        "calculate_review_interval",
        lambda review_count, gap: timedelta(days=review_count + 1),
    )
    clear = await router.complete_review(
        router.ReviewRequest(record_id=5, result="clear"), user_id="u1", db=db_review
    )
    assert clear["review_count"] == 1
    assert db_review.commits == 1

    missing_db = _FakeDB([_ExecResult(scalar_one_or_none=None)])
    with pytest.raises(HTTPException) as exc:
        await router.complete_review(
            router.ReviewRequest(record_id=99, result="clear"),
            user_id="u1",
            db=missing_db,
        )
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_explain_sync_and_streaming_validations(monkeypatch):
    with pytest.raises(HTTPException) as exc:
        await router.explain_word_in_context(
            router.ExplainWordRequest(word=None, text=None, sentence="s")
        )
    assert exc.value.status_code == 400

    with pytest.raises(HTTPException) as exc2:
        await router.explain_word_sync(
            router.ExplainWordRequest(word=None, text=None, sentence="s")
        )
    assert exc2.value.status_code == 400

    async def _ok(**kwargs):
        return "explanation"

    monkeypatch.setattr(router.sentence_study_service, "explain_word_sync", _ok)
    ok = await router.explain_word_sync(
        router.ExplainWordRequest(word="run", text=None, sentence="I run")
    )
    assert ok["content"] == "explanation"

    async def _fail(**kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(router.sentence_study_service, "explain_word_sync", _fail)
    with pytest.raises(HTTPException) as exc3:
        await router.explain_word_sync(
            router.ExplainWordRequest(word="run", text=None, sentence="I run")
        )
    assert exc3.value.status_code == 500


@pytest.mark.asyncio
async def test_collocation_prefetch_and_batch(monkeypatch):
    async def _detect(db, sentence):
        if "bad" in sentence:
            raise RuntimeError("failed")
        return [
            {
                "text": "kick off",
                "key_word": "kick",
                "start_word_idx": 0,
                "end_word_idx": 1,
                "confidence": 0.8,
                "reasoning": "common phrase",
                "difficulty": 1,
            }
        ]

    monkeypatch.setattr(
        router.sentence_study_service, "get_or_detect_collocations", _detect
    )

    class _Ctx:
        async def __aenter__(self):
            return object()

        async def __aexit__(self, exc_type, exc, tb):
            return None

    monkeypatch.setattr(router, "AsyncSessionLocal", lambda: _Ctx())

    created = []
    import asyncio

    original_create_task = asyncio.create_task

    def _create_task(coro):
        created.append(coro)
        coro.close()
        return SimpleNamespace(
            add_done_callback=lambda callback: callback(SimpleNamespace())
        )

    monkeypatch.setattr(asyncio, "create_task", _create_task)

    pref = await router.prefetch_collocations(
        router.PrefetchCollocationsRequest(sentences=["a", "b", "c", "d", "e", "f"])
    )
    assert pref == {"status": "prefetching", "count": 5, "dropped": 1}
    assert len(created) == 1

    monkeypatch.setattr(asyncio, "create_task", original_create_task)

    batch = await router.detect_collocations_batch(
        router.DetectCollocationsBatchRequest(sentences=["ok one", "bad one"])
    )
    assert "ok one" in batch.results
    assert "bad one" in batch.results
    assert batch.results["bad one"] == []


@pytest.mark.asyncio
async def test_prefetch_collocations_logs_background_failures(monkeypatch):
    async def _detect(_db, _sentence):
        raise RuntimeError("prefetch boom")

    monkeypatch.setattr(
        router.sentence_study_service, "get_or_detect_collocations", _detect
    )

    class _Ctx:
        async def __aenter__(self):
            return object()

        async def __aexit__(self, exc_type, exc, tb):
            return None

    import app.core.db as core_db

    monkeypatch.setattr(router, "AsyncSessionLocal", lambda: _Ctx())
    monkeypatch.setattr(core_db, "AsyncSessionLocal", lambda: _Ctx())

    logs = []

    def _log(message, **kwargs):
        logs.append((message, kwargs))

    monkeypatch.setattr(router.log_collector, "log", _log)

    import asyncio

    created = []
    original_create_task = asyncio.create_task

    def _create_task(coro):
        if created:
            return original_create_task(coro)
        created.append(coro)
        return SimpleNamespace(
            add_done_callback=lambda callback: callback(SimpleNamespace())
        )

    monkeypatch.setattr(asyncio, "create_task", _create_task)

    pref = await router.prefetch_collocations(
        router.PrefetchCollocationsRequest(sentences=["broken sentence"])
    )
    assert pref == {"status": "prefetching", "count": 1, "dropped": 0}

    await created[0]

    assert logs
    assert "Collocation prefetch failed" in logs[0][0]
    assert "prefetch boom" in logs[0][0]


@pytest.mark.asyncio
async def test_user_profile_recommendation_and_insights():
    stats = SimpleNamespace(
        total=6, clear=2, vocab=1, grammar=1, meaning=1, collocation=3
    )
    words = [SimpleNamespace(word="run", difficulty_score=0.88, exposure_count=4)]
    profile = SimpleNamespace(
        common_grammar_gaps=[
            "phrase_lookup",
            "phrase_lookup",
            "slow_reading",
            "slow_reading",
        ]
    )

    db = _FakeDB(
        [
            _ExecResult(one=stats),
            _ExecResult(scalars_all=words),
            _ExecResult(scalar_one_or_none=profile),
        ]
    )
    out = await router.get_user_profile(user_id="u1", db=db)
    assert out.total_sentences_studied == 6
    assert out.collocation_gap_count == 3
    assert out.words_to_review[0].word == "run"
    assert any("固定搭配" in text for text in out.insights)
    assert out.recommendation is not None


@pytest.mark.asyncio
async def test_study_progress_and_highlights_edge_cases():
    db_prog = _FakeDB([_ExecResult(first=None), _ExecResult(first=None)])
    prog = await router.get_study_progress("epub:empty", user_id="u1", db=db_prog)
    assert prog.studied_count == 0
    assert prog.clear_count == 0
    assert prog.unclear_count == 0
    assert prog.current_index == 0

    records = [
        SimpleNamespace(
            sentence_index=1,
            word_clicks=["run", "run"],
            phrase_clicks=["take off"],
            initial_response="clear",
            unclear_choice=None,
            interaction_log=[],
        ),
        SimpleNamespace(
            sentence_index=2,
            word_clicks=["jump"],
            phrase_clicks=["take off", "break down"],
            initial_response="unclear",
            unclear_choice="meaning",
            interaction_log=[
                {"action": "simplify_stage", "stage": 1},
                {"action": "simplify_stage", "stage": 3},
            ],
        ),
    ]
    db_highlights = _FakeDB([_ExecResult(scalars_all=records)])
    out = await router.get_study_highlights(
        "epub:book:1", total_sentences=2, user_id="u1", db=db_highlights
    )
    assert out.studied_count == 2
    assert out.clear_count == 1
    assert out.is_complete is True
    assert set(out.word_clicks) == {"run", "jump"}
    assert set(out.phrase_clicks) == {"take off", "break down"}
    assert out.unclear_sentences[0].sentence_index == 2
    assert out.unclear_sentences[0].max_simplify_stage == 3


@pytest.mark.asyncio
async def test_record_learning_with_existing_review_item(monkeypatch):
    diagnosis = {
        "gap_type": "vocabulary",
        "patterns": ["phrase_lookup"],
        "confidence": 0.92,
    }

    async def _diagnose(**kwargs):
        return diagnosis

    updated_profiles = []

    async def _update_profile(*args, **kwargs):
        updated_profiles.append((args, kwargs))

    monkeypatch.setattr(
        router.sentence_study_service, "perform_deep_diagnosis", _diagnose
    )
    monkeypatch.setattr(
        router.sentence_study_service, "update_user_profile_deep", _update_profile
    )
    monkeypatch.setattr(
        router.sentence_study_service,
        "calculate_review_interval",
        lambda review_count, gap: timedelta(days=review_count + 2),
    )

    async def _noop_progress(*args, **kwargs):
        _ = (args, kwargs)

    async def _noop_bump(namespace, user_id):
        _ = (namespace, user_id)

    monkeypatch.setattr(
        router.sentence_study_recording_service,
        "upsert_progress_cursor",
        _noop_progress,
        raising=False,
    )
    monkeypatch.setattr(
        cache_invalidation.cache_service,
        "bump_version",
        _noop_bump,
    )

    existing = SimpleNamespace(id=7, highlighted_items=["known"])
    db = _FakeDB([_ExecResult(scalar_one_or_none=existing)])

    req = router.RecordRequest(
        source_type="epub",
        source_id="epub:book:1",
        sentence_index=10,
        sentence_text="I will take off soon.",
        initial_response="unclear",
        unclear_choice="vocabulary",
        simplified_response="I will leave soon.",
        word_clicks=["take", "take"],
        phrase_clicks=["take off", "take off"],
        interaction_events=[{"action": "simplify_stage", "stage": 1}],
        dwell_time_ms=3210,
        word_count=5,
        max_simplify_stage=1,
    )

    out = await router.record_learning(req, user_id="u1", db=db)
    assert out["status"] == "ok"
    assert out["diagnosed_gap"] == "vocabulary"
    assert out["review_item_id"] == 7
    assert db.commits == 1
    assert len(db.added) == 1
    record = db.added[0]
    assert record.word_clicks == ["take"]
    assert record.phrase_clicks == ["take off"]
    assert record.review_count == 0
    assert record.scheduled_review is not None
    assert set(existing.highlighted_items) == {"known", "take", "take off"}
    assert updated_profiles


@pytest.mark.asyncio
async def test_record_learning_creates_new_review_item_and_skips_when_not_needed(
    monkeypatch,
):
    async def _diagnose(**kwargs):
        return {"gap_type": None, "patterns": [], "confidence": 0.5}

    async def _update_profile(*args, **kwargs):
        return None

    monkeypatch.setattr(
        router.sentence_study_service, "perform_deep_diagnosis", _diagnose
    )
    monkeypatch.setattr(
        router.sentence_study_service, "update_user_profile_deep", _update_profile
    )

    async def _noop_progress(*args, **kwargs):
        _ = (args, kwargs)

    async def _noop_bump(namespace, user_id):
        _ = (namespace, user_id)

    monkeypatch.setattr(
        router.sentence_study_recording_service,
        "upsert_progress_cursor",
        _noop_progress,
        raising=False,
    )
    monkeypatch.setattr(
        cache_invalidation.cache_service,
        "bump_version",
        _noop_bump,
    )

    db_create = _FakeDB([_ExecResult(scalar_one_or_none=None)])
    req_create = router.RecordRequest(
        source_type="epub",
        source_id="epub:book:2",
        sentence_index=2,
        sentence_text="She broke down in tears.",
        initial_response="clear",
        word_clicks=["broke"],
        phrase_clicks=["broke down"],
    )
    out_create = await router.record_learning(req_create, user_id="u1", db=db_create)
    assert out_create["review_item_id"] is not None
    assert db_create.flushed == 1
    assert len(db_create.added) == 2

    db_skip = _FakeDB([])
    req_skip = router.RecordRequest(
        source_type="epub",
        source_id="epub:book:3",
        sentence_index=3,
        sentence_text="No lookup needed.",
        initial_response="clear",
        word_clicks=[],
        phrase_clicks=[],
    )
    out_skip = await router.record_learning(req_skip, user_id="u1", db=db_skip)
    assert out_skip["review_item_id"] is None
    assert len(db_skip.added) == 1


@pytest.mark.asyncio
async def test_streaming_endpoints_and_detect_collocations(monkeypatch):
    async def _stream_simplification(**kwargs):
        yield '{"type":"chunk","text":"a"}'
        yield '{"type":"done"}'

    async def _stream_overview_generation(**kwargs):
        yield '{"type":"overview","text":"summary"}'

    async def _stream_word_explanation(**kwargs):
        yield '{"type":"explain","text":"detail"}'
        yield '{"type":"done"}'

    async def _detect(db, sentence):
        return [
            {
                "text": "take off",
                "key_word": "take",
                "start_word_idx": 1,
                "end_word_idx": 2,
                "confidence": 0.91,
                "reasoning": "common phrase",
                "difficulty": 1,
            }
        ]

    monkeypatch.setattr(
        router.sentence_study_service, "stream_simplification", _stream_simplification
    )
    monkeypatch.setattr(
        router.sentence_study_service,
        "stream_overview_generation",
        _stream_overview_generation,
    )
    monkeypatch.setattr(
        router.sentence_study_service,
        "stream_word_explanation",
        _stream_word_explanation,
    )
    monkeypatch.setattr(
        router.sentence_study_service, "get_or_detect_collocations", _detect
    )

    simplify_resp = await router.simplify_sentence(
        router.SimplifyRequest(sentence="Complex.", simplify_type="normal", stage=1)
    )
    simplify_chunks = [chunk async for chunk in simplify_resp.body_iterator]
    simplify_text = "".join(simplify_chunks)
    assert "chunk" in simplify_text
    assert simplify_resp.headers["x-accel-buffering"] == "no"

    db = _FakeDB([])
    overview_resp = await router.generate_overview(
        router.OverviewRequest(title="T", full_text="F", total_sentences=1), db=db
    )
    overview_chunks = [chunk async for chunk in overview_resp.body_iterator]
    assert "overview" in "".join(overview_chunks)

    explain_resp = await router.explain_word_in_context(
        router.ExplainWordRequest(word="take off", sentence="They take off at noon.")
    )
    explain_chunks = [chunk async for chunk in explain_resp.body_iterator]
    explain_text = "".join(explain_chunks)
    assert "explain" in explain_text
    assert explain_text.count('"type":"done"') == 1
    assert explain_resp.headers["x-accel-buffering"] == "no"

    colloc = await router.detect_collocations(
        router.DetectCollocationsRequest(sentence="They take off at noon.")
    )
    assert colloc.collocations[0].text == "take off"


@pytest.mark.asyncio
async def test_review_queue_and_unclear_review_path():
    now = datetime.utcnow()
    due = SimpleNamespace(
        id=11,
        source_type="epub",
        source_id="epub:book:1",
        sentence_index=3,
        sentence_text="Text",
        diagnosed_gap_type="meaning",
        scheduled_review=now,
        review_count=None,
    )
    no_schedule = SimpleNamespace(
        id=12,
        source_type="epub",
        source_id="epub:book:1",
        sentence_index=4,
        sentence_text="Text 2",
        diagnosed_gap_type="structure",
        scheduled_review=None,
        review_count=2,
    )
    db_queue = _FakeDB([_ExecResult(scalars_all=[due, no_schedule])])
    queue = await router.get_review_queue(user_id="u1", db=db_queue)
    assert len(queue) == 2
    assert queue[0].review_count == 0
    assert queue[1].scheduled_review == ""

    record = SimpleNamespace(
        id=11,
        user_id="u1",
        review_count=4,
        diagnosed_gap_type="meaning",
        scheduled_review=now,
    )
    db_review = _FakeDB([_ExecResult(scalar_one_or_none=record)])
    result = await router.complete_review(
        router.ReviewRequest(record_id=11, result="unclear"), user_id="u1", db=db_review
    )
    assert result["status"] == "ok"
    assert result["review_count"] == 4
    assert db_review.commits == 1
