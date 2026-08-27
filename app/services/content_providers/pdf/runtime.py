from __future__ import annotations

from io import BytesIO
from threading import RLock
from typing import Callable, ParamSpec, TypeVar

_Args = ParamSpec("_Args")
_Result = TypeVar("_Result")
_PDFIUM_RUNTIME_LOCK = RLock()


class PdfOutputLimitError(ValueError):
    """Raised before an encoded PDF derivative can exceed its byte budget."""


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
    """Run one PDFium operation behind the process-wide thread-safety boundary."""

    with _PDFIUM_RUNTIME_LOCK:
        return operation(*args, **kwargs)
