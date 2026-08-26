from app.database import performance_aggregations


def test_prune_future_daily_rows_removes_future_local_dates(monkeypatch):
    monkeypatch.setattr(
        performance_aggregations,
        "_local_today_iso",
        lambda _tz: "2026-04-10",
    )

    rows = [
        {"date": "2026-04-10", "total": 120},
        {"date": "2026-04-11", "total": 60},
    ]

    pruned = performance_aggregations._prune_future_daily_rows(
        rows,
        user_tz="Asia/Shanghai",
    )

    assert len(pruned) == 1
    assert pruned[0]["date"] == "2026-04-10"


def test_aggregate_daily_rows_groups_week_from_monday_start():
    rows = [
        {
            "date": "2026-04-27",
            "sentence_study": 30,
            "reading": 10,
            "visual_reading": 0,
            "voice": 0,
            "review": 0,
            "podcast": 20,
            "total": 60,
        },
        {
            "date": "2026-05-03",
            "sentence_study": 15,
            "reading": 25,
            "visual_reading": 0,
            "voice": 5,
            "review": 10,
            "podcast": 5,
            "total": 60,
        },
        {
            "date": "2026-05-04",
            "sentence_study": 7,
            "reading": 8,
            "visual_reading": 0,
            "voice": 0,
            "review": 0,
            "podcast": 0,
            "total": 15,
        },
    ]

    buckets = performance_aggregations._aggregate_daily_rows(rows, granularity="week")

    assert buckets[0] == {
        "date": "2026-04-27",
        "label": "2026-04-27",
        "period_start": "2026-04-27",
        "period_end": "2026-05-03",
        "sentence_study": 45,
        "reading": 35,
        "visual_reading": 0,
        "youtube": 0,
        "voice": 5,
        "sentence_review": 10,
        "article_review": 0,
        "review": 10,
        "podcast_normal": 0,
        "podcast_intensive": 0,
        "podcast": 25,
        "total": 120,
    }
    assert buckets[1]["date"] == "2026-05-04"
    assert buckets[1]["total"] == 15


def test_aggregate_daily_rows_groups_months_by_local_month():
    rows = [
        {
            "date": "2026-04-30",
            "sentence_study": 30,
            "reading": 10,
            "visual_reading": 0,
            "voice": 0,
            "review": 0,
            "podcast": 20,
            "total": 60,
        },
        {
            "date": "2026-05-01",
            "sentence_study": 15,
            "reading": 25,
            "visual_reading": 0,
            "voice": 5,
            "review": 10,
            "podcast": 5,
            "total": 60,
        },
        {
            "date": "2026-05-31",
            "sentence_study": 7,
            "reading": 8,
            "visual_reading": 0,
            "voice": 0,
            "review": 0,
            "podcast": 0,
            "total": 15,
        },
    ]

    buckets = performance_aggregations._aggregate_daily_rows(rows, granularity="month")

    assert buckets[0]["date"] == "2026-04-01"
    assert buckets[0]["label"] == "2026-04"
    assert buckets[0]["period_end"] == "2026-04-30"
    assert buckets[0]["total"] == 60
    assert buckets[1]["date"] == "2026-05-01"
    assert buckets[1]["label"] == "2026-05"
    assert buckets[1]["period_end"] == "2026-05-31"
    assert buckets[1]["total"] == 75
