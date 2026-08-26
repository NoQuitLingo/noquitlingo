"""ASGI entry point for Qwen3-TTS 12Hz 0.6B Base."""

from worker_common.engine import EngineMetadata, WorkerCapabilities
from worker_common.host import WorkerSettings, create_worker_app

from .engine import Qwen3TTS06BBaseEngine, Qwen3TTSConfig

ENGINE_REVISION = "022e286b98fbec7e1e916cb940cdf532cd9f488e"
MODEL_REVISION = "5d83992436eae1d760afd27aff78a71d676296fc"


def default_metadata() -> EngineMetadata:
    return EngineMetadata(
        engine_id="qwen3_tts_0_6b_base",
        engine_version=ENGINE_REVISION,
        model_id="Qwen/Qwen3-TTS-12Hz-0.6B-Base",
        model_revision=MODEL_REVISION,
        capabilities=WorkerCapabilities(
            voice_modes=("default", "reference"),
            controls=(),
            output_formats=("wav",),
            streams_audio=False,
            accepted_languages=(
                "zh",
                "en",
                "de",
                "it",
                "pt",
                "es",
                "ja",
                "ko",
                "fr",
                "ru",
            ),
        ),
    )


def create_app(
    *,
    engine: Qwen3TTS06BBaseEngine | None = None,
    settings: WorkerSettings | None = None,
):
    active_engine = engine or Qwen3TTS06BBaseEngine(
        default_metadata(), Qwen3TTSConfig.from_env()
    )
    return create_worker_app(active_engine, settings)


app = create_app()
