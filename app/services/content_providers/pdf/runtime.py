from __future__ import annotations

from io import BytesIO
from threading import BoundedSemaphore, RLock
from typing import Callable, ParamSpec, TypeVar

from app.config import settings

_Args = ParamSpec("_Args")
_Result = TypeVar("_Result")
_PDFIUM_RUNTIME_LOCK = RLock()
_PDFIUM_MAX_QUEUED_OPERATIONS = max(0, int(settings.PDFIUM_MAX_QUEUED_OPERATIONS))
_PDFIUM_QUEUE_WAIT_TIMEOUT_SECONDS = max(
    0.001, float(settings.PDFIUM_QUEUE_WAIT_TIMEOUT_SECONDS)
)
_PDFIUM_RETRY_AFTER_SECONDS = max(1, int(settings.PDFIUM_RETRY_AFTER_SECONDS))
# One permit is the active operation; the rest are finite queue positions.
_PDFIUM_RUNTIME_ADMISSION = BoundedSemaphore(1 + _PDFIUM_MAX_QUEUED_OPERATIONS)


class PdfOutputLimitError(ValueError):
    """Raised before an encoded PDF derivative can exceed its byte budget."""


class PdfRuntimeBusyError(RuntimeError):
    """Raised when the bounded PDFium queue cannot admit work by its deadline."""

    def __init__(self, message: str = "PDF processing is busy; retry later") -> None:
        super().__init__(message)
        self.retry_after_seconds = _PDFIUM_RETRY_AFTER_SECONDS
        self.detail = {
            "code": "pdf_runtime_busy",
            "message": "PDF processing is busy; retry later.",
            "retry_after_seconds": self.retry_after_seconds,
        }


class LimitedBytesIO(BytesIO):
    def __init__(self, max_bytes: int) -> None:
        if max_bytes <= 0:
            raise ValueError("max_bytes must be positive")
        super().__init__()
        self._max_bytes = max_bytes

    def write(self, data: bytes) -> int:
        if self.tell() + len(data) > self._max_bytes:
            raise PdfOutputLimitError("PDF rendered output exceeds byte limit")
        return super().write(data)


def run_serialized_pdfium(
    operation: Callable[_Args, _Result],
    *args: _Args.args,
    **kwargs: _Args.kwargs,
) -> _Result:
    """Run one PDFium operation behind bounded process-wide admission."""

    if not _PDFIUM_RUNTIME_ADMISSION.acquire(blocking=False):
        raise PdfRuntimeBusyError()

    lock_acquired = False
    try:
        lock_acquired = _PDFIUM_RUNTIME_LOCK.acquire(
            timeout=_PDFIUM_QUEUE_WAIT_TIMEOUT_SECONDS
        )
        if not lock_acquired:
            raise PdfRuntimeBusyError()
        return operation(*args, **kwargs)
    finally:
        if lock_acquired:
            _PDFIUM_RUNTIME_LOCK.release()
        _PDFIUM_RUNTIME_ADMISSION.release()
