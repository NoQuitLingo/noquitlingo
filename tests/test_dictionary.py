import pytest
from httpx import AsyncClient
from unittest.mock import patch, AsyncMock


@pytest.mark.asyncio
async def test_api_dictionary_lookup_adapter_route_removed(client: AsyncClient):
    response = await client.post("/api/dictionary/lookup", json={"word": "hello"})

    assert response.status_code == 404


@pytest.mark.asyncio
async def test_api_dictionary_context_success(client: AsyncClient):
    with (
        patch("app.services.core.llm.llm_service.async_client", object()),
        patch(
            "app.services.core.llm.llm_service.create_primary_json_completion",
            AsyncMock(
                return_value=(
                    '{"explanation":"It means a greeting.",'
                    '"needs_image":false,"image_prompt":null}'
                )
            ),
        ),
    ):
        response = await client.post(
            "/api/dictionary/context",
            json={
                "word": "hello",
                "sentence": "Hello world",
                "learning_language": "en",
                "explanation_locale": "en-US",
            },
        )

        assert response.status_code == 200
        assert response.json()["explanation"] == "It means a greeting."


@pytest.mark.asyncio
async def test_api_dictionary_context_no_client(client: AsyncClient):
    with patch("app.services.core.llm.llm_service.async_client", None):
        response = await client.post(
            "/api/dictionary/context",
            json={
                "word": "hello",
                "sentence": "Hello world",
                "learning_language": "en",
                "explanation_locale": "en-US",
            },
        )
        assert response.status_code == 503
        error = response.json()
        assert error == {
            "error": "dictionary.context.generation.unavailable",
            "message": "Contextual explanation is currently unavailable.",
            "params": {},
            "retryable": True,
            "request_id": error["request_id"],
        }
        assert error["request_id"]
        assert "not configured" not in response.text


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
