from __future__ import annotations

import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess

import pytest


pytestmark = pytest.mark.skipif(
    os.name == "nt",
    reason="The lifecycle contract runs under the Linux Bash used by Self-host.",
)

CLI = Path("deploy/self-host/noquitlingo").resolve()


FAKE_DOCKER = r"""#!/bin/bash
set -euo pipefail
printf '%s\n' "$*" >> "${FAKE_DOCKER_LOG:?}"
maintenance=off
[[ ! -f "${NOQUITLINGO_ROOT:?}/shared/maintenance/enabled" ]] || maintenance=on
printf '%s\t%s\t%s\n' "$maintenance" "$(readlink "${NOQUITLINGO_ROOT:?}/current" || true)" "$*" \
  >> "${FAKE_DOCKER_STATE:?}/lifecycle.log"
joined=" $* "
if [[ "${1:-}" == "compose" ]]; then
  case "$joined" in
    *" compose version "*) echo "2.39.4" ;;
    *" ps --all --quiet "*)
      echo "app-container"
      echo "dictionary-container"
      if [[ "$joined" == *" migrator "* && -f "${FAKE_DOCKER_STATE:?}/migrator-running" ]]; then
        echo "migrator-container"
      fi
      ;;
    *" ps --status running --services "*)
      printf '%s\n' "${FAKE_RUNNING_SERVICES-app dictionary-service}" | tr ' ' '\n'
      ;;
    *" ps -q postgres "*) echo "postgres-container" ;;
    *" ps -q app "*|*" ps -q blue "*|*" ps -q green "*) echo "app-container" ;;
    *" ps -q dictionary-service "*) echo "dictionary-container" ;;
    *" ps -q gateway "*) echo "gateway-container" ;;
    *"version_num FROM alembic_version"*)
      if [[ -f "${FAKE_DOCKER_STATE:?}/revision-unreadable" ||
            ( "${FAKE_REVISION_MISSING:-}" == 1 && ! -f "${FAKE_DOCKER_STATE:?}/downgraded" ) ]]; then
        exit 42
      fi
      if [[ -f "${FAKE_DOCKER_STATE:?}/downgraded" ]]; then
        echo "r1"
      elif [[ -f "${FAKE_DOCKER_STATE:?}/upgraded" ]]; then
        echo "r3"
      else
        echo "r2"
      fi
      ;;
    *" postgres --version "*) echo "17.11" ;;
    *" exec -T app python -m app.services.core.deployment_control protocol "*)
      echo "${FAKE_DEPLOYMENT_PROTOCOL:-0}"
      ;;
    *" exec -T app curl "*)
      if [[ "${FAKE_APP_HEALTH_FAIL:-}" == 1 ||
            "${FAKE_UNREADY_RELEASE:-}" == "$(basename "$(readlink "${NOQUITLINGO_ROOT:?}/current")")" ]]; then
        echo '{"db_connected":false}'
      else
        echo '{"db_connected":true}'
      fi
      ;;
    *" exec -T dictionary-service curl "*) echo '{"status":"ready"}' ;;
    *" exec -T gateway nginx -t "*|*" exec -T gateway nginx -s reload "*) ;;
    *" exec -T gateway wget "*)
      if [[ -f "${NOQUITLINGO_ROOT:?}/shared/maintenance/enabled" ]]; then
        echo 'Maintenance blocks ingress.' >&2
        exit 22
      fi
      if [[ "$joined" == *"/health "* ]]; then
        if [[ "${FAKE_GATEWAY_HEALTH_FAIL:-}" == "1" ]]; then
          echo '{"db_connected":false}'
        else
          echo '{"db_connected":true}'
        fi
      else
        echo '<html>ok</html>'
      fi
      ;;
    *" up -d --no-build --no-deps blue "*) [[ -z "${LUMORA_BLUE_PREDECESSOR-unset}" ]] || exit 62 ;;
    *" up -d --no-build --no-deps green "*) [[ -z "${LUMORA_GREEN_PREDECESSOR-unset}" ]] || exit 62 ;;
    *" stop app "*|*" stop blue "*|*" stop green "*)
      [[ "${FAKE_STOP_FAIL:-}" != 1 ]] || exit 55
      touch "${FAKE_DOCKER_STATE:?}/stopped"
      ;;
    *" psql -X -v ON_ERROR_STOP=1 "*" -d postgres "*)
      cat >/dev/null
      if [[ "${FAKE_DATABASE_ABSENT:-}" == 1 ]]; then echo f; else echo t; fi
      ;;
    *" psql -X -v ON_ERROR_STOP=1 "*)
      cat >/dev/null
      echo "${FAKE_DATABASE_CLIENTS:-0}"
      ;;
    *" dropdb --if-exists "*) ;;
    *" psql -v ON_ERROR_STOP=1 "*) touch "${FAKE_DOCKER_STATE:?}/downgraded" ;;
    *" alembic downgrade "*) touch "${FAKE_DOCKER_STATE:?}/downgraded" ;;
    *" alembic upgrade "*)
      case "${FAKE_MIGRATION_FAIL:-}" in
        1) exit 88 ;;
        advanced) touch "${FAKE_DOCKER_STATE:?}/upgraded"; exit 88 ;;
        unreadable) touch "${FAKE_DOCKER_STATE:?}/revision-unreadable"; exit 88 ;;
        running) touch "${FAKE_DOCKER_STATE:?}/migrator-running"; exit 88 ;;
      esac
      touch "${FAKE_DOCKER_STATE:?}/upgraded"
      ;;
    *" backup-cron -c exec pg_dump "*) echo 'SELECT 1; -- partial schema forensic fixture' ;;
    *" backup-cron /usr/local/bin/noquitlingo-backup "*)
      backup="${FAKE_BACKUP_ROOT:?}/lumoralingo-20260715T000000Z-pre-rollback-v1.0.0.sql.gz"
      printf 'sql\n' | gzip -c > "$backup"
      size=$(stat -c %s "$backup")
      sha=$(sha256sum "$backup" | awk '{print $1}')
      cat > "$backup.manifest.json" <<EOF
{"manifest_version":1,"backup_format":"postgres-plain-sql-gzip-v1","filename":"$(basename "$backup")","size_bytes":$size,"sha256":"$sha","created_at":"2026-07-15T00:00:00Z","label":"pre-rollback-v1.0.0","database":"test","release_version":"v2.0.0","alembic_revision":"r2","postgres_version":"17.11","postgres_major":17}
EOF
      echo "Database backup complete: /backups/$(basename "$backup")"
      ;;
    *" content-export preflight "*)
      [[ "${FAKE_CONTENT_PREFLIGHT_FAIL:-}" != 1 ]] || exit 53
      ;;
    *" content-export capture "*)
      [[ "${FAKE_CONTENT_EXPORT_FAIL:-}" != 1 ]] || exit 54
      backup="${FAKE_BACKUP_ROOT:?}/lumoralingo-20260715T000000Z-pre-rollback-v1.0.0.sql.gz"
      sed -i 's/"manifest_version":1/"manifest_version":3/' "$backup.manifest.json"
      mkdir -p "$backup.content"
      printf '{}\n' > "$backup.content/manifest.json"
      touch "$backup.podcast-clips.tar.gz"
      ;;
    *" content-restore restore "*)
      [[ "${FAKE_CONTENT_RESTORE_FAIL:-}" != 1 ]] || exit 56
      touch "${FAKE_DOCKER_STATE:?}/content-rebound"
      ;;
    *" run --rm --no-deps db-admin "*) ;;
    *" config --format json "*)
      if [[ "$joined" == *" --profile * "* ]]; then echo '{"tools_profile":true}'; fi
      ;;
    *" config "*|*" stop "*|*" up -d "*|*" logs "*|*" ps ") ;;
    *) echo "Unexpected docker compose command: $*" >&2; exit 91 ;;
  esac
  exit 0
fi

if [[ "${1:-}" == "image" && "${2:-}" == "inspect" ]]; then
  image=${*: -1}
  if [[ "$joined" == *".Os}}/{{.Architecture"* ]]; then
    echo "linux/amd64"
    exit 0
  fi
  case "$image" in
    *app:v3.0.0*) echo "sha256:$(printf '6%.0s' {1..64})" ;;
    *gateway:v3.0.0*) echo "sha256:$(printf '7%.0s' {1..64})" ;;
    *app:v2.0.0*) echo "sha256:$(printf '2%.0s' {1..64})" ;;
    *gateway:v2.0.0*) echo "sha256:$(printf '4%.0s' {1..64})" ;;
    *app:v1.0.0*) echo "sha256:$(printf '1%.0s' {1..64})" ;;
    *gateway:v1.0.0*) echo "sha256:$(printf '3%.0s' {1..64})" ;;
    *) echo "sha256:$(printf '5%.0s' {1..64})" ;;
  esac
  exit 0
fi

if [[ "${1:-}" == "inspect" ]]; then
  format=${3:-}
  container=${*: -1}
  if [[ "$format" == *".State.Running"* ]]; then
    if [[ "${FAKE_WRITER_STILL_RUNNING:-}" == 1 || "$container" == migrator-container ]]; then
      echo true
    else
      echo false
    fi
  elif [[ "$format" == *".State.Health"* ]]; then
    echo healthy
  elif [[ "$format" == *".Image"* ]]; then
    current=$(readlink -f "${NOQUITLINGO_ROOT:?}/current")
    case "$container" in
      app-container) sed -n 's/^APP_IMAGE_ID=//p' "$current/release-bootstrap.env" ;;
      gateway-container) sed -n 's/^GATEWAY_IMAGE_ID=//p' "$current/release-bootstrap.env" ;;
      *) echo "${FAKE_POSTGRES_CONTAINER_ID:-sha256:$(printf '5%.0s' {1..64})}" ;;
    esac
  fi
  exit 0
fi

if [[ "${1:-}" == "load" ]]; then exit 0; fi
if [[ "${1:-}" == "run" ]]; then
  case "$joined" in
    *" --check-expansion r2 r3 "*) echo '["r3"]' ;;
    *" field "*" --field release_version "*) echo "v1.0.0" ;;
    *" field "*" --field alembic_revision "*) echo "r1" ;;
    *" field "*" --field postgres_major "*) echo "17" ;;
    *" field "*" --field manifest_version "*) echo "${FAKE_RESTORE_MANIFEST_VERSION:-3}" ;;
    *" /runtime/recovery.py mounts "*)
      [[ "${FAKE_CONTENT_MOUNTS_FAIL:-}" != 1 ]] || exit 60
      grep -q '"tools_profile":true' || exit 61
      ;;
    *" /runtime/recovery.py validate "*)
      [[ "${FAKE_CONTENT_VALIDATION_FAIL:-}" != 1 ]] || exit 57
      backup_name=$(basename "${*: -1}")
      [[ "${FAKE_INVALID_BACKUP:-}" != all && "${FAKE_INVALID_BACKUP:-}" != "$backup_name" ]] || exit 58
      if [[ "$backup_name" == lumoralingo-* ]]; then
        grep -Eq '"manifest_version"[[:space:]]*:[[:space:]]*3' "${FAKE_BACKUP_ROOT:?}/$backup_name.manifest.json" || exit 59
      fi
      ;;
    *) echo "17.11" ;;
  esac
  exit 0
fi
echo "Unexpected docker command: $*" >&2
exit 92
"""


def _write_release(
    root: Path, version: str, revision: str, app_digit: str, gateway_digit: str
) -> Path:
    release = root / "releases" / version
    (release / "images").mkdir(parents=True)
    shutil.copy2(CLI, release / "noquitlingo")
    (release / "compose.yml").write_text("services: {}\n", encoding="utf-8")
    (release / "release-manifest.json").write_text("{}\n", encoding="utf-8")
    app_id = f"sha256:{app_digit * 64}"
    gateway_id = f"sha256:{gateway_digit * 64}"
    postgres_id = f"sha256:{'5' * 64}"
    (release / "release-bootstrap.env").write_text(
        "\n".join(
            [
                "RUNTIME_CONTRACT=self-host-v2",
                f"RELEASE_VERSION={version}",
                "RELEASE_PLATFORM=linux/amd64",
                f"APP_IMAGE_REF=lumoralingo/app:{version}",
                f"APP_IMAGE_ID={app_id}",
                f"GATEWAY_IMAGE_REF=lumoralingo/gateway:{version}",
                f"GATEWAY_IMAGE_ID={gateway_id}",
                "DEFAULT_POSTGRES_IMAGE=lumoralingo/postgres:17-test",
                f"DEFAULT_POSTGRES_IMAGE_ID={postgres_id}",
                "POSTGRES_MAJOR=17",
                f"ALEMBIC_REVISION={revision}",
                f"IMAGE_ARCHIVE=images/{version}.tar",
                "",
            ]
        ),
        encoding="utf-8",
    )
    (release / "images" / f"{version}.tar").write_bytes(b"images\n")
    checksum_lines = []
    for path in sorted(path for path in release.rglob("*") if path.is_file()):
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        checksum_lines.append(f"{digest}  {path.relative_to(release).as_posix()}")
    (release / "SHA256SUMS").write_text(
        "\n".join(checksum_lines) + "\n", encoding="utf-8"
    )
    return release


def _write_runtime(tmp_path: Path) -> tuple[Path, Path, dict[str, str]]:
    root = tmp_path / "noquitlingo"
    current = _write_release(root, "v2.0.0", "r2", "2", "4")
    previous = _write_release(root, "v1.0.0", "r1", "1", "3")
    shared = root / "shared"
    backup_root = shared / "backups"
    (shared / "maintenance").mkdir(parents=True)
    backup_root.mkdir()
    user_env = shared / ".env"
    user_env.write_text(
        "\n".join(
            [
                "COMPOSE_PROJECT_NAME=test",
                "USE_HTTPS=false",
                "DB_USER=test",
                "DB_PASSWORD=test-password",
                "DB_NAME=test",
                "SECRET_KEY=test-secret",
                f"DATA_ROOT={shared / 'data'}",
                f"CACHE_ROOT={shared / 'cache'}",
                f"BACKUP_ROOT={backup_root}",
                f"RESOURCE_DATA_PATH={shared / 'resources'}",
                f"DICTIONARY_ARTIFACTS_PATH={shared / 'dictionary'}",
                "BACKUP_RETENTION_DAYS=14",
                "",
            ]
        ),
        encoding="utf-8",
    )
    (shared / "runtime.env").write_text(
        "POSTGRES_IMAGE=lumoralingo/postgres:17-test\n", encoding="utf-8"
    )
    (root / "current").symlink_to(current.relative_to(root), target_is_directory=True)
    (root / "previous").symlink_to(previous.relative_to(root), target_is_directory=True)

    fake_bin = tmp_path / "fake-bin"
    fake_bin.mkdir()
    # The fixture Releases and fake image inspections model an amd64 host.
    fake_uname = fake_bin / "uname"
    fake_uname.write_text('#!/bin/sh\n[ "$1" = -m ] || exit 1\necho x86_64\n')
    fake_uname.chmod(fake_uname.stat().st_mode | stat.S_IXUSR)
    fake_docker = fake_bin / "docker"
    fake_docker.write_text(FAKE_DOCKER, encoding="utf-8")
    fake_docker.chmod(fake_docker.stat().st_mode | stat.S_IXUSR)
    state = tmp_path / "state"
    state.mkdir()
    environment = os.environ.copy()
    environment.update(
        {
            "PATH": f"{fake_bin}{os.pathsep}{environment['PATH']}",
            "NOQUITLINGO_ROOT": str(root),
            "NOQUITLINGO_BIN_PATH": str(tmp_path / "bin" / "noquitlingo"),
            "FAKE_DOCKER_LOG": str(tmp_path / "docker.log"),
            "FAKE_DOCKER_STATE": str(state),
            "FAKE_BACKUP_ROOT": str(backup_root),
            "NOQUITLINGO_CRON_ROOT": str(tmp_path / "cron.d"),
        }
    )
    probe = subprocess.run(
        ["docker", "compose", "version"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert probe.returncode == 0, probe.stderr
    return root, state, environment


def _write_manifest_release(root: Path, *, revision: str = "r2") -> Path:
    release = root / "incoming-v3"
    release.mkdir()
    app_id = f"sha256:{'6' * 64}"
    gateway_id = f"sha256:{'7' * 64}"
    postgres_id = f"sha256:{'5' * 64}"
    (release / "release-manifest.json").write_text(
        """{
  "manifest_version": 2,
  "runtime_contract": "single-host-v1",
  "release": {
    "version": "v3.0.0",
    "source_commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "source_dirty": false,
    "created_at": "2026-07-20T00:00:00Z",
    "platform": "linux/amd64"
  },
  "runtime": {"minimum_noquitlingo_version": "1.0.0"},
  "images": {
    "app": {"ref": "noquitlingo/app:v3.0.0", "image_id": "%s"},
    "gateway": {"ref": "noquitlingo/gateway:v3.0.0", "image_id": "%s"},
    "postgres": {"ref": "lumoralingo/postgres:17-test", "image_id": "%s", "major": 17}
  },
  "database": {"alembic_revision": "%s"}
}
"""
        % (app_id, gateway_id, postgres_id, revision),
        encoding="utf-8",
    )
    (release / "release-bootstrap.env").write_text(
        "\n".join(
            [
                "RUNTIME_CONTRACT=single-host-v1",
                "MINIMUM_NOQUITLINGO_VERSION=1.0.0",
                "RELEASE_VERSION=v3.0.0",
                "RELEASE_PLATFORM=linux/amd64",
                "APP_IMAGE_REF=noquitlingo/app:v3.0.0",
                f"APP_IMAGE_ID={app_id}",
                "GATEWAY_IMAGE_REF=noquitlingo/gateway:v3.0.0",
                f"GATEWAY_IMAGE_ID={gateway_id}",
                "DEFAULT_POSTGRES_IMAGE=lumoralingo/postgres:17-test",
                f"DEFAULT_POSTGRES_IMAGE_ID={postgres_id}",
                "POSTGRES_MAJOR=17",
                f"ALEMBIC_REVISION={revision}",
                "",
            ]
        ),
        encoding="utf-8",
    )
    return release / "release-manifest.json"


@pytest.mark.parametrize("slot", [None, "app", "blue", "green"])
def test_gateway_upstream_preserves_slot_and_worker_listener(tmp_path, slot):
    root, _, env = _write_runtime(tmp_path)
    routing = root / "shared/deployment"
    routing.mkdir()
    route = routing / "upstream.conf"
    listener = ""
    if slot in {"blue", "green"}:
        (routing / "active").write_text(slot + "\n")
        socket = f"/etc/nginx/runtime/deployment-{'c' * 32}.sock"
        listener = f"server {{ listen unix:{socket}; return 204; }}\n"
    if slot:
        route.write_text(
            f"upstream lumora_backend {{ server {slot}:8000; }}\n{listener}"
        )
    command = ["reload-tls"] if slot == "blue" else ["compose", "up", "-d", "gateway"]
    result = subprocess.run(
        ["bash", str(CLI), *command], env=env, text=True, capture_output=True
    )
    assert result.returncode == 0, result.stderr
    config = route.read_text()
    assert "resolver 127.0.0.11" in config and "valid=" in config
    assert f"server {slot or 'app'}:8000 resolve;" in config
    assert config.count(":8000") == 1
    assert config.endswith(listener)


def test_gateway_rejects_conflicting_saved_route_without_reloading(tmp_path):
    root, _, env = _write_runtime(tmp_path)
    routing = root / "shared/deployment"
    routing.mkdir()
    (routing / "active").write_text("blue\n")
    route = routing / "upstream.conf"
    original = "upstream lumora_backend { server app:8000; }\n"
    route.write_text(original)
    result = subprocess.run(
        ["bash", str(CLI), "reload-tls"], env=env, text=True, capture_output=True
    )
    assert result.returncode != 0
    assert route.read_text() == original
    assert "nginx -s reload" not in Path(env["FAKE_DOCKER_LOG"]).read_text()


@pytest.mark.parametrize("scheduled", [False, True])
@pytest.mark.parametrize("held", [False, True])
def test_backup_stops_writers_and_restores_prior_state(tmp_path, scheduled, held):
    root, state, environment = _write_runtime(tmp_path)
    maintenance = root / "shared/maintenance/enabled"
    if held:
        maintenance.touch()
    environment["FAKE_RUNNING_SERVICES"] = "app"  # dictionary was already stopped
    result = subprocess.run(
        ["bash", str(CLI), "backup", *(["--scheduled"] if scheduled else [])],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert maintenance.exists() is held
    log = Path(environment["FAKE_DOCKER_LOG"]).read_text(encoding="utf-8")
    stop = log.index("stop app dictionary-service backup-cron")
    backup = log.index("backup-cron /usr/local/bin/noquitlingo-backup")
    resume = log.index("up -d --no-build --no-deps app")
    assert stop < backup < resume
    assert "up -d --no-build --no-deps dictionary-service" not in log
    assert ("BACKUP_LABEL=scheduled" in log) is scheduled
    lifecycle = (state / "lifecycle.log").read_text(encoding="utf-8").splitlines()
    assert all(
        line.startswith("on\t")
        for line in lifecycle
        if "backup-cron /usr/local/bin/noquitlingo-backup" in line
    )


@pytest.mark.parametrize("slot,ingress_fails", [("blue", True), ("green", False)])
def test_scheduled_backup_restores_active_slot_and_checks_ingress(
    tmp_path, slot, ingress_fails
):
    root, _, env = _write_runtime(tmp_path)
    routing = root / "shared/deployment"
    routing.mkdir()
    (routing / "active").write_text(slot + "\n")
    env["FAKE_RUNNING_SERVICES"] = f"{slot} dictionary-service"
    env[f"LUMORA_{slot.upper()}_PREDECESSOR"] = "old-instance"
    if ingress_fails:
        env["FAKE_GATEWAY_HEALTH_FAIL"] = "1"

    result = subprocess.run(
        ["bash", str(CLI), "backup", "--scheduled"],
        env=env,
        text=True,
        capture_output=True,
        timeout=30,
    )
    if ingress_fails:
        assert result.returncode != 0
        assert "resumed ingress health failed" in result.stderr, result.stderr
    else:
        assert result.returncode == 0, result.stderr
    assert (root / "shared/maintenance/enabled").exists() is ingress_fails
    log = Path(env["FAKE_DOCKER_LOG"]).read_text()
    assert f"ps --status running --services {slot} dictionary-service" in log
    assert f"stop {slot} dictionary-service" in log
    assert "BACKUP_LABEL=scheduled" in log
    (startup,) = [line for line in log.splitlines() if " up -d " in line]
    assert startup.endswith(f" {slot} dictionary-service")


def test_backup_rejects_inactive_slot_before_maintenance(tmp_path):
    root, _, env = _write_runtime(tmp_path)
    routing = root / "shared/deployment"
    routing.mkdir()
    (routing / "active").write_text("green\n")
    env["FAKE_RUNNING_SERVICES"] = "blue"

    result = subprocess.run(
        ["bash", str(CLI), "backup"], env=env, text=True, capture_output=True
    )
    assert result.returncode != 0
    assert "Unexpected service in backup state: blue" in result.stderr
    assert not (root / "shared/maintenance/enabled").exists()
    assert " stop " not in Path(env["FAKE_DOCKER_LOG"]).read_text()


def test_deferred_backup_requires_confirmation_and_keeps_writers_stopped(tmp_path):
    root, _, env = _write_runtime(tmp_path)
    env["FAKE_RUNNING_SERVICES"] = "app dictionary-service"
    maintenance = root / "shared/maintenance/enabled"
    command = ["bash", str(CLI), "backup", "--defer-start"]
    denied = subprocess.run(command, env=env, capture_output=True)
    assert denied.returncode != 0 and not maintenance.exists()
    held = subprocess.run([*command, "--yes"], env=env, capture_output=True, text=True)
    assert held.returncode == 0, held.stderr
    assert "Verified backup:" in held.stdout and maintenance.exists()
    log = Path(env["FAKE_DOCKER_LOG"]).read_text(encoding="utf-8")
    assert log.index("stop app dictionary-service") < log.index(
        "backup-cron /usr/local/bin/noquitlingo-backup"
    )
    assert " up -d " not in log
    resumed = subprocess.run(
        ["bash", str(CLI), "resume"], env=env, capture_output=True, text=True
    )
    assert resumed.returncode == 0, resumed.stderr
    assert not maintenance.exists()


def test_database_backup_skips_content_and_keeps_existing_storage(tmp_path):
    root, _state, environment = _write_runtime(tmp_path)
    with (root / "shared/.env").open("a", encoding="utf-8") as stream:
        stream.write("\nBACKUP_INCLUDE_CONTENT=false\n")
    environment["FAKE_RESTORE_MANIFEST_VERSION"] = "2"
    # Any accidental export would fail, instead of quietly using a mock success.
    environment["FAKE_CONTENT_PREFLIGHT_FAIL"] = "1"
    environment["FAKE_CONTENT_EXPORT_FAIL"] = "1"
    result = subprocess.run(
        ["bash", str(CLI), "backup"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert "database and Podcast Clips" in result.stdout
    log = Path(environment["FAKE_DOCKER_LOG"]).read_text(encoding="utf-8")
    assert "backup-cron /usr/local/bin/noquitlingo-backup" in log
    assert "content-export preflight" not in log
    assert "content-export capture" not in log
    assert "--field manifest_version" in log
    assert not (root / "shared/maintenance/enabled").exists()


def test_unknown_backup_scope_aborts_before_dump(tmp_path):
    root, _state, environment = _write_runtime(tmp_path)
    with (root / "shared/.env").open("a", encoding="utf-8") as stream:
        stream.write("\nBACKUP_INCLUDE_CONTENT=unknown\n")
    result = subprocess.run(
        ["bash", str(CLI), "backup"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode != 0
    assert "BACKUP_INCLUDE_CONTENT must be true or false" in result.stderr
    log = Path(environment["FAKE_DOCKER_LOG"]).read_text(encoding="utf-8")
    assert "backup-cron /usr/local/bin/noquitlingo-backup" not in log
    assert (root / "shared/maintenance/enabled").exists()


@pytest.mark.parametrize(
    "failure", ["FAKE_STOP_FAIL", "FAKE_WRITER_STILL_RUNNING", "FAKE_DATABASE_CLIENTS"]
)
def test_backup_failure_keeps_maintenance_and_never_creates_archive(tmp_path, failure):
    root, _state, environment = _write_runtime(tmp_path)
    environment[failure] = "1"
    result = subprocess.run(
        ["bash", str(CLI), "backup"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode != 0
    assert (root / "shared/maintenance/enabled").exists()
    log = Path(environment["FAKE_DOCKER_LOG"]).read_text(encoding="utf-8")
    assert "backup-cron /usr/local/bin/noquitlingo-backup" not in log
    assert "up -d" not in log
    assert list(Path(environment["FAKE_BACKUP_ROOT"]).iterdir()) == []


def test_host_schedule_uses_locked_cli_without_container_scheduler(tmp_path):
    root, _state, environment = _write_runtime(tmp_path)
    result = subprocess.run(
        ["bash", str(CLI), "resume"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    cron = Path(environment["NOQUITLINGO_CRON_ROOT"]) / "noquitlingo-test"
    entry = cron.read_text(encoding="utf-8")
    assert "0 2 * * * root NOQUITLINGO_ROOT=" in entry
    assert " backup --scheduled\n" in entry
    assert str(root) in entry
    assert "DB_PASSWORD" not in entry
    assert cron.stat().st_mode & 0o777 == 0o644
    log = Path(environment["FAKE_DOCKER_LOG"]).read_text(encoding="utf-8")
    assert "stop backup-cron" in log
    assert "up -d --no-build --no-deps dictionary-service app gateway" in log


@pytest.mark.parametrize(
    "schedule", ["0 24 * * *", "0 2 0 * *", "0 2 * * *; echo injected"]
)
def test_invalid_backup_schedule_aborts_before_app_start(tmp_path, schedule):
    root, _state, environment = _write_runtime(tmp_path)
    with (root / "shared/.env").open("a", encoding="utf-8") as stream:
        stream.write(f"BACKUP_SCHEDULE='{schedule}'\n")
    result = subprocess.run(
        ["bash", str(CLI), "resume"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode != 0
    assert (root / "shared/maintenance/enabled").exists()
    log = Path(environment["FAKE_DOCKER_LOG"]).read_text(encoding="utf-8")
    assert "up -d" not in log
    assert not Path(environment["NOQUITLINGO_CRON_ROOT"]).exists()


def test_rollback_dry_run_does_not_change_release_or_database(tmp_path: Path) -> None:
    root, state, environment = _write_runtime(tmp_path)

    result = subprocess.run(
        ["bash", str(CLI), "rollback", "--dry-run"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    docker_log = Path(environment["FAKE_DOCKER_LOG"])
    assert result.returncode == 0, result.stderr + (
        docker_log.read_text(encoding="utf-8") if docker_log.exists() else ""
    )
    assert "regexp escape sequence" not in result.stderr
    assert (root / "current").resolve().name == "v2.0.0"
    assert (root / "previous").resolve().name == "v1.0.0"
    assert not (state / "downgraded").exists()
    assert (root / "shared/runtime.env").read_text(encoding="utf-8") == (
        "POSTGRES_IMAGE=lumoralingo/postgres:17-test\n"
    )
    assert "Dry run complete" in result.stdout
    assert not any(
        line.startswith("load ")
        for line in docker_log.read_text(encoding="utf-8").splitlines()
    )


@pytest.mark.parametrize("command", ["install", "update"])
def test_new_release_rejects_historical_descriptor_before_loading_images(
    tmp_path, command
):
    root, _, environment = _write_runtime(tmp_path)
    release = _write_release(tmp_path, "v3.0.0", "r3", "6", "7")
    args = [
        command,
        str(release),
        "--image-archive",
        str(release / "images/v3.0.0.tar"),
    ]
    if command == "install":
        environment["NOQUITLINGO_ROOT"] = str(tmp_path / "fresh")
        args.extend(["--env-file", str(root / "shared/.env")])

    result = subprocess.run(
        ["bash", str(CLI), *args],
        env=environment,
        stdin=subprocess.DEVNULL,
        text=True,
        capture_output=True,
    )

    assert result.returncode != 0
    assert "require a single-host-v1 Release" in result.stderr
    assert "load --input" not in Path(environment["FAKE_DOCKER_LOG"]).read_text()


def test_maintenance_update_requires_confirmation_before_interruption(
    tmp_path: Path,
) -> None:
    root, state, environment = _write_runtime(tmp_path)
    manifest = _write_manifest_release(root, revision="r3")

    result = subprocess.run(
        ["bash", str(CLI), "update", str(manifest)],
        env=environment,
        stdin=subprocess.DEVNULL,
        text=True,
        capture_output=True,
    )

    assert result.returncode == 4, result.stderr
    assert "requires confirmation" in result.stderr
    assert (root / "current").resolve().name == "v2.0.0"
    assert not (root / "shared/maintenance/enabled").exists()
    assert not (root / "releases/v3.0.0").exists()
    commands = (state / "lifecycle.log").read_text()
    assert " stop " not in commands and " alembic upgrade " not in commands


@pytest.mark.parametrize("required", [True, False])
def test_unmarked_bluegreen_interval_precedes_maintenance_confirmation(
    tmp_path, required
):
    root, state, environment = _write_runtime(tmp_path)
    manifest = _write_manifest_release(root, revision="r3")
    for path in (manifest, manifest.with_name("release-bootstrap.env")):
        path.write_text(
            path.read_text()
            .replace("gateway:v3.0.0", "gateway:v2.0.0")
            .replace("sha256:" + "7" * 64, "sha256:" + "4" * 64)
        )
    environment["FAKE_DEPLOYMENT_PROTOCOL"] = "1"
    arguments = ["--blue-green", "--yes"] if required else []
    result = subprocess.run(
        ["bash", str(CLI), "update", str(manifest), *arguments],
        env=environment,
        stdin=subprocess.DEVNULL,
        text=True,
        capture_output=True,
    )

    assert result.returncode == (5 if required else 4), result.stderr
    assert "Unmarked revisions: r3" in result.stderr
    assert (root / "current").resolve().name == "v2.0.0"
    assert not (root / "shared/maintenance/enabled").exists()
    assert not (root / "shared/deployment/pending.json").exists()
    commands = (state / "lifecycle.log").read_text()
    assert " stop " not in commands and " alembic upgrade " not in commands


def test_manifest_update_without_migration_skips_backup(tmp_path: Path) -> None:
    root, state, environment = _write_runtime(tmp_path)
    manifest = _write_manifest_release(tmp_path)

    result = subprocess.run(
        ["bash", str(CLI), "update", str(manifest), "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    docker_log_path = Path(environment["FAKE_DOCKER_LOG"])
    assert result.returncode == 0, result.stderr + (
        docker_log_path.read_text(encoding="utf-8") if docker_log_path.exists() else ""
    )
    assert (root / "current").resolve().name == "v3.0.0"
    assert (root / "previous").resolve().name == "v2.0.0"
    assert not (root / "shared/maintenance/enabled").exists()
    docker_log = docker_log_path.read_text(encoding="utf-8")
    assert "backup-cron /usr/local/bin/noquitlingo-backup" not in docker_log
    assert "alembic upgrade" not in docker_log
    assert "up -d --no-build postgres" not in docker_log
    assert "exec -T gateway wget" in docker_log
    events = [
        line.split("\t", 2)
        for line in (state / "lifecycle.log").read_text(encoding="utf-8").splitlines()
    ]
    startup = [event for event in events if "up -d --no-build --no-deps" in event[2]]
    assert startup and all(event[0] == "on" for event in startup)
    # This fixture's legacy App lacks protocol 1; maintenance adoption completes
    # before public ingress is verified with maintenance disabled.
    assert any(
        event[0] == "off" and "exec -T gateway wget" in event[2] for event in events
    )


@pytest.mark.parametrize("revision", ["r2", "r3"], ids=["same-revision", "migration"])
def test_update_keeps_maintenance_through_internal_health(
    tmp_path: Path, revision: str
) -> None:
    root, state, environment = _write_runtime(tmp_path)
    manifest = _write_manifest_release(tmp_path, revision=revision)

    result = subprocess.run(
        ["bash", str(CLI), "update", str(manifest), "--keep-maintenance", "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    docker_log = Path(environment["FAKE_DOCKER_LOG"]).read_text(encoding="utf-8")
    assert result.returncode == 0, result.stderr + docker_log
    assert (root / "current").resolve().name == "v3.0.0"
    assert (root / "previous").resolve().name == "v2.0.0"
    assert (root / "shared/maintenance/enabled").exists()
    assert "maintenance remains enabled" in result.stdout
    assert "Ingress verification and resume are still pending" in result.stdout
    assert "run: noquitlingo resume" in result.stdout
    startup = "up -d --no-build --no-deps dictionary-service app gateway"
    assert docker_log.index(startup) < docker_log.index("exec -T app curl")
    assert "exec -T app curl -fsS http://127.0.0.1:8000/readyz" in docker_log
    assert "exec -T dictionary-service curl" in docker_log
    assert "exec -T gateway nginx -t" in docker_log
    assert "exec -T gateway wget" not in docker_log
    assert "up -d --no-build postgres" not in docker_log
    assert (state / "upgraded").exists() == (revision == "r3")
    assert bool(list((root / "shared/backups").glob("*.sql.gz"))) == (revision == "r3")
    assert ("alembic upgrade r3" in docker_log) == (revision == "r3")

    events = [
        line.split("\t", 2)
        for line in (state / "lifecycle.log").read_text(encoding="utf-8").splitlines()
    ]
    target_events = [event for event in events if event[1] == "releases/v3.0.0"]
    assert target_events
    assert all(maintenance == "on" for maintenance, _, _ in target_events)
    if revision == "r3":
        writer_stop = next(event for event in events if " stop app " in event[2])
        assert writer_stop[:2] == ["on", "releases/v2.0.0"]
        assert docker_log.index("backup-cron /usr/local/bin/noquitlingo-backup") < (
            docker_log.index("alembic upgrade r3")
        )
    else:
        assert "backup-cron /usr/local/bin/noquitlingo-backup" not in docker_log
        assert " stop app " not in docker_log


def test_held_update_internal_health_failure_leaves_maintenance(tmp_path: Path) -> None:
    root, _, environment = _write_runtime(tmp_path)
    manifest = _write_manifest_release(tmp_path)
    environment["FAKE_APP_HEALTH_FAIL"] = "1"

    result = subprocess.run(
        ["bash", str(CLI), "update", str(manifest), "--keep-maintenance", "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    assert result.returncode != 0
    assert (root / "current").resolve().name == "v3.0.0"
    assert (root / "previous").resolve().name == "v2.0.0"
    assert (root / "shared/maintenance/enabled").exists()
    assert "App is not database-ready" in result.stderr
    assert "NoQuitLingo remains in maintenance" in result.stderr
    docker_log = Path(environment["FAKE_DOCKER_LOG"]).read_text(encoding="utf-8")
    assert "exec -T gateway wget" not in docker_log


def test_resume_checks_health_without_migration_rotation_or_cleanup(
    tmp_path: Path,
) -> None:
    root, state, environment = _write_runtime(tmp_path)
    retained = _write_release(root, "v0.9.0", "r0", "8", "9")
    marker = root / "shared/maintenance/enabled"
    marker.touch()
    links = [(root / name).readlink() for name in ("current", "previous")]
    archives = {
        path: path.read_bytes() for path in (root / "releases").glob("*/images/*.tar")
    }

    result = subprocess.run(
        ["bash", str(CLI), "resume"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    docker_log = Path(environment["FAKE_DOCKER_LOG"]).read_text(encoding="utf-8")
    assert result.returncode == 0, result.stderr + docker_log
    assert "Resumed NoQuitLingo v2.0.0" in result.stdout
    assert not marker.exists()
    assert [(root / name).readlink() for name in ("current", "previous")] == links
    assert retained.is_dir()
    assert {path: path.read_bytes() for path in archives} == archives
    assert not (state / "upgraded").exists()
    assert not (state / "downgraded").exists()
    assert not list((root / "shared/backups").iterdir())
    assert "validate-release" in docker_log
    assert "validate-env" in docker_log
    assert "alembic upgrade" not in docker_log
    assert "alembic downgrade" not in docker_log
    assert "dropdb" not in docker_log
    assert "psql -v ON_ERROR_STOP=1" not in docker_log
    assert "image rm" not in docker_log
    assert "Recover:" not in result.stderr
    startup = "up -d --no-build --no-deps dictionary-service app gateway"
    assert docker_log.index(startup) < docker_log.index(" ps -q app")
    assert "up -d --no-build postgres" not in docker_log
    assert "wget -qO- http://127.0.0.1/health" in docker_log
    assert "wget -qO- http://127.0.0.1/\n" in docker_log
    events = [
        line.split("\t", 2)
        for line in (state / "lifecycle.log")
        .read_text(encoding="utf-8")
        .splitlines()[1:]
    ]
    assert all(
        maintenance == ("off" if "exec -T gateway wget" in command else "on")
        for maintenance, _, command in events
    )


@pytest.mark.parametrize(
    ("failure", "error"),
    [
        ("FAKE_APP_HEALTH_FAIL", "App is not database-ready"),
        ("FAKE_GATEWAY_HEALTH_FAIL", "Ingress or Web root health verification failed"),
    ],
    ids=["internal", "ingress"],
)
def test_resume_health_failure_leaves_maintenance(
    tmp_path: Path, failure: str, error: str
) -> None:
    root, state, environment = _write_runtime(tmp_path)
    environment[failure] = "1"
    marker = root / "shared/maintenance/enabled"
    assert not marker.exists()

    result = subprocess.run(
        ["bash", str(CLI), "resume"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    assert result.returncode != 0
    assert error in result.stderr
    assert "NoQuitLingo remains in maintenance" in result.stderr
    assert "Recover:" not in result.stderr
    assert marker.exists()
    assert (root / "current").resolve().name == "v2.0.0"
    assert (root / "previous").resolve().name == "v1.0.0"
    assert not (state / "upgraded").exists()
    assert not (state / "downgraded").exists()
    assert not list((root / "shared/backups").iterdir())
    events = [
        line.split("\t", 2)
        for line in (state / "lifecycle.log")
        .read_text(encoding="utf-8")
        .splitlines()[1:]
    ]
    assert events
    assert all(
        maintenance == ("off" if "exec -T gateway wget" in command else "on")
        for maintenance, _, command in events
    )
    assert any("exec -T gateway wget" in command for _, _, command in events) == (
        failure == "FAKE_GATEWAY_HEALTH_FAIL"
    )


@pytest.mark.parametrize(
    ("arguments", "error"),
    [
        (["update", "--keep-maintenance"], "Online releases are not configured"),
        (["update", "--keep-maintenance=true"], "Unknown update option"),
        (
            ["update", "one.json", "two.json", "--keep-maintenance"],
            "update accepts one Release manifest",
        ),
        (["resume", "--yes"], "resume accepts no arguments"),
        (["resume", "release-manifest.json"], "resume accepts no arguments"),
        (["resume", "--keep-maintenance"], "resume accepts no arguments"),
    ],
    ids=[
        "no-release-source",
        "flag-value",
        "extra-manifest",
        "yes",
        "manifest",
        "hold",
    ],
)
def test_maintenance_commands_reject_invalid_requests_before_mutation(
    tmp_path: Path, arguments: list[str], error: str
) -> None:
    root, _, environment = _write_runtime(tmp_path)
    log_path = Path(environment["FAKE_DOCKER_LOG"])
    initial_log = log_path.read_text(encoding="utf-8")

    result = subprocess.run(
        ["bash", str(CLI), *arguments],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    assert result.returncode == 1
    assert error in result.stderr
    assert log_path.read_text(encoding="utf-8") == initial_log
    assert not (root / "shared/maintenance/enabled").exists()
    assert (root / "current").resolve().name == "v2.0.0"
    assert (root / "previous").resolve().name == "v1.0.0"


def test_update_refuses_postgres_identity_drift_before_mutation(
    tmp_path: Path,
) -> None:
    root, _, environment = _write_runtime(tmp_path)
    manifest = _write_manifest_release(tmp_path)
    environment["FAKE_POSTGRES_CONTAINER_ID"] = f"sha256:{'8' * 64}"

    result = subprocess.run(
        ["bash", str(CLI), "update", str(manifest), "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    assert result.returncode != 0
    assert "does not match runtime identity" in result.stderr
    assert (root / "current").resolve().name == "v2.0.0"
    assert (root / "previous").resolve().name == "v1.0.0"
    assert not (root / "shared/maintenance/enabled").exists()
    docker_log = Path(environment["FAKE_DOCKER_LOG"]).read_text(encoding="utf-8")
    assert "backup-cron /usr/local/bin/noquitlingo-backup" not in docker_log
    assert "alembic upgrade" not in docker_log


@pytest.mark.parametrize("expanded_schema", [False, True])
def test_compatible_rollback_skips_backup_and_downgrade(
    tmp_path: Path, expanded_schema: bool
) -> None:
    root, _, environment = _write_runtime(tmp_path)
    previous = (root / "previous").resolve()
    if expanded_schema:
        routing = root / "shared/deployment"
        routing.mkdir()
        (routing / "expansion.json").write_text(
            json.dumps(
                {
                    "source": str(previous),
                    "source_image": "sha256:" + "1" * 64,
                    "from_revision": "r1",
                    "to_revision": "r2",
                }
            )
        )
    else:
        bootstrap = previous / "release-bootstrap.env"
        bootstrap.write_text(
            bootstrap.read_text(encoding="utf-8").replace(
                "ALEMBIC_REVISION=r1", "ALEMBIC_REVISION=r2"
            ),
            encoding="utf-8",
        )

    result = subprocess.run(
        ["bash", str(CLI), "rollback", "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    docker_log_path = Path(environment["FAKE_DOCKER_LOG"])
    assert result.returncode == 0, result.stderr + (
        docker_log_path.read_text(encoding="utf-8") if docker_log_path.exists() else ""
    )
    assert (root / "current").resolve().name == "v1.0.0"
    assert (root / "previous").resolve().name == "v2.0.0"
    assert not (root / "shared/maintenance/enabled").exists()
    docker_log = docker_log_path.read_text(encoding="utf-8")
    assert "backup-cron /usr/local/bin/noquitlingo-backup" not in docker_log
    assert "alembic downgrade" not in docker_log
    if expanded_schema:
        status = subprocess.run(
            ["bash", str(CLI), "status", "--json"],
            env=environment,
            text=True,
            capture_output=True,
            check=True,
        )
        report = json.loads(status.stdout)
        assert report["alembic_compatible"] is True
        assert report["expected_alembic_revision"] == "r1"
        assert report["observed_alembic_revision"] == "r2"


def test_manifest_update_with_migration_backs_up_and_upgrades(tmp_path: Path) -> None:
    root, state, environment = _write_runtime(tmp_path)
    manifest = _write_manifest_release(tmp_path, revision="r3")

    result = subprocess.run(
        ["bash", str(CLI), "update", str(manifest), "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    docker_log_path = Path(environment["FAKE_DOCKER_LOG"])
    assert result.returncode == 0, result.stderr + (
        docker_log_path.read_text(encoding="utf-8") if docker_log_path.exists() else ""
    )
    assert (root / "current").resolve().name == "v3.0.0"
    assert (root / "previous").resolve().name == "v2.0.0"
    assert (state / "upgraded").exists()
    assert not (root / "shared/maintenance/enabled").exists()
    assert list((root / "shared/backups").glob("*.sql.gz"))
    docker_log = docker_log_path.read_text(encoding="utf-8")
    assert "backup-cron /usr/local/bin/noquitlingo-backup" in docker_log
    assert "alembic upgrade r3" in docker_log
    assert "up -d --no-build postgres" not in docker_log
    assert docker_log.index("backup-cron /usr/local/bin/noquitlingo-backup") < (
        docker_log.index("alembic upgrade r3")
    )
    assert docker_log.index("alembic upgrade r3") < docker_log.index(
        "up -d --no-build --no-deps dictionary-service app gateway"
    )


def test_manifest_migration_failure_recovers_old_release(tmp_path: Path) -> None:
    root, state, environment = _write_runtime(tmp_path)
    manifest = _write_manifest_release(tmp_path, revision="r3")
    environment["FAKE_MIGRATION_FAIL"] = "1"

    result = subprocess.run(
        ["bash", str(CLI), "update", str(manifest), "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    assert result.returncode != 0
    assert "Alembic upgrade failed" in result.stderr
    assert "Safety backup:" in result.stderr
    assert "Automatically restored NoQuitLingo v2.0.0" in result.stderr
    assert (root / "current").resolve().name == "v2.0.0"
    assert (root / "previous").resolve().name == "v1.0.0"
    assert not (root / "shared/maintenance/enabled").exists()
    assert list((root / "shared/backups").glob("*.sql.gz"))
    assert (root / "releases/v3.0.0/release-manifest.json").is_file()
    events = (state / "lifecycle.log").read_text(encoding="utf-8").splitlines()
    startup = " up -d --no-build --no-deps dictionary-service app gateway"
    startup_events = [event for event in events if startup in event]
    assert len(startup_events) == 1
    assert startup_events[0].startswith("on\treleases/v2.0.0\t")
    restored_ingress = [event for event in events if " exec -T gateway wget " in event]
    assert restored_ingress and all(
        event.startswith("off\treleases/v2.0.0\t") for event in restored_ingress
    )
    docker_log = Path(environment["FAKE_DOCKER_LOG"]).read_text(encoding="utf-8")
    assert docker_log.index("alembic upgrade r3") < docker_log.index(startup)
    assert "alembic downgrade" not in docker_log
    assert "dropdb" not in docker_log


@pytest.mark.parametrize(
    ("step", "failure", "error"),
    [
        ("backup", "FAKE_CONTENT_PREFLIGHT_FAIL", "Content backup preflight failed"),
        ("health", "FAKE_UNREADY_RELEASE", "App is not database-ready"),
    ],
)
def test_failed_maintenance_update_recovers_on_source_revision(
    tmp_path: Path, step: str, failure: str, error: str
) -> None:
    root, _, environment = _write_runtime(tmp_path)
    manifest = _write_manifest_release(
        tmp_path, revision="r3" if step == "backup" else "r2"
    )
    environment[failure] = "1" if step == "backup" else "v3.0.0"

    result = subprocess.run(
        ["bash", str(CLI), "update", str(manifest), "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    assert result.returncode != 0
    assert error in result.stderr
    assert "Automatically restored NoQuitLingo v2.0.0" in result.stderr
    assert (root / "current").resolve().name == "v2.0.0"
    assert (root / "previous").resolve().name == "v1.0.0"
    assert not (root / "shared/maintenance/enabled").exists()


@pytest.mark.parametrize(
    ("failure", "error"),
    [
        ("advanced", "Automatic recovery requires Alembic revision r2. Observed r3."),
        ("unreadable", "Unable to read the Alembic revision for automatic recovery"),
        ("running", "A writer is still running: migrator-container"),
    ],
)
def test_failed_migration_keeps_maintenance_if_recovery_is_unsafe(
    tmp_path: Path, failure: str, error: str
) -> None:
    root, _, environment = _write_runtime(tmp_path)
    manifest = _write_manifest_release(tmp_path, revision="r3")
    environment["FAKE_MIGRATION_FAIL"] = failure

    result = subprocess.run(
        ["bash", str(CLI), "update", str(manifest), "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    assert result.returncode != 0
    assert error in result.stderr
    assert "NoQuitLingo remains in maintenance" in result.stderr
    assert (root / "current").resolve().name == "v3.0.0"
    assert (root / "previous").resolve().name == "v2.0.0"
    assert (root / "shared/maintenance/enabled").exists()
    assert list((root / "shared/backups").glob("*.sql.gz"))
    docker_log = Path(environment["FAKE_DOCKER_LOG"]).read_text(encoding="utf-8")
    assert "up -d --no-build --no-deps dictionary-service app gateway" not in docker_log
    assert "alembic downgrade" not in docker_log
    assert "dropdb" not in docker_log


@pytest.mark.parametrize(
    ("failure", "selected_release", "error"),
    [
        ("already-held", "v3.0.0", "Alembic upgrade failed"),
        ("source-health", "v2.0.0", "App is not database-ready"),
        ("target-health", "v3.0.0", "App is not database-ready"),
    ],
)
def test_failed_update_keeps_ingress_closed_without_healthy_source(
    tmp_path: Path, failure: str, selected_release: str, error: str
) -> None:
    root, state, environment = _write_runtime(tmp_path)
    manifest = _write_manifest_release(tmp_path, revision="r3")
    maintenance = root / "shared/maintenance/enabled"
    if failure == "already-held":
        maintenance.touch()
    else:
        environment["FAKE_UNREADY_RELEASE"] = selected_release
    if failure != "target-health":
        environment["FAKE_MIGRATION_FAIL"] = "1"

    result = subprocess.run(
        ["bash", str(CLI), "update", str(manifest), "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    assert result.returncode != 0
    assert error in result.stderr
    assert "Automatically restored" not in result.stderr
    assert maintenance.exists()
    assert (root / "current").resolve().name == selected_release
    assert (state / "upgraded").exists() == (failure == "target-health")
    docker_log = Path(environment["FAKE_DOCKER_LOG"]).read_text(encoding="utf-8")
    assert "exec -T gateway wget" not in docker_log


def _write_restore_input(root):
    backup = root / "shared/backups/restore-input.sql.gz"
    with gzip.open(backup, "wb") as stream:
        stream.write(b"SELECT 1;\n")
    backup.with_name(backup.name + ".manifest.json").write_text(
        "{}\n", encoding="utf-8"
    )
    return backup


@pytest.mark.parametrize(
    "failure",
    [
        "FAKE_CONTENT_MOUNTS_FAIL",
        "FAKE_CONTENT_VALIDATION_FAIL",
        "FAKE_CONTENT_RESTORE_FAIL",
    ],
)
def test_restore_content_failure_blocks_app_start(tmp_path, failure):
    root, state, environment = _write_runtime(tmp_path)
    backup = _write_restore_input(root)
    environment[failure] = "1"
    result = subprocess.run(
        ["bash", str(CLI), "restore", str(backup), "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode != 0
    imported = failure == "FAKE_CONTENT_RESTORE_FAIL"
    assert (state / "downgraded").exists() is imported
    assert (root / "shared/recovery-incomplete").exists() is imported
    assert (root / "shared/maintenance/enabled").exists() is imported
    log = Path(environment["FAKE_DOCKER_LOG"]).read_text()
    assert "up -d --no-build --no-deps dictionary-service app gateway" not in log


def test_partial_restore_requires_flag_and_keeps_startup_blocked(tmp_path):
    root, state, environment = _write_runtime(tmp_path)
    backup = _write_restore_input(root)
    environment["FAKE_RESTORE_MANIFEST_VERSION"] = "1"
    command = ["bash", str(CLI), "restore", str(backup), "--yes"]
    refused = subprocess.run(
        command, env=environment, text=True, capture_output=True, check=False
    )
    assert refused.returncode != 0
    assert "--database-only" in refused.stderr
    assert not (state / "downgraded").exists()
    result = subprocess.run(
        [*command, "--database-only"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert (state / "downgraded").exists()
    assert (root / "shared/recovery-incomplete").exists()
    assert (root / "shared/maintenance/enabled").exists()
    resumed = subprocess.run(
        ["bash", str(CLI), "resume"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert resumed.returncode != 0
    assert "Content recovery is incomplete" in resumed.stderr
    log = Path(environment["FAKE_DOCKER_LOG"]).read_text()
    assert "up -d --no-build --no-deps dictionary-service app gateway" not in log


def test_content_export_failure_does_not_restart_writers(tmp_path):
    root, _, environment = _write_runtime(tmp_path)
    environment["FAKE_CONTENT_EXPORT_FAIL"] = "1"
    result = subprocess.run(
        ["bash", str(CLI), "backup"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode != 0
    assert (root / "shared/maintenance/enabled").exists()
    log = Path(environment["FAKE_DOCKER_LOG"]).read_text()
    assert "up -d" not in log


@pytest.mark.parametrize("owner", ["current", "previous"])
def test_cleanup_preserves_reused_gateway_for_offline_rollback(tmp_path, owner):
    root, _, environment = _write_runtime(tmp_path)
    retired = root / "releases/v0.9.0"
    retired.mkdir()
    gateway = "noquitlingo/gateway:v0.9.0-amd64"
    (retired / "release-bootstrap.env").write_text(
        f"APP_IMAGE_REF=noquitlingo/app:v0.9.0-amd64\nGATEWAY_IMAGE_REF={gateway}\n"
    )
    bootstrap = root / owner / "release-bootstrap.env"
    lines = bootstrap.read_text().splitlines()
    reference = next(line for line in lines if line.startswith("GATEWAY_IMAGE_REF="))
    lines[lines.index(reference)] = f"GATEWAY_IMAGE_REF=docker.io/{gateway}"
    bootstrap.write_text("\n".join(lines) + "\n")

    result = subprocess.run(
        ["bash", str(CLI), "cleanup"], env=environment, text=True, capture_output=True
    )

    assert result.returncode == 0, result.stderr
    assert not retired.exists()
    commands = Path(environment["FAKE_DOCKER_LOG"]).read_text().splitlines()
    assert [line for line in commands if line.startswith("image rm ")] == [
        "image rm noquitlingo/app:v0.9.0-amd64"
    ]


@pytest.mark.parametrize("invalid", [None, 1, "all"])
def test_retention_keeps_verified_survivor_and_refuses_to_prune_without_one(
    tmp_path, invalid
):
    root, _, environment = _write_runtime(tmp_path)
    backup_root = root / "shared/backups"
    artifacts = []
    for index, version in enumerate((3, 3, 2), 1):
        backup = backup_root / f"lumoralingo-2026010{index}.sql.gz"
        backup.write_bytes(b"SQL fixture")
        manifest = backup.with_name(backup.name + ".manifest.json")
        manifest.write_text('{"manifest_version":' + str(version) + "}\n")
        backup.with_name(backup.name + ".podcast-clips.tar.gz").touch()
        content = backup.with_name(backup.name + ".content")
        content.mkdir()
        (content / "manifest.json").write_text("{}\n")
        os.utime(manifest, (1, 1))
        artifacts.append((backup, content))
    if invalid is not None:
        environment["FAKE_INVALID_BACKUP"] = (
            "all" if invalid == "all" else artifacts[invalid][0].name
        )
    result = subprocess.run(
        ["bash", str(CLI), "cleanup"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    for index, (backup, content) in enumerate(artifacts):
        kept = invalid == "all" or index == (0 if invalid == 1 else 1)
        assert backup.exists() is kept
        assert content.exists() is kept


def test_restore_keeps_expired_selected_input_during_safety_backup(tmp_path):
    root, state, environment = _write_runtime(tmp_path)
    original = _write_restore_input(root)
    backup = original.with_name("lumoralingo-20200101-restore.sql.gz")
    original.rename(backup)
    original.with_name(original.name + ".manifest.json").unlink()
    manifest = backup.with_name(backup.name + ".manifest.json")
    manifest.write_text('{"manifest_version":3}\n')
    os.utime(manifest, (1, 1))
    result = subprocess.run(
        ["bash", str(CLI), "restore", str(backup), "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert backup.exists() and manifest.exists()
    assert (state / "content-rebound").exists()


def test_incomplete_restore_retries_when_database_is_absent(tmp_path):
    root, state, environment = _write_runtime(tmp_path)
    backup = _write_restore_input(root)
    (root / "shared/recovery-incomplete").touch()
    (root / "shared/maintenance/enabled").touch()
    environment["FAKE_DATABASE_ABSENT"] = "1"
    environment["FAKE_REVISION_MISSING"] = "1"
    result = subprocess.run(
        ["bash", str(CLI), "restore", str(backup), "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert "no forensic SQL was available" in result.stderr
    assert not list((root / "shared/backups").glob("*.forensic.sql.gz"))
    assert (state / "content-rebound").exists()
    assert not (root / "shared/recovery-incomplete").exists()
    log = Path(environment["FAKE_DOCKER_LOG"]).read_text()
    assert log.index("dropdb --if-exists") < log.index("run --rm --no-deps db-admin")


def test_incomplete_restore_retries_without_an_alembic_table(tmp_path):
    root, state, environment = _write_runtime(tmp_path)
    backup = _write_restore_input(root)
    (root / "shared/recovery-incomplete").touch()
    (root / "shared/maintenance/enabled").touch()
    environment["FAKE_REVISION_MISSING"] = "1"
    result = subprocess.run(
        ["bash", str(CLI), "restore", str(backup), "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    forensic = list((root / "shared/backups").glob("*.forensic.sql.gz"))
    assert len(forensic) == 1
    assert forensic[0].name.startswith("noquitlingo-")
    assert b"partial schema forensic fixture" in gzip.decompress(
        forensic[0].read_bytes()
    )
    assert not forensic[0].with_name(forensic[0].name + ".manifest.json").exists()
    assert (state / "content-rebound").exists()
    assert (root / "shared/maintenance/enabled").exists()
    assert not (root / "shared/recovery-incomplete").exists()


def test_restore_can_stage_cleaned_release_and_hold_maintenance_for_acceptance(
    tmp_path: Path,
) -> None:
    root, state, environment = _write_runtime(tmp_path)
    removed_previous = (root / "previous").resolve()
    (root / "previous").unlink()
    shutil.rmtree(removed_previous)

    legacy_root = tmp_path / "legacy-descriptor"
    legacy_manifest = _write_release(legacy_root, "v1.0.0", "r1", "1", "3")
    backup = _write_restore_input(root)

    result = subprocess.run(
        [
            "bash",
            str(CLI),
            "restore",
            str(backup),
            "--release",
            str(legacy_manifest / "release-manifest.json"),
            "--yes",
        ],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    docker_log_path = Path(environment["FAKE_DOCKER_LOG"])
    assert result.returncode == 0, result.stderr + (
        docker_log_path.read_text(encoding="utf-8") if docker_log_path.exists() else ""
    )
    assert (root / "current").resolve().name == "v1.0.0"
    assert (root / "previous").resolve().name == "v2.0.0"
    assert (root / "shared/maintenance/enabled").exists()
    assert not (root / "shared/recovery-incomplete").exists()
    assert (root / "shared/local-recovery").exists()
    assert (state / "content-rebound").exists()


def test_rollback_backs_up_downgrades_and_swaps_releases(tmp_path: Path) -> None:
    root, state, environment = _write_runtime(tmp_path)

    result = subprocess.run(
        ["bash", str(CLI), "rollback", "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    docker_log_path = Path(environment["FAKE_DOCKER_LOG"])
    assert result.returncode == 0, result.stderr + (
        docker_log_path.read_text(encoding="utf-8") if docker_log_path.exists() else ""
    )
    assert (root / "current").resolve().name == "v1.0.0"
    assert (root / "previous").resolve().name == "v2.0.0"
    assert (state / "downgraded").exists()
    assert not (root / "shared/maintenance/enabled").exists()
    assert list((root / "shared/backups").glob("*.sql.gz"))
    assert (root / "shared/runtime.env").read_text(encoding="utf-8") == (
        "POSTGRES_IMAGE=lumoralingo/postgres:17-test\n"
        f"POSTGRES_IMAGE_ID=sha256:{'5' * 64}\n"
    )
    assert "PostgreSQL image remains:" in result.stdout
    docker_log = (tmp_path / "docker.log").read_text(encoding="utf-8")
    assert "/runtime/recovery.py validate" in docker_log
    assert "alembic downgrade r1" in docker_log
    assert "up -d --no-build --no-deps dictionary-service app gateway" in docker_log


def test_rollback_health_failure_keeps_maintenance_and_prints_recovery(
    tmp_path: Path,
) -> None:
    root, state, environment = _write_runtime(tmp_path)
    environment["FAKE_GATEWAY_HEALTH_FAIL"] = "1"

    result = subprocess.run(
        ["bash", str(CLI), "rollback", "--yes"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    assert result.returncode != 0
    assert (root / "shared/maintenance/enabled").exists()
    assert (root / "current").resolve().name == "v1.0.0"
    assert (root / "previous").resolve().name == "v2.0.0"
    assert (state / "downgraded").exists()
    assert "NoQuitLingo remains in maintenance." in result.stderr
    assert "Safety backup:" in result.stderr
    assert "Recover: noquitlingo restore" in result.stderr
