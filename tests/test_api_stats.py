import pytest
from httpx import AsyncClient
from unittest.mock import patch, AsyncMock

from app.api.routers.core import stats as stats_router
from app.database.performance import PerformanceDataUnavailable


@pytest.mark.asyncio
async def test_api_get_performance(client: AsyncClient):
    """Test the simplified /api/performance endpoint."""
    mock_performance = {
        "study_time": {
            "total_seconds": 3600,
            "total_minutes": 60,
            "breakdown": {"sentence_study": 1800, "reading": 1800},
        },
        "reading_stats": {
            "total_words": 5000,
            "sessions_count": 10,
            "articles_count": 5,
        },
    }

    with (
        patch(
            "app.api.routers.core.stats.get_performance_data", new_callable=AsyncMock
        ) as mock_perf,
        patch.object(
            stats_router.cache_service,
            "get",
            new_callable=AsyncMock,
            return_value=None,
        ),
        patch.object(stats_router.cache_service, "set", new_callable=AsyncMock),
    ):
        mock_perf.return_value = mock_performance

        response = await client.get("/api/performance?days=30")

        assert response.status_code == 200
        data = response.json()
        assert "study_time" in data
        assert data["study_time"]["total_minutes"] == 60
        assert data["study_time"]["breakdown"]["sentence_review"] == 0
        assert data["study_time"]["breakdown"]["article_review"] == 0
        assert data["study_time"]["breakdown"]["review"] == 0
        assert "reading_stats" in data
        assert data["reading_stats"]["total_words"] == 5000
        assert "memory_curve" not in data
        mock_perf.assert_called_once()

        perf_kwargs = mock_perf.call_args.kwargs
        assert perf_kwargs["days"] == 30
        assert perf_kwargs["user_id"] == "default_user"
        assert "db" in perf_kwargs


@pytest.mark.asyncio
@pytest.mark.parametrize("detail", [False, True])
async def test_failed_statistics_are_unavailable_and_never_cached(
    client: AsyncClient, detail
):
    failing_read = (
        AsyncMock(
            return_value={
                "daily": [],
                "podcast_channels": [],
                "meta": {"db_error": True, "warnings": ["private SQL path"]},
            }
        )
        if detail
        else AsyncMock(side_effect=PerformanceDataUnavailable("private SQL path"))
    )
    with (
        patch.object(
            stats_router,
            "get_daily_study_time" if detail else "get_performance_data",
            failing_read,
        ),
        patch.object(
            stats_router.cache_service, "get", new_callable=AsyncMock, return_value=None
        ),
        patch.object(stats_router.cache_service, "set", new_callable=AsyncMock) as save,
    ):
        response = await client.get(
            "/api/performance/study-time?days=30"
            if detail
            else "/api/performance?days=30"
        )
        assert response.status_code == 503
        error = response.json()
        assert error["error"] == "service.unavailable"
        assert error["retryable"] is True
        assert error["params"] == {}
        assert error["request_id"]
        assert "private SQL path" not in response.text
        assert "daily" not in error and "study_time" not in error
        save.assert_not_awaited()
