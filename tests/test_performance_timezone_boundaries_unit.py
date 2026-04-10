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
