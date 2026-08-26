from __future__ import annotations

import os


def current_process_id() -> int:
    """Return the worker PID through a spawn-safe importable callable."""

    return os.getpid()
