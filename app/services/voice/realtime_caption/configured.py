"""Explicit backend configuration for the default realtime caption profile."""

from urllib.parse import urlparse

from app.config import Settings, settings
from app.services.voice.shared.errors import VoiceError

from .models import (
    FunAsrCaptionSettings,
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

DEFAULT_CAPTION_PROFILE_ID = "realtime-caption-default"
VOXTRAL_PROVIDER = "voxtral"
FUN_ASR_PROVIDER = "fun_asr"
XFYUN_PROVIDER = "xfyun_rtasr"


def normalize_provider_id(value: str | None) -> str:
    normalized = (value or "").strip().lower().replace("-", "_")
    aliases = {
        "funasr": FUN_ASR_PROVIDER,
        "dashscope": FUN_ASR_PROVIDER,
        "aliyun": FUN_ASR_PROVIDER,
        "xfyun": XFYUN_PROVIDER,
        "iflytek": XFYUN_PROVIDER,
        "xunfei": XFYUN_PROVIDER,
        "rtasr": XFYUN_PROVIDER,
        "iflytek_rtasr": XFYUN_PROVIDER,
    }
    return aliases.get(normalized, normalized)


class ConfiguredRealtimeCaptionProfileResolver:
    def __init__(self, config: Settings) -> None:
        self._config = config

    def resolve(self, user_id: str) -> ResolvedCaptionProfile:
        del user_id
        provider_id = normalize_provider_id(self._config.REALTIME_CAPTION_PROVIDER)
        enabled = {
            normalize_provider_id(provider)
            for provider in self._config.REALTIME_CAPTION_ENABLED_PROVIDERS
        }
        if (
            provider_id
            not in {
                VOXTRAL_PROVIDER,
                FUN_ASR_PROVIDER,
                XFYUN_PROVIDER,
            }
            or provider_id not in enabled
        ):
            raise self._disabled("Default realtime caption provider is not enabled")

        dictation_max_seconds = int(self._config.REALTIME_CAPTION_MAX_SECONDS)
        continuous_max_seconds = int(
            self._config.REALTIME_CAPTION_CONTINUOUS_MAX_SECONDS
        )
        if dictation_max_seconds <= 0 or continuous_max_seconds <= 0:
            raise self._disabled("Realtime caption duration limits are invalid")
        proxy = self._resolve_proxy()

        if provider_id == VOXTRAL_PROVIDER:
            upstream_url = self._config.REALTIME_CAPTION_DEFAULT_WS_URL.strip()
            model = self._config.REALTIME_CAPTION_VOXTRAL_MODEL.strip()
            if not _is_websocket_url(upstream_url) or not model:
                raise self._disabled("Voxtral realtime caption profile is incomplete")
            provider_settings = VoxtralCaptionSettings(
                upstream_url=upstream_url,
                api_key=self._config.REALTIME_CAPTION_API_KEY.strip(),
                model=model,
                proxy=proxy,
            )
            secret_ref = "realtime-caption-api-key"
        elif provider_id == FUN_ASR_PROVIDER:
            api_key = self._config.DASHSCOPE_API_KEY.strip()
            model = self._config.FUN_ASR_REALTIME_MODEL.strip()
            audio_format = self._config.FUN_ASR_REALTIME_FORMAT.strip()
            sample_rate = int(self._config.FUN_ASR_REALTIME_SAMPLE_RATE)
            if (
                not api_key
                or not model
                or audio_format != "pcm"
                or sample_rate != 16_000
            ):
                raise self._disabled("Fun-ASR realtime caption profile is incomplete")
            provider_settings = FunAsrCaptionSettings(
                api_key=api_key,
                model=model,
                audio_format=audio_format,
                sample_rate_hz=sample_rate,
                proxy=proxy,
            )
            secret_ref = "dashscope-api-key"
        else:
            upstream_url = self._config.XFYUN_RTASR_WS_URL.strip()
            app_id = self._config.XFYUN_RTASR_APP_ID.strip()
            access_key_id = self._config.XFYUN_RTASR_ACCESS_KEY_ID.strip()
            access_key_secret = self._config.XFYUN_RTASR_ACCESS_KEY_SECRET.strip()
            audio_encoding = self._config.XFYUN_RTASR_AUDIO_ENCODE.strip()
            language = self._config.XFYUN_RTASR_LANG.strip()
            sample_rate = int(self._config.XFYUN_RTASR_SAMPLE_RATE)
            if (
                not _is_websocket_url(upstream_url)
                or not app_id
                or not access_key_id
                or not access_key_secret
                or audio_encoding != "pcm_s16le"
                or not language
                or sample_rate != 16_000
            ):
                raise self._disabled("Xfyun realtime caption profile is incomplete")
            provider_settings = XfyunCaptionSettings(
                upstream_url=upstream_url,
                app_id=app_id,
                access_key_id=access_key_id,
                access_key_secret=access_key_secret,
                audio_encoding=audio_encoding,
                language=language,
                sample_rate_hz=sample_rate,
                proxy=proxy,
            )
            secret_ref = "xfyun-rtasr-credentials"

        return ResolvedCaptionProfile(
            id=DEFAULT_CAPTION_PROFILE_ID,
            provider_id=provider_id,
            secret_ref=secret_ref,
            settings=provider_settings,
            dictation_max_seconds=dictation_max_seconds,
            continuous_max_seconds=continuous_max_seconds,
        )

    def is_available(self) -> bool:
        try:
            self.resolve("capability-probe")
            return True
        except VoiceError:
            return False

    def _resolve_proxy(self) -> str | bool | None:
        if not self._config.REALTIME_CAPTION_USE_PROXY:
            return None
        return self._config.PROXY_URL.strip() or True

    @staticmethod
    def _disabled(message: str) -> VoiceError:
        return VoiceError(
            "provider_disabled",
            scope="session",
            retryable=False,
            internal_message=message,
        )


def _is_websocket_url(value: str) -> bool:
    try:
        parsed = urlparse(value)
    except Exception:
        return False
    return parsed.scheme in {"ws", "wss"} and bool(parsed.netloc)


def build_configured_realtime_caption_module(
    *,
    config: Settings = settings,
) -> RealtimeCaptionModule:
    adapters = (
        VoxtralRealtimeCaptionAdapter(),
        FunAsrRealtimeCaptionAdapter(),
        XfyunRealtimeCaptionAdapter(),
    )
    return RealtimeCaptionModule(
        adapters={adapter.provider_id: adapter for adapter in adapters},
        profile_resolver=ConfiguredRealtimeCaptionProfileResolver(config),
    )


realtime_caption_profile_resolver = ConfiguredRealtimeCaptionProfileResolver(settings)
realtime_caption_module = build_configured_realtime_caption_module()
lookup_dictation_caption_module = RealtimeCaptionModule(
    adapters={FUN_ASR_PROVIDER: FunAsrRealtimeCaptionAdapter(consent_bound=True)},
    profile_resolver=realtime_caption_profile_resolver,
)
