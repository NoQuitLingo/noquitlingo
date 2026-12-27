"""Backend-owned Assistant v2 choices. Discovery never connects to a provider."""

from dataclasses import dataclass

from app.assistant_config import MODEL_PROFILES, AssistantModelId, ProviderId
from app.config import settings
from app.models.assistant import (
    LiveAssistantCapability,
    LiveAssistantModel,
    SessionProfile,
)
from app.services.core import feature_access


@dataclass(frozen=True)
class AssistantModels:
    """Pin the operator-approved voice model and any private delegate together."""

    voice: AssistantModelId
    backend: str | None = None

    @property
    def provider(self) -> ProviderId:
        return MODEL_PROFILES[self.voice].provider


_REALTIME = SessionProfile(
    conversation_mode="turn_based",
    tool_mode="native",
    playback_mode="tracked_items",
    supports_camera=True,
    supports_recovery=True,
)
_LIVE = SessionProfile(
    conversation_mode="full_duplex",
    tool_mode="delegated",
    playback_mode="continuous",
    supports_camera=True,
    supports_recovery=False,
)

# Consent follows the recipient; media and input capabilities follow the model.
PROFILES: dict[AssistantModelId, SessionProfile] = {
    "gemini-4-live": SessionProfile(
        conversation_mode="turn_based",
        tool_mode="native",
        playback_mode="stream",
        supports_camera=True,
        supports_recovery=False,
    ),
    "gemini-live-duplex-1": SessionProfile(
        conversation_mode="full_duplex",
        tool_mode="native",
        playback_mode="continuous",
        supports_camera=True,
        supports_recovery=False,
        supports_text=False,
        camera_mode="continuous",
    ),
    "gpt-realtime-2.1-mini": _REALTIME,
    "gpt-realtime-2.1": _REALTIME,
    "gpt-live-1.1": _LIVE,
    "gpt-live-1.2": _LIVE,
}


def assistant_allowed(user_id: str) -> bool:
    return (
        settings.USAGE_ENFORCEMENT == "self_hosted"
        and feature_access.feature_allowed(user_id, "live_assistant")
    )


def configured_models() -> dict[AssistantModelId, AssistantModels]:
    """Operator ceiling, also checked immediately before an upstream connection."""
    if settings.USAGE_ENFORCEMENT != "self_hosted":
        return {}
    choices = {}
    for model_id in settings.LIVE_ASSISTANT_ENABLED_MODELS:
        provider = MODEL_PROFILES[model_id].provider
        delegate = None
        if provider == "gemini":
            if not settings.GEMINI_API_KEY.strip():
                continue
            if model_id == "gemini-4-live" and not (
                settings.GEMINI_CONVERSATION_VOICE_NAME.strip()
                and settings.GEMINI_VOICE_MODEL_NAME.strip() == model_id
            ):
                continue
        elif not settings.OPENAI_API_KEY.get_secret_value().strip():
            continue
        elif provider == "openai_live":
            delegate = settings.OPENAI_LIVE_BACKEND_MODEL.strip()
            if delegate not in {"gpt-6-luna", "gpt-6-sol"}:
                continue
        choices[model_id] = AssistantModels(model_id, delegate)
    return choices


def available_models(user_id: str) -> dict[AssistantModelId, AssistantModels]:
    # Only verified learning subjects reach this boundary. Any future account
    # restrictions must narrow this set for discovery, start, resume and recovery.
    if not assistant_allowed(user_id):
        return {}
    return configured_models()


def assistant_capability(
    user_id: str, *, fixture: bool
) -> LiveAssistantCapability | None:
    models = available_models(user_id)
    # The loopback fixture also supports provider-free checks and scripted demos.
    if not models and not (fixture and assistant_allowed(user_id)):
        return None
    return LiveAssistantCapability(
        state="available",
        surface="fixture" if fixture else "api",
        models=[
            LiveAssistantModel(
                id=model_id,
                provider=choice.provider,
                name=MODEL_PROFILES[model_id].name,
                supports_text=PROFILES[model_id].supports_text,
            )
            for model_id, choice in models.items()
        ],
    )


async def open_live_session(
    name: ProviderId,
    user_id: str,
    tools,
    *,
    models: AssistantModels,
    diagnostic_usage=False,
):
    if models.provider != name or available_models(user_id).get(models.voice) != models:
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
    if models.voice == "gemini-live-duplex-1":
        from app.services.voice.realtime_conversation.assistant_duplex import (
            AssistantDuplexSession,
        )

        return await AssistantDuplexSession.open(user_id, models, tools)
    if name == "gemini":
        from app.services.voice.realtime_conversation.assistant_gemini import (
            AssistantGeminiSession,
        )

        return await AssistantGeminiSession.open(
            user_id, tools, diagnostic_usage=diagnostic_usage
        )
    raise ValueError("provider_unavailable")
