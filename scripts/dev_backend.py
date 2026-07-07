from __future__ import annotations

import argparse
import os
import signal
import subprocess
import sys
from pathlib import Path
from typing import Sequence

from watchfiles import Change, watch

ROOT = Path(__file__).resolve().parents[1]


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run the backend with a foreground dev watcher.")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--reload-dir", action="append", default=["app"])
    parser.add_argument("--https", action="store_true")
    return parser.parse_args(argv)


def build_backend_command(args: argparse.Namespace) -> list[str]:
    command = [
        sys.executable,
        "-m",
        "uvicorn",
        "app.main:app",
        "--host",
        args.host,
        "--port",
        str(args.port),
        "--timeout-keep-alive",
        "120",
    ]

    if args.https:
        keyfile = ROOT / "key.pem"
        certfile = ROOT / "cert.pem"
        if keyfile.exists() and certfile.exists():
            command.extend(["--ssl-keyfile", str(keyfile), "--ssl-certfile", str(certfile)])
        else:
            print(
                "WARNING: HTTPS requested but certificates (key.pem/cert.pem) not found. Starting HTTP.",
                flush=True,
            )

    return command


def start_backend(args: argparse.Namespace) -> subprocess.Popen[bytes]:
    command = build_backend_command(args)
    print("Starting backend: " + " ".join(command), flush=True)
    creationflags = 0
    if os.name == "nt":
        creationflags = subprocess.CREATE_NEW_PROCESS_GROUP
    return subprocess.Popen(command, cwd=ROOT, creationflags=creationflags)


def stop_backend(process: subprocess.Popen[bytes], graceful_timeout: float = 5.0) -> None:
    if process.poll() is not None:
        return

    if os.name == "nt":
        try:
            process.send_signal(signal.CTRL_BREAK_EVENT)
            process.wait(timeout=graceful_timeout)
            return
        except Exception:
            pass

        subprocess.run(
            ["taskkill", "/PID", str(process.pid), "/T", "/F"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        try:
            process.wait(timeout=5)
        except Exception:
            pass
        return

    process.send_signal(signal.SIGTERM)
    try:
        process.wait(timeout=graceful_timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def should_reload(change: Change, raw_path: str) -> bool:
    path = Path(raw_path)
    if "__pycache__" in path.parts:
        return False
    if path.name.startswith("."):
        return False
    if change is Change.deleted:
        return path.suffix == ".py"
    return path.is_file() and path.suffix == ".py"


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    watch_dirs = [(ROOT / path).resolve() for path in args.reload_dir]
    process = start_backend(args)

    try:
        for changes in watch(*watch_dirs, debounce=1000, yield_on_timeout=True):
            if process.poll() is not None:
                return process.returncode or 0
            if not changes:
                continue

            reload_paths = sorted(
                str(path) for change, path in changes if should_reload(change, path)
            )
            if not reload_paths:
                continue

            changed_paths = ", ".join(reload_paths[:3])
            print(f"Detected backend changes: {changed_paths}. Restarting...", flush=True)
            stop_backend(process)
            process = start_backend(args)
    except KeyboardInterrupt:
        print("Stopping backend...", flush=True)
        return 0
    finally:
        stop_backend(process)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
