from __future__ import annotations

import os
import shutil
import subprocess
import time
from pathlib import Path

import pytest


NOQUITLINGO = Path("deploy/self-host/noquitlingo").resolve()


def _wait_until_locked(lock_path: Path) -> None:
    for _ in range(50):
        probe = subprocess.run(
            ["flock", "-n", str(lock_path), "true"],
            check=False,
            capture_output=True,
        )
        if probe.returncode != 0:
            return
        time.sleep(0.02)
    pytest.fail("Unable to acquire the lifecycle lock in the test holder.")


@pytest.mark.skipif(
    os.name == "nt" or shutil.which("flock") is None,
    reason="Self-host lifecycle locking runs on Linux hosts with flock.",
)
@pytest.mark.parametrize(
    "arguments",
    [
        ("cleanup",),
        ("update", "release-manifest.json", "--keep-maintenance"),
        ("resume",),
        ("backup", "--scheduled"),
        ("pgbackrest", "backup"),
        ("pgbackrest", "restore", "--set", "fixture"),
        ("pgbackrest", "enable", "--passphrase-escrowed"),
    ],
    ids=[
        "cleanup",
        "held-update",
        "resume",
        "scheduled-backup",
        "physical-backup",
        "physical-export",
        "physical-enable",
    ],
)
def test_mutating_command_refuses_when_lifecycle_lock_is_held(
    tmp_path: Path, arguments: tuple[str, ...]
) -> None:
    root = tmp_path / "noquitlingo"
    root.mkdir()
    lock_path = root / ".lifecycle.lock"
    # A probe may briefly acquire the lock before the holder is scheduled.
    # Let the holder wait for that probe instead of exiting on startup.
    holder = subprocess.Popen(["flock", str(lock_path), "sleep", "30"])
    try:
        _wait_until_locked(lock_path)

        env = {
            **os.environ,
            "NOQUITLINGO_ROOT": str(root),
            "NOQUITLINGO_BIN_PATH": str(tmp_path / "bin" / "noquitlingo"),
        }
        result = subprocess.run(
            ["bash", str(NOQUITLINGO), *arguments],
            env=env,
            check=False,
            capture_output=True,
            text=True,
        )

        assert result.returncode == 1
        assert (
            "Another noquitlingo lifecycle command is already running" in result.stderr
        )
        assert not (root / "shared/maintenance/enabled").exists()
    finally:
        holder.terminate()
        holder.wait(timeout=5)


@pytest.mark.skipif(
    os.name == "nt" or shutil.which("flock") is None,
    reason="Self-host lifecycle locking runs on Linux hosts with flock.",
)
def test_scheduled_online_backup_skips_busy_lifecycle_lock(tmp_path: Path) -> None:
    root = tmp_path / "noquitlingo"
    root.mkdir()
    lock_path = root / ".lifecycle.lock"
    holder = subprocess.Popen(["flock", str(lock_path), "sleep", "30"])
    try:
        _wait_until_locked(lock_path)
        result = subprocess.run(
            ["bash", str(NOQUITLINGO), "pgbackrest", "backup", "--scheduled"],
            env={**os.environ, "NOQUITLINGO_ROOT": str(root)},
            capture_output=True,
            text=True,
            check=False,
        )
        assert result.returncode == 0, result.stderr
        assert '"reason":"lifecycle_busy"' in result.stdout
    finally:
        holder.terminate()
        holder.wait(timeout=5)


@pytest.mark.skipif(
    os.name == "nt" or shutil.which("flock") is None,
    reason="Self-host lifecycle locking runs on Linux hosts with flock.",
)
def test_tls_reload_waits_for_active_lifecycle_command(tmp_path: Path) -> None:
    root = tmp_path / "noquitlingo"
    root.mkdir()
    lock_path = root / ".lifecycle.lock"
    holder = subprocess.Popen(["flock", str(lock_path), "sleep", "1"])
    try:
        _wait_until_locked(lock_path)
        started = time.monotonic()
        result = subprocess.run(
            ["bash", str(NOQUITLINGO), "reload-tls"],
            env={
                **os.environ,
                "NOQUITLINGO_ROOT": str(root),
                "NOQUITLINGO_BIN_PATH": str(tmp_path / "bin" / "noquitlingo"),
            },
            check=False,
            capture_output=True,
            text=True,
        )

        assert time.monotonic() - started >= 0.5
        assert result.returncode == 1
        assert "No current Release is selected" in result.stderr
    finally:
        if holder.poll() is None:
            holder.terminate()
        holder.wait(timeout=5)
