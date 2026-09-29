"""Owned ASR logs retain stable diagnostics, not content, native paths or providers."""

import logging
from pathlib import Path
import sys
from types import SimpleNamespace

import pytest

from app.config import settings
from app.services.core.observability import (
    _install_log_record_factory,
    StructuredJsonFormatter,
)
from app.services.transcription import AudioInput, TranscriptionError
from app.services.transcription import aligned_asr_engine as aligned
from app.services.transcription import faster_whisper_engine as whisper
from app.services.transcription import remote, sensevoice, utils

PRIVATE = "synthetic-private-provider-output"


@pytest.fixture(autouse=True)
def production_logs(caplog):
    original = logging.getLogRecordFactory()
    _install_log_record_factory()
    caplog.set_level(logging.DEBUG, logger="app.services.transcription")
    try:
        yield
    finally:
        logging.setLogRecordFactory(original)


def assert_safe(caplog, *private):
    records = [
        r for r in caplog.records if r.name.startswith("app.services.transcription")
    ]
    assert records
    wire = "\n".join(StructuredJsonFormatter().format(r) for r in records)
    for value in (PRIVATE, *map(str, private)):
        assert value not in caplog.text
        assert value not in wire
    assert all(r.exc_info is None for r in records)


def failed(*_args, **_kwargs):
    raise RuntimeError(PRIVATE)


def test_aligned_failure_and_teardown_diagnostics_never_capture_active_provider_exception(
    monkeypatch, caplog
):
    engine = aligned.AlignedAsrEngine("qwen3_asr")
    try:
        failed()
    except RuntimeError as error:
        engine._log_failure("recognition", error)
    monkeypatch.setattr(aligned, "_release_cuda_memory", lambda: None)
    assert aligned._close_component(SimpleNamespace(close=failed)) is False
    assert_safe(caplog)
    assert {r.event for r in caplog.records if hasattr(r, "event")} >= {
        "transcription.aligned.failed",
        "transcription.aligned.model_teardown_failed",
    }


def test_whisper_decoder_and_unavailable_tool_diagnostics_do_not_emit_paths(
    monkeypatch, caplog, tmp_path
):
    private = tmp_path / PRIVATE
    monkeypatch.setattr(settings, "TRANSCRIPTION_FFMPEG_PATH", str(private))
    monkeypatch.setattr(whisper.shutil, "which", lambda *_: None)
    assert whisper._resolve_ffmpeg_executable() is None
    monkeypatch.setitem(
        sys.modules,
        "av",
        SimpleNamespace(open=failed, error=SimpleNamespace(FFmpegError=RuntimeError)),
    )
    assert whisper._pyav_reports_decode_errors(private)
    assert_safe(caplog, private)


def test_sensevoice_never_logs_raw_timed_text_in_debug_or_provider_failure(caplog):
    engine = sensevoice.SenseVoiceEngine()
    engine._model = SimpleNamespace(generate=lambda **_: [{"text": PRIVATE}])
    engine._parse_fun_asr_nano_result = lambda result: result
    assert engine._transcribe_fun_asr_nano(Path(PRIVATE)) == [{"text": PRIVATE}]
    engine._model = SimpleNamespace(generate=failed)
    with pytest.raises(TranscriptionError):
        engine._transcribe_fun_asr_nano(Path(PRIVATE))
    assert_safe(caplog)


@pytest.mark.parametrize("kind", ["file", "url"])
def test_remote_adapter_start_logs_only_input_kind(monkeypatch, tmp_path, caplog, kind):
    path = tmp_path / (PRIVATE + ".wav")
    path.write_bytes(b"synthetic-input")
    provider = "https://provider.invalid/" + PRIVATE
    source = (
        AudioInput.from_file(path)
        if kind == "file"
        else AudioInput.from_url("https://recording.invalid/" + PRIVATE)
    )
    monkeypatch.setattr(remote.httpx, "Client", failed)
    with pytest.raises(TranscriptionError):
        remote.RemoteTranscriptionEngine(provider).transcribe(source)
    assert_safe(caplog, path, provider)
    assert caplog.records[-1].diagnostic_fields == {"input_kind": kind}


def test_chunk_cleanup_failure_keeps_safe_diagnostics_only(
    monkeypatch, tmp_path, caplog
):
    path = tmp_path / (PRIVATE + ".wav")
    path.write_bytes(b"synthetic-input")
    unlink = Path.unlink

    def failed_unlink(target, *args, **kwargs):
        if target == path:
            failed()
        return unlink(target, *args, **kwargs)

    monkeypatch.setattr(Path, "unlink", failed_unlink)
    utils.cleanup_chunks([(path, 0.0, 1.0)])
    assert_safe(caplog, path)
