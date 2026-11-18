from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError

from app.api.routers.ai_tools import images as router
from app.services.ai_tools.image_generation import ImageGenerationService
from app.services.core.observability import ApplicationError


@pytest.mark.asyncio
async def test_generate_returns_only_encoded_application_identity():
    owner = SimpleNamespace(
        get_or_generate_image=AsyncMock(),
        get_context_hash=ImageGenerationService.get_context_hash,
    )
    request = router.GenerateImageRequest(
        word="take off",
        sentence="They take off.",
        image_prompt="An airplane",
    )
    response = await router.generate_image(request, user_id="1", images=owner)
    owner.get_or_generate_image.assert_awaited_once_with(
        "take off", "They take off.", "An airplane"
    )
    assert (
        response.image_url
        == "/api/generated-images/take%20off?context_hash="
        + owner.get_context_hash(request.sentence)
    )


@pytest.mark.asyncio
async def test_unconfigured_runtime_is_safe_retryable_failure():
    request = router.GenerateImageRequest(
        word="word", sentence="sentence", image_prompt="prompt"
    )
    with pytest.raises(ApplicationError) as raised:
        await router.generate_image(request, user_id="1", images=None)
    assert raised.value.code == "image.unavailable" and raised.value.retryable


@pytest.mark.parametrize(
    "word", ["", " \t", ".", "..", "a/b", "a\\b", "a\n", "a\x85", "x" * 101]
)
def test_generated_image_request_rejects_unsafe_or_overlong_resource_identity(word):
    with pytest.raises(ValidationError):
        router.GenerateImageRequest(
            word=word, sentence="sentence", image_prompt="prompt"
        )


@pytest.mark.parametrize("field,limit", [("sentence", 32768), ("image_prompt", 8192)])
def test_provider_context_is_finite(field, limit):
    values = {"word": "word", "sentence": "sentence", "image_prompt": "prompt"}
    values[field] = "x" * (limit + 1)
    with pytest.raises(ValidationError):
        router.GenerateImageRequest(**values)
