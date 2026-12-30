"""Select exactly one supported speech operation without opening a connection."""

from dataclasses import dataclass, field
from importlib.util import find_spec
from ipaddress import ip_address, ip_network
import re
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

from app.asr_config import (
    FUN_ASR_FLASH,
    FUN_ASR_REALTIME_MODELS,
    AsrFeature,
    AsrProfile,
)

if TYPE_CHECKING:
    from app.config import Settings
    from app.models.usage.pricing import FeatureLimits
    from app.services.usage.runtime import UsageRuntime


PODCAST_CLIP_FEATURE = "podcast_clip"
QWEN_FLASH = "qwen3-asr-flash"
_PRIVATE_WORKER_NETWORKS = tuple(
    ip_network(cidr)
    for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7")
)
ALIYUN_FILE_MODEL = "fun-asr"
ALIYUN_FILE_TRANSCRIPTION_PATH = "/services/audio/asr/transcription"
_WORKSPACE = re.compile(
    r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com"
)
_FILE_HOSTS = {
    "cn-beijing": "dashscope.aliyuncs.com",
    "ap-southeast-1": "dashscope-intl.aliyuncs.com",
}


@dataclass(frozen=True, slots=True)
class AsrRoute:
    feature: AsrFeature
    profile_id: str
    provider: str
    endpoint: str
    model: str
    protocol: str
    recipient: str
    api_key: str = field(default="", repr=False)
    app_id: str = field(default="", repr=False)
    access_key_id: str = field(default="", repr=False)
    access_key_secret: str = field(default="", repr=False)
    language: str = ""
    proxy: str | None = field(default=None, repr=False)

    @property
    def destination(self) -> tuple[str, str]:
        return self.endpoint, self.model

    @property
    def secret_ref(self) -> str:
        suffix = "ACCESS_KEY_SECRET" if self.provider == "xfyun" else "API_KEY"
        return f"ASR_{self.profile_id}_{suffix}"

    @property
    def file_base_url(self) -> str:
        return self.endpoint.removesuffix(ALIYUN_FILE_TRANSCRIPTION_PATH)

    @property
    def supports_publisher_url(self) -> bool:
        return (
            self.feature == "podcast_transcription"
            and self.provider == "aliyun"
            and self.model == ALIYUN_FILE_MODEL
        )


def _aliyun(
    config: "Settings", profile: AsrProfile, feature: AsrFeature
) -> AsrRoute | None:
    host = profile.get("WORKSPACE_HOST").lower()
    key = profile.get("API_KEY")
    workspace = _WORKSPACE.fullmatch(host)
    if not workspace or not key:
        return None
    if feature == "clip":
        model = profile.get("CLIP_MODEL", FUN_ASR_FLASH)
        if model not in (FUN_ASR_FLASH, QWEN_FLASH):
            return None
        endpoint = (
            f"https://{host}/api/v1/services/aigc/multimodal-generation/generation"
        )
        return AsrRoute(
            feature,
            profile.name,
            profile.provider,
            endpoint,
            model,
            "short_audio",
            "Alibaba Cloud Model Studio",
            api_key=key,
            proxy=config.PROXY_URL.strip() or None,
        )
    if feature == "podcast_transcription":
        model = profile.get("FILE_MODEL", ALIYUN_FILE_MODEL)
        file_host = profile.get("FILE_HOST", host).lower()
        if model != ALIYUN_FILE_MODEL or file_host not in (
            host,
            _FILE_HOSTS[workspace[1]],
        ):
            return None
        endpoint = f"https://{file_host}/api/v1{ALIYUN_FILE_TRANSCRIPTION_PATH}"
        return AsrRoute(
            feature,
            profile.name,
            profile.provider,
            endpoint,
            model,
            "file_transcription",
            "Alibaba Cloud Model Studio",
            api_key=key,
        )
    model = profile.get("REALTIME_MODEL", "fun-asr-realtime")
    if model not in FUN_ASR_REALTIME_MODELS[workspace[1]]:
        return None
    return AsrRoute(
        feature,
        profile.name,
        profile.provider,
        f"wss://{host}/api-ws/v1/inference",
        model,
        "live_session",
        "Alibaba Cloud",
        api_key=key,
    )


def _deepgram(
    config: "Settings", profile: AsrProfile, feature: AsrFeature
) -> AsrRoute | None:
    key = profile.get("API_KEY")
    if not key:
        return None
    return AsrRoute(
        feature,
        profile.name,
        profile.provider,
        "https://api.deepgram.com/v1/listen",
        "nova-3",
        "short_audio",
        "Deepgram",
        api_key=key,
        proxy=config.PROXY_URL.strip() or None,
    )


def _xfyun(
    config: "Settings", profile: AsrProfile, feature: AsrFeature
) -> AsrRoute | None:
    app_id, key_id, secret = (
        profile.get(name) for name in ("APP_ID", "ACCESS_KEY_ID", "ACCESS_KEY_SECRET")
    )
    if not (app_id and key_id and secret):
        return None
    return AsrRoute(
        feature,
        profile.name,
        profile.provider,
        "wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1",
        "rtasr",
        "live_session",
        "iFLYTEK",
        app_id=app_id,
        access_key_id=key_id,
        access_key_secret=secret,
        language=profile.get("LANGUAGE", "autodialect"),
    )


def _valid_destination(endpoint: str, *, worker: bool) -> bool:
    if any(c.isspace() or c in "?#\\" or ord(c) < 32 for c in endpoint):
        return False
    try:
        url = urlsplit(endpoint)
        if not url.hostname or url.username is not None or url.port == 0:
            return False
        if not worker:
            return url.scheme in ("ws", "wss") and url.hostname in (
                "127.0.0.1",
                "localhost",
                "::1",
            )
        if url.scheme == "https":
            return True
        if url.scheme != "http":
            return False
        if url.hostname == "localhost":
            return True
        ip = ip_address(url.hostname)
        return ip.is_loopback or any(
            ip in network for network in _PRIVATE_WORKER_NETWORKS
        )
    except ValueError:
        return False


def _voxtral(
    config: "Settings", profile: AsrProfile, feature: AsrFeature
) -> AsrRoute | None:
    endpoint = profile.get("ENDPOINT")
    if not _valid_destination(endpoint, worker=False):
        return None
    return AsrRoute(
        feature,
        profile.name,
        profile.provider,
        endpoint,
        profile.get("REALTIME_MODEL", "mistralai/Voxtral-Mini-4B-Realtime-2602"),
        "live_session",
        "NoQuitLingo",
        api_key=profile.get("API_KEY"),
    )


def _worker(
    config: "Settings", profile: AsrProfile, feature: AsrFeature
) -> AsrRoute | None:
    endpoint = profile.get("ENDPOINT").rstrip("/")
    key = profile.get("API_KEY")
    if not key or not _valid_destination(endpoint, worker=True):
        return None
    return AsrRoute(
        feature,
        profile.name,
        profile.provider,
        endpoint,
        "transcription-worker-v1",
        "file_transcription",
        "Transcription worker",
        api_key=key,
    )


def _local(
    config: "Settings", profile: AsrProfile, feature: AsrFeature
) -> AsrRoute | None:
    # Discovery must not import a GPU runtime, initialize an engine or fetch
    # weights. A bare App image cannot offer the optional inference extras.
    model = config.TRANSCRIPTION_LOCAL_ENGINE.strip().lower()
    if model == "faster_whisper":
        modules = ("faster_whisper",)
    elif model == "sensevoice":
        modules = ("funasr", "torch")
    elif model in {"qwen3_asr", "cohere_transcribe", "cohere_transcribe_2_nano"}:
        modules = ("torch", "transformers", "accelerate")
    else:
        return None
    if any(find_spec(module) is None for module in modules):
        return None
    return AsrRoute(
        feature,
        profile.name,
        profile.provider,
        f"local://transcription/{model}",
        model,
        "file_transcription",
        "NoQuitLingo",
    )


# Register only qualified operations, not every capability a vendor advertises.
_STREAMING = {"aliyun": _aliyun, "xfyun": _xfyun, "voxtral": _voxtral}
_ROUTES = {
    "live_cc": _STREAMING,
    "dictation": _STREAMING,
    "podcast_alignment": {"aliyun": _aliyun},
    "clip": {"aliyun": _aliyun, "deepgram": _deepgram},
    "podcast_transcription": {"aliyun": _aliyun, "worker": _worker, "local": _local},
}


def hosted_clip_limits(runtime: "UsageRuntime", route: AsrRoute) -> "FeatureLimits":
    """Use the same exact binding for disclosure, discovery and submission."""
    from app.services.usage.service import usage_error

    if not runtime.hosted or route.feature != "clip" or not route.api_key:
        raise usage_error("temporarily_unavailable", feature=PODCAST_CLIP_FEATURE)
    profile, limits = runtime.profile(
        PODCAST_CLIP_FEATURE,
        provider=route.provider,
        endpoint=route.endpoint,
        protocol=route.protocol,
        model=route.model,
    )
    if (
        not runtime.service.paid_enabled
        or profile.feature != PODCAST_CLIP_FEATURE
        or profile.binding.endpoint != route.endpoint
        or not profile.is_fun_asr_pcm_tariff
        or limits.unit != "actions"
        or limits.max_attempts_per_operation != 1
        or not limits.max_input_units
        or not limits.max_duration_seconds
        or not limits.max_output_units
    ):
        raise usage_error("temporarily_unavailable", feature=PODCAST_CLIP_FEATURE)
    return limits


def resolve_asr_route(config: "Settings", feature: AsrFeature) -> AsrRoute | None:
    profile = config.ASR_PROFILES.by_feature.get(feature)
    if profile is None:
        return None
    resolve = _ROUTES[feature].get(profile.provider)
    route = resolve(config, profile, feature) if resolve else None
    if route and feature == "clip" and config.USAGE_ENFORCEMENT != "self_hosted":
        from app.services.core.observability import ApplicationError
        from app.services.usage.runtime import get_usage_runtime

        try:
            hosted_clip_limits(get_usage_runtime(), route)
        except ApplicationError:
            return None
    return route
