import pytest

from app.api.routers.core import verify as router


@pytest.mark.asyncio
async def test_get_health_healthy(monkeypatch):
    monkeypatch.setattr(router.settings, "DEBUG", True)
    monkeypatch.setattr(router.log_collector, "get_recent_errors", lambda seconds: [])
    monkeypatch.setattr(router, "get_recent_backend_errors", lambda seconds: [])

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
async def test_get_health_unhealthy_with_frontend_errors(monkeypatch):
    monkeypatch.setattr(router.settings, "DEBUG", True)
    logs = [
        {
            "timestamp": "2025-01-01T00:00:00",
            "source": "frontend",
            "level": "error",
            "category": "network",
            "message": "xhr failed",
            "data": None,
        },
    ]

    monkeypatch.setattr(router.log_collector, "get_recent_errors", lambda seconds: logs)
    monkeypatch.setattr(router, "get_recent_backend_errors", lambda seconds: [])

    async def fake_db_health():
        return False

    monkeypatch.setattr(router, "get_db_health", fake_db_health)

    result = await router.get_health()
    assert result.status == "unhealthy"
    assert result.error_count == 1
    assert result.warning_count == 0
    assert len(result.frontend_errors) == 1
    assert result.backend_errors == []
    assert result.db_connected is False
    assert "database disconnected" in result.summary


@pytest.mark.asyncio
async def test_get_health_includes_memory_only_backend_error_signal(monkeypatch):
    monkeypatch.setattr(router.settings, "DEBUG", False)
    monkeypatch.setattr(
        router,
        "get_recent_backend_errors",
        lambda seconds: [
            {
                "timestamp": "2025-01-01T00:00:00+00:00",
                "source": "backend",
                "level": "error",
                "category": "http",
                "message": "http.application_error",
                "data": '{"request_id":"abc"}',
            }
        ],
    )

    async def fake_db_health():
        return True

    monkeypatch.setattr(router, "get_db_health", fake_db_health)

    result = await router.get_health(principal=object())

    assert result.status == "unhealthy"
    assert result.error_count == 1
    assert len(result.backend_errors) == 1
    assert result.backend_errors[0].message == "http.application_error"
