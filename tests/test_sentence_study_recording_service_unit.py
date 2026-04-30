from types import SimpleNamespace

import pytest

from app.models.learning.sentence_study_schemas import RecordRequest
from app.services.learning import sentence_study_recording_service


class _ExecResult:
    def __init__(self, scalar_one_or_none=None):
        self._scalar_one_or_none = scalar_one_or_none

    def scalar_one_or_none(self):
        return self._scalar_one_or_none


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
async def test_record_learning_creates_sentence_record_and_optional_review_item(
    monkeypatch,
):
    class _DiagnosisService:
        async def perform_deep_diagnosis(self, **kwargs):
            _ = kwargs
            return {
                "gap_type": "vocabulary",
                "patterns": ["phrase_lookup"],
                "confidence": 0.9,
            }

        async def update_user_profile_deep(self, *args, **kwargs):
            _ = (args, kwargs)

        def calculate_review_interval(self, review_count, gap):
            _ = gap
            from datetime import timedelta

            return timedelta(days=review_count + 1)

    async def _noop_progress(*args, **kwargs):
        _ = (args, kwargs)

    async def _noop_bump(namespace, user_id):
        _ = (namespace, user_id)

    monkeypatch.setattr(
        sentence_study_recording_service,
        "upsert_progress_cursor",
        _noop_progress,
    )
    monkeypatch.setattr(
        sentence_study_recording_service.cache_service,
        "bump_version",
        _noop_bump,
    )

    db = _FakeDB([_ExecResult(scalar_one_or_none=None)])
    req = RecordRequest(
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

    out = await sentence_study_recording_service.record_learning_command(
        db=db,
        user_id="u1",
        req=req,
        diagnosis_service=_DiagnosisService(),
    )

    assert out["status"] == "ok"
    assert out["review_item_id"] is not None
    assert len(db.added) == 2
    assert db.flushed == 1


@pytest.mark.asyncio
async def test_record_learning_updates_progress_cursor_for_epub(monkeypatch):
    class _DiagnosisService:
        async def perform_deep_diagnosis(self, **kwargs):
            _ = kwargs
            return {
                "gap_type": None,
                "patterns": [],
                "confidence": 0.5,
            }

        async def update_user_profile_deep(self, *args, **kwargs):
            _ = (args, kwargs)

        def calculate_review_interval(self, review_count, gap):
            _ = (review_count, gap)
            from datetime import timedelta

            return timedelta(days=1)

    captured = {}

    async def _capture_progress(db, **kwargs):
        _ = db
        captured.update(kwargs)

    async def _noop_bump(namespace, user_id):
        _ = (namespace, user_id)

    monkeypatch.setattr(
        sentence_study_recording_service,
        "upsert_progress_cursor",
        _capture_progress,
    )
    monkeypatch.setattr(
        sentence_study_recording_service.cache_service,
        "bump_version",
        _noop_bump,
    )

    db = _FakeDB([])
    req = RecordRequest(
        source_type="epub",
        source_id="epub:book:2",
        sentence_index=4,
        sentence_text="No lookup needed.",
        initial_response="clear",
        word_clicks=[],
        phrase_clicks=[],
    )

    await sentence_study_recording_service.record_learning_command(
        db=db,
        user_id="u1",
        req=req,
        diagnosis_service=_DiagnosisService(),
    )

    assert captured["content_id"] == "epub:book:2"
    assert captured["position_seconds"] == 5.0
    assert captured["locator"] == {
        "kind": "sentence",
        "source_id": "epub:book:2",
        "sentence_index": 4,
        "progress_count": 5,
        "total_sentences": None,
        "progress_unit": "sentence",
    }
    assert captured["keep_max_position"] is True


@pytest.mark.asyncio
async def test_record_learning_bumps_vocab_review_content_versions(monkeypatch):
    class _DiagnosisService:
        async def perform_deep_diagnosis(self, **kwargs):
            _ = kwargs
            return {
                "gap_type": None,
                "patterns": [],
                "confidence": 0.5,
            }

        async def update_user_profile_deep(self, *args, **kwargs):
            _ = (args, kwargs)

        def calculate_review_interval(self, review_count, gap):
            _ = (review_count, gap)
            from datetime import timedelta

            return timedelta(days=1)

    calls = []

    async def _noop_progress(*args, **kwargs):
        _ = (args, kwargs)

    async def _capture_bump(namespace, user_id):
        calls.append((namespace, user_id))

    monkeypatch.setattr(
        sentence_study_recording_service,
        "upsert_progress_cursor",
        _noop_progress,
    )
    monkeypatch.setattr(
        sentence_study_recording_service.cache_service,
        "bump_version",
        _capture_bump,
    )

    db = _FakeDB([])
    req = RecordRequest(
        source_type="podcast",
        source_id="podcast:1",
        sentence_index=1,
        sentence_text="No lookup needed.",
        initial_response="clear",
        word_clicks=[],
        phrase_clicks=[],
    )

    await sentence_study_recording_service.record_learning_command(
        db=db,
        user_id="u1",
        req=req,
        diagnosis_service=_DiagnosisService(),
    )

    assert calls == [("vocab", "u1"), ("review", "u1"), ("content", "u1")]
