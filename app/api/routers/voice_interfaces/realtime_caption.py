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
    ConsentRequest,
    caption_recipient,
    capture_consent,
    consent_unavailable,
    recheck_consent,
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
    mode: CaptionMode | None = None,
    user_id: str = Depends(get_current_user_id),
) -> RealtimeCaptionCapabilitySchema:
    resolver = get_realtime_caption_profile_resolver()
    runtime = get_usage_runtime()
    # This shared capability is mode-neutral. The socket resolves its requested
    # mode independently and can reject it even if the other mode is available.
    modes: tuple[CaptionMode, ...] = (mode,) if mode else ("dictation", "continuous")
    for requested_mode in modes:
        try:
            profile = resolver.resolve(user_id, requested_mode)
            if caption_recipient(profile) is None:
                continue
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
        if caption_recipient(profile) is None:
            return _capability(False)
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
                if dictation_only:
                    _dictation_destination(profile)
                recipient = caption_recipient(profile)
                if recipient is None:
                    raise consent_unavailable()
                _, destination = recipient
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
