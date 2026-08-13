"""ASGI entry point for the CosyVoice 3 worker."""

from worker_common.engine import EngineMetadata, WorkerCapabilities
from worker_common.host import WorkerSettings, create_worker_app

from .engine import CosyVoice3Config, CosyVoice3Engine

ENGINE_REVISION = "074ca6dc9e80a2f424f1f74b48bdd7d3fea531cc"
MODEL_REVISION = "29e01c4e8d000f4bcd70751be16fa94bf3d85a18"


def default_metadata() -> EngineMetadata:
    return EngineMetadata(
        engine_id="cosyvoice3",
        engine_version=ENGINE_REVISION,
        model_id="FunAudioLLM/Fun-CosyVoice3-0.5B-2512",
        model_revision=MODEL_REVISION,
        capabilities=WorkerCapabilities(
            voice_modes=("default", "reference"),
            controls=("instruction", "speaking_rate"),
            output_formats=("wav", "pcm_s16le"),
            streams_audio=True,
            accepted_languages=(
                "zh",
                "en",
                "fr",
                "es",
                "ja",
                "ko",
                "it",
                "ru",
                "de",
            ),
        ),
    )


def create_app(
    *,
    engine: CosyVoice3Engine | None = None,
    settings: WorkerSettings | None = None,
):
    active_engine = engine or CosyVoice3Engine(
        default_metadata(), CosyVoice3Config.from_env()
    )
    return create_worker_app(active_engine, settings)


app = create_app()
