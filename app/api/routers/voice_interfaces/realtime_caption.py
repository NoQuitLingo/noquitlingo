"""Authenticated API mapping for Realtime Caption Protocol V1."""

from fastapi import APIRouter, Depends, WebSocket

from app.api.security.websocket_auth import require_websocket_auth
from app.core.db import AsyncSessionFactory, get_async_session_factory
from app.services.core import feature_access
from app.services.core.ai_consent import (
    ConsentRequest,
    capture_consent,
    recheck_consent,
)
from app.services.core.observability import ApplicationError
from app.services.usage.live import UsageVoiceError
from app.services.voice.realtime_caption.capabilities import caption_destination
from app.services.voice.realtime_caption.configured import (
    ConfiguredRealtimeCaptionProfileResolver,
    lookup_dictation_caption_module,
    realtime_caption_module,
    realtime_caption_profile_resolver,
)
from app.services.voice.realtime_caption.models import (
    CaptionMode,
    ResolvedCaptionProfile,
)
from app.services.voice.realtime_caption.module import RealtimeCaptionModule
from app.services.voice.shared.errors import VoiceError

router = APIRouter(
    prefix="/api/voice/captions",
    tags=["realtime-captions"],
)


def get_realtime_caption_module() -> RealtimeCaptionModule:
    return realtime_caption_module


def get_realtime_caption_profile_resolver() -> ConfiguredRealtimeCaptionProfileResolver:
    return realtime_caption_profile_resolver


@router.websocket("/dictation/ws")
async def lookup_dictation_websocket(
    websocket: WebSocket,
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> None:
    await _run_caption_socket(
        websocket, session_factory, lookup_dictation_caption_module, dictation_only=True
    )


@router.websocket("/ws")
async def realtime_caption_websocket(
    websocket: WebSocket,
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> None:
    await _run_caption_socket(websocket, session_factory, get_realtime_caption_module())


async def _run_caption_socket(
    websocket: WebSocket,
    session_factory: AsyncSessionFactory,
    module: RealtimeCaptionModule,
    *,
    dictation_only: bool = False,
) -> None:
    user_id = await require_websocket_auth(websocket)
    if not user_id:
        return
    await websocket.accept()
    grant: ConsentRequest | None = None
    destination: tuple[str, str] | None = None

    async def authorize(mode: CaptionMode, profile: ResolvedCaptionProfile) -> None:
        nonlocal grant, destination
        try:
            if grant is None:
                if dictation_only and mode != "dictation":
                    raise VoiceError("invalid_state", scope="session")
                feature = (
                    "lookup_dictation"
                    if dictation_only
                    else "dictation"
                    if mode == "dictation"
                    else "captions"
                )
                if not feature_access.feature_allowed(user_id, feature):
                    raise VoiceError("provider_disabled", scope="session")
                destination = caption_destination(profile, lookup=dictation_only)
                grant = await capture_consent(
                    "dictation" if mode == "dictation" else "live_cc",
                    user_id,
                    session_factory,
                )
            # Never acquire a replacement grant for an already-started socket.
            await recheck_consent(grant, destination=destination)
        except ApplicationError as error:
            raise UsageVoiceError(error) from error

    await module.run(websocket, user_id=user_id, authorize=authorize)
