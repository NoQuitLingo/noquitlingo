"""Development-only frontend log bridge.

The backend uses standard structured logging through ``observability.py``.
This module exists solely to make browser logs visible in local development and
to persist those frontend entries in ``logs/unified.log`` for the current dev
session. Production must never enable this collector.
"""

from dataclasses import dataclass
from enum import Enum
from datetime import datetime
import logging
import threading
from typing import Optional

from app.config import settings


class LogSource(str, Enum):
    """Source of the log entry"""

    FRONTEND = "frontend"


class LogLevel(str, Enum):
    """Log severity level"""

    DEBUG = "debug"
    INFO = "info"
    WARN = "warn"
    ERROR = "error"


class LogCategory(str, Enum):
    """
    Generic log categories - NOT vendor-specific.
    These categories are designed to work across any voice/AI provider.
    """

    GENERAL = "general"  # Default category
    USER_INPUT = "user_input"  # User speech/text input, STT results
    AGENT_OUTPUT = "agent_output"  # AI/Agent responses, TTS
    AUDIO = "audio"  # Audio processing, chunks, encoding
    NETWORK = "network"  # API calls, WebSocket, latency
    FUNCTION_CALL = "function_call"  # Tool/function calls
    LIFECYCLE = "lifecycle"  # Connect/disconnect/init/cleanup


# ANSI color codes for terminal output
class Colors:
    RESET = "\033[0m"
    WHITE = "\033[38;5;231m"  # Default
    BLUE = "\033[38;5;116m"  # User input
    GREEN = "\033[38;5;114m"  # Agent output
    VIOLET = "\033[38;5;183m"  # Function calls
    CYAN = "\033[38;5;81m"  # Audio
    YELLOW = "\033[38;5;186m"  # Network/latency
    RED = "\033[38;5;203m"  # Errors
    DIM = "\033[2m"  # Dim for timestamps


# Category to color mapping
CATEGORY_COLORS = {
    LogCategory.GENERAL: Colors.WHITE,
    LogCategory.USER_INPUT: Colors.BLUE,
    LogCategory.AGENT_OUTPUT: Colors.GREEN,
    LogCategory.FUNCTION_CALL: Colors.VIOLET,
    LogCategory.AUDIO: Colors.CYAN,
    LogCategory.NETWORK: Colors.YELLOW,
    LogCategory.LIFECYCLE: Colors.WHITE,
}


@dataclass
class LogEntry:
    """A single log entry"""

    timestamp: datetime
    source: LogSource
    level: LogLevel
    category: LogCategory
    message: str
    data: Optional[dict] = None


class LogCollector:
    """
    Development-only frontend file collector with color-coded terminal output.

    Features:
    - Collects frontend logs received by the local ``/api/logs`` bridge
    - Color-coded terminal output for easy visual debugging
    - File-based logging (logs/unified.log) - cleared on each server restart
    """

    # Log file path (relative to project root)
    LOG_FILE = "logs/unified.log"

    def __init__(self, *, enabled: bool = True):
        self.enabled = bool(enabled)
        self._file_lock = threading.RLock()
        if self.enabled:
            self._init_log_file()

    def _init_log_file(self) -> None:
        """Initialize log file - create directory and clear existing file on startup"""
        from pathlib import Path

        # Ensure logs directory exists
        log_dir = Path(self.LOG_FILE).parent
        log_dir.mkdir(exist_ok=True)

        # Clear log file on startup (new session)
        with open(self.LOG_FILE, "w", encoding="utf-8") as f:
            startup_msg = (
                f"=== Log session started at {datetime.now().isoformat()} ===\n"
            )
            f.write(startup_msg)

        logger.info(f"[LogCollector] Log file initialized: {self.LOG_FILE}")

    def _write_to_file(self, entry: LogEntry) -> None:
        """Write log entry to file (plain text, no colors)"""
        with self._file_lock:
            try:
                # Format: TIMESTAMP [SOURCE] [LEVEL] [CATEGORY] MESSAGE
                ts = entry.timestamp.strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
                src = entry.source.value.upper()[:2]  # FE
                lvl = entry.level.value.upper()[:4]  # INFO, WARN, ERRO, DEBU
                cat = entry.category.value[:8]  # First 8 chars

                line = f"{ts} [{src}] [{lvl}] [{cat}] {entry.message}\n"

                # Append data if present
                if entry.data:
                    stack = entry.data.get("stack")
                    if stack:
                        # Write full stack without truncation
                        line += f"  STACK:\n{stack}\n"
                    other = {k: v for k, v in entry.data.items() if k != "stack"}
                    if other:
                        line += f"  DATA: {other}\n"

                with open(self.LOG_FILE, "a", encoding="utf-8") as f:
                    f.write(line)
            except Exception as e:
                # Don't crash on file write errors
                logger.info(f"[LogCollector] File write error: {e}")

    def add(self, entry: LogEntry) -> None:
        """Add one frontend entry when the development bridge is enabled."""
        if not self.enabled:
            return
        if entry.source is not LogSource.FRONTEND:
            raise ValueError("unified.log accepts frontend log entries only")
        self._print_colored(entry)
        self._write_to_file(entry)

    def _print_colored(self, entry: LogEntry) -> None:
        """Print log entry to terminal with color coding"""
        # Determine color based on level (errors override category color)
        if entry.level == LogLevel.ERROR:
            color = Colors.RED
        elif entry.level == LogLevel.WARN:
            color = Colors.YELLOW
        else:
            color = CATEGORY_COLORS.get(entry.category, Colors.WHITE)

        # Format timestamp
        ts = entry.timestamp.strftime("%H:%M:%S.%f")[:-3]

        # Format source tag
        src_tag = "FE"

        # Format category tag (abbreviated)
        cat_abbrev = {
            LogCategory.GENERAL: "GEN",
            LogCategory.USER_INPUT: "USR",
            LogCategory.AGENT_OUTPUT: "AGT",
            LogCategory.AUDIO: "AUD",
            LogCategory.NETWORK: "NET",
            LogCategory.FUNCTION_CALL: "FNC",
            LogCategory.LIFECYCLE: "LIF",
        }
        cat_tag = cat_abbrev.get(entry.category, "???")

        # Build and print the log line
        prefix = f"{Colors.DIM}{ts}{Colors.RESET} [{src_tag}] [{cat_tag}]"
        logger.info(f"{prefix} {color}{entry.message}{Colors.RESET}")

        # Print data if present (indented)
        if entry.data:
            # Handle stack traces specially
            stack = entry.data.get("stack")
            if stack:
                logger.info(f"{Colors.DIM}  Stack:{Colors.RESET}")
                # Show more lines for errors
                max_lines = 10 if entry.level == LogLevel.ERROR else 5
                stack_lines = stack.split("\n")
                for line in stack_lines[:max_lines]:
                    if line.strip():
                        logger.info(f"{Colors.DIM}    {line}{Colors.RESET}")
                if len(stack_lines) > max_lines:
                    logger.info(
                        f"{Colors.DIM}    ... ({len(stack_lines) - max_lines} more lines in unified.log){Colors.RESET}"
                    )

            # Print other data
            other_data = {k: v for k, v in entry.data.items() if k != "stack"}
            if other_data:
                logger.info(f"{Colors.DIM}  Data: {other_data}{Colors.RESET}")

    def get_recent_logs(
        self,
        seconds: int = 60,
        levels: list[LogLevel] = None,
        sources: list[LogSource] = None,
    ) -> list[dict]:
        """
        Get recent log entries from the log file.

        Args:
            seconds: Time window in seconds (default: 60)
            levels: Filter by log levels (default: all levels)
            sources: Filter by log sources (default: all sources)

        Returns:
            List of log entries as dictionaries
        """
        import re
        from pathlib import Path

        results = []
        cutoff_time = datetime.now().timestamp() - seconds

        log_path = Path(self.LOG_FILE)
        if not log_path.exists():
            return results

        # Parse log file format: TIMESTAMP [SOURCE] [LEVEL] [CATEGORY] MESSAGE
        # Example: 2026-01-09 22:00:00.123 [FE] [ERRO] [general ] Error message
        log_pattern = re.compile(
            r"^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}) "
            r"\[(\w{2})\] \[(\w{4})\] \[(\w+)\s*\] (.+)$"
        )

        level_map = {
            "DEBU": LogLevel.DEBUG,
            "INFO": LogLevel.INFO,
            "WARN": LogLevel.WARN,
            "ERRO": LogLevel.ERROR,
        }

        source_map = {
            "FE": LogSource.FRONTEND,
        }

        try:
            with open(self.LOG_FILE, "r", encoding="utf-8") as f:
                current_entry = None
                current_data_lines = []

                for line in f:
                    match = log_pattern.match(line.strip())

                    if match:
                        # Save previous entry if exists
                        if current_entry:
                            if current_data_lines:
                                current_entry["data"] = "\n".join(current_data_lines)
                            results.append(current_entry)

                        # Parse new entry
                        ts_str, src_code, lvl_code, cat, msg = match.groups()

                        try:
                            ts = datetime.strptime(ts_str, "%Y-%m-%d %H:%M:%S.%f")
                        except ValueError:
                            continue

                        # Skip if outside time window
                        if ts.timestamp() < cutoff_time:
                            current_entry = None
                            current_data_lines = []
                            continue

                        level = level_map.get(lvl_code, LogLevel.INFO)
                        source = source_map.get(src_code, LogSource.FRONTEND)

                        # Apply filters
                        if levels and level not in levels:
                            current_entry = None
                            current_data_lines = []
                            continue

                        if sources and source not in sources:
                            current_entry = None
                            current_data_lines = []
                            continue

                        current_entry = {
                            "timestamp": ts.isoformat(),
                            "source": source.value,
                            "level": level.value,
                            "category": cat.strip(),
                            "message": msg,
                        }
                        current_data_lines = []

                    elif current_entry and line.strip():
                        # Continuation line (stack trace or data)
                        current_data_lines.append(line.rstrip())

                # Don't forget the last entry
                if current_entry:
                    if current_data_lines:
                        current_entry["data"] = "\n".join(current_data_lines)
                    results.append(current_entry)

        except Exception as e:
            logger.info(f"[LogCollector] Error reading log file: {e}")

        return results

    def get_recent_errors(self, seconds: int = 60) -> list[dict]:
        """
        Get recent error and warning logs from the log file.

        Args:
            seconds: Time window in seconds (default: 60)

        Returns:
            List of error/warning log entries as dictionaries
        """
        return self.get_recent_logs(
            seconds=seconds, levels=[LogLevel.ERROR, LogLevel.WARN]
        )


def detect_category(message: str, data: Optional[dict] = None) -> LogCategory:
    """
    Detect log category from message content.
    Uses generic patterns that work across any vendor.
    """
    msg_lower = message.lower()

    # Lifecycle events
    if any(
        kw in msg_lower
        for kw in [
            "connected",
            "disconnected",
            "initialized",
            "closed",
            "started",
            "stopped",
            "ready",
            "session",
        ]
    ):
        return LogCategory.LIFECYCLE

    # User input (STT, transcripts)
    if any(
        kw in msg_lower
        for kw in [
            "transcript",
            "user said",
            "user input",
            "speech-to-text",
            "stt",
            "recognition",
            "user:",
        ]
    ):
        return LogCategory.USER_INPUT

    # Agent output (TTS, responses)
    if any(
        kw in msg_lower
        for kw in [
            "agent",
            "assistant",
            "response",
            "text-to-speech",
            "tts",
            "speaking",
            "agent:",
        ]
    ):
        return LogCategory.AGENT_OUTPUT

    # Audio processing
    if any(
        kw in msg_lower
        for kw in [
            "audio",
            "playback",
            "chunk",
            "sample rate",
            "buffer",
            "pcm",
            "mp3",
            "wav",
            "encoding",
        ]
    ):
        return LogCategory.AUDIO

    # Function/tool calls
    if any(
        kw in msg_lower for kw in ["function", "tool", "calling", "invoke", "execute"]
    ):
        return LogCategory.FUNCTION_CALL

    # Network/API
    if any(
        kw in msg_lower
        for kw in [
            "websocket",
            "api",
            "fetch",
            "request",
            "response",
            "latency",
            "timeout",
            "error",
        ]
    ):
        return LogCategory.NETWORK

    return LogCategory.GENERAL


logger = logging.getLogger(__name__)


# Import-time configuration is intentional: Settings reads the process env before
# the app is created. With DEBUG false this object performs no filesystem writes.
log_collector = LogCollector(enabled=settings.DEBUG)
