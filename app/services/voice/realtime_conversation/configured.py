"""Explicit backend configuration for realtime conversation profiles."""

from typing import Any

from app.config import Settings, settings
from app.services.core.llm import llm_service
from app.services.voice.shared.errors import VoiceError

from .gemini import GeminiConversationAdapter
from .models import GeminiConversationSettings, ResolvedConversationProfile
from .module import RealtimeConversationModule

DEFAULT_CONVERSATION_PROFILE_ID = "gemini-conversation-default"
DEFAULT_SYSTEM_INSTRUCTION = (
    "You are a helpful English-learning conversation partner. "
    "Reply naturally and concisely, prioritize communication, and gently correct "
    "important mistakes when useful."
)


class ConfiguredConversationProfileResolver:
    def __init__(self, config: Settings) -> None:
        self._config = config

    def resolve(
        self,
        user_id: str,
        profile_id: str | None,
        system_instruction: str | None,
    ) -> ResolvedConversationProfile:
        del user_id
        resolved_profile_id = profile_id or DEFAULT_CONVERSATION_PROFILE_ID
        if resolved_profile_id != DEFAULT_CONVERSATION_PROFILE_ID:
            raise VoiceError(
                "profile_not_found",
                scope="session",
                retryable=False,
                internal_message="Conversation profile is not allowlisted",
            )
        if not self._config.GEMINI_API_KEY.strip():
            raise VoiceError(
                "provider_disabled",
                scope="session",
                retryable=False,
                internal_message="Gemini conversation credential is not configured",
            )
        return ResolvedConversationProfile(
            id=DEFAULT_CONVERSATION_PROFILE_ID,
            provider_id="gemini",
            secret_ref="gemini-api-key",
            settings=GeminiConversationSettings(
                model=self._config.GEMINI_VOICE_MODEL_NAME.strip(),
                voice_name=self._config.GEMINI_CONVERSATION_VOICE_NAME.strip(),
                system_instruction=system_instruction or DEFAULT_SYSTEM_INSTRUCTION,
            ),
        )


def build_configured_realtime_conversation_module(
    *,
    config: Settings = settings,
    gemini_client: Any | None = None,
) -> RealtimeConversationModule:
    client = llm_service.voice_client if gemini_client is None else gemini_client
    adapter = GeminiConversationAdapter(client=client)
    return RealtimeConversationModule(
        adapters={adapter.provider_id: adapter},
        profile_resolver=ConfiguredConversationProfileResolver(config),
    )
