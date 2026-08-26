"""Build the configured speech-synthesis service from application settings."""

from collections.abc import Callable

from app.config import Settings, settings

from .base import SpeechSynthesisAdapter
from .providers.deepgram import DeepgramSpeechSynthesisAdapter
from .providers.disabled import DisabledSpeechSynthesisAdapter
from .providers.edge import EdgeSpeechSynthesisAdapter
from .providers.remote_worker import RemoteWorkerSpeechSynthesisAdapter
from .registry import SpeechSynthesisRegistry
from .service import SpeechSynthesisService

ProviderFactory = Callable[[Settings], SpeechSynthesisAdapter]

DEFAULT_EDGE_VOICE_ID = "en-US-AndrewMultilingualNeural"
DEFAULT_DEEPGRAM_VOICE_ID = "aura-asteria-en"


def _default_voice(config: Settings, fallback: str) -> str:
    configured = config.SPEECH_SYNTHESIS_DEFAULT_VOICE_ID.strip()
    return configured or fallback


PROVIDER_FACTORIES: dict[str, ProviderFactory] = {
    "edge": lambda config: EdgeSpeechSynthesisAdapter(
        default_voice_id=_default_voice(config, DEFAULT_EDGE_VOICE_ID)
    ),
    "deepgram": lambda config: DeepgramSpeechSynthesisAdapter(
        api_key=config.DEEPGRAM_API_KEY,
        default_voice_id=_default_voice(config, DEFAULT_DEEPGRAM_VOICE_ID),
        timeout_seconds=config.SPEECH_SYNTHESIS_REQUEST_TIMEOUT_SECONDS,
    ),
    "worker": lambda config: RemoteWorkerSpeechSynthesisAdapter(
        base_url=config.SPEECH_SYNTHESIS_WORKER_URL,
        api_key=config.SPEECH_SYNTHESIS_WORKER_API_KEY,
        expected_engine_id=config.SPEECH_SYNTHESIS_EXPECTED_ENGINE_ID,
        timeout_seconds=config.SPEECH_SYNTHESIS_REQUEST_TIMEOUT_SECONDS,
    ),
    "disabled": lambda _config: DisabledSpeechSynthesisAdapter(),
}


def create_speech_synthesis_service(
    config: Settings = settings,
) -> SpeechSynthesisService:
    registry = SpeechSynthesisRegistry(
        {
            provider_id: factory(config)
            for provider_id, factory in PROVIDER_FACTORIES.items()
        }
    )
    return SpeechSynthesisService(
        provider_id=config.SPEECH_SYNTHESIS_PROVIDER.strip().lower(),
        registry=registry,
        max_text_chars=config.SPEECH_SYNTHESIS_MAX_TEXT_CHARS,
    )


speech_synthesis_service = create_speech_synthesis_service()
