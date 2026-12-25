import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_readyz_is_public_and_reports_database_field(
    client: AsyncClient, monkeypatch
):
    monkeypatch.delenv("NOQUITLINGO_DESKTOP_SIDECAR_ID", raising=False)
    response = await client.get("/readyz")
    assert "X-NoQuitLingo-Sidecar" not in response.headers

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    data = response.json()
    assert data["status"] == "ready"
    assert isinstance(data["db_connected"], bool)
    assert "timestamp" in data


@pytest.mark.asyncio
async def test_embedded_readiness_identifies_this_launch(
    client: AsyncClient, monkeypatch
):
    monkeypatch.setenv("NOQUITLINGO_DESKTOP_SIDECAR_ID", "ab" * 16)
    response = await client.get("/readyz")
    assert response.headers["X-NoQuitLingo-Sidecar"] == "ab" * 16
