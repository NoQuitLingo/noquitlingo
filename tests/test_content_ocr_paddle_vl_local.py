import asyncio
from io import BytesIO
from pathlib import Path
import threading

import pytest
from PIL import Image

from app.services.content.ocr.paddle_vl_local import PaddleOcrVlLocalProvider
from app.services.content.ocr import paddle_vl_local
from app.services.content.ocr.providers import ContentOcrFileInput
from app.services.core.storage_work import StorageWork


class _Runtime:
    def __init__(self, gpu_available=True):
        self.gpu_available = gpu_available
        self.devices = []

    def has_gpu(self):
        return self.gpu_available

    def set_device(self, device: str):
        self.devices.append(device)


class _Pipeline:
    def __init__(self, raw):
        self.raw = raw

    def predict(self, input, **kwargs):
        assert input
        assert kwargs["use_queues"] is False
        return self.raw


def _png_bytes() -> bytes:
    stream = BytesIO()
    Image.new("RGB", (20, 20), "white").save(stream, format="PNG")
    return stream.getvalue()


def test_local_pipeline_uses_18_layout_and_recognizes_artwork(monkeypatch):
    runtime = paddle_vl_local._PaddleOcrVlRuntime()
    monkeypatch.setattr(runtime, "_load", lambda: (None, lambda **kwargs: kwargs))
    options = runtime.create_pipeline()
    assert options["pipeline_version"] == "v1.8"
    assert options["use_layout_detection"] is True
    assert options["use_ocr_for_image_block"] is True
    assert options["format_block_content"] is True
    assert options["use_doc_orientation_classify"] is False
    assert options["use_doc_unwarping"] is False
    assert options["use_layout_deform"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "label,content,expected",
    [
        ("text", "HELLO", "HELLO"),
        (
            "table",
            "<table><tr><td>A calm garden.</td></tr><tr><td>Read &amp; learn.</td></tr></table>",
            "A calm garden.\nRead & learn.",
        ),
    ],
)
async def test_local_provider_uses_gpu_when_available(
    tmp_path, label, content, expected
):
    runtime = _Runtime(gpu_available=True)
    raw = [
        {
            "parsing_res_list": [
                f"label: {label}\nbbox: [1, 2, 11, 12]\ncontent: {content}"
            ]
        }
    ]
    provider = PaddleOcrVlLocalProvider(
        runtime=runtime,
        pipeline_factory=lambda: _Pipeline(raw),
        temp_dir=tmp_path,
    )

    result = await provider.scan_image(_png_bytes(), "image/png")

    assert runtime.devices[0].startswith("gpu")
    assert result.engine_signature == "paddleocr-vl-1.8:local:gpu:paddle-vl-parser:v2"
    assert result.regions[0].text == expected


@pytest.mark.asyncio
async def test_local_provider_falls_back_to_cpu_when_gpu_init_fails(tmp_path):
    runtime = _Runtime(gpu_available=True)
    calls = []

    def factory():
        calls.append(runtime.devices[-1])
        if runtime.devices[-1].startswith("gpu"):
            raise RuntimeError("gpu failed")
        return _Pipeline(
            [{"parsing_res_list": ["label: text\nbbox: [1, 2, 11, 12]\ncontent: CPU"]}]
        )

    provider = PaddleOcrVlLocalProvider(
        runtime=runtime, pipeline_factory=factory, temp_dir=tmp_path
    )

    result = await provider.scan_image(_png_bytes(), "image/png")

    assert calls == ["gpu:0", "cpu"]
    assert result.engine_signature == "paddleocr-vl-1.8:local:cpu:paddle-vl-parser:v2"
    assert result.regions[0].text == "CPU"


@pytest.mark.asyncio
async def test_local_provider_raises_unavailable_when_cpu_also_fails(tmp_path):
    from app.services.content.ocr.content_ocr_service import ContentOcrUnavailable

    runtime = _Runtime(gpu_available=True)
    provider = PaddleOcrVlLocalProvider(
        runtime=runtime,
        pipeline_factory=lambda: (_ for _ in ()).throw(RuntimeError("init failed")),
        temp_dir=tmp_path,
    )

    with pytest.raises(ContentOcrUnavailable, match="PaddleOCR-VL"):
        await provider.scan_image(_png_bytes(), "image/png")


@pytest.mark.asyncio
async def test_local_provider_keeps_all_blocking_phases_off_event_loop(
    tmp_path, monkeypatch
):
    event_loop_thread = threading.get_ident()
    phases = []

    def record(phase):
        thread = threading.get_ident()
        assert thread != event_loop_thread, f"{phase} ran on the event loop"
        phases.append((phase, thread))

    class Runtime(_Runtime):
        def has_gpu(self):
            record("runtime-import-and-device-probe")
            return super().has_gpu()

        def set_device(self, device):
            record("device-setup")
            super().set_device(device)

    class Pipeline(_Pipeline):
        def predict(self, input, **kwargs):
            record("predict")
            assert list(tmp_path.iterdir()), "The input must exist during inference"
            return super().predict(input, **kwargs)

    def factory():
        record("pipeline-init")
        return Pipeline(
            [
                {
                    "parsing_res_list": [
                        "label: text\nbbox: [1, 2, 11, 12]\ncontent: HELLO"
                    ]
                }
            ]
        )

    for name in (
        "_read_image_dimensions",
        "_write_temp_image",
        "normalize_paddle_vl_payload",
    ):
        original = getattr(paddle_vl_local, name)

        def wrapped(*args, _name=name, _original=original, **kwargs):
            record(_name)
            return _original(*args, **kwargs)

        monkeypatch.setattr(paddle_vl_local, name, wrapped)

    provider = PaddleOcrVlLocalProvider(
        runtime=Runtime(), pipeline_factory=factory, temp_dir=tmp_path
    )
    result = await provider.scan_image(_png_bytes(), "image/png")

    assert result.regions[0].text == "HELLO"
    assert {phase for phase, _ in phases} == {
        "runtime-import-and-device-probe",
        "device-setup",
        "pipeline-init",
        "predict",
        "_read_image_dimensions",
        "_write_temp_image",
        "normalize_paddle_vl_payload",
    }
    assert len({thread for _, thread in phases}) == 1
    assert not list(tmp_path.iterdir())


@pytest.mark.asyncio
@pytest.mark.parametrize("first_fails", [False, True])
@pytest.mark.parametrize("borrowed", [False, True])
async def test_local_provider_cancel_keeps_worker_owned_until_native_completion(
    tmp_path, first_fails, borrowed
):
    started = threading.Event()
    release = threading.Event()
    calls = []

    class Pipeline(_Pipeline):
        def predict(self, input, **kwargs):
            calls.append(input)
            if len(calls) == 1:
                started.set()
                assert release.wait(5), "Test did not release the native inference"
                if first_fails:
                    raise RuntimeError("Native inference failed after cancellation")
            return super().predict(input, **kwargs)

    provider = PaddleOcrVlLocalProvider(
        runtime=_Runtime(gpu_available=False),
        pipeline_factory=lambda: Pipeline(
            [
                {
                    "parsing_res_list": [
                        "label: text\nbbox: [1, 2, 11, 12]\ncontent: HELLO"
                    ]
                }
            ]
        ),
        temp_dir=tmp_path,
    )
    work = StorageWork()
    page = tmp_path / "original.png"
    image = _png_bytes()
    if borrowed:
        page.write_bytes(image)
        image = ContentOcrFileInput(page, work)
    first = asyncio.create_task(provider.scan_image(image, "image/png"))
    second = None
    try:
        assert await asyncio.to_thread(started.wait, 2)
        first.cancel()
        await asyncio.sleep(0)
        first.cancel()
        second = asyncio.create_task(provider.scan_image(image, "image/png"))
        await asyncio.sleep(0.02)
        assert not first.done(), "Cancellation must wait for native completion"
        assert len(calls) == 1, "A following scan must not reuse an active pipeline"
        assert Path(calls[0]).is_file(), (
            "The canceled native worker still owns its input"
        )
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await first
        result = await second
        assert result.regions[0].text == "HELLO"
        assert len(calls) == 2
        assert list(tmp_path.iterdir()) == ([page] if borrowed else [])
    finally:
        release.set()
        await asyncio.gather(
            *[task for task in (first, second) if task], return_exceptions=True
        )
        await work.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("borrowed", [False, True])
async def test_local_provider_keeps_input_through_lazy_prediction(tmp_path, borrowed):
    payload = _png_bytes()
    path = tmp_path / "leased.png"
    paths = []
    event_loop_thread = threading.get_ident()

    class Pipeline:
        def predict(self, input, **kwargs):
            paths.append(Path(input))
            assert threading.get_ident() != event_loop_thread
            assert Path(input).read_bytes() == payload
            yield {
                "parsing_res_list": ["label: text\nbbox: [1, 2, 11, 12]\ncontent: LAZY"]
            }
            assert Path(input).exists()

    async with StorageWork() as work:
        if borrowed:
            path.write_bytes(payload)
        provider = PaddleOcrVlLocalProvider(
            runtime=_Runtime(gpu_available=False),
            pipeline_factory=Pipeline,
            temp_dir=tmp_path,
        )
        result = await provider.scan_image(
            ContentOcrFileInput(path, work) if borrowed else payload, "image/png"
        )
    assert result.regions[0].text == "LAZY"
    assert len(paths) == 1
    assert list(tmp_path.iterdir()) == ([path] if borrowed else [])
    if borrowed:
        assert paths == [path] and path.read_bytes() == payload
