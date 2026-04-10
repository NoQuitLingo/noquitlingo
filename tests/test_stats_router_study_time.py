import pytest

from app.api.routers.core import stats as router


@pytest.mark.asyncio
async def test_api_get_study_time_detail_passes_timezone(monkeypatch):
    async def fake_get_daily_study_time(days, user_id, timezone, db):
        return {
            "days": days,
            "user_id": user_id,
            "timezone": timezone,
            "series": [],
        }

    monkeypatch.setattr(router, "get_daily_study_time", fake_get_daily_study_time)

    result = await router.api_get_study_time_detail(
        days=14,
        tz="Asia/Shanghai",
        user_id="u1",
        db=object(),
    )
    assert result["days"] == 14
    assert result["timezone"] == "Asia/Shanghai"


@pytest.mark.asyncio
async def test_api_get_study_time_detail_falls_back_to_utc_for_invalid_timezone(
    monkeypatch,
):
    async def fake_get_daily_study_time(days, user_id, timezone, db):
        return {
            "days": days,
            "user_id": user_id,
            "timezone": timezone,
            "series": [],
        }

    monkeypatch.setattr(router, "get_daily_study_time", fake_get_daily_study_time)

    result = await router.api_get_study_time_detail(
        days=14,
        tz="",
        user_id="u1",
        db=object(),
    )

    assert result["timezone"] == "UTC"
