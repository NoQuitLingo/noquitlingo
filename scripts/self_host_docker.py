#!/usr/bin/env python3
"""Ensure a Linux Docker engine is ready, starting installed Docker Desktop if safe."""

from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
import time


DEFAULT_STARTUP_TIMEOUT = 120.0
QUERY_TIMEOUT = 5.0
POLL_INTERVAL = 2.0


class DockerReadinessError(RuntimeError):
    """Docker is unavailable or cannot safely be started automatically."""


def _run_docker(
    arguments: list[str], deadline: float
) -> subprocess.CompletedProcess[str]:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise DockerReadinessError(
            "Docker readiness deadline exceeded; open Docker Desktop and retry."
        )
    command = ["docker", *arguments]
    try:
        return subprocess.run(
            command,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=min(QUERY_TIMEOUT, remaining),
            check=False,
        )
    except FileNotFoundError as exc:
        raise DockerReadinessError(
            "Docker CLI is not on PATH. Install/configure Docker Desktop separately."
        ) from exc
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(
            command, 1, "", "Docker CLI query timed out."
        )
    except OSError as exc:
        raise DockerReadinessError(
            "Could not execute Docker CLI; check its path and permissions."
        ) from exc


def _diagnostic(result: subprocess.CompletedProcess[str]) -> str:
    message = (
        result.stderr
        or result.stdout
        or f"Docker exited with code {result.returncode}."
    ).strip()
    # A configured proxy/endpoint can include URL userinfo. Never print it.
    return re.sub(r"(?i)([a-z][a-z0-9+.-]*://)[^/\s]*@", r"\1<redacted>@", message)[
        -1000:
    ]


def _linux_engine_ready(deadline: float) -> tuple[bool, str]:
    result = _run_docker(["info", "--format", "{{.OSType}}"], deadline)
    if result.returncode != 0:
        return False, _diagnostic(result)
    if result.stdout.strip().lower() != "linux":
        raise DockerReadinessError(
            "The selected Docker engine is not using Linux containers. "
            "Select Linux containers manually; no Docker settings were changed."
        )
    return True, ""


def _selected_endpoint(deadline: float) -> str:
    # DOCKER_CONTEXT takes precedence over DOCKER_HOST in Docker's CLI.
    if os.environ.get("DOCKER_HOST") and not os.environ.get("DOCKER_CONTEXT"):
        return os.environ["DOCKER_HOST"]
    result = _run_docker(
        ["context", "inspect", "--format", "{{json .Endpoints.docker.Host}}"],
        deadline,
    )
    if result.returncode != 0:
        raise DockerReadinessError(
            f"Cannot inspect the selected Docker context: {_diagnostic(result)}"
        )
    try:
        endpoint = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise DockerReadinessError(
            "Docker context did not report a valid engine endpoint."
        ) from exc
    if not isinstance(endpoint, str):
        raise DockerReadinessError(
            "Docker context did not identify an engine endpoint."
        )
    return endpoint


def _is_desktop_endpoint(endpoint: str) -> bool:
    if endpoint.lower() in {
        "npipe:////./pipe/dockerdesktoplinuxengine",
        "npipe:////./pipe/docker_engine",
    }:
        return platform.system() == "Windows"
    if platform.system() in {"Darwin", "Linux"} and endpoint.startswith("unix:///"):
        return endpoint.endswith(
            ("/.docker/run/docker.sock", "/.docker/desktop/docker.sock")
        ) or (
            platform.system() == "Darwin" and endpoint == "unix:///var/run/docker.sock"
        )
    return False


def _start_desktop(deadline: float) -> None:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise DockerReadinessError(
            "Docker readiness deadline exceeded before Desktop could start."
        )
    system = platform.system()
    print("Starting installed Docker Desktop...", flush=True)
    if system == "Windows":
        candidates = [
            Path(os.environ.get("ProgramFiles", "C:/Program Files"))
            / "Docker"
            / "Docker"
            / "Docker Desktop.exe",
        ]
        if local_app_data := os.environ.get("LOCALAPPDATA"):
            candidates.append(
                Path(local_app_data)
                / "Programs"
                / "DockerDesktop"
                / "Docker Desktop.exe"
            )
        application = next((path for path in candidates if path.is_file()), None)
        if application is None:
            raise DockerReadinessError(
                "Installed Docker Desktop was not found in its standard locations. "
                "Start it manually and retry; no software was installed."
            )
        try:
            os.startfile(str(application))
        except OSError as exc:
            raise DockerReadinessError(
                "Could not launch Docker Desktop; start it manually and retry."
            ) from exc
        return
    if system == "Darwin":
        try:
            result = subprocess.run(
                ["open", "-a", "Docker"],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=min(QUERY_TIMEOUT, remaining),
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise DockerReadinessError(
                "Could not launch Docker Desktop; start it manually and retry."
            ) from exc
    elif system == "Linux":
        result = _run_docker(["desktop", "start", "--detach"], deadline)
    else:
        raise DockerReadinessError(
            "Automatic Docker Desktop startup is unsupported on this host; start Docker manually."
        )
    if result.returncode != 0:
        raise DockerReadinessError(
            f"Could not start Docker Desktop: {_diagnostic(result)}"
        )


def ensure_docker_ready(*, timeout_seconds: float = DEFAULT_STARTUP_TIMEOUT) -> None:
    """Keep the selected context; start only a local Desktop-owned endpoint."""
    if not math.isfinite(timeout_seconds) or timeout_seconds <= 0:
        raise DockerReadinessError(
            "Docker startup timeout must be a finite positive number."
        )
    deadline = time.monotonic() + timeout_seconds
    ready, detail = _linux_engine_ready(deadline)
    if ready:
        return
    if not _is_desktop_endpoint(_selected_endpoint(deadline)):
        raise DockerReadinessError(
            "The selected Docker endpoint is unavailable and is not a local Docker Desktop engine. "
            "Start that engine manually; the Docker context was not changed."
        )
    _start_desktop(deadline)
    print(
        f"Waiting for the Linux Docker engine (up to {timeout_seconds:g}s total)...",
        flush=True,
    )
    while time.monotonic() < deadline:
        ready, detail = _linux_engine_ready(deadline)
        if ready:
            return
        remaining = deadline - time.monotonic()
        if remaining > 0:
            time.sleep(min(POLL_INTERVAL, remaining))
    raise DockerReadinessError(
        f"Docker Desktop did not provide a Linux engine within {timeout_seconds:g}s. "
        "Open Docker Desktop and resolve any startup/WSL prompts, then retry. "
        f"Last Docker error: {detail}"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--timeout-seconds", type=float, default=DEFAULT_STARTUP_TIMEOUT
    )
    args = parser.parse_args()
    try:
        ensure_docker_ready(timeout_seconds=args.timeout_seconds)
    except (DockerReadinessError, OSError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    print("Local Linux Docker engine is ready.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
