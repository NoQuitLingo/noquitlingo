import pytest

from app.api.routers.content_interfaces import reading as router


class _FakeDb:
    pass


def test_reading_router_does_not_expose_legacy_session_routes():
    paths = {route.path for route in router.router.routes}

    assert "/api/reading/start" not in paths
    assert "/api/reading/heartbeat" not in paths
    assert "/api/reading/end" not in paths
    assert "/api/reading/word-click" not in paths
    assert "/api/reading/stats" in paths


def test_reading_router_has_no_legacy_session_request_models():
    assert not hasattr(router, "StartSessionRequest")
    assert not hasattr(router, "HeartbeatRequest")
    assert not hasattr(router, "EndSessionRequest")
    assert not hasattr(router, "WordClickRequest")


@pytest.mark.asyncio
async def test_api_reading_stats_uses_content_activity_stats(monkeypatch):
    async def _stats(user_id, db):
        assert user_id == "u1"
        assert isinstance(db, _FakeDb)
        return {"data_source": "content_activity", "total_active_seconds": 120}

    monkeypatch.setattr(router, "get_reading_stats_v2", _stats)

    stats = await router.api_reading_stats(user_id="u1", db=_FakeDb())

    assert stats == {"data_source": "content_activity", "total_active_seconds": 120}
