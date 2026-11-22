"""Authenticated API mapping for Realtime Caption Protocol V1."""

from fastapi import APIRouter, Depends, WebSocket

from app.api.deps.auth import get_current_user_id
from app.api.security.websocket_auth import require_websocket_auth
from app.config import settings
from app.core.db import AsyncSessionFactory, get_async_session_factory
from app.models.voice.realtime_caption_schemas import (
    RealtimeCaptionCapabilitySchema,
)
from app.services.core.ai_consent import (
    bind_consent,
    capture_consent,
    require_live_consent,
)
from app.services.core.observability import ApplicationError
from app.services.usage.live import UsageVoiceError
from app.services.usage.runtime import get_usage_runtime
from app.services.voice.realtime_caption.configured import (
    FUN_ASR_PROVIDER,
    ConfiguredRealtimeCaptionProfileResolver,
    lookup_dictation_caption_module,
    realtime_caption_module,
    realtime_caption_profile_resolver,
)
from app.services.voice.realtime_caption.models import (
    CaptionMode,
    FunAsrCaptionSettings,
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


@router.get("/capability", response_model=RealtimeCaptionCapabilitySchema)
async def get_realtime_caption_capability(
    user_id: str = Depends(get_current_user_id),
) -> RealtimeCaptionCapabilitySchema:
    resolver = get_realtime_caption_profile_resolver()
    runtime = get_usage_runtime()
    # This shared capability is mode-neutral. The socket resolves its requested
    # mode independently and can reject it even if the other mode is available.
    for mode in ("dictation", "continuous"):
        try:
            profile = resolver.resolve(user_id, mode)
            if runtime.hosted:
                if profile.uses_named_profile:
                    _match_hosted_fun_asr(runtime, profile)
                elif not runtime.service.offered_profiles("realtime_captions"):
                    continue
            return _capability(True)
        except (VoiceError, ApplicationError):
            continue
    return _capability(False)


def _capability(enabled: bool) -> RealtimeCaptionCapabilitySchema:
    return RealtimeCaptionCapabilitySchema(
        enabled=enabled,
        mode="streaming",
        max_seconds=max(1, int(settings.REALTIME_CAPTION_MAX_SECONDS)),
    )


def _dictation_destination(profile: ResolvedCaptionProfile) -> tuple[str, str]:
    if profile.provider_id != FUN_ASR_PROVIDER or not isinstance(
        profile.settings, FunAsrCaptionSettings
    ):
        raise VoiceError("provider_disabled", scope="session")
    return profile.settings.destination


def _match_hosted_fun_asr(runtime, profile: ResolvedCaptionProfile) -> None:
    endpoint, model = _dictation_destination(profile)
    runtime.profile(
        "realtime_captions",
        provider=FUN_ASR_PROVIDER,
        endpoint=endpoint,
        protocol="live_session",
        model=model,
    )


@router.get("/dictation/capability", response_model=RealtimeCaptionCapabilitySchema)
async def get_lookup_dictation_capability(
    user_id: str = Depends(get_current_user_id),
) -> RealtimeCaptionCapabilitySchema:
    try:
        profile = get_realtime_caption_profile_resolver().resolve(user_id, "dictation")
        _dictation_destination(profile)
        runtime = get_usage_runtime()
        if runtime.hosted:
            _match_hosted_fun_asr(runtime, profile)
    except (VoiceError, ApplicationError):
        return _capability(False)
    return _capability(True)


@router.websocket("/dictation/ws")
async def lookup_dictation_websocket(
    websocket: WebSocket,
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> None:
    user_id = await require_websocket_auth(websocket)
    if not user_id:
        return
    await websocket.accept()
    try:
        consent = await capture_consent("dictation", user_id, session_factory)
    except ApplicationError as error:
        await websocket.send_json(UsageVoiceError(error).as_protocol_dict())
        await websocket.close(code=1008)
        return

    async def authorize(mode: CaptionMode, profile: ResolvedCaptionProfile) -> None:
        if mode != "dictation":
            raise VoiceError("invalid_state", scope="session")
        destination = _dictation_destination(profile)
        try:
            await require_live_consent(("dictation",), destination=destination)
        except ApplicationError as error:
            raise UsageVoiceError(error) from error

    # Existing Web dictation and Podcast Live CC keep their established caption
    # route. Mobile lookup uses only this versioned, Alibaba-only route.
    with bind_consent(consent):
        await lookup_dictation_caption_module.run(
            websocket, user_id=user_id, authorize=authorize
        )


@router.websocket("/ws")
async def realtime_caption_websocket(websocket: WebSocket) -> None:
    user_id = await require_websocket_auth(websocket)
    if not user_id:
        return
    await websocket.accept()
    await get_realtime_caption_module().run(websocket, user_id=user_id)
