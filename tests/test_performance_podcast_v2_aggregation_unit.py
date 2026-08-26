from datetime import datetime

import pytest

from app.database import performance


class _ExecResult:
    def __init__(self, first=None, rows=None):
        self._first = first
        self._rows = rows or []

    def first(self):
        return self._first

    def __iter__(self):
        return iter(self._rows)


class _CaptureSession:
    def __init__(self, result):
        self.result = result
        self.statement = None

    async def execute(self, stmt):
        self.statement = stmt
        return self.result


class _FakeSession:
    def __init__(self, results=None):
        self._results = list(results or [])
        self.statements = []

    async def execute(self, stmt):
        self.statements.append(stmt)
        return self._results.pop(0)


class _PodcastModeRow:
    def __init__(self, day, listening_mode, total_seconds):
        self.day = day
        self.listening_mode = listening_mode
        self.total_seconds = total_seconds

    def __getitem__(self, index):
        if index == 0:
            return self.day
        if index == 1:
            return self.total_seconds
        raise IndexError(index)


@pytest.mark.asyncio
async def test_get_performance_data_uses_shared_podcast_daily_activity():
    # sentence_ms, sentence_words, sentence_articles, reading_s, reading_words,
    # reading_active_days, reading_articles, voice_s, sentence_review_ms,
    # article_review_ms, podcast_s, visual_s, visual_pages, visual_sources, youtube_s
    result = _ExecResult(first=(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 130, 0, 0, 0, 0))
    session = _CaptureSession(result)

    out = await performance.get_performance_data(days=30, user_id="u1", db=session)
    assert out["study_time"]["breakdown"]["podcast"] == 130

    compiled_sql = str(
        session.statement.compile(compile_kwargs={"literal_binds": True})
    )
    assert "content_activity_daily" in compiled_sql
    assert "podcast_normal" in compiled_sql
    assert "podcast_intensive" in compiled_sql
    assert "podcast_listening_deltas" not in compiled_sql


@pytest.mark.asyncio
async def test_get_daily_study_time_reads_migrated_podcast_daily_activity():
    d1 = datetime(2026, 1, 1, 12, 0, 0)
    d2 = datetime(2026, 1, 2, 8, 0, 0)

    session = _FakeSession(
        results=[
            _ExecResult(rows=[]),  # sentence days
            _ExecResult(rows=[]),  # reading days
            _ExecResult(rows=[]),  # visual reading days
            _ExecResult(rows=[]),  # YouTube days
            _ExecResult(rows=[]),  # voice days
            _ExecResult(rows=[]),  # review days
            _ExecResult(
                rows=[
                    _PodcastModeRow(d1, "podcast_normal", 120),
                    _PodcastModeRow(d2, "podcast_normal", 10),
                ]
            ),  # podcast activity
            _ExecResult(rows=[]),  # podcast channels
        ]
    )

    out = await performance.get_daily_study_time(
        days=30,
        user_id="u1",
        timezone="UTC",
        db=session,
    )

    daily = {row["date"]: row for row in out["daily"]}
    assert daily["2026-01-01"]["podcast"] == 120
    assert daily["2026-01-02"]["podcast"] == 10
    channel_sql = str(
        session.statements[-1].compile(compile_kwargs={"literal_binds": True})
    )
    assert "content_activity_daily" in channel_sql
    assert "podcast_listening_sessions" not in channel_sql


@pytest.mark.asyncio
async def test_get_daily_study_time_splits_podcast_normal_and_intensive_days():
    d1 = datetime(2026, 1, 1, 12, 0, 0)
    d2 = datetime(2026, 1, 2, 8, 0, 0)

    session = _FakeSession(
        results=[
            _ExecResult(rows=[]),  # sentence days
            _ExecResult(rows=[]),  # reading days
            _ExecResult(rows=[]),  # visual reading days
            _ExecResult(rows=[]),  # YouTube days
            _ExecResult(rows=[]),  # voice days
            _ExecResult(rows=[]),  # review days
            _ExecResult(
                rows=[
                    _PodcastModeRow(d1, "podcast_normal", 100),
                    _PodcastModeRow(d1, "podcast_intensive", 20),
                    _PodcastModeRow(d2, "podcast_normal", 10),
                ]
            ),  # podcast activity
            _ExecResult(rows=[]),  # podcast channels
        ]
    )

    out = await performance.get_daily_study_time(
        days=30,
        user_id="u1",
        timezone="UTC",
        db=session,
    )

    daily = {row["date"]: row for row in out["daily"]}
    assert daily["2026-01-01"]["podcast_normal"] == 100
    assert daily["2026-01-01"]["podcast_intensive"] == 20
    assert daily["2026-01-01"]["podcast"] == 120
    assert daily["2026-01-02"]["podcast_normal"] == 10
    assert daily["2026-01-02"]["podcast_intensive"] == 0
    assert daily["2026-01-02"]["podcast"] == 10
