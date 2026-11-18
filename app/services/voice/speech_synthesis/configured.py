"""Build the configured speech-synthesis service from application settings."""

from collections.abc import Callable

from app.config import Settings, settings

from .base import SpeechSynthesisAdapter
from .providers.deepgram import DeepgramSpeechSynthesisAdapter
from .providers.disabled import DisabledSpeechSynthesisAdapter
from .providers.edge import EdgeSpeechSynthesisAdapter
from .providers.kitten import DEFAULT_KITTEN_VOICE_ID, KittenSpeechSynthesisAdapter
from .providers.remote_worker import RemoteWorkerSpeechSynthesisAdapter
from .errors import ProviderNotConfiguredError
from .registry import SpeechSynthesisRegistry
from .service import SpeechSynthesisService

ProviderFactory = Callable[[Settings], SpeechSynthesisAdapter]

DEFAULT_EDGE_VOICE_ID = "en-US-AndrewMultilingualNeural"
DEFAULT_DEEPGRAM_VOICE_ID = "aura-asteria-en"


def _default_voice(config: Settings, fallback: str, provider_id: str) -> str:
    configured = (
        config.SPEECH_SYNTHESIS_DEFAULT_VOICE_ID.strip()
        if config.SPEECH_SYNTHESIS_PROVIDER.strip().lower() == provider_id
        else ""
    )
    return configured or fallback


PROVIDER_FACTORIES: dict[str, ProviderFactory] = {
    "edge": lambda config: EdgeSpeechSynthesisAdapter(
        default_voice_id=_default_voice(config, DEFAULT_EDGE_VOICE_ID, "edge")
    ),
    "deepgram": lambda config: DeepgramSpeechSynthesisAdapter(
        api_key=config.DEEPGRAM_API_KEY,
        default_voice_id=_default_voice(config, DEFAULT_DEEPGRAM_VOICE_ID, "deepgram"),
        timeout_seconds=config.SPEECH_SYNTHESIS_REQUEST_TIMEOUT_SECONDS,
    ),
    "kitten": lambda config: KittenSpeechSynthesisAdapter(
        api_key=config.KITTEN_TTS_API_KEY.get_secret_value(),
        default_voice_id=_default_voice(config, DEFAULT_KITTEN_VOICE_ID, "kitten"),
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
    adapters = {
        provider_id: factory(config)
        for provider_id, factory in PROVIDER_FACTORIES.items()
    }
    configured = {"edge"}
    if config.DEEPGRAM_API_KEY.strip():
        configured.add("deepgram")
    if config.KITTEN_TTS_API_KEY.get_secret_value().strip():
        configured.add("kitten")
    worker = adapters["worker"]
    if isinstance(worker, RemoteWorkerSpeechSynthesisAdapter):
        try:
            worker.validate_configuration()
        except ProviderNotConfiguredError:
            pass
        else:
            configured.add("worker")
    registry = SpeechSynthesisRegistry(adapters)
    return SpeechSynthesisService(
        provider_id=config.SPEECH_SYNTHESIS_PROVIDER.strip().lower(),
        registry=registry,
        max_text_chars=config.SPEECH_SYNTHESIS_MAX_TEXT_CHARS,
        enabled_provider_ids=frozenset(config.SPEECH_SYNTHESIS_ENABLED_PROVIDERS),
        configured_provider_ids=frozenset(configured),
    )


speech_synthesis_service = create_speech_synthesis_service()
