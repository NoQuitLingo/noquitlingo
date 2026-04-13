from types import SimpleNamespace

import pytest
from httpx import AsyncClient
from unittest.mock import patch, MagicMock, AsyncMock


@pytest.mark.asyncio
async def test_api_dictionary_lookup_adapter_returns_legacy_results(
    client: AsyncClient,
):
    async def _collins(word, include_raw_html=False):
        return SimpleNamespace(word=word, found=True, raw_html="<div>collins</div>")

    async def _ldoce(word, include_raw_html=False):
        return SimpleNamespace(word=word, found=False, raw_html=None)

    with (
        patch(
            "app.api.routers.learning.dictionary.dictionary_query_service.lookup_collins",
            side_effect=_collins,
        ),
        patch(
            "app.api.routers.learning.dictionary.dictionary_query_service.lookup_ldoce",
            side_effect=_ldoce,
        ),
    ):
        response = await client.post("/api/dictionary/lookup", json={"word": "hello"})

    assert response.status_code == 200
    assert response.json()["results"] == [
        {
            "dictionary": "Collins COBUILD",
            "entry": "hello",
            "definition": "<div>collins</div>",
            "source_dir": "collins",
        }
    ]


@pytest.mark.asyncio
async def test_api_dictionary_context_success(client: AsyncClient):
    # Mock llm_service.async_client
    mock_response = MagicMock()
    mock_response.choices[0].message.content = "It means a greeting."

    with patch("app.services.core.llm.llm_service.async_client") as mock_client:
        mock_client.chat.completions.create = AsyncMock(return_value=mock_response)

        response = await client.post(
            "/api/dictionary/context", json={"word": "hello", "sentence": "Hello world"}
        )

        assert response.status_code == 200
        assert response.json()["explanation"] == "It means a greeting."


@pytest.mark.asyncio
async def test_api_dictionary_context_no_client(client: AsyncClient):
    with patch("app.services.core.llm.llm_service.async_client", None):
        response = await client.post(
            "/api/dictionary/context", json={"word": "hello", "sentence": "Hello world"}
        )
        assert response.status_code == 200
        assert "not configured" in response.json()["explanation"]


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
