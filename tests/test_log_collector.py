from datetime import datetime
import logging

from app.services.core.log_collector import (
    LogCategory,
    LogCollector,
    LogCollectorHandler,
    LogEntry,
    LogLevel,
    LogSource,
    detect_category,
    setup_logging,
)


class _NoopCollector:
    def _write_to_file(self, entry):
        pass


def _entry(
    message: str,
    *,
    level: LogLevel = LogLevel.INFO,
    source: LogSource = LogSource.BACKEND,
    category: LogCategory = LogCategory.GENERAL,
    data: dict | None = None,
) -> LogEntry:
    return LogEntry(
        timestamp=datetime.now(),
        source=source,
        level=level,
        category=category,
        message=message,
        data=data,
    )


def test_log_collector_writes_and_reads_recent_logs(monkeypatch, tmp_path):
    log_file = tmp_path / "unified.log"
    monkeypatch.setattr(LogCollector, "LOG_FILE", str(log_file))

    collector = LogCollector()
    collector.add(
        _entry(
            "network request failed",
            level=LogLevel.ERROR,
            category=LogCategory.NETWORK,
            source=LogSource.FRONTEND,
            data={"stack": "line1\nline2", "code": 500},
        )
    )
    collector.add(
        _entry(
            "session started",
            level=LogLevel.INFO,
            category=LogCategory.LIFECYCLE,
            source=LogSource.BACKEND,
        )
    )

    all_logs = collector.get_recent_logs(seconds=3600)
    assert len(all_logs) >= 2
    assert any(item["message"] == "network request failed" for item in all_logs)

    only_error = collector.get_recent_logs(
        seconds=3600,
        levels=[LogLevel.ERROR],
    )
    assert len(only_error) == 1
    assert only_error[0]["level"] == "error"


def test_get_recent_errors_filters_warn_and_error(monkeypatch, tmp_path):
    log_file = tmp_path / "unified.log"
    monkeypatch.setattr(LogCollector, "LOG_FILE", str(log_file))
    collector = LogCollector()

    collector.add(_entry("warn msg", level=LogLevel.WARN))
    collector.add(_entry("error msg", level=LogLevel.ERROR))
    collector.add(_entry("info msg", level=LogLevel.INFO))

    errors = collector.get_recent_errors(seconds=3600)
    messages = [item["message"] for item in errors]
    assert "warn msg" in messages
    assert "error msg" in messages
    assert "info msg" not in messages


def test_detect_category_keyword_routing():
    assert detect_category("Session connected") == LogCategory.LIFECYCLE
    assert detect_category("STT transcript available") == LogCategory.USER_INPUT
    assert detect_category("Agent speaking now") == LogCategory.AGENT_OUTPUT
    assert detect_category("Audio buffer chunk") == LogCategory.AUDIO
    assert detect_category("Execute function tool") == LogCategory.FUNCTION_CALL
    assert detect_category("Websocket timeout") == LogCategory.NETWORK
    assert detect_category("Completely unrelated text") == LogCategory.GENERAL


def test_log_collector_handler_deduplicates_and_maps_level(monkeypatch, tmp_path):
    log_file = tmp_path / "unified.log"
    monkeypatch.setattr(LogCollector, "LOG_FILE", str(log_file))
    collector = LogCollector()
    handler = LogCollectorHandler(collector)

    captured = []

    def fake_write(entry: LogEntry):
        captured.append(entry)

    monkeypatch.setattr(collector, "_write_to_file", fake_write)

    record = logging.LogRecord(
        name="x",
        level=logging.ERROR,
        pathname=__file__,
        lineno=1,
        msg="websocket timeout",
        args=(),
        exc_info=None,
    )
    handler.emit(record)
    handler.emit(record)

    assert len(captured) == 1
    assert captured[0].level == LogLevel.ERROR
    assert captured[0].category == LogCategory.NETWORK


def test_setup_logging_is_idempotent(monkeypatch, tmp_path):
    log_file = tmp_path / "unified.log"
    monkeypatch.setattr(LogCollector, "LOG_FILE", str(log_file))
    collector = LogCollector()

    root = logging.getLogger()
    before_handlers = list(root.handlers)

    try:
        setup_logging(collector)
        setup_logging(collector)

        handlers = [h for h in root.handlers if isinstance(h, LogCollectorHandler)]
        assert len(handlers) == 1
    finally:
        root.handlers = before_handlers


def test_setup_logging_suppresses_http_client_info_logs():
    httpx_logger = logging.getLogger("httpx")
    httpcore_logger = logging.getLogger("httpcore")
    root_logger = logging.getLogger()
    original_httpx_level = httpx_logger.level
    original_httpcore_level = httpcore_logger.level
    original_handlers = list(root_logger.handlers)
    try:
        root_logger.handlers = [
            handler
            for handler in root_logger.handlers
            if not isinstance(handler, LogCollectorHandler)
        ]
        httpx_logger.setLevel(logging.INFO)
        httpcore_logger.setLevel(logging.INFO)

        setup_logging(collector=_NoopCollector())

        assert httpx_logger.getEffectiveLevel() >= logging.WARNING
        assert httpcore_logger.getEffectiveLevel() >= logging.WARNING
    finally:
        httpx_logger.setLevel(original_httpx_level)
        httpcore_logger.setLevel(original_httpcore_level)
        root_logger.handlers = original_handlers
