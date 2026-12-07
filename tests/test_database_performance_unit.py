from datetime import date, datetime, timedelta, timezone as dt_timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import column
from sqlalchemy.dialects import postgresql, sqlite

from app.database import performance, performance_aggregations
from app.models.voice.voice_orm import VoiceSession


class _ExecResult:
    def __init__(self, first=None, one=None, rows=None):
        self._first = first
        self._one = one
        self._rows = rows or []

    def first(self):
        return self._first

    def one(self):
        return self._one

    def __iter__(self):
        return iter(self._rows)


class _FakeSession:
    def __init__(self, results=None, error=None, dialect_name=None):
        self._results = list(results or [])
        self._error = error
        self.statement = None
        self.bind = (
            SimpleNamespace(dialect=SimpleNamespace(name=dialect_name))
            if dialect_name
            else None
        )

    async def execute(self, stmt):
        self.statement = stmt
        if self._error is not None:
            raise self._error
        return self._results.pop(0)


@pytest.mark.asyncio
async def test_get_performance_data_success_and_none_row():
    row = (5, 120, 2, 60, 80, 3, 1, 90, 3000, 1500, 30)
    session = _FakeSession(results=[_ExecResult(first=row)])
    out = await performance.get_performance_data(days=7, user_id="u1", db=session)
    assert out["study_time"]["total_seconds"] == 5 + 60 + 90 + 4 + 30
    assert out["study_time"]["breakdown"]["sentence_review"] == 3
    assert out["study_time"]["breakdown"]["article_review"] == 1
    assert out["study_time"]["breakdown"]["review"] == 4
    assert out["reading_stats"]["total_words"] == 200
    assert out["reading_stats"]["articles_count"] == 3

    none_session = _FakeSession(results=[_ExecResult(first=None)])
    out_none = await performance.get_performance_data(db=none_session)
    assert out_none["study_time"]["total_seconds"] == 0
    assert out_none["reading_stats"]["total_words"] == 0


@pytest.mark.asyncio
async def test_performance_still_counts_historical_voice_sessions(db_session):
    started = datetime.now(dt_timezone.utc) - timedelta(days=2)
    db_session.add(
        VoiceSession(
            user_id="legacy-voice-reader",
            started_at=started,
            ended_at=started + timedelta(seconds=125),
            is_active=False,
            total_active_seconds=125,
        )
    )
    await db_session.flush()

    totals = await performance.get_performance_data(
        days=7, user_id="legacy-voice-reader", db=db_session
    )
    daily = await performance.get_daily_study_time(
        days=7, user_id="legacy-voice-reader", db=db_session
    )
    assert totals["study_time"]["breakdown"]["voice"] == 125
    assert [(row["date"], row["voice"]) for row in daily["daily"]] == [
        (started.date().isoformat(), 125)
    ]


@pytest.mark.asyncio
async def test_get_performance_data_exposes_visual_reading_page_stats():
    row = (5, 120, 2, 60, 80, 3, 1, 90, 3000, 1500, 30, 40, 12, 1)
    session = _FakeSession(results=[_ExecResult(first=row)])

    out = await performance.get_performance_data(days=7, user_id="u1", db=session)

    assert out["reading_stats"]["breakdown"]["visual_reading_seconds"] == 40
    assert out["reading_stats"]["breakdown"]["visual_reading_pages"] == 12
    assert out["reading_stats"]["breakdown"]["visual_reading_sources"] == 1


@pytest.mark.asyncio
async def test_get_performance_data_includes_youtube_without_changing_reading_stats():
    row = (5, 120, 2, 60, 80, 3, 1, 90, 3000, 1500, 30, 40, 12, 1, 75)
    session = _FakeSession(results=[_ExecResult(first=row)])

    out = await performance.get_performance_data(days=7, user_id="u1", db=session)

    assert out["study_time"]["breakdown"]["youtube"] == 75
    assert out["study_time"]["total_seconds"] == 5 + 60 + 90 + 4 + 30 + 40 + 75
    assert out["reading_stats"]["total_words"] == 200


@pytest.mark.asyncio
async def test_overall_totals_query_uses_daily_reading_word_delta():
    session = _FakeSession(results=[_ExecResult(first=(0,) * 15)])

    await performance_aggregations.fetch_overall_totals(
        session=session,
        cutoff=datetime(2026, 1, 1),
        user_id="u1",
    )

    sql = str(session.statement)
    assert "content_activity_daily.word_count_delta" in sql


@pytest.mark.asyncio
async def test_get_performance_data_exception_path():
    with pytest.raises(performance.PerformanceDataUnavailable):
        await performance.get_performance_data(
            db=_FakeSession(error=RuntimeError("db"))
        )


@pytest.mark.asyncio
async def test_get_daily_study_time_and_channels_success():
    d1 = datetime(2026, 1, 1, 12, 0, 0)
    d2 = datetime(2026, 1, 2, 8, 0, 0)
    session = _FakeSession(
        results=[
            _ExecResult(rows=[(date(2026, 1, 1), 3000), (date(2026, 1, 2), 2000)]),
            _ExecResult(rows=[(date(2026, 1, 1), 60)]),
            _ExecResult(rows=[(date(2026, 1, 2), 45)]),
            _ExecResult(rows=[(date(2026, 1, 1), 120)]),
            _ExecResult(rows=[(d2, 30)]),
            _ExecResult(rows=[(d1, "sentence", 2000), (d1, "article", 1500)]),
            _ExecResult(
                rows=[
                    SimpleNamespace(
                        day=date(2026, 1, 2),
                        listening_mode="podcast_normal",
                        total_seconds=100,
                    ),
                    SimpleNamespace(
                        day=date(2026, 1, 2),
                        listening_mode="podcast_intensive",
                        total_seconds=20,
                    ),
                ]
            ),
            _ExecResult(
                rows=[
                    SimpleNamespace(
                        feed_id=1,
                        feed_title=None,
                        feed_image_url="img-1",
                        total_seconds=180,
                    )
                ]
            ),
        ]
    )

    out = await performance.get_daily_study_time(
        days=14, user_id="u1", timezone="Asia/Shanghai", db=session
    )
    assert len(out["daily"]) == 2
    assert out["daily"][0]["date"] == "2026-01-01"
    assert out["daily"][0]["sentence_study"] == 3000
    assert out["daily"][0]["sentence_review"] == 2
    assert out["daily"][0]["article_review"] == 1
    assert out["daily"][0]["review"] == 3
    assert out["daily"][0]["youtube"] == 120
    assert out["daily"][1]["visual_reading"] == 45
    assert out["daily"][1]["voice"] == 30
    assert out["total_seconds"] == sum(day["total"] for day in out["daily"])
    assert out["podcast_channels"][0]["title"] == "Podcast 1"
    assert out["podcast_channels"][0]["total_minutes"] == 3


def test_day_bucket_expression_uses_local_date_for_timestamptz_columns():
    expr = performance_aggregations._day_trunc_tz(
        "Asia/Shanghai", column("occurred_at")
    )
    compiled = str(
        expr.compile(
            dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}
        )
    )

    assert compiled == "date_trunc('day', timezone('Asia/Shanghai', occurred_at))"


def test_day_bucket_expression_uses_sqlite_date_for_local_database():
    session = _FakeSession(dialect_name="sqlite")
    expr = performance_aggregations._day_bucket_expr(
        session, "Asia/Shanghai", column("occurred_at")
    )
    compiled = str(
        expr.compile(dialect=sqlite.dialect(), compile_kwargs={"literal_binds": True})
    )

    assert compiled == "date(occurred_at)"


@pytest.mark.asyncio
async def test_daily_study_time_sqlite_buckets_event_rows_by_user_timezone():
    event_time = datetime(2026, 1, 1, 16, 30, tzinfo=dt_timezone.utc)
    session = _FakeSession(
        dialect_name="sqlite",
        results=[
            _ExecResult(rows=[]),
            _ExecResult(rows=[]),
            _ExecResult(rows=[]),
            _ExecResult(rows=[]),
            _ExecResult(rows=[(event_time, 30)]),
            _ExecResult(
                rows=[
                    (event_time, None, 1500),
                    (event_time, "sentence", 700),
                    (event_time, "article", 1700),
                ]
            ),
            _ExecResult(
                rows=[
                    SimpleNamespace(
                        day=date(2026, 1, 2),
                        listening_mode="podcast_normal",
                        total_seconds=40,
                    ),
                    SimpleNamespace(
                        day=date(2026, 1, 2),
                        listening_mode="podcast_intensive",
                        total_seconds=20,
                    ),
                ]
            ),
            _ExecResult(rows=[]),
        ],
    )

    out = await performance_aggregations.fetch_daily_study_data(
        session=session,
        cutoff=datetime(2026, 1, 1, tzinfo=dt_timezone.utc),
        user_id="u1",
        timezone="Asia/Shanghai",
    )

    assert out["daily"] == [
        {
            "date": "2026-01-02",
            "sentence_study": 0,
            "reading": 0,
            "visual_reading": 0,
            "youtube": 0,
            "voice": 30,
            "sentence_review": 2,
            "article_review": 1,
            "review": 3,
            "podcast_normal": 40,
            "podcast_intensive": 20,
            "podcast": 60,
            "total": 93,
        }
    ]


@pytest.mark.asyncio
async def test_weekly_review_buckets_floor_raw_milliseconds_after_kind_aggregation():
    first = datetime(2026, 1, 5, 12, tzinfo=dt_timezone.utc)
    second = datetime(2026, 1, 6, 12, tzinfo=dt_timezone.utc)
    session = _FakeSession(
        dialect_name="sqlite",
        results=[
            _ExecResult(rows=[]),
            _ExecResult(rows=[]),
            _ExecResult(rows=[]),
            _ExecResult(rows=[]),
            _ExecResult(rows=[]),
            _ExecResult(
                rows=[
                    (first, "sentence", 600),
                    (second, None, 600),
                    (first, "article", 600),
                    (second, "article", 600),
                ]
            ),
            _ExecResult(rows=[]),
            _ExecResult(rows=[]),
            _ExecResult(rows=[]),
        ],
    )

    out = await performance_aggregations.fetch_daily_study_data(
        session=session,
        cutoff=datetime(2026, 1, 1, tzinfo=dt_timezone.utc),
        user_id="u1",
        timezone="UTC",
        granularity="week",
    )

    assert out["daily"] == [
        {
            "date": "2026-01-05",
            "label": "2026-01-05",
            "period_start": "2026-01-05",
            "period_end": "2026-01-11",
            "sentence_study": 0,
            "reading": 0,
            "visual_reading": 0,
            "youtube": 0,
            "voice": 0,
            "sentence_review": 1,
            "article_review": 1,
            "review": 2,
            "podcast_normal": 0,
            "podcast_intensive": 0,
            "podcast": 0,
            "total": 2,
        }
    ]


@pytest.mark.asyncio
async def test_get_daily_study_time_exception_path():
    out = await performance.get_daily_study_time(
        db=_FakeSession(error=RuntimeError("db"))
    )
    assert out["daily"] == []
    assert out["total_seconds"] == 0
    assert out["podcast_channels"] == []
    assert out["meta"]["db_error"] is True


@pytest.mark.asyncio
async def test_get_session_uses_async_session_local_when_db_none(monkeypatch):
    created = []

    class _Ctx:
        async def __aenter__(self):
            created.append("enter")
            return _FakeSession(results=[_ExecResult(first=None)])

        async def __aexit__(self, exc_type, exc, tb):
            created.append("exit")
            return None

    monkeypatch.setattr(performance, "AsyncSessionLocal", lambda: _Ctx())
    out = await performance.get_performance_data(db=None)
    assert out["study_time"]["total_seconds"] == 0
    assert created == ["enter", "exit"]
