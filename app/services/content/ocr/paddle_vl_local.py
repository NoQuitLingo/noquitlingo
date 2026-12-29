from __future__ import annotations

import asyncio
import tempfile
import time
from io import BytesIO
from pathlib import Path
from typing import Any, Callable

from fastapi.concurrency import run_in_threadpool

from app.services.content.ocr.content_ocr_service import ContentOcrUnavailable
from app.services.content.ocr.paddle_vl_normalizer import (
    PADDLE_VL_VERSION,
    paddle_vl_signature,
    normalize_paddle_vl_payload,
)
from app.services.content.ocr.providers import ContentOcrFileInput

VL18_INIT_KWARGS = {
    "use_doc_orientation_classify": False,
    "use_doc_unwarping": False,
    "use_layout_detection": True,
    "use_layout_deform": False,
    "format_block_content": True,
    "use_ocr_for_image_block": True,
}

# Each scan supplies one image and already runs under the provider lock.
# Keep layout and VLM inference on that worker: PaddleX's queued stages can
# contend for Paddle's device/graph state even when app scans are serialized.
VL18_PREDICT_KWARGS = {"use_queues": False}


class _PaddleOcrVlRuntime:
    def __init__(self) -> None:
        self._paddle = None
        self._paddle_ocr_vl = None

    def _load(self):
        if self._paddle is None or self._paddle_ocr_vl is None:
            try:
                import paddle
                from paddleocr import PaddleOCRVL
            except Exception as exc:  # pragma: no cover - depends on optional install
                raise ContentOcrUnavailable(
                    "PaddleOCR-VL dependencies are not installed. For Docker, rebuild with the OCR CPU image/override or deploy with CONTENT_OCR_PROVIDER=official_api. Otherwise install paddleocr and paddlepaddle, or set CONTENT_OCR_PROVIDER=disabled."
                ) from exc
            self._paddle = paddle
            self._paddle_ocr_vl = PaddleOCRVL
        return self._paddle, self._paddle_ocr_vl

    def has_gpu(self) -> bool:
        try:
            paddle, _ = self._load()
            is_cuda = getattr(paddle.device, "is_compiled_with_cuda", lambda: False)()
            cuda = getattr(paddle.device, "cuda", None)
            device_count = getattr(cuda, "device_count", lambda: 0)() if cuda else 0
            return bool(is_cuda and device_count > 0)
        except Exception:
            return False

    def set_device(self, device: str) -> None:
        paddle, _ = self._load()
        setter = getattr(paddle, "set_device", None) or getattr(
            paddle.device, "set_device"
        )
        setter(device)

    def create_pipeline(self):
        _, paddle_ocr_vl = self._load()
        return paddle_ocr_vl(
            pipeline_version=f"v{PADDLE_VL_VERSION}", **VL18_INIT_KWARGS
        )


class PaddleOcrVlLocalProvider:
    paddle_vl_provider = "local"

    def __init__(
        self,
        *,
        runtime: Any | None = None,
        pipeline_factory: Callable[[], Any] | None = None,
        temp_dir: str | Path | None = None,
    ) -> None:
        self._runtime = runtime or _PaddleOcrVlRuntime()
        self._pipeline_factory = pipeline_factory or self._runtime.create_pipeline
        self._temp_dir = Path(temp_dir) if temp_dir is not None else None
        self._lock = asyncio.Lock()
        self._pipeline = None
        self._device: str | None = None

    async def scan_image(
        self,
        image_bytes: bytes | ContentOcrFileInput,
        media_type: str,
        *,
        language_hint: str | None = None,
        mode: str = "ocr",
    ):
        _ = (language_hint, mode)
        started_at = time.perf_counter()
        async with self._lock:
            worker = asyncio.create_task(
                run_in_threadpool(
                    self._scan_image_sync, image_bytes, media_type, started_at
                )
            )
            try:
                return await asyncio.shield(worker)
            except asyncio.CancelledError:
                # Native inference cannot be cancelled by cancelling its awaiter.
                # Keep the pipeline exclusively owned until that worker is done.
                while not worker.done():
                    try:
                        await asyncio.shield(worker)
                    except asyncio.CancelledError:
                        continue
                    except Exception:
                        break
                if not worker.cancelled():
                    worker.exception()
                raise

    def _scan_image_sync(
        self,
        image_bytes: bytes | ContentOcrFileInput,
        media_type: str,
        started_at: float,
    ):
        borrowed = isinstance(image_bytes, ContentOcrFileInput)
        path = (
            image_bytes.path
            if borrowed
            else _write_temp_image(image_bytes, media_type, self._temp_dir)
        )
        try:
            image_width, image_height = _read_image_dimensions(path)
            failures: list[str] = []
            for device in self._candidate_devices():
                try:
                    raw = self._predict_with_device(device, path)
                    latency_ms = max(0, int((time.perf_counter() - started_at) * 1000))
                    # Paddle may return a lazy prediction iterator. Keep the input
                    # alive through normalization as well as the predict call.
                    return normalize_paddle_vl_payload(
                        raw,
                        image_width=image_width,
                        image_height=image_height,
                        provider=f"paddleocr-vl-{PADDLE_VL_VERSION}-local",
                        engine_signature=paddle_vl_signature(
                            f"local:{_signature_device(device)}"
                        ),
                        latency_ms=latency_ms,
                    )
                except Exception as exc:
                    failures.append(f"{device}: {exc}")
                    self._pipeline = None
                    self._device = None

            detail = (
                "; ".join(failures) if failures else "no runtime device was available"
            )
            raise ContentOcrUnavailable(
                f"PaddleOCR-VL local provider unavailable: {detail}"
            )
        finally:
            if not borrowed:
                path.unlink(missing_ok=True)

    def _candidate_devices(self) -> list[str]:
        if self._pipeline is not None and self._device == "cpu":
            return ["cpu"]
        if (
            self._pipeline is not None
            and self._device
            and self._device.startswith("gpu")
        ):
            return [self._device, "cpu"]
        devices = ["gpu:0"] if self._runtime.has_gpu() else []
        devices.append("cpu")
        return devices

    def _predict_with_device(self, device: str, path: Path):
        self._runtime.set_device(device)
        if self._pipeline is not None and self._device == device:
            pipeline = self._pipeline
        else:
            pipeline = self._pipeline_factory()
        raw = pipeline.predict(
            input=str(path),
            **VL18_PREDICT_KWARGS,
        )
        self._pipeline = pipeline
        self._device = device
        return raw


def _read_image_dimensions(image: bytes | Path) -> tuple[int, int]:
    try:
        from PIL import Image

        with Image.open(
            BytesIO(image) if isinstance(image, bytes) else image
        ) as opened:
            return opened.size
    except Exception as exc:
        raise ContentOcrUnavailable(
            "PaddleOCR-VL could not read image dimensions from the current page image"
        ) from exc


def _write_temp_image(
    image_bytes: bytes, media_type: str, temp_dir: Path | None
) -> Path:
    suffix = _suffix_for_media_type(media_type)
    with tempfile.NamedTemporaryFile(
        delete=False, suffix=suffix, dir=temp_dir
    ) as temp_file:
        temp_file.write(image_bytes)
        return Path(temp_file.name)


def _suffix_for_media_type(media_type: str) -> str:
    normalized = (media_type or "").split(";")[0].strip().lower()
    if normalized in {"image/jpeg", "image/jpg"}:
        return ".jpg"
    if normalized == "image/png":
        return ".png"
    if normalized == "image/webp":
        return ".webp"
    return ".img"


def _signature_device(device: str) -> str:
    return "gpu" if device.startswith("gpu") else "cpu"
