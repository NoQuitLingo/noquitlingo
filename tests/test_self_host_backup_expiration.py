"""Off-host cleanup orchestration, without Docker, SSH or provider access."""

import argparse
import importlib.util
import json
from pathlib import Path
import subprocess

import pytest

SOURCE = Path("scripts/expire_self_host_backups.py").resolve()
spec = importlib.util.spec_from_file_location("self_host_backup_expiration", SOURCE)
cleanup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cleanup)
IMAGE = "sha256:" + "a" * 64
CONTEXT = {
    "image_id": IMAGE,
    "repository": {
        "repository_fingerprint": "b" * 64,
        "credential_fingerprint": "c" * 64,
        "retention_days": 14,
        "auto_expire": False,
    },
}


@pytest.fixture
def operator(tmp_path, monkeypatch):
    private = tmp_path / "cleanup.conf"
    private.write_text("cleanup-secret-and-passphrase-must-stay-local")
    private.chmod(0o600)
    monkeypatch.delenv("DOCKER_HOST", raising=False)
    monkeypatch.delenv("DOCKER_CONTEXT", raising=False)
    return argparse.Namespace(
        host="root@fixture.invalid",
        port=22,
        root="/opt/noquitlingo",
        sudo=False,
        config=private,
        yes=False,
        timeout_seconds=10,
    )


def fake_commands(monkeypatch, *, fail=None, image=IMAGE):
    calls = []

    def invoke(arguments, **kwargs):
        calls.append(arguments)
        if arguments[:3] == ["docker", "context", "inspect"]:
            return "unix:///var/run/docker.sock\n"
        if arguments[:2] == ["docker", "info"]:
            return "linux\n"
        if arguments[0] == "ssh":
            if "cleanup-begin" in arguments[-1]:
                if fail == "begin":
                    raise cleanup.CleanupError("fixture.begin_lost")
                return json.dumps(CONTEXT)
            return '{"status":"released"}'
        if arguments[:3] == ["docker", "image", "inspect"]:
            return image
        if arguments[:2] == ["docker", "run"]:
            if fail in {"run", "stop"}:
                raise cleanup.CleanupError("fixture.native_error_redacted")
            return json.dumps(
                {
                    "status": "dry_run" if "--dry-run" in arguments else "expired",
                    "retention_days": 14,
                }
            )
        if arguments[:2] == ["docker", "rm"]:
            if fail == "stop":
                raise cleanup.CleanupError("fixture.stop_unconfirmed")
            return "removed\n"
        pytest.fail(f"Unexpected executable: {arguments[0]}")

    monkeypatch.setattr(cleanup, "invoke", invoke)
    return calls


@pytest.mark.parametrize("apply", [False, True])
def test_cleanup_uses_local_pinned_image_and_releases_only_after_removal(
    operator, monkeypatch, apply
):
    operator.yes = apply
    calls = fake_commands(monkeypatch)
    result, code = cleanup.cleanup(operator)
    assert code == 0, result
    assert result == {
        "status": "expired" if apply else "dry_run",
        "retention_days": 14,
        "reservation_released": True,
    }
    worker = next(command for command in calls if command[:2] == ["docker", "run"])
    worker_name = worker[worker.index("--name") + 1]
    assert worker_name.startswith("noquitlingo-pgbackrest-expire-")
    assert ("--dry-run" in worker) != apply
    assert IMAGE in worker and "--read-only" in worker and "--pull=never" in worker
    assert (
        f"type=bind,src={operator.config.resolve()},dst={cleanup.CONFIG},readonly"
        in worker
    )
    ssh = [command for command in calls if command[0] == "ssh"]
    assert all("StrictHostKeyChecking=yes" in command for command in ssh)
    assert operator.config.read_text() not in json.dumps(calls)
    removed = next(
        i for i, command in enumerate(calls) if command[:2] == ["docker", "rm"]
    )
    released = next(
        i
        for i, command in enumerate(calls)
        if command[0] == "ssh" and "cleanup-end" in command[-1]
    )
    assert calls[removed][-1] == worker_name
    assert removed < released


@pytest.mark.parametrize("failure", ["run", "stop", "begin", "image"])
def test_failure_preserves_reservation_unless_worker_stop_is_confirmed(
    operator, monkeypatch, failure
):
    calls = fake_commands(
        monkeypatch,
        fail=failure,
        image="sha256:" + "d" * 64 if failure == "image" else IMAGE,
    )
    result, code = cleanup.cleanup(operator)
    assert code == 1
    released = any(
        command[0] == "ssh" and "cleanup-end" in command[-1] for command in calls
    )
    assert released == (failure in {"run", "image"})
    assert result["reservation_released"] == released
    assert len(result["reservation_token"]) == 64
    if failure == "stop":
        assert result["error_code"] == "cleanup.worker_stop_unconfirmed"
    assert "cleanup-secret" not in json.dumps(result)


def test_remote_docker_is_rejected_before_production_reservation(operator, monkeypatch):
    monkeypatch.setenv("DOCKER_HOST", "tcp://remote.invalid:2376")
    calls = fake_commands(monkeypatch)
    result, code = cleanup.cleanup(operator)
    assert code == 1
    assert result["error_code"] == "cleanup.local_docker_required"
    assert calls == []


def test_native_failure_output_is_not_exposed(monkeypatch):
    monkeypatch.setattr(
        cleanup.subprocess,
        "run",
        lambda *args, **kwargs: subprocess.CompletedProcess(
            args[0], 1, stdout="private-passphrase", stderr="private-access-key"
        ),
    )
    with pytest.raises(cleanup.CleanupError) as error:
        cleanup.invoke(["fixture"])
    assert str(error.value) == "cleanup.command_failed"
