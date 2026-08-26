import pytest
from fastapi import HTTPException

from app.api.routers.ai_tools import images as router


class _ImageRecord:
    def __init__(self, image_data=b"img", mime_type="image/png"):
        self.image_data = image_data
        self.mime_type = mime_type


@pytest.mark.asyncio
async def test_get_generated_image_success_and_404(monkeypatch):
    async def fake_get_cached(word, context_hash, db):
        if word == "missing":
            return None
        assert context_hash == "abc"
        return _ImageRecord()

    monkeypatch.setattr(router.image_service, "get_cached", fake_get_cached)

    response = await router.get_generated_image(
        "pivot", context_hash="abc", db=object()
    )
    assert response.media_type == "image/png"
    assert response.body == b"img"

    with pytest.raises(HTTPException) as exc:
        await router.get_generated_image("missing", context_hash="abc", db=object())
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_generate_image_success_and_error(monkeypatch):
    async def fake_get_or_generate_image(word, sentence, image_prompt, session_factory):
        assert word == "pivot"
        assert "plan" in sentence
        assert image_prompt == "draw it"
        assert session_factory is factory

    monkeypatch.setattr(
        router.image_service,
        "get_or_generate_image",
        fake_get_or_generate_image,
    )
    monkeypatch.setattr(router.image_service, "get_context_hash", lambda _s: "h1")

    request = router.GenerateImageRequest(
        word="pivot",
        sentence="We pivot to a new plan.",
        image_prompt="draw it",
    )
    factory = object()
    response = await router.generate_image(request, session_factory=factory)
    assert response["image_url"].endswith("context_hash=h1")

    async def boom(*_args, **_kwargs):
        raise RuntimeError("image failed")

    monkeypatch.setattr(router.image_service, "get_or_generate_image", boom)
    with pytest.raises(HTTPException) as exc:
        await router.generate_image(request, session_factory=factory)
    assert exc.value.status_code == 500
    assert "image failed" in exc.value.detail
