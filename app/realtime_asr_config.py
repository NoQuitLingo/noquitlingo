"""Operator-only realtime ASR config, shared by Settings and the self-host renderer."""

import json
import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, SecretStr

RealtimeAsrFeature = Literal["live_cc", "dictation", "podcast_alignment"]
FUN_ASR_REALTIME_WS_URL = "wss://dashscope.aliyuncs.com/api-ws/v1/inference"

_KEY_NAME = re.compile(r"ASR_[A-Z0-9]+(?:_[A-Z0-9]+)*_API_KEY")
_FUN_ASR_PATH = "/api-ws/v1/inference"
_FUN_ASR_URL = re.compile(r"(?i:wss://([a-z0-9.-]+))" + _FUN_ASR_PATH, re.ASCII)
_DNS_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_WORKSPACE_SUFFIXES = {
    "ap-southeast-1.maas.aliyuncs.com",
    "cn-beijing.maas.aliyuncs.com",
}
_LEGACY_HOSTS = {"dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com"}


class RealtimeAsrProfileConfig(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    provider: str = ""
    model: str = ""
    endpoint: str = ""
    api_key_env: str = ""

    @property
    def key_name(self) -> str | None:
        return self.api_key_env if _KEY_NAME.fullmatch(self.api_key_env) else None


class RealtimeAsrConfig(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    default_profile: str | None = None
    profiles: dict[str, RealtimeAsrProfileConfig] = Field(default_factory=dict)
    use_profiles_for: set[RealtimeAsrFeature] = Field(default_factory=set)
    overrides: dict[RealtimeAsrFeature, str] = Field(default_factory=dict)
    _keys: dict[str, SecretStr] = PrivateAttr(default_factory=dict)

    def key_names(self) -> set[str]:
        return {
            name for profile in self.profiles.values() if (name := profile.key_name)
        }

    def with_keys(self, keys: dict[str, SecretStr]) -> "RealtimeAsrConfig":
        config = self.model_copy()
        config._keys = keys
        return config

    def api_key(self, profile: RealtimeAsrProfileConfig) -> SecretStr:
        name = profile.key_name
        return self._keys.get(name, SecretStr("")) if name else SecretStr("")


def parse_realtime_asr(value: object) -> RealtimeAsrConfig:
    if isinstance(value, RealtimeAsrConfig):
        return value
    try:
        if isinstance(value, str):
            if "\n" in value or "\r" in value:
                raise ValueError
            value = json.loads(value) if value.strip() else {}
        return RealtimeAsrConfig.model_validate(value)
    except (ValueError, RecursionError):
        pass
    # JSON/type errors can include arbitrary operator input, including an
    # accidentally pasted key. Never attach the parser exception.
    raise ValueError("REALTIME_ASR must be a valid single-line profile JSON object")


def canonical_fun_asr_endpoint(value: str) -> str | None:
    match = _FUN_ASR_URL.fullmatch(value)
    if match is None:
        return None
    host = match[1].lower()
    label, _, suffix = host.partition(".")
    if host not in _LEGACY_HOSTS and not (
        suffix in _WORKSPACE_SUFFIXES and _DNS_LABEL.fullmatch(label)
    ):
        return None
    return f"wss://{host}{_FUN_ASR_PATH}"
