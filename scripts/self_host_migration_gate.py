#!/usr/bin/env python3
"""Run the Self-host Alembic upgrade/downgrade release gate."""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time

from alembic.config import Config
from alembic.script import ScriptDirectory
from alembic.script.revision import RangeNotAncestorError, ResolutionError

if __package__:
    from .self_host_docker import ensure_docker_ready
else:
    from self_host_docker import ensure_docker_ready


POSTGRES_IMAGE = (
    "postgres:17-alpine@sha256:"
    "18cfe3ef5e6815560c98237d6216d1e5119702fb0f3894c8785dd58b8bbe5d73"
)


def run(command: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
    print("+", " ".join(command), flush=True)
    return subprocess.run(command, text=True, check=True, **kwargs)


def validate_path(from_revision: str, to_revision: str) -> None:
    config = Config(str(Path("alembic.ini").resolve()))
    scripts = ScriptDirectory.from_config(config)
    try:
        scripts.get_revision(from_revision)
        scripts.get_revision(to_revision)
        revisions = list(scripts.iterate_revisions(to_revision, from_revision))
    except (ResolutionError, RangeNotAncestorError) as exc:
        raise RuntimeError(
            f"{from_revision} is not an ancestor of {to_revision}"
        ) from exc
    if not revisions:
        raise RuntimeError("Migration gate requires at least one new revision")
    for revision in revisions:
        module = revision.module
        downgrade = getattr(module, "downgrade", None)
        if not callable(downgrade):
            raise RuntimeError(f"Migration {revision.revision} has no downgrade()")


def docker_port(container: str) -> int:
    output = run(
        ["docker", "port", container, "5432/tcp"], capture_output=True
    ).stdout.strip()
    match = re.search(r":([0-9]+)$", output.splitlines()[0] if output else "")
    if match is None:
        raise RuntimeError(f"Unable to determine PostgreSQL test port: {output}")
    return int(match.group(1))


def wait_for_postgres(container: str) -> None:
    for _ in range(60):
        result = subprocess.run(
            ["docker", "exec", container, "pg_isready", "-U", "lumora", "-d", "lumora"],
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode == 0:
            return
        time.sleep(1)
    raise RuntimeError("PostgreSQL migration-gate container did not become ready")


def assert_revision(environment: dict[str, str], expected: str) -> None:
    result = run(
        ["uv", "run", "alembic", "current"],
        env=environment,
        capture_output=True,
    )
    observed = result.stdout.strip().split()[0] if result.stdout.strip() else ""
    if observed != expected:
        raise RuntimeError(f"Alembic revision mismatch: {observed} != {expected}")


def _remove_container_and_anonymous_volumes(container: str) -> None:
    subprocess.run(
        ["docker", "rm", "-f", "--volumes", container],
        capture_output=True,
        text=True,
        check=False,
    )


def round_trip(from_revision: str, to_revision: str) -> None:
    container = f"lumora-migration-gate-{secrets.token_hex(5)}"
    password = secrets.token_urlsafe(24)
    try:
        run(
            [
                "docker",
                "run",
                "-d",
                "--name",
                container,
                "-e",
                "POSTGRES_USER=lumora",
                "-e",
                "POSTGRES_PASSWORD",
                "-e",
                "POSTGRES_DB=lumora",
                "-p",
                "127.0.0.1::5432",
                POSTGRES_IMAGE,
            ],
            # Docker inherits this one value without putting it in the command
            # printed by run() or a CalledProcessError after startup failure.
            env={**os.environ, "POSTGRES_PASSWORD": password},
            capture_output=True,
        )
        wait_for_postgres(container)
        port = docker_port(container)
        environment = os.environ.copy()
        environment["DATABASE_URL"] = (
            f"postgresql+asyncpg://lumora:{password}@127.0.0.1:{port}/lumora"
        )

        run(["uv", "run", "alembic", "upgrade", from_revision], env=environment)
        assert_revision(environment, from_revision)
        run(["uv", "run", "alembic", "upgrade", to_revision], env=environment)
        assert_revision(environment, to_revision)
        run(["uv", "run", "alembic", "downgrade", from_revision], env=environment)
        assert_revision(environment, from_revision)
        run(["uv", "run", "alembic", "upgrade", to_revision], env=environment)
        assert_revision(environment, to_revision)
    finally:
        _remove_container_and_anonymous_volumes(container)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from-revision", required=True)
    parser.add_argument("--to-revision", required=True)
    parser.add_argument("--check-only", action="store_true")
    args = parser.parse_args()
    try:
        validate_path(args.from_revision, args.to_revision)
        if not args.check_only:
            ensure_docker_ready()
            round_trip(args.from_revision, args.to_revision)
    except (RuntimeError, subprocess.CalledProcessError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    print("Self-host migration gate passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
