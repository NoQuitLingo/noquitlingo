import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_readyz_is_public_and_reports_database_field(client: AsyncClient):
    response = await client.get("/readyz")

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    data = response.json()
    assert data["status"] == "ready"
    assert isinstance(data["db_connected"], bool)
    assert "timestamp" in data
