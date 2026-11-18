from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute
from httpx import ASGITransport, AsyncClient

from app.api.deps.auth import get_current_user_id
from app.api.deps.content_runtime import get_content_index_service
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


@pytest.fixture
def index_app():
    app = FastAPI()
    app.include_router(content_index.router)
    app.dependency_overrides[get_current_user_id] = lambda: "actual-account"
    app.state.content_upload_module = object()  # Startup admission succeeded.
    return app


@pytest.fixture
async def index_client(index_app):
    async with AsyncClient(
        transport=ASGITransport(app=index_app), base_url="http://test"
    ) as client:
        yield client


def test_content_index_routes_require_auth_and_runtime_dependencies():
    for route in (
        _route("/api/content/index/status", "GET"),
        _route("/api/content/index/refresh", "POST"),
    ):
        calls = [dependency.call for dependency in route.dependant.dependencies]
        assert get_current_user_id in calls
        assert get_content_index_service in calls


def test_content_index_routes_have_response_models():
    assert _route("/api/content/index/status", "GET").response_model.__name__ == (
        "ContentIndexStatusResponse"
    )
    assert _route("/api/content/index/refresh", "POST").response_model.__name__ == (
        "ContentIndexRefreshResponse"
    )


@pytest.mark.asyncio
async def test_refresh_endpoint_delegates_to_app_owner_and_actual_account(
    index_app, index_client
):
    payload = {
        "schema_version": "1.0",
        "scope": "reading",
        "scopes": ["reading"],
        "wait": True,
        "results": {"reading": {"status": "completed"}},
    }
    service = SimpleNamespace(refresh=AsyncMock(return_value=payload))
    index_app.state.content_runtime = SimpleNamespace(content_index=service)

    response = await index_client.post(
        "/api/content/index/refresh?scope=reading&wait=true"
    )

    assert response.status_code == 200
    assert response.json() == payload
    service.refresh.assert_awaited_once_with(
        scope="reading", wait=True, reason="manual", user_id="actual-account"
    )


@pytest.mark.asyncio
async def test_status_endpoint_passes_account_and_pdf_scope(index_app, index_client):
    payload = {
        "schema_version": "1.0",
        "scope": "pdf",
        "status": "running",
        "rerun_requested": False,
        "generation": 0,
        "started_at": None,
        "completed_at": None,
        "last_error": None,
        "stats": {"pending": 1},
    }
    service = SimpleNamespace(status=AsyncMock(return_value=payload))
    index_app.state.content_runtime = SimpleNamespace(content_index=service)

    response = await index_client.get("/api/content/index/status?scope=pdf")

    assert response.status_code == 200
    assert response.json() == payload
    service.status.assert_awaited_once_with(scope="pdf", user_id="actual-account")


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["status", "refresh"])
@pytest.mark.parametrize("runtime_present", [False, True])
async def test_missing_app_owner_returns_controlled_503(
    index_app, index_client, method, runtime_present
):
    if runtime_present:
        index_app.state.content_runtime = SimpleNamespace(content_index=None)
    request = index_client.get if method == "status" else index_client.post
    response = await request(f"/api/content/index/{method}")
    assert response.status_code == 503
    assert response.json() == {
        "detail": "Content index is unavailable. Please try again later."
    }


@pytest.mark.asyncio
async def test_unrecovered_runtime_cannot_start_public_work(index_app, index_client):
    service = SimpleNamespace(refresh=AsyncMock())
    index_app.state.content_runtime = SimpleNamespace(content_index=service)
    index_app.state.content_upload_module = None
    response = await index_client.post("/api/content/index/refresh")
    assert response.status_code == 503
    service.refresh.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["status", "refresh"])
async def test_invalid_scope_returns_fixed_safe_400(index_app, index_client, method):
    service = SimpleNamespace(
        **{method: AsyncMock(side_effect=ValueError("private://provider/key"))}
    )
    index_app.state.content_runtime = SimpleNamespace(content_index=service)
    request = index_client.get if method == "status" else index_client.post
    response = await request(f"/api/content/index/{method}?scope=unknown")
    assert response.status_code == 400
    assert response.json() == {"detail": "Unsupported content index scope."}
    assert "private://" not in response.text


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["status", "refresh"])
async def test_owner_failure_returns_fixed_safe_503(index_app, index_client, method):
    service = SimpleNamespace(
        **{method: AsyncMock(side_effect=RuntimeError("private://provider/key"))}
    )
    index_app.state.content_runtime = SimpleNamespace(content_index=service)
    request = index_client.get if method == "status" else index_client.post
    response = await request(f"/api/content/index/{method}")
    assert response.status_code == 503
    assert response.json() == {
        "detail": "Content index is unavailable. Please try again later."
    }
    assert "private://" not in response.text
