"""Caption route decisions shared with the consent-bound socket."""

from app.models.core.client_capabilities_schemas import CaptionFeature
from app.services.core.ai_consent import caption_recipient, consent_unavailable
from app.services.core.observability import ApplicationError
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
    ):
        raise VoiceError("provider_disabled", scope="session")
    recipient = caption_recipient(profile)
    if recipient is None:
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
        endpoint, model = caption_destination(profile, lookup=lookup)
        runtime = get_usage_runtime()
        if runtime.hosted:
            # Match local configuration only. Never open a session or reserve quota.
            if lookup or profile.uses_named_profile:
                runtime.profile(
                    "realtime_captions",
                    provider=FUN_ASR_PROVIDER,
                    endpoint=endpoint,
                    protocol="live_session",
                    model=model,
                )
            elif not runtime.service.offered_profiles("realtime_captions"):
                return None
    except (VoiceError, ApplicationError):
        return None
    return CaptionFeature(state="available", max_seconds=profile.max_seconds_for(mode))
