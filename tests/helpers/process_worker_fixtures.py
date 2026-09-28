from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import time


def current_process_id() -> int:
    """Return the worker PID through a spawn-safe importable callable."""

    return os.getpid()


def run_native_descendants(pid_path: str, mode: str) -> str:
    """Spawn real native child/grandchild processes, deliberately not reaped here."""
    import psutil

    # Exercise native inheritance, not Windows Store App Execution Alias broker
    # delegation. The latter can launch outside OS Job ownership entirely.
    native_python = psutil.Process().exe()
    child_code = """
import json, os, pathlib, subprocess, sys, time
child = subprocess.Popen([sys.argv[3], "-c", "import time; time.sleep(120)"])
pathlib.Path(sys.argv[1]).write_text(json.dumps([os.getpid(), child.pid]))
if sys.argv[2] == "rss":
    payload = bytearray(512 * 1024 * 1024)
time.sleep(120)
"""
    subprocess.Popen([native_python, "-c", child_code, pid_path, mode, native_python])
    deadline = time.monotonic() + 15
    while not Path(pid_path).exists():
        if time.monotonic() > deadline:
            raise RuntimeError("native fixture did not start")
        time.sleep(0.01)
    # Wait for the complete marker rather than its initial filesystem creation.
    while True:
        try:
            json.loads(Path(pid_path).read_text())
            break
        except json.JSONDecodeError:
            time.sleep(0.01)
    if mode == "result":
        return "complete"
    if mode == "error":
        raise RuntimeError("owned worker error")
    if mode == "exit":
        os._exit(23)
    time.sleep(120)
    return "unexpected"
