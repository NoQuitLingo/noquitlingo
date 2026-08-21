"""Small, product-neutral helpers shared by voice modules."""

from .audio import (
    CANONICAL_PCM_FORMAT,
    CONVERSATION_INPUT_PCM_FORMAT,
    AudioFormat,
    PCM16ChunkNormalizer,
)
from .errors import VoiceError
from .ids import (
    new_conversation_response_id,
    new_conversation_session_id,
    new_conversation_transcript_id,
    new_conversation_turn_id,
    new_session_id,
    new_trace_id,
    new_utterance_id,
)
from .profiles import ProviderSessionMetadata, SafeVoiceProfile

__all__ = [
    "AudioFormat",
    "CANONICAL_PCM_FORMAT",
    "CONVERSATION_INPUT_PCM_FORMAT",
    "PCM16ChunkNormalizer",
    "ProviderSessionMetadata",
    "SafeVoiceProfile",
    "VoiceError",
    "new_conversation_response_id",
    "new_conversation_session_id",
    "new_conversation_transcript_id",
    "new_conversation_turn_id",
    "new_session_id",
    "new_trace_id",
    "new_utterance_id",
]
