import pytest

from app.api.routers.core import verify as router


@pytest.mark.asyncio
async def test_get_health_healthy(monkeypatch):
    monkeypatch.setattr(router.log_collector, "get_recent_errors", lambda seconds: [])

    async def fake_db_health():
        return True

    monkeypatch.setattr(router, "get_db_health", fake_db_health)

    result = await router.get_health()
    assert result.status == "healthy"
    assert result.error_count == 0
    assert result.warning_count == 0
    assert result.db_connected is True
    assert "System healthy" in result.summary


@pytest.mark.asyncio
async def test_get_health_unhealthy_with_frontend_backend_errors(monkeypatch):
    logs = [
        {
            "timestamp": "2025-01-01T00:00:00",
            "source": "frontend",
            "level": "error",
            "category": "network",
            "message": "xhr failed",
            "data": None,
        },
        {
            "timestamp": "2025-01-01T00:00:01",
            "source": "backend",
            "level": "warn",
            "category": "general",
            "message": "slow query",
            "data": "{}",
        },
    ]

    monkeypatch.setattr(router.log_collector, "get_recent_errors", lambda seconds: logs)

    async def fake_db_health():
        return False

    monkeypatch.setattr(router, "get_db_health", fake_db_health)

    result = await router.get_health()
    assert result.status == "unhealthy"
    assert result.error_count == 1
    assert result.warning_count == 1
    assert len(result.frontend_errors) == 1
    assert len(result.backend_errors) == 1
    assert result.db_connected is False
    assert "database disconnected" in result.summary
