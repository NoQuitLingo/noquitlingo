from __future__ import annotations

import json
from pathlib import Path
import subprocess

import pytest

from scripts import self_host_docker as docker


@pytest.fixture(autouse=True)
def clean_docker_overrides(monkeypatch):
    monkeypatch.delenv("DOCKER_HOST", raising=False)
    monkeypatch.delenv("DOCKER_CONTEXT", raising=False)
    monkeypatch.setattr(docker.platform, "system", lambda: "Windows")


def test_ready_linux_engine_needs_no_desktop_start_or_context_lookup(monkeypatch):
    calls = []

    def run(command, **kwargs):
        calls.append((command, kwargs))
        return subprocess.CompletedProcess(command, 0, "linux\n", "")

    monkeypatch.setattr(docker.subprocess, "run", run)
    monkeypatch.setattr(
        docker, "_start_desktop", lambda deadline: pytest.fail("must not launch")
    )
    docker.ensure_docker_ready()
    assert [command for command, _ in calls] == [
        ["docker", "info", "--format", "{{.OSType}}"]
    ]
    assert 0 < calls[0][1]["timeout"] <= 5


def test_unavailable_desktop_starts_once_and_waits_for_actual_engine(monkeypatch):
    now = [0.0]
    launches = []
    probes = []

    def run(command, **kwargs):
        if command[1] == "context":
            return subprocess.CompletedProcess(
                command, 0, json.dumps("npipe:////./pipe/dockerDesktopLinuxEngine"), ""
            )
        probes.append(command)
        ready = len(probes) == 3
        return subprocess.CompletedProcess(
            command, 0 if ready else 1, "linux\n" if ready else "", "engine unavailable"
        )

    monkeypatch.setattr(docker.subprocess, "run", run)
    monkeypatch.setattr(docker.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(
        docker.time, "sleep", lambda seconds: now.__setitem__(0, now[0] + seconds)
    )
    monkeypatch.setattr(docker, "_start_desktop", launches.append)
    docker.ensure_docker_ready(timeout_seconds=10)
    assert launches == [10]
    assert len(probes) == 3
    assert now[0] == 2


def test_docker_startup_wait_and_each_query_share_one_deadline(monkeypatch):
    now = [0.0]
    query_timeouts = []

    def run(command, **kwargs):
        query_timeouts.append(kwargs["timeout"])
        if command[1] == "context":
            return subprocess.CompletedProcess(
                command, 0, json.dumps("npipe:////./pipe/dockerDesktopLinuxEngine"), ""
            )
        now[0] += kwargs["timeout"]
        raise subprocess.TimeoutExpired(command, kwargs["timeout"])

    monkeypatch.setattr(docker.subprocess, "run", run)
    monkeypatch.setattr(docker.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(
        docker.time, "sleep", lambda seconds: now.__setitem__(0, now[0] + seconds)
    )
    monkeypatch.setattr(docker, "_start_desktop", lambda deadline: None)
    with pytest.raises(docker.DockerReadinessError, match="within 12s"):
        docker.ensure_docker_ready(timeout_seconds=12)
    assert now[0] == 12
    assert query_timeouts == [5, 5, 5]


@pytest.mark.parametrize(
    ("host_override", "context_override", "context_endpoint", "inspect_called"),
    [
        (None, None, "ssh://remote-server", True),
        (
            "tcp://remote-server:2376",
            None,
            "npipe:////./pipe/dockerDesktopLinuxEngine",
            False,
        ),
        (
            "npipe:////./pipe/dockerDesktopLinuxEngine",
            "remote",
            "tcp://remote-server:2376",
            True,
        ),
    ],
)
def test_remote_context_or_override_never_starts_local_desktop(
    monkeypatch,
    host_override,
    context_override,
    context_endpoint,
    inspect_called,
):
    calls = []
    if host_override:
        monkeypatch.setenv("DOCKER_HOST", host_override)
    if context_override:
        monkeypatch.setenv("DOCKER_CONTEXT", context_override)

    def run(command, **kwargs):
        calls.append(command)
        if command[1] == "context":
            return subprocess.CompletedProcess(
                command, 0, json.dumps(context_endpoint), ""
            )
        return subprocess.CompletedProcess(command, 1, "", "connection refused")

    monkeypatch.setattr(docker.subprocess, "run", run)
    monkeypatch.setattr(
        docker, "_start_desktop", lambda deadline: pytest.fail("must not launch")
    )
    with pytest.raises(docker.DockerReadinessError, match="context was not changed"):
        docker.ensure_docker_ready()
    assert (
        any(command[1:3] == ["context", "inspect"] for command in calls)
        is inspect_called
    )
    assert not any("use" in command for command in calls)


@pytest.mark.parametrize(
    ("endpoint", "owned"),
    [
        ("unix:///home/user/.docker/desktop/docker.sock", True),
        ("unix://remote/home/user/.docker/desktop/docker.sock", False),
        ("unix:///var/run/docker.sock", False),
    ],
)
def test_unix_startup_is_limited_to_local_desktop_owned_sockets(
    monkeypatch, endpoint, owned
):
    monkeypatch.setattr(docker.platform, "system", lambda: "Linux")
    assert docker._is_desktop_endpoint(endpoint) is owned


def test_windows_engine_is_not_silently_switched(monkeypatch):
    monkeypatch.setattr(
        docker.subprocess,
        "run",
        lambda command, **kwargs: subprocess.CompletedProcess(
            command, 0, "windows\n", ""
        ),
    )
    monkeypatch.setattr(
        docker, "_start_desktop", lambda deadline: pytest.fail("must not launch")
    )
    with pytest.raises(
        docker.DockerReadinessError, match="Select Linux containers manually"
    ):
        docker.ensure_docker_ready()


def test_missing_docker_cli_has_actionable_error(monkeypatch):
    def run(*args, **kwargs):
        raise FileNotFoundError("docker")

    monkeypatch.setattr(docker.subprocess, "run", run)
    with pytest.raises(docker.DockerReadinessError, match="Docker CLI is not on PATH"):
        docker.ensure_docker_ready()


def test_windows_launches_existing_installation_without_installing_or_restarting(
    monkeypatch, tmp_path: Path
):
    program_files = tmp_path / "Program Files"
    application = program_files / "Docker" / "Docker" / "Docker Desktop.exe"
    application.parent.mkdir(parents=True)
    application.touch()
    monkeypatch.setenv("ProgramFiles", str(program_files))
    started = []
    monkeypatch.setattr(docker.os, "startfile", started.append, raising=False)
    docker._start_desktop(docker.time.monotonic() + 10)
    assert started == [str(application)]


def test_missing_desktop_installation_does_not_install_anything(
    monkeypatch, tmp_path: Path
):
    monkeypatch.setenv("ProgramFiles", str(tmp_path))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setattr(
        docker.os,
        "startfile",
        lambda path: pytest.fail("must not launch"),
        raising=False,
    )
    with pytest.raises(docker.DockerReadinessError, match="Start it manually"):
        docker._start_desktop(docker.time.monotonic() + 10)


@pytest.mark.parametrize(
    ("system", "expected"),
    [
        ("Darwin", ["open", "-a", "Docker"]),
        ("Linux", ["docker", "desktop", "start", "--detach"]),
    ],
)
def test_non_windows_desktop_launch_is_bounded(monkeypatch, system, expected):
    monkeypatch.setattr(docker.platform, "system", lambda: system)
    calls = []

    def run(command, **kwargs):
        calls.append((command, kwargs))
        return subprocess.CompletedProcess(command, 0, "", "")

    monkeypatch.setattr(docker.subprocess, "run", run)
    docker._start_desktop(docker.time.monotonic() + 10)
    assert calls[0][0] == expected
    assert 0 < calls[0][1]["timeout"] <= 5


@pytest.mark.parametrize("userinfo", ["user:secret", "user:sec@ret"])
def test_endpoint_diagnostic_redacts_url_credentials(userinfo):
    result = subprocess.CompletedProcess(
        [], 1, "", f"failed https://{userinfo}@proxy.example:443/connect"
    )
    assert (
        docker._diagnostic(result)
        == "failed https://<redacted>@proxy.example:443/connect"
    )


@pytest.mark.parametrize("timeout", [0, float("inf")])
def test_startup_budget_must_be_positive_and_finite(timeout):
    with pytest.raises(docker.DockerReadinessError, match="finite positive"):
        docker.ensure_docker_ready(timeout_seconds=timeout)
