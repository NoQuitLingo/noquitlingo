from urllib.parse import quote

from fastapi import APIRouter, Depends, Query, Request

from app.api.deps.auth import get_current_user_id
from app.api.deps.content_runtime import get_managed_generated_images
from app.models.ai_tools.image_schemas import (
    GenerateImageRequest,
    GenerateImageResponse,
)
from app.services.ai_tools.image_generation import ImageGenerationService, image_error
from app.services.core.managed_byte_response import managed_object_response

router = APIRouter(tags=["images"])


@router.head("/api/generated-images/{word}", include_in_schema=False)
@router.get("/api/generated-images/{word}")
async def get_generated_image(
    word: str,
    request: Request,
    context_hash: str = Query(
        ..., min_length=16, max_length=64, pattern=r"^[0-9a-f]+$"
    ),
    user_id: str = Depends(get_current_user_id),
    images: ImageGenerationService | None = Depends(get_managed_generated_images),
):
    """Shared cached visual aid, with fresh authentication even for HEAD/304."""
    _ = user_id
    if images is None:
        raise image_error("unavailable", retryable=True)
    admitted = await images.resolve(word, context_hash)
    return await managed_object_response(
        admitted,
        images.files,
        method=request.method,
        range_header=request.headers.get("range"),
        if_none_match=request.headers.get("if-none-match"),
        if_range=request.headers.get("if-range"),
    )


@router.post("/api/generated-images/generate", response_model=GenerateImageResponse)
async def generate_image(
    request: GenerateImageRequest,
    user_id: str = Depends(get_current_user_id),
    images: ImageGenerationService | None = Depends(get_managed_generated_images),
):
    if images is None:
        raise image_error("unavailable", retryable=True)
    from app.services.usage.runtime import get_usage_runtime

    ownership = {"user_id": user_id} if get_usage_runtime().hosted else {}
    await images.get_or_generate_image(
        request.word, request.sentence, request.image_prompt, **ownership
    )
    context_hash = images.get_context_hash(request.sentence)
    return GenerateImageResponse(
        image_url=f"/api/generated-images/{quote(request.word, safe='')}?context_hash={context_hash}"
    )
