from __future__ import annotations

import os
from pathlib import Path
import shutil
import stat
import subprocess

import pytest


pytestmark = pytest.mark.skipif(
    os.name == "nt",
    reason="The rollback process contract runs under the Linux Bash used by Self-host.",
)


FAKE_DOCKER = r"""#!/usr/bin/env bash
set -euo pipefail

printf '%s\n' "$*" >> "${FAKE_DOCKER_LOG:?}"
version=$(sed -n 's/^RELEASE_VERSION=//p' .env | tail -n 1)
app_version=${FAKE_RUNNING_APP_VERSION:-$version}
gateway_version=${FAKE_RUNNING_GATEWAY_VERSION:-$version}

if [[ "${1:-}" == "compose" ]]; then
  arguments=" $* "
  case "$arguments" in
    *" compose version "*)
      echo "Docker Compose version v2.test"
      ;;
    *" ps -q app "*) echo "app-container" ;;
    *" ps -q gateway "*) echo "gateway-container" ;;
    *" ps -q dictionary-service "*) echo "dictionary-container" ;;
    *" exec -T app curl "*) echo '{"db_connected":true}' ;;
    *" exec -T dictionary-service curl "*) echo '{"status":"ready"}' ;;
    *" exec -T gateway wget "*) echo '{"db_connected":true}' ;;
    *" exec -T postgres "*|*" exec -T gateway nginx "*) ;;
    *" config "*|*" up "*|*" run "*|*" logs "*|*" ps ") ;;
    *)
      echo "Unexpected docker compose command: $*" >&2
      exit 91
      ;;
  esac
  exit 0
fi

if [[ "${1:-}" == "image" && "${2:-}" == "inspect" ]]; then
  exit 0
fi

if [[ "${1:-}" == "inspect" ]]; then
  arguments=" $* "
  container=${*: -1}
  if [[ "$arguments" == *".Config.Image"* ]]; then
    case "$container" in
      app-container) echo "lumoralingo/app:${app_version}" ;;
      gateway-container) echo "lumoralingo/gateway:${gateway_version}" ;;
      *) exit 92 ;;
    esac
    exit 0
  fi
  if [[ "$arguments" == *".State.Health"* ]]; then
    if [[ "${FAKE_FAIL_TARGET:-0}" == "1" && "$version" == "v1" \
      && "$container" == "app-container" ]]; then
      echo "unhealthy"
    else
      echo "healthy"
    fi
    exit 0
  fi
fi

echo "Unexpected docker command: $*" >&2
exit 93
"""


def _write_bundle(tmp_path: Path) -> tuple[Path, Path]:
    bundle = tmp_path / "bundle"
    scripts = bundle / "scripts"
    shutil.copytree(Path("deploy/self-host/scripts"), scripts)
    (bundle / "compose.yml").write_text("services: {}\n", encoding="utf-8")
    (bundle / "compose.https.yml").write_text("services: {}\n", encoding="utf-8")
    (bundle / ".env").write_text(
        "\n".join(
            [
                "RELEASE_VERSION=v2",
                "APP_IMAGE=lumoralingo/app",
                "GATEWAY_IMAGE=lumoralingo/gateway",
                "POSTGRES_IMAGE=lumoralingo/postgres:test",
                "DB_USER=test",
                "DB_PASSWORD=test",
                "DB_NAME=test",
                "BACKUP_ROOT=./backups",
                "USE_HTTPS=false",
                "",
            ]
        ),
        encoding="utf-8",
    )
    (bundle / ".deployed-release").write_text("v2\n", encoding="utf-8")
    (bundle / ".previous-release").write_text("v1\n", encoding="utf-8")

    fake_bin = tmp_path / "fake-bin"
    fake_bin.mkdir()
    fake_docker = fake_bin / "docker"
    fake_docker.write_text(FAKE_DOCKER, encoding="utf-8")
    fake_docker.chmod(fake_docker.stat().st_mode | stat.S_IXUSR)
    return bundle, fake_bin


def _run_rollback(
    bundle: Path,
    fake_bin: Path,
    *,
    fail_target: bool,
    running_app_version: str | None = None,
    running_gateway_version: str | None = None,
) -> subprocess.CompletedProcess[str]:
    fake_log = bundle / "fake-docker.log"
    environment = os.environ.copy()
    environment.update(
        {
            "PATH": f"{fake_bin}{os.pathsep}{environment['PATH']}",
            "FAKE_DOCKER_LOG": str(fake_log),
            "FAKE_FAIL_TARGET": "1" if fail_target else "0",
        }
    )
    if running_app_version is not None:
        environment["FAKE_RUNNING_APP_VERSION"] = running_app_version
    if running_gateway_version is not None:
        environment["FAKE_RUNNING_GATEWAY_VERSION"] = running_gateway_version
    return subprocess.run(
        ["bash", "scripts/rollback.sh", "previous", "--yes"],
        cwd=bundle,
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )


def _run_health_check(
    bundle: Path,
    fake_bin: Path,
) -> subprocess.CompletedProcess[str]:
    fake_log = bundle / "fake-docker.log"
    environment = os.environ.copy()
    environment.update(
        {
            "PATH": f"{fake_bin}{os.pathsep}{environment['PATH']}",
            "FAKE_DOCKER_LOG": str(fake_log),
        }
    )
    return subprocess.run(
        ["bash", "scripts/health-check.sh"],
        cwd=bundle,
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )


def test_self_host_https_health_uses_only_the_internal_tls_probe(
    tmp_path: Path,
) -> None:
    bundle, fake_bin = _write_bundle(tmp_path)
    env_path = bundle / ".env"
    env_path.write_text(
        env_path.read_text(encoding="utf-8").replace(
            "USE_HTTPS=false",
            "USE_HTTPS=true",
        ),
        encoding="utf-8",
    )

    result = _run_health_check(bundle, fake_bin)

    assert result.returncode == 0, result.stderr
    fake_log = (bundle / "fake-docker.log").read_text(encoding="utf-8")
    gateway_probes = [
        line for line in fake_log.splitlines() if "exec -T gateway wget" in line
    ]
    assert gateway_probes == [
        "compose --env-file .env -f compose.yml -f compose.https.yml "
        "exec -T gateway wget --no-check-certificate -qO- "
        "https://127.0.0.1/health"
    ]


def test_self_host_rollback_switches_release_and_rotates_markers(tmp_path: Path) -> None:
    bundle, fake_bin = _write_bundle(tmp_path)

    result = _run_rollback(bundle, fake_bin, fail_target=False)

    assert result.returncode == 0, result.stderr
    updated_env = (bundle / ".env").read_text(encoding="utf-8")
    assert "RELEASE_VERSION=v1" in updated_env
    assert "POSTGRES_IMAGE=lumoralingo/postgres:test" in updated_env
    assert (bundle / ".deployed-release").read_text(encoding="utf-8") == "v1\n"
    assert (bundle / ".previous-release").read_text(encoding="utf-8") == "v2\n"
    snapshots = list((bundle / "backups/config").glob(".env.*-before-rollback"))
    assert len(snapshots) == 1
    assert stat.S_IMODE(snapshots[0].stat().st_mode) == 0o600
    fake_log = (bundle / "fake-docker.log").read_text(encoding="utf-8")
    assert "BACKUP_LABEL=pre-rollback-from-v2-to-v1" in fake_log
    assert "up -d --no-build --remove-orphans" in fake_log


def test_self_host_rollback_restores_original_release_after_failed_health(
    tmp_path: Path,
) -> None:
    bundle, fake_bin = _write_bundle(tmp_path)

    result = _run_rollback(bundle, fake_bin, fail_target=True)

    assert result.returncode == 1
    assert "Last-known-good release v2 has been restored." in result.stderr
    restored_env = (bundle / ".env").read_text(encoding="utf-8")
    assert "RELEASE_VERSION=v2" in restored_env
    assert "POSTGRES_IMAGE=lumoralingo/postgres:test" in restored_env
    assert (bundle / ".deployed-release").read_text(encoding="utf-8") == "v2\n"
    assert (bundle / ".previous-release").read_text(encoding="utf-8") == "v1\n"
    fake_log = (bundle / "fake-docker.log").read_text(encoding="utf-8")
    assert fake_log.count("up -d --no-build --remove-orphans") == 2


def test_self_host_rollback_uses_last_known_good_marker_after_failed_deploy(
    tmp_path: Path,
) -> None:
    bundle, fake_bin = _write_bundle(tmp_path)
    (bundle / ".deployed-release").write_text("v1\n", encoding="utf-8")
    (bundle / ".previous-release").write_text("v0\n", encoding="utf-8")

    result = _run_rollback(bundle, fake_bin, fail_target=False)

    assert result.returncode == 0, result.stderr
    assert ".deployed-release=v1 differs from .env RELEASE_VERSION=v2" in result.stderr
    assert "RELEASE_VERSION=v1" in (bundle / ".env").read_text(encoding="utf-8")
    assert (bundle / ".deployed-release").read_text(encoding="utf-8") == "v1\n"
    assert (bundle / ".previous-release").read_text(encoding="utf-8") == "v0\n"


def test_self_host_rollback_reconciles_env_after_pre_switch_deploy_failure(
    tmp_path: Path,
) -> None:
    bundle, fake_bin = _write_bundle(tmp_path)
    (bundle / ".deployed-release").write_text("v1\n", encoding="utf-8")
    (bundle / ".previous-release").write_text("v0\n", encoding="utf-8")

    result = _run_rollback(
        bundle,
        fake_bin,
        fail_target=False,
        running_app_version="v1",
        running_gateway_version="v1",
    )

    assert result.returncode == 0, result.stderr
    assert ".env RELEASE_VERSION=v2 but the running release is v1" in result.stderr
    assert "RELEASE_VERSION=v1" in (bundle / ".env").read_text(encoding="utf-8")
    assert (bundle / ".deployed-release").read_text(encoding="utf-8") == "v1\n"
    assert (bundle / ".previous-release").read_text(encoding="utf-8") == "v0\n"


def test_self_host_rollback_recovers_partial_app_gateway_replacement(
    tmp_path: Path,
) -> None:
    bundle, fake_bin = _write_bundle(tmp_path)
    (bundle / ".deployed-release").write_text("v1\n", encoding="utf-8")
    (bundle / ".previous-release").write_text("v0\n", encoding="utf-8")

    result = _run_rollback(
        bundle,
        fake_bin,
        fail_target=False,
        running_app_version="v2",
        running_gateway_version="v1",
    )

    assert result.returncode == 0, result.stderr
    assert "running App=v2 and Gateway=v1 do not match" in result.stderr
    assert "RELEASE_VERSION=v1" in (bundle / ".env").read_text(encoding="utf-8")
    assert (bundle / ".deployed-release").read_text(encoding="utf-8") == "v1\n"
    assert (bundle / ".previous-release").read_text(encoding="utf-8") == "v0\n"
