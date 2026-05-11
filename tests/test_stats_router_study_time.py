import pytest

from app.api.routers.core import stats as router


class _VersionedCacheService:
    def __init__(self):
        self.podcast_version = 0
        self.keys = []

    async def get_version(self, domain, user_id):
        if domain == "podcast":
            return self.podcast_version
        return 0

    def namespaced(self, *parts):
        return ":".join(str(part) for part in parts)

    async def get(self, key):
        self.keys.append(key)
        return None

    async def set(self, key, value, ttl_seconds):
        return None


class _FakeAsyncSessionFactory:
    async def __aenter__(self):
        return object()

    async def __aexit__(self, exc_type, exc, tb):
        return False


@pytest.mark.asyncio
async def test_api_get_study_time_detail_passes_timezone(monkeypatch):
    async def fake_get_daily_study_time(days, user_id, timezone, granularity, db):
        return {
            "days": days,
            "user_id": user_id,
            "timezone": timezone,
            "granularity": granularity,
            "series": [],
        }

    monkeypatch.setattr(router, "get_daily_study_time", fake_get_daily_study_time)

    result = await router.api_get_study_time_detail(
        days=14,
        granularity="day",
        tz="Asia/Shanghai",
        user_id="u1",
        db=object(),
    )
    assert result["days"] == 14
    assert result["timezone"] == "Asia/Shanghai"
    assert result["granularity"] == "day"


@pytest.mark.asyncio
async def test_api_get_study_time_detail_falls_back_to_utc_for_invalid_timezone(
    monkeypatch,
):
    async def fake_get_daily_study_time(days, user_id, timezone, granularity, db):
        return {
            "days": days,
            "user_id": user_id,
            "timezone": timezone,
            "granularity": granularity,
            "series": [],
        }

    monkeypatch.setattr(router, "get_daily_study_time", fake_get_daily_study_time)

    result = await router.api_get_study_time_detail(
        days=14,
        granularity="day",
        tz="",
        user_id="u1",
        db=object(),
    )

    assert result["timezone"] == "UTC"


@pytest.mark.asyncio
async def test_api_get_study_time_detail_cache_key_changes_with_podcast_version(
    monkeypatch,
):
    cache = _VersionedCacheService()

    async def fake_get_daily_study_time(days, user_id, timezone, granularity, db):
        return {"daily": [], "podcast_channels": [], "meta": {}}

    monkeypatch.setattr(router, "cache_service", cache)
    monkeypatch.setattr(router, "get_daily_study_time", fake_get_daily_study_time)

    await router.api_get_study_time_detail(
        days=14,
        granularity="day",
        tz="Asia/Shanghai",
        user_id="u1",
        db=object(),
    )
    cache.podcast_version = 1
    await router.api_get_study_time_detail(
        days=14,
        granularity="day",
        tz="Asia/Shanghai",
        user_id="u1",
        db=object(),
    )

    assert len(cache.keys) == 2
    assert cache.keys[0] != cache.keys[1]


@pytest.mark.asyncio
async def test_api_get_performance_cache_key_changes_with_podcast_version(monkeypatch):
    cache = _VersionedCacheService()

    async def fake_get_performance_data(days, user_id, db):
        return {
            "study_time": {"total_seconds": 0, "total_minutes": 0, "breakdown": {}},
            "reading_stats": {
                "total_words": 0,
                "sessions_count": 0,
                "articles_count": 0,
            },
        }

    async def fake_get_memory_curve_data(user_id, db):
        return {"actual": [], "ebbinghaus": [], "total_words_analyzed": 0}

    monkeypatch.setattr(router, "cache_service", cache)
    monkeypatch.setattr(router, "get_performance_data", fake_get_performance_data)
    monkeypatch.setattr(router, "get_memory_curve_data", fake_get_memory_curve_data)
    monkeypatch.setattr(router, "AsyncSessionLocal", _FakeAsyncSessionFactory)

    await router.api_get_performance(days=30, user_id="u1")
    cache.podcast_version = 1
    await router.api_get_performance(days=30, user_id="u1")

    assert len(cache.keys) == 2
    assert cache.keys[0] != cache.keys[1]
