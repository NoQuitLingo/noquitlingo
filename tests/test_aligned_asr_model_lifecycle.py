from __future__ import annotations

import asyncio
import time
from types import SimpleNamespace

import pytest

import app.services.transcription as transcription
from app.services.transcription import aligned_asr_engine as aligned
from app.services.transcription import job_limiter as limiter_module
from app.services.transcription.base import TranscriptionError
from app.services.transcription.schemas import AudioInput


@pytest.fixture
def warm_runtime(monkeypatch, tmp_path):
    state = SimpleNamespace(now=0.0, events=[], failure=None)
    clock = SimpleNamespace(monotonic=lambda: state.now, perf_counter=time.perf_counter)
    monkeypatch.setattr(aligned, "time", clock)
    monkeypatch.setattr(limiter_module, "time", clock)
    limiter = limiter_module.BoundedJobLimiter(max_concurrent=1, max_queued=2)
    monkeypatch.setattr(aligned, "transcription_job_limiter", limiter)
    monkeypatch.setattr(
        aligned.settings, "TRANSCRIPTION_ALIGNED_KEEP_MODELS_LOADED", True
    )
    monkeypatch.setattr(
        aligned.settings, "TRANSCRIPTION_ALIGNED_MODEL_IDLE_TIMEOUT_SECONDS", 600
    )

    class Recognizer:
        def transcribe(self, _path):
            if state.failure == "recognition":
                raise RuntimeError("inference failed")
            return "Hello world."

        def close(self):
            state.events.append("recognizer:close")

    class Aligner:
        def align(self, _path, _transcript):
            if state.failure == "alignment":
                return []
            return [
                aligned._AlignedWord("Hello", 0.0, 0.5),
                aligned._AlignedWord("world", 0.5, 1.0),
            ]

        def close(self):
            state.events.append("aligner:close")

    def create_recognizer(_spec, _dtype):
        state.events.append("recognizer:load")
        return Recognizer()

    def create_aligner(_dtype):
        state.events.append("aligner:load")
        if state.failure == "aligner_load":
            raise MemoryError("native details must stay private")
        return Aligner()

    def prepare(_audio_path, output_dir, _ffmpeg):
        path = output_dir / "chunk.wav"
        path.write_bytes(b"audio")
        return [aligned._PreparedChunk(path, 0.0, 1.0)]

    monkeypatch.setattr(aligned, "_create_recognizer", create_recognizer)
    monkeypatch.setattr(aligned, "_create_aligner", create_aligner)
    monkeypatch.setattr(aligned, "_prepare_audio_chunks", prepare)
    monkeypatch.setattr(aligned, "_resolve_ffmpeg_executable", lambda: "ffmpeg")
    monkeypatch.setattr(aligned, "_release_cuda_memory", lambda: None)
    engine = aligned.AlignedAsrEngine("cohere_transcribe")
    monkeypatch.setattr(engine, "is_available", lambda: True)
    monkeypatch.setattr(engine, "_select_dtype", lambda: ("float16", "float16"))
    source = tmp_path / "episode.wav"
    source.write_bytes(b"source")
    state.transcribe = lambda: engine.transcribe(AudioInput.from_file(source))
    state.engine = engine
    state.limiter = limiter
    yield state
    engine.close()


def test_warm_models_are_reused_then_reloaded_after_ten_idle_minutes(warm_runtime):
    runtime = warm_runtime
    first = runtime.transcribe()
    runtime.now = 300.0
    second = runtime.transcribe()

    assert first.full_text == second.full_text == "Hello world."
    assert [(s.start_time, s.end_time, s.text) for s in second.segments] == [
        (0.0, 1.0, "Hello world.")
    ]
    assert runtime.events == ["recognizer:load", "aligner:load"]
    runtime.now = 899.0
    runtime.engine.release_idle_models()
    assert runtime.events == ["recognizer:load", "aligner:load"]
    runtime.now = 900.0
    runtime.engine.release_idle_models()
    assert runtime.events == [
        "recognizer:load",
        "aligner:load",
        "recognizer:close",
        "aligner:close",
    ]
    assert runtime.transcribe().full_text == "Hello world."
    assert runtime.events.count("recognizer:load") == 2
    assert runtime.events.count("aligner:load") == 2


@pytest.mark.asyncio
async def test_idle_timeout_starts_only_after_all_reserved_jobs_finish(warm_runtime):
    runtime = warm_runtime
    first = runtime.limiter.try_reserve()
    queued = runtime.limiter.try_reserve()
    assert first is not None and queued is not None
    await first.wait_for_start()
    runtime.transcribe()

    runtime.now = 601.0
    runtime.engine.release_idle_models()
    await first.release()
    runtime.now = 1201.0
    runtime.engine.release_idle_models()
    assert runtime.events == ["recognizer:load", "aligner:load"]

    # The remaining job can be cancelled before reaching inference.
    await queued.release()
    runtime.now = 1800.0
    runtime.engine.release_idle_models()
    assert runtime.events == ["recognizer:load", "aligner:load"]
    runtime.now = 1801.0
    runtime.engine.release_idle_models()
    assert runtime.events[-2:] == ["recognizer:close", "aligner:close"]


@pytest.mark.parametrize("failure", ["recognition", "alignment"])
def test_failed_warm_job_discards_both_models_and_retry_reloads(warm_runtime, failure):
    runtime = warm_runtime
    runtime.transcribe()
    runtime.failure = failure
    with pytest.raises(TranscriptionError) as exc_info:
        runtime.transcribe()
    assert exc_info.value.code == "transcription_failed"
    assert runtime.events[-2:] == ["recognizer:close", "aligner:close"]

    runtime.failure = None
    assert runtime.transcribe().full_text == "Hello world."
    assert runtime.events.count("recognizer:load") == 2
    assert runtime.events.count("aligner:load") == 2


def test_aligner_load_oom_discards_recognizer_without_fallback(warm_runtime):
    runtime = warm_runtime
    runtime.failure = "aligner_load"
    with pytest.raises(TranscriptionError) as exc_info:
        runtime.transcribe()
    assert exc_info.value.code == "transcription_runtime_unavailable"
    assert "native details" not in exc_info.value.message
    assert runtime.events == ["recognizer:load", "aligner:load", "recognizer:close"]

    runtime.failure = None
    assert runtime.transcribe().full_text == "Hello world."
    assert runtime.events.count("recognizer:load") == 2


def test_shutdown_releases_models_and_does_not_initialize_an_engine(
    warm_runtime, monkeypatch
):
    runtime = warm_runtime
    runtime.transcribe()
    monkeypatch.setattr(transcription, "_default_engine", runtime.engine)
    transcription.shutdown_engine()
    transcription.shutdown_engine()
    transcription.release_idle_engine_models()
    assert transcription._default_engine is None
    assert runtime.events == [
        "recognizer:load",
        "aligner:load",
        "recognizer:close",
        "aligner:close",
    ]


@pytest.mark.asyncio
async def test_background_sweep_unloads_models_after_idle_timeout(
    warm_runtime, monkeypatch
):
    runtime = warm_runtime
    runtime.transcribe()
    monkeypatch.setattr(transcription, "_default_engine", runtime.engine)
    ticks = []

    async def sleep(seconds):
        ticks.append(seconds)
        if len(ticks) > 1:
            raise asyncio.CancelledError
        runtime.now = 600.0

    monkeypatch.setattr(
        transcription,
        "asyncio",
        SimpleNamespace(
            sleep=sleep,
            to_thread=asyncio.to_thread,
            CancelledError=asyncio.CancelledError,
        ),
    )
    with pytest.raises(asyncio.CancelledError):
        await transcription.run_idle_model_cleanup()
    assert ticks == [30, 30]
    assert runtime.events[-2:] == ["recognizer:close", "aligner:close"]
