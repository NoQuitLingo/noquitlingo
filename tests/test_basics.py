from pathlib import Path

import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_api_docs_reachable(client: AsyncClient):
    # Verify Swagger UI is reachable (App is up)
    response = await client.get("/docs")
    assert response.status_code == 200


@pytest.mark.asyncio
async def test_root_serves_spa_only_when_frontend_dist_exists(client: AsyncClient):
    response = await client.get("/")
    frontend_dist = Path(__file__).resolve().parents[1] / "apps" / "web" / "dist"
    assert response.status_code == (200 if frontend_dist.exists() else 404)


@pytest.mark.asyncio
async def test_performance_endpoint(client: AsyncClient):
    # Verify /api/performance is reachable
    response = await client.get("/api/performance")
    assert response.status_code == 200
    data = response.json()
    assert "study_time" in data
    assert "reading_stats" in data
