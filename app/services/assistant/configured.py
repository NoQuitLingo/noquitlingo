"""Backend-owned Assistant v2 choices. Discovery never connects to a provider."""

from dataclasses import dataclass

from app.config import settings
from app.models.assistant import ProviderId, SessionProfile


@dataclass(frozen=True)
class AssistantModels:
    """Pin both halves of a delegated session. Never expose model names in discovery."""

    voice: str
    backend: str | None = None


PROFILES: dict[ProviderId, SessionProfile] = {
    "gemini": SessionProfile(
        conversation_mode="turn_based",
        tool_mode="native",
        playback_mode="stream",
        supports_camera=True,
        supports_recovery=False,
    ),
    "openai": SessionProfile(
        conversation_mode="turn_based",
        tool_mode="native",
        playback_mode="tracked_items",
        supports_camera=False,
        supports_recovery=True,
    ),
    "openai_live": SessionProfile(
        conversation_mode="full_duplex",
        tool_mode="delegated",
        playback_mode="continuous",
        supports_camera=False,
        supports_recovery=False,
    ),
}


def available_models() -> dict[ProviderId, AssistantModels]:
    if settings.USAGE_ENFORCEMENT != "self_hosted":
        return {}
    choices: dict[ProviderId, AssistantModels] = {}
    for name in settings.LIVE_ASSISTANT_ENABLED_PROVIDERS:
        if name == "gemini":
            model = settings.GEMINI_VOICE_MODEL_NAME.strip()
            if (
                settings.GEMINI_API_KEY.strip()
                and settings.GEMINI_CONVERSATION_VOICE_NAME.strip()
                and model == "gemini-4-live"
            ):
                choices[name] = AssistantModels(model)
        elif not settings.OPENAI_API_KEY.get_secret_value().strip():
            continue
        elif name == "openai":
            model = settings.OPENAI_REALTIME_MODEL.strip()
            if model in {"gpt-realtime-2.1-mini", "gpt-realtime-2.1"}:
                choices[name] = AssistantModels(model)
        elif name == "openai_live":
            model = settings.OPENAI_LIVE_MODEL.strip()
            backend = settings.OPENAI_LIVE_BACKEND_MODEL.strip()
            if model == "gpt-live-1.1" and backend in {"gpt-6-luna", "gpt-6-sol"}:
                choices[name] = AssistantModels(model, backend)
    return choices


async def open_live_session(
    name: ProviderId,
    user_id: str,
    tools,
    *,
    models: AssistantModels,
    diagnostic_usage=False,
):
    if models is None or available_models().get(name) != models:
        raise ValueError("provider_unavailable")
    if name == "openai_live":
        from app.services.voice.realtime_conversation.assistant_live import (
            AssistantLiveSession,
        )

        return await AssistantLiveSession.open(models, tools)
    if name == "openai":
        from app.services.voice.realtime_conversation.assistant_openai import (
            AssistantOpenAISession,
        )

        return await AssistantOpenAISession.open(models, tools)
    if name == "gemini":
        from app.services.voice.realtime_conversation.assistant_gemini import (
            AssistantGeminiSession,
        )

        return await AssistantGeminiSession.open(
            user_id, tools, diagnostic_usage=diagnostic_usage
        )
    raise ValueError("provider_unavailable")
