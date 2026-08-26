"""ASGI entry point for the IndexTTS-2.5 worker."""

from worker_common.engine import EngineMetadata, WorkerCapabilities
from worker_common.host import WorkerSettings, create_worker_app

from .engine import IndexTTS25Config, IndexTTS25Engine

ENGINE_REVISION = "a371df7d0746a0ae7fdf075798b6b04e34a0132e"
MODEL_REVISION = "c39ce5ba981572cb187443877ff559dfb246ce63"


def default_metadata() -> EngineMetadata:
    return EngineMetadata(
        engine_id="indextts2_5",
        engine_version=ENGINE_REVISION,
        model_id="IndexTeam/IndexTTS-2.5",
        model_revision=MODEL_REVISION,
        capabilities=WorkerCapabilities(
            voice_modes=("default", "reference"),
            controls=("speaking_rate",),
            output_formats=("wav", "pcm_s16le"),
            streams_audio=True,
            accepted_languages=("zh", "en", "ja", "es", "ar"),
        ),
    )


def create_app(
    *,
    engine: IndexTTS25Engine | None = None,
    settings: WorkerSettings | None = None,
):
    active_engine = engine or IndexTTS25Engine(
        default_metadata(), IndexTTS25Config.from_env()
    )
    return create_worker_app(active_engine, settings)


app = create_app()
