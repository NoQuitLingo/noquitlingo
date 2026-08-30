"""Authenticated API mapping for Realtime Caption Protocol V1."""

from fastapi import APIRouter, Depends, WebSocket

from app.api.deps.auth import get_current_user_id
from app.api.security.websocket_auth import require_websocket_auth
from app.config import settings
from app.models.voice.realtime_caption_schemas import (
    RealtimeCaptionCapabilitySchema,
)
from app.services.voice.realtime_caption.configured import (
    ConfiguredRealtimeCaptionProfileResolver,
    realtime_caption_module,
    realtime_caption_profile_resolver,
)
from app.services.voice.realtime_caption.module import RealtimeCaptionModule

router = APIRouter(
    prefix="/api/voice/captions",
    tags=["realtime-captions"],
)


def get_realtime_caption_module() -> RealtimeCaptionModule:
    return realtime_caption_module


def get_realtime_caption_profile_resolver() -> ConfiguredRealtimeCaptionProfileResolver:
    return realtime_caption_profile_resolver


@router.get("/capability", response_model=RealtimeCaptionCapabilitySchema)
async def get_realtime_caption_capability(
    user_id: str = Depends(get_current_user_id),
) -> RealtimeCaptionCapabilitySchema:
    del user_id
    resolver = get_realtime_caption_profile_resolver()
    return RealtimeCaptionCapabilitySchema(
        enabled=resolver.is_available(),
        mode="streaming",
        max_seconds=max(1, int(settings.REALTIME_CAPTION_MAX_SECONDS)),
    )


@router.websocket("/ws")
async def realtime_caption_websocket(websocket: WebSocket) -> None:
    user_id = await require_websocket_auth(websocket)
    if not user_id:
        return
    await websocket.accept()
    await get_realtime_caption_module().run(websocket, user_id=user_id)
