#!/usr/bin/env python3
"""Rehearse the packaged App image's Alembic migrations against disposable PostgreSQL."""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time

if __package__:
    from .self_host_docker import ensure_docker_ready
else:
    from self_host_docker import ensure_docker_ready


POSTGRES_IMAGE = (
    "postgres:17-alpine@sha256:"
    "84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325"
)
REHEARSAL = Path(__file__).with_name("self_host_migration_rehearsal.py")


def run(command: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
    print("+", " ".join(command), flush=True)
    return subprocess.run(command, text=True, check=True, **kwargs)


def ensure_app_image(image: str, archive: Path | None) -> None:
    def exists() -> bool:
        return (
            subprocess.run(
                ["docker", "image", "inspect", image], capture_output=True, check=False
            ).returncode
            == 0
        )

    if exists():
        return
    if archive is not None:
        run(["docker", "image", "load", "--input", str(archive)])
        if exists():
            return
    raise RuntimeError(
        f"App image {image} is not available locally. Load the exact image or supply its image archive."
    )


def wait_for_postgres(container: str) -> None:
    for _ in range(60):
        result = subprocess.run(
            [
                "docker",
                "exec",
                container,
                "pg_isready",
                "-h",
                "127.0.0.1",
                "-U",
                "noquitlingo",
                "-d",
                "noquitlingo",
            ],
            capture_output=True,
            check=False,
        )
        if result.returncode == 0:
            return
        time.sleep(1)
    raise RuntimeError("PostgreSQL migration-gate container did not become ready")


def _remove_container_and_anonymous_volumes(container: str) -> None:
    subprocess.run(
        ["docker", "rm", "-f", "--volumes", container],
        capture_output=True,
        text=True,
        check=False,
    )


def _run_in_app(
    image: str,
    from_revision: str,
    to_revision: str,
    *,
    container: str | None = None,
    password: str | None = None,
) -> None:
    # The App either has no network or shares only the test database's loopback.
    # Send the worker over stdin, not through a Windows host bind mount.
    network = f"container:{container}" if container else "none"
    command = ["docker", "run", "--rm", "--pull=never", "-i", "--network", network]
    if container:
        command.extend(["--env", "DATABASE_URL"])
    command.extend(["--entrypoint", "python", image, "-", from_revision, to_revision])
    env = None
    if container:
        env = {
            **os.environ,
            "DATABASE_URL": f"postgresql+asyncpg://noquitlingo:{password}@127.0.0.1:5432/noquitlingo",
        }
    else:
        command.append("--check-only")
    run(command, input=REHEARSAL.read_text(encoding="utf-8"), env=env)


def round_trip(image: str, from_revision: str, to_revision: str) -> None:
    container = f"noquitlingo-migration-gate-{secrets.token_hex(5)}"
    password = secrets.token_urlsafe(24)
    try:
        run(
            [
                "docker",
                "run",
                "-d",
                "--network",
                "none",
                "--name",
                container,
                "-e",
                "POSTGRES_USER=noquitlingo",
                "-e",
                "POSTGRES_PASSWORD",
                "-e",
                "POSTGRES_DB=noquitlingo",
                POSTGRES_IMAGE,
            ],
            # Pass the password by environment only, never in a logged command.
            env={**os.environ, "POSTGRES_PASSWORD": password},
            capture_output=True,
        )
        wait_for_postgres(container)
        _run_in_app(
            image, from_revision, to_revision, container=container, password=password
        )
    finally:
        _remove_container_and_anonymous_volumes(container)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--app-image", required=True, help="Exact local candidate App image ID"
    )
    parser.add_argument(
        "--image-archive",
        type=Path,
        help="Load this archive if the candidate image is missing",
    )
    parser.add_argument("--from-revision", required=True)
    parser.add_argument("--to-revision", required=True)
    parser.add_argument(
        "--check-only",
        action="store_true",
        help="Check the image's migration graph without starting PostgreSQL",
    )
    args = parser.parse_args()
    try:
        ensure_docker_ready()
        ensure_app_image(args.app_image, args.image_archive)
        if args.check_only:
            _run_in_app(args.app_image, args.from_revision, args.to_revision)
        else:
            round_trip(args.app_image, args.from_revision, args.to_revision)
    except (OSError, RuntimeError, subprocess.CalledProcessError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    print("Self-host migration gate passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
