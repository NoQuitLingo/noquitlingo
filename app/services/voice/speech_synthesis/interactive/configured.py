"""Build explicit interactive-TTS profiles, adapters, and module from settings."""

import logging

from app.config import Settings, settings
from app.services.voice.shared.errors import VoiceError
from app.services.voice.shared.profiles import SafeVoiceProfile
from app.services.voice.shared.telemetry import LoggingVoiceTelemetrySink

from .deepgram_flux import DeepgramFluxTTSAdapter
from .models import (
    DeepgramFluxTTSSettings,
    QwenRegion,
    QwenTTSRealtimeSettings,
    ResolvedInteractiveTTSProfile,
)
from .module import InteractiveSpeechSynthesisModule, InteractiveTTSLimits
from .qwen_tts import QwenTTSRealtimeAdapter
from .registry import InteractiveTTSRegistry

logger = logging.getLogger(__name__)

QWEN_PROVIDER_ID = "qwen_tts_realtime"
DEEPGRAM_PROVIDER_ID = "deepgram_flux"
QWEN_PROFILE_ID = "qwen-realtime-default"
DEEPGRAM_PROFILE_ID = "deepgram-flux-default"


class ConfiguredInteractiveTTSProfileResolver:
    def __init__(
        self,
        profiles: list[ResolvedInteractiveTTSProfile],
        *,
        configured_default_profile_id: str,
        profile_selection_enabled: bool,
    ) -> None:
        self._profiles = {profile.safe.id: profile for profile in profiles}
        self._profile_order = [profile.safe.id for profile in profiles]
        self._configured_default_profile_id = configured_default_profile_id.strip()
        self._profile_selection_enabled = profile_selection_enabled

    @property
    def default_profile_id(self) -> str | None:
        if self._configured_default_profile_id in self._profiles:
            return self._configured_default_profile_id
        return None

    def list_safe_profiles(self, user_id: str) -> list[SafeVoiceProfile]:
        _ = user_id
        default_profile_id = self.default_profile_id
        if self._configured_default_profile_id and default_profile_id is None:
            return []
        if self._profile_selection_enabled:
            return [
                self._profiles[profile_id].safe for profile_id in self._profile_order
            ]
        if default_profile_id is None:
            return []
        return [self._profiles[default_profile_id].safe]

    def resolve(
        self,
        user_id: str,
        profile_id: str | None,
    ) -> ResolvedInteractiveTTSProfile:
        _ = user_id
        default_profile_id = self.default_profile_id
        if not self._profiles:
            raise VoiceError(
                "provider_disabled",
                scope="session",
                retryable=False,
                internal_message="No configured interactive TTS profiles are available",
            )
        if self._configured_default_profile_id and default_profile_id is None:
            raise VoiceError(
                "profile_not_found",
                scope="session",
                retryable=False,
                internal_message="Configured interactive TTS default profile is unavailable",
            )

        requested_profile_id = profile_id or default_profile_id
        if requested_profile_id is None:
            raise VoiceError(
                "profile_not_found",
                scope="session",
                retryable=False,
                internal_message="No default interactive TTS profile is configured",
            )
        if (
            requested_profile_id != default_profile_id
            and not self._profile_selection_enabled
        ):
            raise VoiceError(
                "profile_not_found",
                scope="session",
                retryable=False,
                internal_message="Interactive TTS profile selection is disabled",
            )
        try:
            return self._profiles[requested_profile_id]
        except KeyError as exc:
            raise VoiceError(
                "profile_not_found",
                scope="session",
                retryable=False,
                internal_message="Interactive TTS profile is not allowlisted",
            ) from exc


def _build_profiles(config: Settings) -> list[ResolvedInteractiveTTSProfile]:
    profiles: list[ResolvedInteractiveTTSProfile] = []
    enabled = set(config.INTERACTIVE_TTS_ENABLED_PROVIDERS)

    if QWEN_PROVIDER_ID in enabled and config.DASHSCOPE_API_KEY.strip():
        try:
            qwen_settings = QwenTTSRealtimeSettings(
                region=QwenRegion(config.QWEN_TTS_REALTIME_REGION.strip().lower()),
                workspace_id=config.QWEN_TTS_REALTIME_WORKSPACE_ID.strip() or None,
                model=config.QWEN_TTS_REALTIME_MODEL.strip(),
                voice=config.QWEN_TTS_REALTIME_VOICE.strip(),
                instructions=config.QWEN_TTS_REALTIME_INSTRUCTIONS.strip() or None,
                optimize_instructions=config.QWEN_TTS_REALTIME_OPTIMIZE_INSTRUCTIONS,
            )
            profiles.append(
                ResolvedInteractiveTTSProfile(
                    safe=SafeVoiceProfile(
                        id=QWEN_PROFILE_ID,
                        display_name="Qwen Realtime",
                        locale="en-US",
                        voice_display_name="Warm tutor",
                    ),
                    provider_id=QWEN_PROVIDER_ID,
                    secret_ref="env:DASHSCOPE_API_KEY",
                    settings=qwen_settings,
                )
            )
        except ValueError as exc:
            logger.warning(
                "Qwen interactive TTS profile is invalid: error_type=%s",
                type(exc).__name__,
            )

    if DEEPGRAM_PROVIDER_ID in enabled and config.DEEPGRAM_API_KEY.strip():
        try:
            deepgram_settings = DeepgramFluxTTSSettings(
                model=config.DEEPGRAM_FLUX_TTS_MODEL.strip(),
                sample_rate_hz=24_000,
                speed=config.DEEPGRAM_FLUX_TTS_SPEED,
                expressivity=config.DEEPGRAM_FLUX_TTS_EXPRESSIVITY,
            )
            profiles.append(
                ResolvedInteractiveTTSProfile(
                    safe=SafeVoiceProfile(
                        id=DEEPGRAM_PROFILE_ID,
                        display_name="Deepgram Flux",
                        locale="en-US",
                        voice_display_name="Clear tutor",
                    ),
                    provider_id=DEEPGRAM_PROVIDER_ID,
                    secret_ref="env:DEEPGRAM_API_KEY",
                    settings=deepgram_settings,
                )
            )
        except ValueError as exc:
            logger.warning(
                "Deepgram interactive TTS profile is invalid: error_type=%s",
                type(exc).__name__,
            )

    return profiles


def create_interactive_tts_profile_resolver(
    config: Settings = settings,
) -> ConfiguredInteractiveTTSProfileResolver:
    return ConfiguredInteractiveTTSProfileResolver(
        _build_profiles(config),
        configured_default_profile_id=config.INTERACTIVE_TTS_DEFAULT_PROFILE_ID,
        profile_selection_enabled=config.INTERACTIVE_TTS_PROFILE_SELECTION_ENABLED,
    )


def create_interactive_tts_module(
    config: Settings = settings,
) -> InteractiveSpeechSynthesisModule:
    enabled = set(config.INTERACTIVE_TTS_ENABLED_PROVIDERS)
    adapters = {}
    if QWEN_PROVIDER_ID in enabled:
        adapters[QWEN_PROVIDER_ID] = QwenTTSRealtimeAdapter(
            api_key=config.DASHSCOPE_API_KEY,
            proxy_url=config.PROXY_URL,
            verify_ssl=config.OUTBOUND_SSL_VERIFY,
            open_timeout_seconds=config.INTERACTIVE_TTS_PROVIDER_OPEN_TIMEOUT_SECONDS,
            close_timeout_seconds=config.INTERACTIVE_TTS_PROVIDER_CLOSE_TIMEOUT_SECONDS,
        )
    if DEEPGRAM_PROVIDER_ID in enabled:
        adapters[DEEPGRAM_PROVIDER_ID] = DeepgramFluxTTSAdapter(
            api_key=config.DEEPGRAM_API_KEY,
            proxy_url=config.PROXY_URL,
            verify_ssl=config.OUTBOUND_SSL_VERIFY,
            open_timeout_seconds=config.INTERACTIVE_TTS_PROVIDER_OPEN_TIMEOUT_SECONDS,
            close_timeout_seconds=config.INTERACTIVE_TTS_PROVIDER_CLOSE_TIMEOUT_SECONDS,
        )

    limits = InteractiveTTSLimits(
        max_control_frame_bytes=config.INTERACTIVE_TTS_MAX_CONTROL_FRAME_BYTES,
        max_text_chunk_bytes=config.INTERACTIVE_TTS_MAX_TEXT_CHUNK_BYTES,
        max_utterance_bytes=config.INTERACTIVE_TTS_MAX_UTTERANCE_BYTES,
        text_queue_max_items=config.INTERACTIVE_TTS_TEXT_QUEUE_MAX_ITEMS,
        text_queue_max_bytes=config.INTERACTIVE_TTS_TEXT_QUEUE_MAX_BYTES,
        audio_frame_target_bytes=config.INTERACTIVE_TTS_AUDIO_FRAME_TARGET_BYTES,
        audio_frame_max_bytes=config.INTERACTIVE_TTS_AUDIO_FRAME_MAX_BYTES,
        writer_send_timeout_seconds=config.INTERACTIVE_TTS_WRITER_SEND_TIMEOUT_SECONDS,
        provider_open_timeout_seconds=config.INTERACTIVE_TTS_PROVIDER_OPEN_TIMEOUT_SECONDS,
        provider_finalization_timeout_seconds=(
            config.INTERACTIVE_TTS_PROVIDER_FINALIZATION_TIMEOUT_SECONDS
        ),
        interruption_grace_seconds=config.INTERACTIVE_TTS_INTERRUPTION_GRACE_SECONDS,
        provider_close_timeout_seconds=(
            config.INTERACTIVE_TTS_PROVIDER_CLOSE_TIMEOUT_SECONDS
        ),
        force_cancel_wait_seconds=config.INTERACTIVE_TTS_FORCE_CANCEL_WAIT_SECONDS,
        session_idle_timeout_seconds=config.INTERACTIVE_TTS_SESSION_IDLE_TIMEOUT_SECONDS,
    )
    return InteractiveSpeechSynthesisModule(
        registry=InteractiveTTSRegistry(adapters),
        profile_resolver=create_interactive_tts_profile_resolver(config),
        limits=limits,
        telemetry=LoggingVoiceTelemetrySink(),
    )


interactive_tts_profile_resolver = create_interactive_tts_profile_resolver()
interactive_tts_module = create_interactive_tts_module()
