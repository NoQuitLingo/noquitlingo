import pytest
from fastapi import HTTPException
from sqlalchemy import select

from app.models.learning.reading_target_review_orm import ReadingReviewTarget
from app.models.learning.sentence_study_schemas import RecordRequest
from app.models.orm import SentenceLearningRecord
from app.services.core import cache_invalidation
from app.services.learning import (
    sentence_study_diagnosis,
    sentence_study_recording_service,
)
from app.services.learning.sentence_study_projection import (
    latest_study_observation_clause,
    study_projection,
)
from tests.review_test_factory import readable_review_source


class _ExecResult:
    def __init__(self, scalar_one_or_none=None, rows=None):
        self._scalar_one_or_none = scalar_one_or_none
        self._rows = rows or []

    def scalar_one_or_none(self):
        return self._scalar_one_or_none

    def all(self):
        return list(self._rows)


class _FakeDB:
    def __init__(self, results):
        self._results = list(results)
        self.commits = 0
        self.added = []
        self.flushed = 0
        self.refreshed = []

    async def scalar(self, _stmt):
        return None

    async def execute(self, _stmt):
        return self._results.pop(0)

    async def scalars(self, _stmt):
        return _ExecResult(
            rows=[row for row in self.added if isinstance(row, SentenceLearningRecord)]
        )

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

    def begin_nested(self):
        class _NestedTransaction:
            async def __aenter__(self):
                return self

            async def __aexit__(self, exc_type, exc, tb):
                return False

        return _NestedTransaction()


@pytest.mark.asyncio
async def test_record_refuses_stale_language_even_when_no_review_is_needed(db_session):
    _, item, _ = await readable_review_source(
        db_session, source_id="epub:book:1", user_id="u1"
    )
    item.detail_json = {**item.detail_json, "content_language": "es-MX"}
    await db_session.commit()
    with pytest.raises(HTTPException) as conflict:
        await sentence_study_recording_service.record_learning_command(
            db=db_session,
            user_id="u1",
            diagnosis_service=sentence_study_diagnosis,
            req=RecordRequest(
                learning_language="en",
                source_type="epub",
                source_id="epub:book:1",
                sentence_index=0,
                initial_response="clear",
            ),
        )
    assert conflict.value.status_code == 409
    assert await db_session.scalar(select(SentenceLearningRecord)) is None


@pytest.mark.asyncio
async def test_study_history_and_latest_observations_are_language_scoped(db_session):
    for language, clicked in [("en", "pan"), ("es", "compra")]:
        db_session.add(
            SentenceLearningRecord(
                user_id="u1",
                source_type="epub",
                source_id="book",
                sentence_index=0,
                learning_language=language,
                initial_response="unclear",
                word_clicks=[clicked],
                diagnosed_gap_type="vocabulary" if language == "en" else "structure",
            )
        )
    await db_session.flush()
    latest = await db_session.scalars(
        select(SentenceLearningRecord.learning_language).where(
            latest_study_observation_clause()
        )
    )
    assert set(latest) == {"en", "es"}
    _, _, highlights, _ = await study_projection(db_session, "u1", "book", "en")
    assert highlights["word_clicks"] == ["pan"]
    history = await sentence_study_diagnosis.analyze_user_history(
        db_session, "u1", "en"
    )
    assert history["common_gap"] == "vocabulary"


@pytest.mark.asyncio
async def test_record_learning_persists_study_and_independent_review_targets(
    monkeypatch,
    db_session,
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

    async def _noop_bump(namespace, user_id):
        _ = (namespace, user_id)

    monkeypatch.setattr(cache_invalidation.cache_service, "bump_version", _noop_bump)
    await readable_review_source(db_session, source_id="epub:book:1", user_id="u1")
    req = RecordRequest(
        learning_language="en",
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
        db=db_session,
        user_id="u1",
        req=req,
        diagnosis_service=_DiagnosisService(),
    )

    assert out["status"] == "ok"
    record = (await db_session.scalars(select(SentenceLearningRecord))).one()
    assert record.id == out["record_id"]
    assert record.learning_language == out["learning_language"] == "en"
    assert record.word_clicks == ["take"]
    assert record.phrase_clicks == ["take off"]
    assert record.diagnosed_gap_type == "vocabulary"
    targets = (await db_session.scalars(select(ReadingReviewTarget))).all()
    assert {(target.kind, target.lexical_key) for target in targets} == {
        ("word", "take"),
        ("phrase", "take off"),
        ("sentence", ""),
    }
    assert out["review_item_id"] in {target.id for target in targets}
    assert {target.sentence_index for target in targets} == {10}
    assert {target.learning_language for target in targets} == {"en"}


@pytest.mark.asyncio
async def test_record_learning_does_not_write_progress_for_epub(monkeypatch):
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

    async def _forbidden_progress(*_args, **_kwargs):
        raise AssertionError("Sentence Study recording must not write progress")

    async def _forbidden_content_progress(*_args, **_kwargs):
        raise AssertionError("Sentence Study recording must not write ContentProgress")

    async def _noop_bump(namespace, user_id):
        _ = (namespace, user_id)

    monkeypatch.setattr(
        sentence_study_recording_service,
        "upsert_progress_cursor",
        _forbidden_progress,
        raising=False,
    )
    monkeypatch.setattr(
        sentence_study_recording_service,
        "save_content_progress",
        _forbidden_content_progress,
        raising=False,
    )
    monkeypatch.setattr(
        cache_invalidation.cache_service,
        "bump_version",
        _noop_bump,
    )

    db = _FakeDB([])
    req = RecordRequest(
        learning_language="en",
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

    assert len(db.added) == 1
    assert db.commits == 1


@pytest.mark.asyncio
async def test_record_learning_bumps_vocab_review_content_highlight_versions(
    monkeypatch,
):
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
        raising=False,
    )
    monkeypatch.setattr(
        cache_invalidation.cache_service,
        "bump_version",
        _capture_bump,
    )

    db = _FakeDB([])
    req = RecordRequest(
        learning_language="en",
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

    assert calls == [
        ("vocab", "u1"),
        ("review", "u1"),
        ("content", "u1"),
        ("highlight", "u1"),
    ]
