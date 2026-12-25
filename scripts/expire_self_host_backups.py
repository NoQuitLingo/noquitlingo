"""Expire a self-host pgBackRest repository from a trusted operator machine.

Cleanup credentials and the passphrase stay in a private, read-only local mount.
SSH only exchanges a reservation token and one-way repository fingerprints.
Default operation is a native pgBackRest dry run; --yes permits expiration.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path, PurePosixPath
import re
import secrets
import shlex
import stat
import subprocess

ADAPTER = Path(__file__).resolve().parents[1] / "deploy/self-host/scripts/pgbackrest.py"
CONFIG = "/etc/lumora-pgbackrest/pgbackrest.conf"


class CleanupError(Exception):
    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


def invoke(arguments: list[str], *, timeout: int = 60) -> str:
    """Never expose native/SSH output, which may contain provider secrets."""
    try:
        result = subprocess.run(
            arguments,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        )
    except (OSError, subprocess.TimeoutExpired):
        raise CleanupError("cleanup.command_unavailable_or_timed_out") from None
    if result.returncode:
        raise CleanupError("cleanup.command_failed")
    return result.stdout


def remote(args: argparse.Namespace, *arguments: str) -> str:
    command = [
        "env",
        f"NOQUITLINGO_ROOT={args.root}",
        "/usr/local/bin/noquitlingo",
        "pgbackrest",
        *arguments,
    ]
    if args.sudo:
        command = ["sudo", "-n", *command]
    return invoke(
        [
            "ssh",
            "-T",
            "-o",
            "BatchMode=yes",
            "-o",
            "StrictHostKeyChecking=yes",
            "-o",
            "ConnectTimeout=10",
            "-p",
            str(args.port),
            "--",
            args.host,
            shlex.join(command),
        ],
        timeout=90,
    )


def require_local_docker() -> None:
    # A remote Docker context would run cleanup elsewhere and bind that host's
    # files, violating the off-host credential boundary.
    endpoint = os.environ.get("DOCKER_HOST", "")
    if os.environ.get("DOCKER_CONTEXT") or not endpoint:
        endpoint = invoke(
            ["docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}"]
        ).strip()
    if not endpoint.startswith(("unix://", "npipe://")):
        raise CleanupError("cleanup.local_docker_required")
    if invoke(["docker", "info", "--format", "{{.OSType}}"]).strip() != "linux":
        raise CleanupError("cleanup.linux_docker_required")


def validate_context(context: dict) -> None:
    repository = context["repository"]
    if (
        not re.fullmatch(r"sha256:[0-9a-f]{64}", context["image_id"])
        or not all(
            re.fullmatch(r"[0-9a-f]{64}", repository[key])
            for key in ("repository_fingerprint", "credential_fingerprint")
        )
        or repository["auto_expire"] is not False
        or type(repository["retention_days"]) is not int
        or not 1 <= repository["retention_days"] <= 365
    ):
        raise CleanupError("cleanup.invalid_reservation_context")


def container_command(args: argparse.Namespace, context: dict, name: str) -> list[str]:
    repository = context["repository"]
    command = [
        "docker",
        "run",
        "--name",
        name,
        "--pull=never",
        "--read-only",
        "--user",
        "0:0",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--tmpfs",
        "/var/lib/lumora-pgbackrest:rw,noexec,nosuid,size=16m,mode=0700",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,size=16m,mode=0700",
        "--mount",
        f"type=bind,src={args.config.resolve()},dst={CONFIG},readonly",
        "--mount",
        f"type=bind,src={ADAPTER},dst=/runtime/pgbackrest.py,readonly",
        "--entrypoint",
        "python3",
        context["image_id"],
        "/runtime/pgbackrest.py",
        "expire",
        "--expected-repository",
        repository["repository_fingerprint"],
        "--writer-credential",
        repository["credential_fingerprint"],
    ]
    if not args.yes:
        command.append("--dry-run")
    return command


def cleanup(args: argparse.Namespace) -> tuple[dict, int]:
    token = secrets.token_hex(32)
    name = f"noquitlingo-pgbackrest-expire-{token[:16]}"
    reserved = False
    worker_started = False
    worker_removed = False
    released = False
    error_code = None
    result = None
    try:
        if not args.config.is_file() or not ADAPTER.is_file():
            raise CleanupError("cleanup.configuration_or_adapter_missing")
        if os.name != "nt" and stat.S_IMODE(args.config.stat().st_mode) & 0o077:
            raise CleanupError("cleanup.configuration_must_be_private")
        require_local_docker()
        raw_context = remote(args, "cleanup-begin", "--token", token)
        reserved = True
        context = json.loads(raw_context)
        validate_context(context)
        identity = invoke(
            ["docker", "image", "inspect", "--format", "{{.Id}}", context["image_id"]]
        ).strip()
        if identity != context["image_id"]:
            raise CleanupError("cleanup.tool_image_mismatch")
        worker_started = True
        output = invoke(
            container_command(args, context, name), timeout=args.timeout_seconds
        )
        result = json.loads(output)
        if result.get("status") != ("expired" if args.yes else "dry_run"):
            raise CleanupError("cleanup.invalid_tool_result")
    except (
        CleanupError,
        OSError,
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
        KeyboardInterrupt,
    ) as error:
        error_code = getattr(error, "code", "cleanup.operation_interrupted_or_invalid")
    finally:
        if worker_started:
            try:
                # Killing the Docker client is not proof its container stopped.
                # A successful daemon removal is required before releasing the
                # persistent production reservation, even after native failure.
                invoke(["docker", "rm", "--force", name])
                worker_removed = True
            except (CleanupError, KeyboardInterrupt):
                error_code = "cleanup.worker_stop_unconfirmed"
        if reserved and (not worker_started or worker_removed):
            try:
                reply = json.loads(
                    remote(
                        args,
                        "cleanup-end",
                        "--token",
                        token,
                        "--worker-stopped",
                        "--yes",
                    )
                )
                if reply.get("status") != "released":
                    raise CleanupError("cleanup.reservation_release_unconfirmed")
                released = True
            except (
                CleanupError,
                ValueError,
                TypeError,
                AttributeError,
                KeyboardInterrupt,
            ):
                error_code = "cleanup.reservation_release_unconfirmed"
    if error_code:
        return {
            "status": "failed",
            "error_code": error_code,
            "reservation_token": token,
            "container": name,
            "reservation_released": released,
            "recovery": (
                "If a reservation remains, verify the named off-host container has "
                "stopped before running noquitlingo pgbackrest cleanup-end --token "
                f"{token} --worker-stopped --yes on the production host."
            ),
        }, 1
    return {**result, "reservation_released": released}, 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, help="SSH host or user@host")
    parser.add_argument("--port", type=int, default=22)
    parser.add_argument("--root", default="/opt/noquitlingo")
    parser.add_argument("--sudo", action="store_true", help="Use noninteractive sudo")
    parser.add_argument(
        "--config", type=Path, required=True, help="Private cleanup config"
    )
    parser.add_argument("--timeout-seconds", type=int, default=1800)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--yes", action="store_true", help="Apply expiration, not preview"
    )
    mode.add_argument(
        "--dry-run", action="store_true", help="Preview only (the default)"
    )
    args = parser.parse_args()
    if (
        not re.fullmatch(r"[A-Za-z0-9_@.:\[\]-]+", args.host)
        or args.host.startswith("-")
        or not PurePosixPath(args.root).is_absolute()
        or any(character in args.root for character in "\r\n\0")
        or not 1 <= args.port <= 65535
        or not 1 <= args.timeout_seconds <= 86400
    ):
        parser.error("Invalid SSH target, root, port or timeout.")
    result, code = cleanup(args)
    print(json.dumps(result))
    return code


if __name__ == "__main__":
    raise SystemExit(main())
