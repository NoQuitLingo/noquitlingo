from io import BytesIO

import pytest
from PIL import Image

from app.services.content.ocr.paddle_vl_local import PaddleOcrVlLocalProvider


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
        return self.raw


def _png_bytes() -> bytes:
    stream = BytesIO()
    Image.new("RGB", (20, 20), "white").save(stream, format="PNG")
    return stream.getvalue()


@pytest.mark.asyncio
async def test_local_provider_uses_gpu_when_available(tmp_path):
    runtime = _Runtime(gpu_available=True)
    raw = [{"parsing_res_list": ["label: text\nbbox: [1, 2, 11, 12]\ncontent: HELLO"]}]
    provider = PaddleOcrVlLocalProvider(
        runtime=runtime,
        pipeline_factory=lambda: _Pipeline(raw),
        temp_dir=tmp_path,
    )

    result = await provider.scan_image(_png_bytes(), "image/png")

    assert runtime.devices[0].startswith("gpu")
    assert result.engine_signature == "paddleocr-vl-1.6:local:gpu"
    assert result.regions[0].text == "HELLO"


@pytest.mark.asyncio
async def test_local_provider_falls_back_to_cpu_when_gpu_init_fails(tmp_path):
    runtime = _Runtime(gpu_available=True)
    calls = []

    def factory():
        calls.append(runtime.devices[-1])
        if runtime.devices[-1].startswith("gpu"):
            raise RuntimeError("gpu failed")
        return _Pipeline([{"parsing_res_list": ["label: text\nbbox: [1, 2, 11, 12]\ncontent: CPU"]}])

    provider = PaddleOcrVlLocalProvider(runtime=runtime, pipeline_factory=factory, temp_dir=tmp_path)

    result = await provider.scan_image(_png_bytes(), "image/png")

    assert calls == ["gpu:0", "cpu"]
    assert result.engine_signature == "paddleocr-vl-1.6:local:cpu"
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
