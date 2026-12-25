import asyncio
from collections.abc import AsyncIterator
from dataclasses import replace
import json
from pathlib import Path
import sys
import threading

import httpx
import numpy as np
import pytest
from anyio import CancelScope, open_file, sleep
from starlette.requests import ClientDisconnect

SERVICE_ROOT = (
    Path(__file__).resolve().parents[2] / "apps" / "services" / "speech-synthesis"
)
sys.path.insert(0, str(SERVICE_ROOT))

from worker_common.engine import (  # noqa: E402
    EncodedAudio,
    EngineMetadata,
    SynthesisInput,
    WorkerCapabilities,
)
from worker_common.audio import sync_iterable_to_async  # noqa: E402
import worker_common.host as worker_host  # noqa: E402
from worker_common.host import WorkerSettings  # noqa: E402
from tests.helpers.speech_synthesis_worker_conformance import (  # noqa: E402
    SpeechSynthesisWorkerConformanceTarget,
    assert_speech_synthesis_worker_conformance,
)

pytestmark = pytest.mark.integration


def test_model_supply_chain_metadata_is_pinned_and_synchronized():
    lock_path = SERVICE_ROOT / "models.lock.json"
    compose_path = SERVICE_ROOT / "compose.gpu.yml"
    lock = json.loads(lock_path.read_text(encoding="utf-8"))
    compose = compose_path.read_text(encoding="utf-8")
    assert compose.count("${SPEECH_SYNTHESIS_MODELS_DIR") == 3
    assert compose.count("source: ${SPEECH_SYNTHESIS_MODELS_DIR") == 3
    assert "NOQUITLINGO_SPEECH_RUNTIME_ROOT" not in compose
    assert compose.count("target: /models") == 3
    assert compose.count("read_only: true") == 3
    assert "dev-worker-key" not in compose
    assert compose.count("SPEECH_SYNTHESIS_WORKER_API_KEY:?") == 3
    reference = lock["shared_reference_audio"]
    assert reference == {
        "source_repository": "https://github.com/FunAudioLLM/CosyVoice.git",
        "source_revision": "074ca6dc9e80a2f424f1f74b48bdd7d3fea531cc",
        "source_path": "asset/zero_shot_prompt.wav",
        "target": "references/zero_shot_prompt.wav",
        "sha256": ("c7b31d6dbe7cc6a716dded00550db5b50940bf209e424e4ad207b12e657c8ff6"),
        "size_bytes": 334138,
        "transcript": "希望你以后能够做的比我还好呦。",
    }
    expected_workers = (
        (
            "cosyvoice3.app",
            "cosyvoice3",
            "cosyvoice3/Dockerfile",
            "COSYVOICE_REVISION",
            "lumoralingo/speech-synthesis-cosyvoice3",
        ),
        (
            "indextts2_5.app",
            "indextts2_5",
            "indextts2_5/Dockerfile",
            "INDEXTTS_REVISION",
            "lumoralingo/speech-synthesis-indextts2-5",
        ),
        (
            "qwen3_tts.app",
            "qwen3_tts_0_6b_base",
            "qwen3_tts/Dockerfile",
            "QWEN3_TTS_REVISION",
            "lumoralingo/speech-synthesis-qwen3-tts-0-6b",
        ),
    )

    for module_name, lock_key, dockerfile, arg_name, image_name in expected_workers:
        module = __import__(module_name, fromlist=["default_metadata"])
        metadata = module.default_metadata()
        entry = lock[lock_key]
        dockerfile_text = (SERVICE_ROOT / dockerfile).read_text(encoding="utf-8")
        assert entry["engine_revision"] == metadata.engine_version
        assert entry["model_id"] == metadata.model_id
        assert entry["model_revision"] == metadata.model_revision
        assert entry["local_path"]
        assert entry["snapshot_manifest"]["algorithm"] == ("sha256-file-manifest-v1")
        assert entry["snapshot_manifest"]["file_count"] > 0
        assert entry["snapshot_manifest"]["size_bytes"] > 0
        assert len(entry["snapshot_manifest"]["sha256"]) == 64
        assert f"ARG {arg_name}={metadata.engine_version}" in dockerfile_text
        assert f"image: {image_name}:{metadata.engine_version[:8]}" in compose

    auxiliaries = lock["indextts2_5"]["auxiliary_models"]
    assert {(item["repository"], item["revision"]) for item in auxiliaries} == {
        (
            "facebook/w2v-bert-2.0",
            "da985ba0987f70aaeb84a80f2851cfac8c697a7b",
        ),
        ("amphion/MaskGCT", "265c6cef07625665d0c28d2faafb1415562379dc"),
        ("funasr/campplus", "e4b6ede7ce16997aff4ae69fbca1f0175e2afede"),
        (
            "nvidia/bigvgan_v2_22khz_80band_256x",
            "633ff708ed5b74903e86ff1298cf4a98e921c513",
        ),
    }
    targets = {file["target"] for item in auxiliaries for file in item["files"]}
    assert {
        "hf_cache/w2v-bert-2.0/model.safetensors",
        "hf_cache/semantic_codec_model.safetensors",
        "hf_cache/campplus_cn_common.bin",
        "hf_cache/bigvgan/config.json",
        "hf_cache/bigvgan/bigvgan_generator.pt",
    }.issubset(targets)
    hashed_files = [
        file
        for item in auxiliaries
        for file in item["files"]
        if "sha256" in file or "size_bytes" in file
    ]
    assert {file["target"] for file in hashed_files} == targets
    assert all(file["size_bytes"] > 0 for file in hashed_files)
    assert all(len(file["sha256"]) == 64 for file in hashed_files)


def test_repository_dockerignore_excludes_private_local_artifacts():
    repository_root = SERVICE_ROOT.parents[2]
    patterns = (repository_root / ".dockerignore").read_text(encoding="utf-8")
    assert ".local/" in patterns.splitlines()
    assert not (SERVICE_ROOT / ".dockerignore").exists()


def test_product_env_template_does_not_expose_worker_model_storage():
    repository_root = SERVICE_ROOT.parents[2]
    product_environment = (repository_root / ".env.example").read_text(encoding="utf-8")
    worker_environment = (SERVICE_ROOT / ".env.example").read_text(encoding="utf-8")

    assert "SPEECH_SYNTHESIS_MODELS_DIR" not in product_environment
    assert "NOQUITLINGO_SPEECH_RUNTIME_ROOT" not in product_environment
    assert "SPEECH_SYNTHESIS_MODELS_DIR=" in worker_environment


class StubEngine:
    def __init__(self, metadata: EngineMetadata) -> None:
        self.metadata = metadata
        self.started = False
        self.closed = False
        self.requests: list[SynthesisInput] = []

    async def start(self) -> None:
        self.started = True

    async def close(self) -> None:
        self.closed = True

    async def synthesize(self, request: SynthesisInput) -> EncodedAudio:
        self.requests.append(request)

        async def chunks() -> AsyncIterator[bytes]:
            yield b"RIFFstub-"
            await asyncio.sleep(0.05)
            yield b"WAVE"

        return EncodedAudio(
            media_type="audio/wav",
            sample_rate_hz=24000,
            channels=1,
            chunks=chunks(),
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("module_name", "engine_id", "streams_audio", "controls"),
    [
        ("cosyvoice3.app", "cosyvoice3", True, ("instruction", "speaking_rate")),
        ("indextts2_5.app", "indextts2_5", True, ("speaking_rate",)),
        ("qwen3_tts.app", "qwen3_tts_0_6b_base", False, ()),
    ],
)
async def test_model_worker_exposes_honest_readiness_and_synthesizes(
    module_name: str,
    engine_id: str,
    streams_audio: bool,
    controls: tuple[str, ...],
):
    module = __import__(module_name, fromlist=["create_app", "default_metadata"])
    metadata = module.default_metadata()
    assert metadata.engine_id == engine_id
    assert metadata.capabilities.streams_audio is streams_audio
    assert metadata.capabilities.controls == controls

    engine = StubEngine(metadata)
    app = module.create_app(
        engine=engine,
        settings=WorkerSettings(
            api_key="worker-key",
            max_concurrent_requests=1,
            max_text_chars=2000,
            max_reference_audio_bytes=1024 * 1024,
            load_engine_on_startup=False,
        ),
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://worker"
    ) as client:
        readiness = await client.get(
            "/readyz", headers={"Authorization": "Bearer worker-key"}
        )
        synthesis = await client.post(
            "/v1/synthesize",
            headers={"Authorization": "Bearer worker-key"},
            files={
                "request": (
                    None,
                    '{"text":"hello","language":"en-US",'
                    '"voice":{"mode":"default"},"controls":{},'
                    '"output_format":"wav"}',
                    "application/json",
                )
            },
        )

    assert readiness.status_code == 200
    assert readiness.json()["capabilities"]["streams_audio"] is streams_audio
    assert synthesis.status_code == 200
    assert synthesis.content.startswith(b"RIFF")
    assert engine.requests[0].language == "en-US"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("module_name", "expected_format"),
    [
        ("cosyvoice3.app", "pcm_s16le"),
        ("indextts2_5.app", "pcm_s16le"),
        ("qwen3_tts.app", "wav"),
    ],
)
async def test_auto_prefers_incremental_pcm_only_for_streaming_workers(
    module_name: str,
    expected_format: str,
):
    module = __import__(module_name, fromlist=["create_app", "default_metadata"])
    engine = StubEngine(module.default_metadata())
    app = module.create_app(
        engine=engine,
        settings=replace(WorkerSettings(), load_engine_on_startup=False),
    )

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://worker"
    ) as client:
        response = await client.post(
            "/v1/synthesize",
            files={
                "request": (
                    None,
                    '{"text":"hello","voice":{"mode":"default"},'
                    '"controls":{},"output_format":"auto"}',
                    "application/json",
                )
            },
        )

    assert response.status_code == 200
    assert engine.requests[0].output_format == expected_format


class _BlockingSyncEngine:
    def __init__(self, metadata: EngineMetadata) -> None:
        self.metadata = metadata
        self.release_model = threading.Event()
        self.model_stopped = threading.Event()
        self.calls = 0

    async def start(self) -> None:
        return None

    async def close(self) -> None:
        self.release_model.set()

    async def synthesize(self, _request: SynthesisInput) -> EncodedAudio:
        self.calls += 1
        call = self.calls

        def model_output():
            try:
                yield b"first"
                if call == 1:
                    self.release_model.wait(timeout=2)
                yield b"last"
            finally:
                if call == 1:
                    self.model_stopped.set()

        return EncodedAudio(
            media_type="audio/x-pcm",
            sample_rate_hz=24000,
            channels=1,
            chunks=sync_iterable_to_async(model_output, lambda chunk: chunk),
        )


@pytest.mark.asyncio
async def test_disconnect_holds_capacity_until_sync_model_thread_stops():
    from cosyvoice3.app import create_app, default_metadata

    engine = _BlockingSyncEngine(default_metadata())
    app = create_app(
        engine=engine,
        settings=replace(WorkerSettings(), load_engine_on_startup=False),
    )
    request = httpx.Request(
        "POST",
        "http://worker/v1/synthesize",
        files={
            "request": (
                None,
                '{"text":"hello","voice":{"mode":"default"},'
                '"controls":{},"output_format":"pcm_s16le"}',
                "application/json",
            )
        },
    )
    request_body = await request.aread()
    messages: asyncio.Queue[dict[str, object]] = asyncio.Queue()
    disconnected = asyncio.Event()
    request_sent = False

    async def receive() -> dict[str, object]:
        nonlocal request_sent
        if not request_sent:
            request_sent = True
            return {
                "type": "http.request",
                "body": request_body,
                "more_body": False,
            }
        await disconnected.wait()
        return {"type": "http.disconnect"}

    async def send(message: dict[str, object]) -> None:
        await messages.put(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/v1/synthesize",
        "raw_path": b"/v1/synthesize",
        "query_string": b"",
        "headers": [(name.lower(), value) for name, value in request.headers.raw],
        "client": ("127.0.0.1", 1234),
        "server": ("worker", 80),
        "root_path": "",
    }
    app_task = asyncio.create_task(app(scope, receive, send))
    try:
        assert (await asyncio.wait_for(messages.get(), timeout=1))["status"] == 200
        assert (await asyncio.wait_for(messages.get(), timeout=1))["body"]
        disconnected.set()
        await asyncio.sleep(0.05)

        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://worker"
        ) as client:
            while_model_is_running = await client.post(
                "/v1/synthesize",
                files={
                    "request": (
                        None,
                        '{"text":"second","voice":{"mode":"default"},'
                        '"controls":{},"output_format":"pcm_s16le"}',
                        "application/json",
                    )
                },
            )

        assert while_model_is_running.status_code == 429
        assert while_model_is_running.json()["error"]["code"] == ("capacity_exhausted")
        assert engine.model_stopped.is_set() is False
    finally:
        engine.release_model.set()
        await asyncio.wait_for(app_task, timeout=1)

    assert engine.model_stopped.is_set() is True


@pytest.mark.asyncio
async def test_response_start_failure_releases_worker_capacity_and_reference_file():
    from qwen3_tts.app import create_app, default_metadata

    engine = StubEngine(default_metadata())
    app = create_app(
        engine=engine,
        settings=replace(WorkerSettings(), load_engine_on_startup=False),
    )
    request = httpx.Request(
        "POST",
        "http://worker/v1/synthesize",
        files={
            "request": (
                None,
                '{"text":"hello","voice":{"mode":"reference"},'
                '"controls":{},"output_format":"wav"}',
                "application/json",
            ),
            "reference_audio": ("reference.wav", b"RIFFaudio", "audio/wav"),
        },
    )
    request_body = await request.aread()
    request_sent = False

    async def receive():
        nonlocal request_sent
        if not request_sent:
            request_sent = True
            return {"type": "http.request", "body": request_body, "more_body": False}
        return {"type": "http.disconnect"}

    async def send(message):
        if message["type"] == "http.response.start":
            raise OSError("client disconnected before response headers")

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/v1/synthesize",
        "raw_path": b"/v1/synthesize",
        "query_string": b"",
        "headers": [(name.lower(), value) for name, value in request.headers.raw],
        "client": ("127.0.0.1", 1234),
        "server": ("worker", 80),
        "root_path": "",
    }

    with pytest.raises(ClientDisconnect):
        await app(scope, receive, send)

    reference_path = engine.requests[0].reference_audio_path
    assert reference_path is not None
    assert not Path(reference_path).exists()
    assert app.state.runtime.active_requests == 0


@pytest.mark.asyncio
async def test_reference_audio_cancel_closes_handle_before_deleting_temp_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    reference_path = tmp_path / "cancelled-reference.wav"
    opened_files = []

    def create_reference_file(_suffix: str) -> Path:
        reference_path.touch()
        return reference_path

    async def capture_open_file(*args, **kwargs):
        output = await open_file(*args, **kwargs)
        opened_files.append(output)
        return output

    monkeypatch.setattr(
        worker_host, "_create_reference_audio_file", create_reference_file
    )
    monkeypatch.setattr(worker_host, "open_file", capture_open_file)

    class CancellingUpload:
        filename = "reference.wav"

        def __init__(self, scope: CancelScope) -> None:
            self._scope = scope
            self._reads = 0

        async def read(self, _size: int) -> bytes:
            self._reads += 1
            if self._reads == 1:
                return b"partial audio"
            self._scope.cancel()
            await sleep(0)
            raise AssertionError("cancelled read unexpectedly resumed")

    completed = False
    with CancelScope() as scope:
        await worker_host._save_reference_audio(CancellingUpload(scope), max_bytes=1024)
        completed = True

    assert scope.cancel_called
    assert scope.cancelled_caught
    assert not completed
    assert len(opened_files) == 1
    assert opened_files[0]._fp.closed
    assert not reference_path.exists()


@pytest.mark.asyncio
async def test_reference_audio_close_failure_deletes_temp_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    reference_path = tmp_path / "close-failed-reference.wav"

    def create_reference_file(_suffix: str) -> Path:
        reference_path.touch()
        return reference_path

    class CloseFailureFile:
        def __init__(self, output) -> None:
            self._output = output
            self._close_calls = 0

        async def write(self, chunk: bytes) -> int:
            return await self._output.write(chunk)

        async def aclose(self) -> None:
            self._close_calls += 1
            await self._output.aclose()
            raise OSError(f"simulated flush failure {self._close_calls}")

    async def failing_open_file(*args, **kwargs):
        return CloseFailureFile(await open_file(*args, **kwargs))

    monkeypatch.setattr(
        worker_host, "_create_reference_audio_file", create_reference_file
    )
    monkeypatch.setattr(worker_host, "open_file", failing_open_file)

    class Upload:
        filename = "reference.wav"

        def __init__(self) -> None:
            self._remaining = [b"sensitive audio", b""]

        async def read(self, _size: int) -> bytes:
            return self._remaining.pop(0)

    with pytest.raises(OSError, match="simulated flush failure 1"):
        await worker_host._save_reference_audio(Upload(), max_bytes=1024)

    assert not reference_path.exists()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("module_name", "engine_id"),
    [
        ("cosyvoice3.app", "cosyvoice3"),
        ("indextts2_5.app", "indextts2_5"),
        ("qwen3_tts.app", "qwen3_tts_0_6b_base"),
    ],
)
async def test_model_worker_host_passes_conformance_with_stub_engine(
    module_name: str, engine_id: str
):
    module = __import__(module_name, fromlist=["create_app", "default_metadata"])
    metadata = module.default_metadata()
    api_key = "model-conformance-key"
    settings = WorkerSettings(
        api_key=api_key,
        max_concurrent_requests=1,
        load_engine_on_startup=False,
    )
    app = module.create_app(engine=StubEngine(metadata), settings=settings)
    saturated_app = module.create_app(
        engine=StubEngine(metadata),
        settings=replace(settings, max_concurrent_requests=0),
    )
    limited_metadata = replace(
        metadata,
        capabilities=replace(
            metadata.capabilities,
            output_formats=("wav",),
            accepted_languages=("en",),
        ),
    )
    capability_limited_app = module.create_app(
        engine=StubEngine(limited_metadata), settings=settings
    )

    def timeout_client_factory() -> httpx.AsyncClient:
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ReadTimeout("model conformance timeout", request=request)

        return httpx.AsyncClient(transport=httpx.MockTransport(handler))

    def version_mismatch_client_factory() -> httpx.AsyncClient:
        capabilities = metadata.capabilities
        readiness = {
            "status": "ready",
            "protocol_version": 2,
            "engine_id": metadata.engine_id,
            "engine_version": metadata.engine_version,
            "model_id": metadata.model_id,
            "model_revision": metadata.model_revision,
            "capabilities": {
                "voice_modes": list(capabilities.voice_modes),
                "controls": list(capabilities.controls),
                "output_formats": list(capabilities.output_formats),
                "streams_audio": capabilities.streams_audio,
                **(
                    {"accepted_languages": list(capabilities.accepted_languages)}
                    if capabilities.accepted_languages is not None
                    else {}
                ),
            },
        }

        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, json=readiness, request=request)

        return httpx.AsyncClient(transport=httpx.MockTransport(handler))

    async with (
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://worker"
        ) as client,
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=saturated_app),
            base_url="http://worker",
        ) as saturated_client,
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=capability_limited_app),
            base_url="http://worker",
        ) as capability_limited_client,
    ):
        readiness = await assert_speech_synthesis_worker_conformance(
            SpeechSynthesisWorkerConformanceTarget(
                app=app,
                client=client,
                capability_limited_client=capability_limited_client,
                saturated_client=saturated_client,
                expected_engine_id=engine_id,
                api_key=api_key,
                timeout_client_factory=timeout_client_factory,
                version_mismatch_client_factory=version_mismatch_client_factory,
            )
        )

    assert readiness.model_revision == metadata.model_revision


@pytest.mark.asyncio
async def test_worker_rejects_an_unadvertised_control_before_engine_execution():
    from qwen3_tts.app import create_app, default_metadata

    engine = StubEngine(default_metadata())
    app = create_app(
        engine=engine,
        settings=replace(WorkerSettings(), load_engine_on_startup=False),
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://worker"
    ) as client:
        response = await client.post(
            "/v1/synthesize",
            files={
                "request": (
                    None,
                    '{"text":"hello","voice":{"mode":"default"},'
                    '"controls":{"instruction":"whisper"},'
                    '"output_format":"wav"}',
                    "application/json",
                )
            },
        )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "unsupported_capability"
    assert engine.requests == []


def test_qwen_0_6b_base_does_not_advertise_voice_design_or_instruction():
    from qwen3_tts.app import default_metadata

    capabilities: WorkerCapabilities = default_metadata().capabilities
    assert "design" not in capabilities.voice_modes
    assert "instruction" not in capabilities.controls


def test_model_workers_advertise_their_documented_language_allowlists():
    from cosyvoice3.app import default_metadata as cosyvoice_metadata
    from indextts2_5.app import default_metadata as indextts_metadata
    from qwen3_tts.app import default_metadata as qwen_metadata

    assert set(cosyvoice_metadata().capabilities.accepted_languages or ()) == {
        "zh",
        "en",
        "fr",
        "es",
        "ja",
        "ko",
        "it",
        "ru",
        "de",
    }
    assert set(indextts_metadata().capabilities.accepted_languages or ()) == {
        "zh",
        "en",
        "ja",
        "es",
        "ar",
    }
    assert set(qwen_metadata().capabilities.accepted_languages or ()) == {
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
    }


def test_qwen_auto_precision_uses_fp32_on_turing():
    from qwen3_tts.engine import _resolve_dtype

    class FakeCuda:
        @staticmethod
        def get_device_capability(_device: int):
            return (7, 5)

        @staticmethod
        def is_bf16_supported():
            return False

    class FakeTorch:
        cuda = FakeCuda()
        float32 = object()
        float16 = object()
        bfloat16 = object()

    assert _resolve_dtype(FakeTorch, "auto") is FakeTorch.float32


def test_cosyvoice_readiness_requires_the_cuda_tokenizer_provider():
    from cosyvoice3.engine import _require_cuda_tokenizer

    class Session:
        @staticmethod
        def get_providers():
            return ["CPUExecutionProvider"]

    class Frontend:
        speech_tokenizer_session = Session()

    class Model:
        frontend = Frontend()

    with pytest.raises(RuntimeError, match="CUDAExecutionProvider"):
        _require_cuda_tokenizer(Model())


@pytest.mark.parametrize(
    "module_name",
    ("cosyvoice3.engine", "indextts2_5.engine", "qwen3_tts.engine"),
)
def test_default_reference_audio_must_be_a_regular_file(
    module_name: str, tmp_path: Path
):
    module = __import__(module_name, fromlist=["_require_file"])
    directory = tmp_path / "reference.wav"
    directory.mkdir()

    with pytest.raises(RuntimeError, match="file"):
        module._require_file(directory, "default reference audio")


@pytest.mark.asyncio
async def test_cosyvoice_reference_mode_adds_the_required_model_prompt(tmp_path: Path):
    from cosyvoice3.app import default_metadata
    from cosyvoice3.engine import CosyVoice3Config, CosyVoice3Engine

    reference_audio = tmp_path / "reference.wav"
    reference_audio.write_bytes(b"RIFFreference-WAVE")

    class Model:
        sample_rate = 24000

        @staticmethod
        def inference_cross_lingual(
            text: str,
            _reference_path: str,
            *,
            stream: bool,
            speed: float,
        ):
            assert text == (
                "You are a helpful assistant.<|endofprompt|>Reference-mode synthesis"
            )
            assert stream is False
            assert speed == 1.0
            yield {"tts_speech": np.zeros(2400, dtype=np.float32)}

    engine = CosyVoice3Engine(
        default_metadata(),
        CosyVoice3Config(
            source_dir=tmp_path,
            model_dir=tmp_path,
            default_reference_audio=reference_audio,
            wetext_resource_dir=tmp_path,
        ),
    )
    engine._model = Model()
    request = SynthesisInput(
        text="Reference-mode synthesis",
        language="en-US",
        voice_mode="reference",
        voice_id=None,
        voice_description=None,
        instruction=None,
        speaking_rate=None,
        target_duration_ms=None,
        output_format="wav",
        reference_audio_path=str(reference_audio),
        reference_media_type="audio/wav",
    )

    audio = await engine.synthesize(request)
    rendered = b"".join([chunk async for chunk in audio.chunks])

    assert rendered.startswith(b"RIFF")


@pytest.mark.asyncio
async def test_cosyvoice_adapter_maps_instruction_rate_and_incremental_pcm(
    tmp_path: Path,
):
    from cosyvoice3.app import default_metadata
    from cosyvoice3.engine import CosyVoice3Config, CosyVoice3Engine

    reference_audio = tmp_path / "reference.wav"
    reference_audio.write_bytes(b"RIFFreference-WAVE")
    calls: list[tuple[object, ...]] = []

    class Model:
        sample_rate = 24000

        @staticmethod
        def inference_instruct2(
            text: str,
            instruction: str,
            reference_path: str,
            *,
            stream: bool,
            speed: float,
        ):
            calls.append((text, instruction, reference_path, stream, speed))
            yield {"tts_speech": np.zeros(32, dtype=np.float32)}

    engine = CosyVoice3Engine(
        default_metadata(),
        CosyVoice3Config(
            source_dir=tmp_path,
            model_dir=tmp_path,
            default_reference_audio=reference_audio,
            wetext_resource_dir=tmp_path,
        ),
    )
    engine._model = Model()
    request = SynthesisInput(
        text="Speak softly",
        language="en-US",
        voice_mode="default",
        voice_id=None,
        voice_description=None,
        instruction="whisper",
        speaking_rate=1.25,
        target_duration_ms=None,
        output_format="pcm_s16le",
        reference_audio_path=None,
        reference_media_type=None,
    )

    audio = await engine.synthesize(request)
    chunks = [chunk async for chunk in audio.chunks]

    assert audio.media_type == "audio/x-pcm"
    assert chunks and calls == [
        (
            "Speak softly",
            "You are a helpful assistant. whisper<|endofprompt|>",
            str(reference_audio),
            True,
            1.25,
        )
    ]


@pytest.mark.asyncio
async def test_indextts_adapter_maps_reference_language_rate_and_streaming(
    tmp_path: Path,
):
    from indextts2_5.app import default_metadata
    from indextts2_5.engine import IndexTTS25Config, IndexTTS25Engine

    default_reference = tmp_path / "default.wav"
    request_reference = tmp_path / "request.wav"
    default_reference.write_bytes(b"RIFFdefault-WAVE")
    request_reference.write_bytes(b"RIFFrequest-WAVE")
    calls: list[tuple[object, ...]] = []

    class Model:
        @staticmethod
        def infer(
            reference_path: str,
            text: str,
            emotion: object,
            language: str,
            *,
            stream_return: bool,
            duration_factor: float,
            verbose: bool,
        ):
            calls.append(
                (
                    reference_path,
                    text,
                    emotion,
                    language,
                    stream_return,
                    duration_factor,
                    verbose,
                )
            )
            yield np.zeros(32, dtype=np.int16)

    engine = IndexTTS25Engine(
        default_metadata(),
        IndexTTS25Config(
            source_dir=tmp_path,
            model_dir=tmp_path,
            default_reference_audio=default_reference,
        ),
    )
    engine._model = Model()
    request = SynthesisInput(
        text="Reference voice",
        language="en-US",
        voice_mode="reference",
        voice_id=None,
        voice_description=None,
        instruction=None,
        speaking_rate=1.25,
        target_duration_ms=None,
        output_format="pcm_s16le",
        reference_audio_path=str(request_reference),
        reference_media_type="audio/wav",
    )

    audio = await engine.synthesize(request)
    chunks = [chunk async for chunk in audio.chunks]

    assert audio.media_type == "audio/x-pcm"
    assert chunks and calls == [
        (
            str(request_reference),
            "Reference voice",
            None,
            "EN",
            True,
            0.8,
            False,
        )
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("voice_mode", "expected_reference", "expected_text", "expected_x_vector"),
    [
        ("default", "default", "configured prompt", False),
        ("reference", "request", None, True),
    ],
)
async def test_qwen_base_adapter_maps_default_and_reference_voice_clone(
    tmp_path: Path,
    voice_mode: str,
    expected_reference: str,
    expected_text: str | None,
    expected_x_vector: bool,
):
    from qwen3_tts.app import default_metadata
    from qwen3_tts.engine import Qwen3TTS06BBaseEngine, Qwen3TTSConfig

    default_reference = tmp_path / "default.wav"
    request_reference = tmp_path / "request.wav"
    default_reference.write_bytes(b"RIFFdefault-WAVE")
    request_reference.write_bytes(b"RIFFrequest-WAVE")
    calls: list[dict[str, object]] = []

    class Model:
        @staticmethod
        def generate_voice_clone(**kwargs):
            calls.append(kwargs)
            return [np.zeros(32, dtype=np.float32)], 24000

    engine = Qwen3TTS06BBaseEngine(
        default_metadata(),
        Qwen3TTSConfig(
            source_dir=tmp_path,
            model_dir=tmp_path,
            default_reference_audio=default_reference,
            default_reference_text="configured prompt",
        ),
    )
    engine._model = Model()
    request = SynthesisInput(
        text="Clone this voice",
        language="en-US",
        voice_mode=voice_mode,
        voice_id=None,
        voice_description=None,
        instruction=None,
        speaking_rate=None,
        target_duration_ms=None,
        output_format="wav",
        reference_audio_path=(
            str(request_reference) if voice_mode == "reference" else None
        ),
        reference_media_type=("audio/wav" if voice_mode == "reference" else None),
    )

    audio = await engine.synthesize(request)
    rendered = b"".join([chunk async for chunk in audio.chunks])

    expected_path = (
        str(default_reference)
        if expected_reference == "default"
        else str(request_reference)
    )
    assert rendered.startswith(b"RIFF")
    assert calls == [
        {
            "text": "Clone this voice",
            "language": "English",
            "ref_audio": expected_path,
            "ref_text": expected_text,
            "x_vector_only_mode": expected_x_vector,
            "non_streaming_mode": True,
        }
    ]


@pytest.mark.asyncio
async def test_indextts_fails_before_runtime_import_when_weights_are_incomplete(
    tmp_path: Path,
):
    from indextts2_5.app import default_metadata
    from indextts2_5.engine import IndexTTS25Config, IndexTTS25Engine

    source_dir = tmp_path / "source"
    model_dir = tmp_path / "model"
    reference_audio = tmp_path / "reference.wav"
    source_dir.mkdir()
    model_dir.mkdir()
    reference_audio.write_bytes(b"RIFFreference-WAVE")
    (model_dir / "config.yaml").write_text("dataset: {}\n", encoding="utf-8")
    engine = IndexTTS25Engine(
        default_metadata(),
        IndexTTS25Config(
            source_dir=source_dir,
            model_dir=model_dir,
            default_reference_audio=reference_audio,
        ),
    )

    with pytest.raises(RuntimeError, match="gpt.pth"):
        await engine.start()


@pytest.mark.asyncio
async def test_worker_deletes_request_scoped_reference_audio_after_stream():
    from qwen3_tts.app import create_app, default_metadata

    engine = StubEngine(default_metadata())
    app = create_app(
        engine=engine,
        settings=replace(WorkerSettings(), load_engine_on_startup=False),
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://worker"
    ) as client:
        response = await client.post(
            "/v1/synthesize",
            files={
                "request": (
                    None,
                    '{"text":"hello","voice":{"mode":"reference"},'
                    '"controls":{},"output_format":"wav"}',
                    "application/json",
                ),
                "reference_audio": ("reference.wav", b"RIFFaudio", "audio/wav"),
            },
        )

    assert response.status_code == 200
    reference_path = engine.requests[0].reference_audio_path
    assert reference_path is not None
    assert not Path(reference_path).exists()
