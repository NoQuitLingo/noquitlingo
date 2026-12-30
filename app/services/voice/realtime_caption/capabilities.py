"""Caption route decisions shared with the consent-bound socket."""

from app.models.core.client_capabilities_schemas import CaptionFeature
from app.services.core.ai_consent import caption_recipient, consent_unavailable
from app.services.core.observability import ApplicationError
from app.services.usage.live import hosted_caption_profile
from app.services.usage.runtime import get_usage_runtime
from app.services.voice.realtime_caption.configured import FUN_ASR_PROVIDER
from app.services.voice.realtime_caption.models import (
    CaptionMode,
    CaptionProfileResolver,
    FunAsrCaptionSettings,
    ResolvedCaptionProfile,
)
from app.services.voice.shared.errors import VoiceError


def caption_destination(
    profile: ResolvedCaptionProfile, *, lookup: bool
) -> tuple[str, str]:
    if lookup and (
        profile.provider_id != FUN_ASR_PROVIDER
        or not isinstance(profile.settings, FunAsrCaptionSettings)
        or profile.route is None
        or profile.route.feature != "dictation"
    ):
        raise VoiceError("provider_disabled", scope="session")
    recipient = caption_recipient(profile)
    if recipient is None or recipient[1] != profile.settings.destination:
        raise consent_unavailable()
    return recipient[1]


def caption_capability(
    user_id: str,
    resolver: CaptionProfileResolver,
    mode: CaptionMode,
    *,
    lookup: bool = False,
) -> CaptionFeature | None:
    try:
        profile = resolver.resolve(user_id, mode)
        caption_destination(profile, lookup=lookup)
        max_seconds = profile.max_seconds_for(mode)
        runtime = get_usage_runtime()
        if runtime.hosted:
            _, _, allowed_seconds = hosted_caption_profile(
                runtime,
                "realtime_captions",
                profile.provider_id,
                profile.settings,
                mode=mode,
            )
            max_seconds = min(max_seconds, allowed_seconds)
    except (VoiceError, ApplicationError):
        return None
    return CaptionFeature(state="available", max_seconds=max_seconds)


def alignment_available(
    profile: ResolvedCaptionProfile, *, window_seconds: int
) -> bool:
    try:
        caption_destination(profile, lookup=False)
        runtime = get_usage_runtime()
        if runtime.hosted:
            _, _, allowed_seconds = hosted_caption_profile(
                runtime, "audio_transcription", profile.provider_id, profile.settings
            )
            return allowed_seconds >= window_seconds
    except (VoiceError, ApplicationError):
        return False
    return True
