import pytest
from httpx import AsyncClient
from unittest.mock import patch


@pytest.mark.asyncio
async def test_api_dictionary_lookup_adapter_route_removed(client: AsyncClient):
    response = await client.post("/api/dictionary/lookup", json={"word": "hello"})

    assert response.status_code == 404


@pytest.mark.asyncio
async def test_api_dictionary_context_route_removed(client: AsyncClient):
    response = await client.post("/api/dictionary/context", json={})

    # The Web catch-all can report 405 for an otherwise unmatched POST.
    assert response.status_code in {404, 405}


@pytest.mark.asyncio
async def test_get_resource_legacy(client: AsyncClient):
    with patch(
        "app.services.dictionary.resource_service.dictionary_resource_service.get_resource"
    ) as mock_get:
        mock_get.return_value = (b"fake_image_data", "image/png")

        response = await client.get("/dict/resource?path=image.png")

        assert response.status_code == 200
        assert response.content == b"fake_image_data"
        assert response.headers["content-type"] == "image/png"


@pytest.mark.asyncio
async def test_get_resource_legacy_not_found(client: AsyncClient):
    with patch(
        "app.services.dictionary.resource_service.dictionary_resource_service.get_resource"
    ) as mock_get:
        mock_get.return_value = (None, "application/octet-stream")

        response = await client.get("/dict/resource?path=unknown.png")

        assert response.status_code == 404
