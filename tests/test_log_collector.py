from datetime import datetime

import pytest

from app.services.core.log_collector import (
    LogCategory,
    LogCollector,
    LogEntry,
    LogLevel,
    LogSource,
    detect_category,
)


def _entry(
    message: str,
    *,
    level: LogLevel = LogLevel.INFO,
    source: LogSource = LogSource.FRONTEND,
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


def test_disabled_collector_does_not_create_or_write_file(monkeypatch, tmp_path):
    log_file = tmp_path / "unified.log"
    monkeypatch.setattr(LogCollector, "LOG_FILE", str(log_file))
    collector = LogCollector(enabled=False)

    collector.add(_entry("frontend error", level=LogLevel.ERROR))

    assert not log_file.exists()
    assert collector.get_recent_logs(seconds=3600) == []


def test_enabled_collector_rejects_backend_entries(monkeypatch, tmp_path):
    log_file = tmp_path / "unified.log"
    monkeypatch.setattr(LogCollector, "LOG_FILE", str(log_file))
    collector = LogCollector(enabled=True)

    with pytest.raises(ValueError, match="frontend log entries only"):
        collector.add(_entry("backend entry", source="backend"))  # type: ignore[arg-type]
