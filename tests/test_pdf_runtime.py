from concurrent.futures import ThreadPoolExecutor
import threading

import pytest

from app.services.content_providers.pdf import runtime


def _install_runtime_gate(monkeypatch, *, admitted: int, timeout: float = 0.02):
    monkeypatch.setattr(
        runtime,
        "_PDFIUM_RUNTIME_ADMISSION",
        threading.BoundedSemaphore(admitted),
    )
    monkeypatch.setattr(runtime, "_PDFIUM_RUNTIME_LOCK", threading.RLock())
    monkeypatch.setattr(runtime, "_PDFIUM_QUEUE_WAIT_TIMEOUT_SECONDS", timeout)


def test_pdfium_runtime_rejects_work_when_admission_is_full(monkeypatch):
    _install_runtime_gate(monkeypatch, admitted=1)
    started = threading.Event()
    release = threading.Event()

    def blocking_operation():
        started.set()
        assert release.wait(timeout=2)
        return "done"

    with ThreadPoolExecutor(max_workers=1) as executor:
        future = executor.submit(runtime.run_serialized_pdfium, blocking_operation)
        assert started.wait(timeout=2)
        with pytest.raises(runtime.PdfRuntimeBusyError) as exc:
            runtime.run_serialized_pdfium(lambda: None)
        release.set()
        assert future.result(timeout=2) == "done"

    assert exc.value.detail["code"] == "pdf_runtime_busy"
    assert exc.value.retry_after_seconds >= 1


def test_pdfium_runtime_applies_a_finite_queue_deadline(monkeypatch):
    _install_runtime_gate(monkeypatch, admitted=2, timeout=0.01)
    started = threading.Event()
    release = threading.Event()

    def blocking_operation():
        started.set()
        assert release.wait(timeout=2)

    with ThreadPoolExecutor(max_workers=1) as executor:
        future = executor.submit(runtime.run_serialized_pdfium, blocking_operation)
        assert started.wait(timeout=2)
        with pytest.raises(runtime.PdfRuntimeBusyError):
            runtime.run_serialized_pdfium(lambda: None)
        release.set()
        future.result(timeout=2)
