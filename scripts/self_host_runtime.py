#!/usr/bin/env python3
"""Describe the installed self-host Runtime and check staged version changes."""

from __future__ import annotations

from pathlib import Path
import re
import subprocess
import sys


RUNTIME_SOURCE = Path("deploy/self-host")
RUNTIME_VERSION_RE = re.compile(
    r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"
)
RUNTIME_VERSION_PATH = (RUNTIME_SOURCE / "runtime-version").as_posix()
_PREPUBLIC_VERSION_COMMIT = b"79039ffbf32c4c80a13b3ed177094b2b18977640"
INSTALLED_RUNTIME_FILES = (
    "runtime-version",
    "noquitlingo",
    "compose.rolling.yml",
    "compose.gateway-blue.yml",
    "compose.gateway-green.yml",
    "scripts/bluegreen.py",
    "compose.yml",
    "compose.https.yml",
    "compose.guided.yml",
    "scripts/guided-install.sh",
    "scripts/guided-gateway.sh",
    "compose.config.yml",
    "compose.override.yml.example",
    ".env.example",
    "scripts/backup.sh",
    "scripts/database.py",
    "scripts/recovery.py",
    "compose.pgbackrest.yml",
    "scripts/pgbackrest.sh",
    "scripts/pgbackrest.py",
)


def canonical_runtime_bytes(content: bytes) -> bytes:
    return re.sub(rb"\r$", b"", content, flags=re.MULTILINE)


def _git(*args: str) -> bytes:
    return subprocess.check_output(["git", "--no-replace-objects", *args])


def _runtime_version_at(revision: str) -> str:
    version = _git("show", f"{revision}:{RUNTIME_VERSION_PATH}").decode("utf-8").strip()
    if RUNTIME_VERSION_RE.fullmatch(version) is None:
        source = revision or "the Git index"
        raise ValueError(
            f"{RUNTIME_VERSION_PATH} in {source} must be MAJOR.MINOR.PATCH."
        )
    return version


def check_staged_runtime_version() -> None:
    paths = [
        (RUNTIME_SOURCE / relative).as_posix() for relative in INSTALLED_RUNTIME_FILES
    ]
    diff = _git("diff", "--cached", "--name-status", "--no-renames", "--", *paths)
    changed_paths = []
    version_added = False
    for record in diff.decode("utf-8").splitlines():
        status, path = record.split("\t", maxsplit=1)
        if status == "D":
            raise ValueError(
                f"Required Runtime file {path} is missing from the Git index."
            )
        if status == "A" and path == RUNTIME_VERSION_PATH:
            version_added = True
        if status not in {"A", "T"}:
            previous = canonical_runtime_bytes(_git("show", f"HEAD:{path}"))
            staged = canonical_runtime_bytes(_git("show", f":{path}"))
            if previous == staged:
                continue
        changed_paths.append(path)

    if not changed_paths:
        return

    staged_version = _runtime_version_at("")
    if version_added:
        return

    previous_version = _runtime_version_at("HEAD")
    if tuple(map(int, staged_version.split("."))) <= tuple(
        map(int, previous_version.split("."))
    ):
        # The first public baseline resets only the version marker. Pin the
        # preceding version change so later releases cannot repeat the reset.
        if (
            changed_paths == [RUNTIME_VERSION_PATH]
            and (previous_version, staged_version) == ("2.5.13", "1.0.0")
            and _git(
                "log", "-1", "--format=%H", "HEAD", "--", RUNTIME_VERSION_PATH
            ).strip()
            == _PREPUBLIC_VERSION_COMMIT
        ):
            return
        changed = "\n".join(f"  - {path}" for path in changed_paths)
        raise ValueError(
            f"Staged Runtime version {staged_version} must be higher than {previous_version} in HEAD. "
            f"Bump and stage {RUNTIME_VERSION_PATH} with these Runtime changes.\n{changed}"
        )


def main() -> int:
    try:
        check_staged_runtime_version()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
