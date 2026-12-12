"""Backend-owned Assistant v2 choices. Discovery never connects to a provider."""

from app.config import settings
from app.models.assistant import ProviderId


def available_models() -> dict[ProviderId, str]:
    if settings.USAGE_ENFORCEMENT != "self_hosted":
        return {}
    choices: dict[ProviderId, str] = {}
    for name in settings.LIVE_ASSISTANT_ENABLED_PROVIDERS:
        if name == "gemini":
            model = settings.GEMINI_VOICE_MODEL_NAME.strip()
            if (
                settings.GEMINI_API_KEY.strip()
                and settings.GEMINI_CONVERSATION_VOICE_NAME.strip()
                and model == "gemini-4-live"
            ):
                choices[name] = model
        elif name == "openai":
            model = settings.OPENAI_REALTIME_MODEL.strip()
            if settings.OPENAI_API_KEY.get_secret_value().strip() and model in {
                "gpt-realtime-2.1-mini",
                "gpt-realtime-2.1",
            }:
                choices[name] = model
    return choices


async def open_live_session(
    name: ProviderId, user_id: str, tools, *, diagnostic_usage=False
):
    if name not in available_models():
        raise ValueError("provider_unavailable")
    if name == "openai":
        from app.services.voice.realtime_conversation.assistant_openai import (
            AssistantOpenAISession,
        )

        return await AssistantOpenAISession.open(user_id, tools)
    from app.services.voice.realtime_conversation.assistant_gemini import (
        AssistantGeminiSession,
    )

    return await AssistantGeminiSession.open(
        user_id, tools, diagnostic_usage=diagnostic_usage
    )
