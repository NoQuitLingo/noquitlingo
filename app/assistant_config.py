"""Public Assistant choices shared by settings, preferences and the v2 contract."""

from typing import Literal, NamedTuple

ProviderId = Literal["gemini", "openai", "openai_live"]
AssistantModelId = Literal[
    "gemini-4-live",
    "gemini-live-duplex-1",
    "gpt-realtime-2.1-mini",
    "gpt-realtime-2.1",
    "gpt-live-1.1",
    "gpt-live-1.2",
]


class ModelProfile(NamedTuple):
    provider: ProviderId
    name: str


MODEL_PROFILES: dict[AssistantModelId, ModelProfile] = {
    "gemini-4-live": ModelProfile("gemini", "Gemini 4 Live"),
    "gemini-live-duplex-1": ModelProfile("gemini", "Gemini Live Duplex 1"),
    "gpt-realtime-2.1-mini": ModelProfile("openai", "GPT Realtime 2.1 Mini"),
    "gpt-realtime-2.1": ModelProfile("openai", "GPT Realtime 2.1"),
    "gpt-live-1.1": ModelProfile("openai_live", "GPT-Live 1.1"),
    "gpt-live-1.2": ModelProfile("openai_live", "GPT-Live 1.2"),
}
