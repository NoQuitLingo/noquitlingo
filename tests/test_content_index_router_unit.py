import pytest
from fastapi.routing import APIRoute

from app.api.deps.auth import get_current_user_id
from app.api.routers.content_interfaces import content_index


def _route(path: str, method: str) -> APIRoute:
    for route in content_index.router.routes:
        if (
            isinstance(route, APIRoute)
            and route.path == path
            and method in route.methods
        ):
            return route
    raise AssertionError(f"Route not found: {method} {path}")


def test_content_index_routes_require_auth_dependency():
    for route in (
        _route("/api/content/index/status", "GET"),
        _route("/api/content/index/refresh", "POST"),
    ):
        assert any(
            dependency.call is get_current_user_id
            for dependency in route.dependant.dependencies
        )


def test_content_index_routes_have_response_models():
    assert _route("/api/content/index/status", "GET").response_model.__name__ == (
        "ContentIndexStatusResponse"
    )
    assert _route("/api/content/index/refresh", "POST").response_model.__name__ == (
        "ContentIndexRefreshResponse"
    )


@pytest.mark.asyncio
async def test_content_index_refresh_endpoint_triggers_requested_scope(
    client, monkeypatch
):
    calls = []

    async def fake_refresh_content_index(*, scope, wait, reason):
        calls.append((scope, wait, reason))
        return {
            "schema_version": "1.0",
            "scope": scope,
            "scopes": [scope],
            "wait": wait,
            "results": {scope: {"status": "done"}},
        }

    monkeypatch.setattr(
        content_index,
        "refresh_content_index",
        fake_refresh_content_index,
    )

    response = await client.post("/api/content/index/refresh?scope=reading&wait=true")

    assert response.status_code == 200
    assert response.json() == {
        "schema_version": "1.0",
        "scope": "reading",
        "scopes": ["reading"],
        "wait": True,
        "results": {"reading": {"status": "done"}},
    }
    assert calls == [("reading", True, "manual")]


@pytest.mark.asyncio
async def test_content_index_status_endpoint_returns_scope_state(client, monkeypatch):
    calls = []

    async def fake_get_content_index_status(*, scope):
        calls.append(scope)
        return {
            "schema_version": "1.0",
            "scope": scope,
            "status": "running",
            "rerun_requested": False,
            "generation": 4,
            "started_at": "2026-06-16T12:00:00+00:00",
            "completed_at": None,
            "last_error": None,
            "stats": {"indexed": 12},
        }

    monkeypatch.setattr(
        content_index,
        "get_content_index_status",
        fake_get_content_index_status,
    )

    response = await client.get("/api/content/index/status?scope=reading")

    assert response.status_code == 200
    assert response.json() == {
        "schema_version": "1.0",
        "scope": "reading",
        "status": "running",
        "rerun_requested": False,
        "generation": 4,
        "started_at": "2026-06-16T12:00:00+00:00",
        "completed_at": None,
        "last_error": None,
        "stats": {"indexed": 12},
    }
    assert calls == ["reading"]


@pytest.mark.asyncio
async def test_content_index_refresh_endpoint_rejects_invalid_scope(client):
    response = await client.post("/api/content/index/refresh?scope=unknown")

    assert response.status_code == 400
    error = response.json()
    assert error["error"] == "request.invalid"
    assert error["message"] == "The request could not be completed."
    assert "Unsupported content index scope" not in response.text
