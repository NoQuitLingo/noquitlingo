"""Pure operator profile parsing shared by Settings and the Self-host renderer."""

from collections.abc import Mapping
from dataclasses import dataclass, field
import re
from typing import Literal, get_args

from pydantic import SecretStr

FUN_ASR_FLASH = "fun-asr-flash-2026-06-15"
FUN_ASR_REALTIME_MODELS = {
    "ap-southeast-1": ("fun-asr-realtime",),
    "cn-beijing": ("fun-asr-realtime", "fun-asr-realtime-2026-02-28"),
}

ALIYUN_WORKSPACE = re.compile(
    r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com"
)
ALIYUN_FILE_HOSTS = {
    "cn-beijing": "dashscope.aliyuncs.com",
    "ap-southeast-1": "dashscope-intl.aliyuncs.com",
}

AsrFeature = Literal[
    "live_cc", "dictation", "podcast_alignment", "clip", "podcast_transcription"
]
_FIELDS = {
    "aliyun": {
        "WORKSPACE_HOST",
        "API_KEY",
        "FILE_HOST",
        "REALTIME_MODEL",
        "CLIP_MODEL",
        "FILE_MODEL",
    },
    "deepgram": {"API_KEY"},
    "voxtral": {"ENDPOINT", "API_KEY", "REALTIME_MODEL"},
    "xfyun": {"APP_ID", "ACCESS_KEY_ID", "ACCESS_KEY_SECRET", "LANGUAGE"},
    "worker": {"ENDPOINT", "API_KEY"},
    "local": set(),
}
_KNOWN_OPTIONS = set().union(*_FIELDS.values())
_KEY = re.compile(r"ASR_([A-Z][A-Z0-9]*)_([A-Z][A-Z0-9_]*)", re.ASCII)


@dataclass(frozen=True, slots=True)
class AsrProfile:
    name: str
    provider: str
    options: dict[str, SecretStr] = field(repr=False)

    def get(self, key: str, default: str = "") -> str:
        value = self.options.get(key)
        return (value.get_secret_value().strip() if value else "") or default


@dataclass(frozen=True, slots=True)
class AsrProfiles:
    by_feature: dict[AsrFeature, AsrProfile] = field(default_factory=dict)


def parse_asr_profiles(values: Mapping[str, str]) -> AsrProfiles:
    """Bind each feature at most once. Never echo an operator's input value."""
    grouped: dict[str, dict[str, str]] = {}
    for key, value in values.items():
        if not key.startswith("ASR_"):
            continue
        match = _KEY.fullmatch(key)
        if not match or not isinstance(value, str):
            raise ValueError("Use single-line ASR_<NAME>_<FIELD> settings")
        name, option = match.groups()
        if any(c in value for c in "\r\n\0"):
            raise ValueError(f"ASR_{name}_{option} must occupy a single line")
        grouped.setdefault(name, {})[option] = value

    routes: dict[AsrFeature, AsrProfile] = {}
    for name, options in grouped.items():
        provider = options.pop("PROVIDER", "").strip()
        selected = options.pop("FEATURES", "").strip()
        if (provider or selected) and provider not in _FIELDS:
            raise ValueError(f"ASR_{name}_PROVIDER must name a supported provider")
        # An unassigned key is inert, but a misspelled field is still a mistake.
        unknown = options.keys() - _FIELDS.get(provider, _KNOWN_OPTIONS)
        if unknown:
            raise ValueError(f"Unsupported ASR_{name}_{min(unknown)} field")
        if not selected:
            continue
        profile = AsrProfile(
            name, provider, {k: SecretStr(v) for k, v in options.items()}
        )
        for feature in selected.split(","):
            feature = feature.strip()
            if feature not in get_args(AsrFeature):
                raise ValueError(f"Unknown feature in ASR_{name}_FEATURES")
            if feature in routes:
                raise ValueError(
                    f"Duplicate assignment of {feature} in ASR_{name}_FEATURES"
                )
            routes[feature] = profile
    return AsrProfiles(routes)


def asr_environment(values: Mapping[str, str]) -> dict[str, str]:
    """Only declared, selected profiles may enter the App's private environment."""
    profiles = parse_asr_profiles(values)
    result = {}
    for profile in profiles.by_feature.values():
        prefix = f"ASR_{profile.name}_"
        for key in ("PROVIDER", "FEATURES", *profile.options):
            result[prefix + key] = values[prefix + key]
    return result
