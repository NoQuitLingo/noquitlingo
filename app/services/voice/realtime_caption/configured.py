"""Bind validated ASR routes to the internal caption adapters."""

from typing import Literal

from app.config import Settings, settings
from app.services.asr import resolve_asr_route
from app.services.voice.shared.errors import VoiceError

from .models import (
    CaptionMode,
    CaptionProviderSettings,
    RealtimeCaptionAdapter,
    ResolvedCaptionProfile,
    VoxtralCaptionSettings,
    XfyunCaptionSettings,
)
from .module import RealtimeCaptionModule
from .providers import (
    FunAsrRealtimeCaptionAdapter,
    VoxtralRealtimeCaptionAdapter,
    XfyunRealtimeCaptionAdapter,
)

FUN_ASR_PROVIDER = FunAsrRealtimeCaptionAdapter.provider_id
CaptionFeature = Literal["live_cc", "dictation", "podcast_alignment"]


def _resolve_proxy(config: Settings) -> str | bool | None:
    if not config.REALTIME_CAPTION_USE_PROXY:
        return None
    return config.PROXY_URL.strip() or True


def resolve_caption_profile(
    config: Settings, feature: CaptionFeature
) -> ResolvedCaptionProfile | None:
    route = resolve_asr_route(config, feature)
    if route is None or route.protocol != "live_session":
        return None
    if feature == "podcast_alignment":
        # Played windows share the Live CC disclosure, not its transport or grant
        # at discovery time. Only the alignment route will receive this audio.
        if resolve_caption_profile(config, "live_cc") is None:
            return None
    elif (
        config.REALTIME_CAPTION_MAX_SECONDS
        if feature == "dictation"
        else config.REALTIME_CAPTION_CONTINUOUS_MAX_SECONDS
    ) <= 0:
        return None

    provider_settings: CaptionProviderSettings
    if route.provider == "aliyun":
        provider_id = FUN_ASR_PROVIDER
        provider_settings = FunAsrRealtimeCaptionAdapter.settings_for(
            route, _resolve_proxy(config)
        )
    elif route.provider == "voxtral":
        provider_id = VoxtralRealtimeCaptionAdapter.provider_id
        # This recipient is disclosed only for a direct loopback connection.
        provider_settings = VoxtralCaptionSettings(
            upstream_url=route.endpoint, api_key=route.api_key, model=route.model
        )
    elif route.provider == "xfyun":
        provider_id = XfyunRealtimeCaptionAdapter.provider_id
        provider_settings = XfyunCaptionSettings(
            upstream_url=route.endpoint,
            app_id=route.app_id,
            access_key_id=route.access_key_id,
            access_key_secret=route.access_key_secret,
            language=route.language,
            proxy=_resolve_proxy(config),
            model=route.model,
        )
    else:
        return None
    return ResolvedCaptionProfile(
        id=route.profile_id,
        provider_id=provider_id,
        secret_ref=route.secret_ref,
        settings=provider_settings,
        dictation_max_seconds=config.REALTIME_CAPTION_MAX_SECONDS,
        continuous_max_seconds=config.REALTIME_CAPTION_CONTINUOUS_MAX_SECONDS,
        route=route,
    )


class ConfiguredRealtimeCaptionProfileResolver:
    def __init__(self, config: Settings) -> None:
        self._config = config

    def resolve(self, user_id: str, mode: CaptionMode) -> ResolvedCaptionProfile:
        del user_id
        profile = resolve_caption_profile(
            self._config, "dictation" if mode == "dictation" else "live_cc"
        )
        if profile is None:
            raise VoiceError("provider_disabled", scope="session")
        return profile


def build_caption_adapters() -> dict[str, RealtimeCaptionAdapter]:
    adapters = (
        VoxtralRealtimeCaptionAdapter(),
        FunAsrRealtimeCaptionAdapter(),
        XfyunRealtimeCaptionAdapter(),
    )
    return {adapter.provider_id: adapter for adapter in adapters}


def build_configured_realtime_caption_module(
    *,
    config: Settings = settings,
) -> RealtimeCaptionModule:
    return RealtimeCaptionModule(
        adapters=build_caption_adapters(),
        profile_resolver=ConfiguredRealtimeCaptionProfileResolver(config),
    )


realtime_caption_profile_resolver = ConfiguredRealtimeCaptionProfileResolver(settings)
realtime_caption_module = build_configured_realtime_caption_module()
lookup_dictation_caption_module = RealtimeCaptionModule(
    adapters={FUN_ASR_PROVIDER: FunAsrRealtimeCaptionAdapter(consent_bound=True)},
    profile_resolver=realtime_caption_profile_resolver,
)
