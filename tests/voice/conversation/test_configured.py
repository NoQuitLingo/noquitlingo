from types import SimpleNamespace

import pytest

from app.services.voice.realtime_conversation.configured import (
    DEFAULT_CONVERSATION_PROFILE_ID,
    ConfiguredConversationProfileResolver,
)
from app.services.voice.shared.errors import VoiceError


def config(*, key="configured-key"):
    return SimpleNamespace(
        GEMINI_API_KEY=key,
        GEMINI_VOICE_MODEL_NAME="gemini-test",
        GEMINI_CONVERSATION_VOICE_NAME="Puck",
    )


def test_configured_profile_is_allowlisted_and_backend_resolved():
    profile = ConfiguredConversationProfileResolver(config()).resolve(
        "user-1",
        None,
        "Use the lesson context.",
    )

    assert profile.id == DEFAULT_CONVERSATION_PROFILE_ID
    assert profile.provider_id == "gemini"
    assert profile.secret_ref == "gemini-api-key"
    assert profile.settings.system_instruction == "Use the lesson context."


@pytest.mark.parametrize(
    ("profile_id", "key", "code"),
    [
        ("arbitrary-provider", "configured-key", "profile_not_found"),
        (None, "", "provider_disabled"),
    ],
)
def test_configured_profile_rejects_untrusted_selection(profile_id, key, code):
    resolver = ConfiguredConversationProfileResolver(config(key=key))

    with pytest.raises(VoiceError) as exc_info:
        resolver.resolve("user-1", profile_id, None)

    assert exc_info.value.code == code
