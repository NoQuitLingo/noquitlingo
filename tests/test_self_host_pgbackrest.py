"""Contracts of the Linux-only physical backup adapter and host CLI."""

import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from types import SimpleNamespace

import pytest
import yaml

pytest.importorskip("pwd", reason="Physical backup tools run in the Linux PG image")
SOURCE = Path("deploy/self-host/scripts/pgbackrest.py").resolve()
spec = importlib.util.spec_from_file_location("self_host_pgbackrest", SOURCE)
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)
RUNTIME = SOURCE.parents[1]
SET = "20261111-120000F"


def configuration(**changes):
    return {
        "services": {
            "configuration": {
                "environment": {
                    "AWS_ACCESS_KEY_ID": "fixture-access",
                    "AWS_SECRET_ACCESS_KEY": "fixture-secret",
                    "AWS_BUCKET_NAME": "fixture-bucket",
                    "AWS_ENDPOINT_URL": "cos.ap-test.myqcloud.com",
                    **changes,
                }
            }
        }
    }


def repository():
    return (
        {"db": [{"id": 1, "repo-key": 1, "version": "17", "system-id": 123}]},
        [
            {
                "label": SET,
                "timestamp": {"stop": int(time.time())},
                "database": {"id": 1, "repo-key": 1},
                "annotation": {
                    "lumora-release": "v0.6.66",
                    "lumora-revision": "d48ec560b89a",
                    "lumora-scope": "database_only",
                },
            }
        ],
    )


def state(**changes):
    return {
        "archive_enabled": True,
        "in_recovery": False,
        "postgres_major": 17,
        "revision": "d48ec560b89a",
        "system_identifier": "123",
        "pending_wal": 0,
        "oldest_pending_seconds": 0,
        "last_archive_failed": False,
        **changes,
    }


def test_render_escrows_private_key_and_refuses_to_overwrite_it(tmp_path, monkeypatch):
    monkeypatch.setattr(
        backup.pwd,
        "getpwnam",
        lambda _: SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid()),
    )
    root = tmp_path / "private"
    result = backup.render(
        configuration(), root, "/lumoralingo/postgres-backups/fixture-12345678", 14
    )
    rendered = (root / "config/pgbackrest.conf").read_text()
    passphrase = (root / "config/repository-passphrase").read_text().strip()
    assert "repo1-s3-region=ap-test\n" in rendered
    assert "repo1-cipher-type=aes-256-cbc\n" in rendered
    assert "expire-auto=n\n" in rendered
    assert result["auto_expire"] is False
    assert f"repo1-cipher-pass={passphrase}\n" in rendered
    assert "fixture-secret" not in json.dumps(result)
    assert passphrase not in json.dumps(result)
    assert all(
        p.stat().st_mode & 0o777 == 0o700
        for p in (root, root / "config", root / "state")
    )
    assert all(p.stat().st_mode & 0o777 == 0o600 for p in (root / "config").iterdir())
    with pytest.raises(backup.BackupError) as error:
        backup.render(
            configuration(), root, "/lumoralingo/postgres-backups/fixture-12345678", 14
        )
    assert error.value.code == "backup.configuration_already_exists"
    assert (root / "config/repository-passphrase").read_text().strip() == passphrase


@pytest.mark.parametrize(
    "options,enabled", [([], False), (["--auto-expire", "true"], True)]
)
def test_render_cli_defaults_to_no_expiration_but_allows_opt_in(
    tmp_path, monkeypatch, capsys, options, enabled
):
    monkeypatch.setattr(
        backup.pwd,
        "getpwnam",
        lambda _: SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid()),
    )
    root = tmp_path / "private"
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "pgbackrest.py",
            "render",
            "--root",
            str(root),
            "--repo-path",
            "/lumoralingo/postgres-backups/fixture-12345678",
            *options,
        ],
    )
    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(configuration())))
    assert backup.main() == 0
    assert json.loads(capsys.readouterr().out)["auto_expire"] is enabled
    assert (
        f"expire-auto={'y' if enabled else 'n'}\n"
        in (root / "config/pgbackrest.conf").read_text()
    )


@pytest.fixture
def private_repository(tmp_path, monkeypatch):
    monkeypatch.setattr(
        backup.pwd,
        "getpwnam",
        lambda _: SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid()),
    )
    root = tmp_path / "private"
    backup.render(
        configuration(),
        root,
        "/lumoralingo/postgres-backups/fixture-12345678",
        14,
    )
    path = root / "config/pgbackrest.conf"
    monkeypatch.setattr(backup, "CONFIG", str(path))
    monkeypatch.setattr(backup, "status", lambda **kwargs: {"status": "healthy"})
    return path


@pytest.mark.parametrize("dry_run", [True, False])
def test_off_host_expiration_binds_repository_but_requires_its_own_key(
    private_repository, monkeypatch, dry_run
):
    context = backup.cleanup_context()
    assert context["auto_expire"] is False
    original = private_repository.read_text()
    private_repository.write_text(
        original.replace("fixture-access", "cleanup-access").replace(
            "fixture-secret", "cleanup-secret"
        )
    )
    calls = []
    monkeypatch.setattr(backup, "native", lambda *args: calls.append(args))
    result = backup.expire_repository(
        context["repository_fingerprint"],
        context["credential_fingerprint"],
        dry_run=dry_run,
    )
    assert result == {
        "status": "dry_run" if dry_run else "expired",
        "retention_days": 14,
    }
    assert calls == [
        ("expire", "--repo=1", "--dry-run") if dry_run else ("expire", "--repo=1")
    ]
    assert "fixture-access" not in json.dumps(context)
    assert "fixture-secret" not in json.dumps(context)


@pytest.mark.parametrize(
    "failure,code",
    [
        ("automatic", "backup.automatic_expiration_enabled"),
        ("legacy_default", "backup.automatic_expiration_enabled"),
        ("unhealthy", "backup.cleanup_requires_healthy_backup"),
        ("same_key", "backup.cleanup_requires_separate_credentials"),
        ("retention", "backup.cleanup_repository_mismatch"),
        ("command_override", "backup.invalid_cleanup_configuration"),
    ],
)
def test_expiration_refuses_unsafe_context(
    private_repository, monkeypatch, failure, code
):
    context = backup.cleanup_context()
    text = private_repository.read_text()
    if failure == "automatic":
        private_repository.write_text(text.replace("expire-auto=n", "expire-auto=y"))
    elif failure == "legacy_default":
        private_repository.write_text(text.replace("expire-auto=n\n", ""))
    elif failure == "unhealthy":
        monkeypatch.setattr(
            backup, "status", lambda **kwargs: {"error_code": "unhealthy"}
        )
    elif failure == "retention":
        private_repository.write_text(
            text.replace("repo1-retention-full=14", "repo1-retention-full=1")
        )
    elif failure == "command_override":
        private_repository.write_text(
            text + "\n[global:expire]\nrepo1-retention-full=1\n"
        )
    monkeypatch.setattr(
        backup, "native", lambda *args: pytest.fail("unsafe expiration reached S3")
    )
    with pytest.raises(backup.BackupError) as error:
        if failure in {"automatic", "legacy_default", "unhealthy"}:
            backup.cleanup_context()
        else:
            backup.expire_repository(
                context["repository_fingerprint"],
                context["credential_fingerprint"],
                dry_run=False,
            )
    assert error.value.code == code


@pytest.mark.parametrize(
    "changes,path",
    [
        ({}, "/application/uploads"),
        ({}, "/backups/postgres/fixture-12345678/../application"),
        (
            {"AWS_ENDPOINT_URL": "https://s3.us-west-004.backblazeb2.com"},
            "/backups/postgres/fixture-12345678",
        ),
        (
            {
                "AWS_ENDPOINT_URL": "https://s3.us-west-004.backblazeb2.com",
                "AWS_REGION": "us-east-1",
            },
            "/backups/postgres/fixture-12345678",
        ),
        (
            {"AWS_ENDPOINT_URL": "http://unsafe.invalid"},
            "/lumoralingo/postgres-backups/fixture-12345678",
        ),
        (
            {"AWS_ENDPOINT_URL": "https://safe.invalid/a"},
            "/lumoralingo/postgres-backups/fixture-12345678",
        ),
        (
            {"AWS_SECRET_ACCESS_KEY": "secret\ninjected-option=y"},
            "/lumoralingo/postgres-backups/fixture-12345678",
        ),
    ],
)
def test_render_rejects_unsafe_input_before_writing(tmp_path, changes, path):
    with pytest.raises(backup.BackupError):
        backup.render(configuration(**changes), tmp_path / "private", path, 14)
    assert list(tmp_path.iterdir()) == []


def test_postgres_uses_init_to_reap_cancelled_backup_workers():
    overlay = yaml.safe_load((RUNTIME / "compose.pgbackrest.yml").read_text())
    assert overlay["services"]["postgres"]["init"] is True


def test_b2_render_uses_backup_scoped_path_and_explicit_time_retention(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(
        backup.pwd,
        "getpwnam",
        lambda _: SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid()),
    )
    root = tmp_path / "private"
    result = backup.render(
        configuration(
            AWS_ENDPOINT_URL="https://s3.us-west-004.backblazeb2.com",
            AWS_REGION="us-west-004",
        ),
        root,
        "/backups/postgres/fixture-12345678",
        30,
        auto_expire=True,
    )
    rendered = (root / "config/pgbackrest.conf").read_text()
    assert "repo1-path=/backups/postgres/fixture-12345678\n" in rendered
    assert "repo1-s3-region=us-west-004\n" in rendered
    assert "repo1-retention-full-type=time\nrepo1-retention-full=30\n" in rendered
    assert "expire-auto=y\n" in rendered
    assert result["retention_days"] == 30


@pytest.mark.parametrize("low_directory", ["data", "wal"])
def test_health_fails_for_low_database_or_separate_wal_disk(monkeypatch, low_directory):
    monkeypatch.setattr(backup, "information", repository)
    monkeypatch.setattr(backup, "database_state", state)

    def disk_usage(path):
        directory = "wal" if path.name == "pg_wal" else "data"
        return SimpleNamespace(
            free=512 if directory == low_directory else 4096, total=8192
        )

    monkeypatch.setattr(backup.shutil, "disk_usage", disk_usage)
    result = backup.status(require_healthy=True, min_free_bytes=1024)
    assert result["error_code"] == "backup.check_failed"
    assert (
        result["wal_free_bytes" if low_directory == "wal" else "database_free_bytes"]
        == 512
    )
    assert result["minimum_free_bytes"] == 1024


def test_historical_info_and_restore_share_view_without_live_database(
    tmp_path, monkeypatch
):
    stanza, sets = repository()
    payload = json.dumps(
        [{**stanza, "name": "lumoralingo", "status": {"code": 0}, "backup": sets}]
    )
    calls = []

    def native(*args):
        calls.append(args)
        return payload if args[0] == "info" else ""

    monkeypatch.setattr(backup, "native", native)
    monkeypatch.setattr(backup, "RESTORE_ROOT", tmp_path)
    monkeypatch.setattr(
        backup,
        "database_state",
        lambda: pytest.fail("recovery inspection contacted live PostgreSQL"),
    )
    view = "2026-11-11T15:00:00.987654+01:00"
    info = backup.repository_info(view)
    restored = backup.restore(SET, "2026-11-11T12:30:00Z", tmp_path, view)
    for call in calls:
        assert "--repo=1" in call
        assert "--repo-target-time=2026-11-11 14:00:00+00:00" in call
    assert info["backups"][0]["backup"] == SET
    assert info["status"] == "repository_only"
    assert "--target=2026-11-11 12:30:00+00:00" in calls[-1]
    assert restored["repository_target_time"] == "2026-11-11T14:00:00+00:00"
    assert restored["application_start_permitted"] is False


@pytest.mark.parametrize(
    "target", ["2026-11-11T12:30:00", "not-a-time", "1969-12-31T23:59:59Z"]
)
def test_invalid_repository_time_is_rejected_before_storage_access(monkeypatch, target):
    monkeypatch.setattr(
        backup, "native", lambda *args: pytest.fail("invalid view reached storage")
    )
    with pytest.raises(backup.BackupError):
        backup.repository_info(target)


@pytest.mark.parametrize("stream", ["stdout", "stderr"])
def test_native_failure_exposes_only_stable_code(stream):
    with pytest.raises(backup.BackupError) as error:
        backup.checked(
            [
                "python3",
                "-c",
                f"import sys;sys.{stream}.write('ERROR: [082]: fixture-secret https://private.invalid');sys.exit(1)",
            ]
        )
    assert error.value.code == "backup.tool_failed"
    assert error.value.native_code == 82
    assert "fixture-secret" not in str(error.value)


@pytest.mark.parametrize(
    "age,changes,healthy",
    [
        (0, {}, True),
        (27 * 3600, {}, False),
        (0, {"oldest_pending_seconds": 901}, False),
        (0, {"last_archive_failed": True}, False),
        (0, {"in_recovery": True}, False),
        (0, {"system_identifier": "another-cluster"}, False),
        (0, {"postgres_major": 18}, False),
    ],
)
def test_health_reports_backup_age_and_wal_failures(monkeypatch, age, changes, healthy):
    stanza, sets = repository()
    sets[0]["timestamp"]["stop"] -= age
    monkeypatch.setattr(backup, "information", lambda: (stanza, sets))
    monkeypatch.setattr(backup, "database_state", lambda: state(**changes))
    monkeypatch.setattr(
        backup.shutil,
        "disk_usage",
        lambda _: SimpleNamespace(free=2 * 1024**3, total=8 * 1024**3),
    )
    result = backup.status(require_healthy=True)
    assert (result["status"] == "healthy") == healthy
    assert ("error_code" not in result) == healthy


def test_backup_records_supported_annotations_and_preserves_identity(
    tmp_path, monkeypatch
):
    stanza, sets = repository()
    sets[0]["info"] = {"size": 10000, "repository": {"size": 1000}}
    calls = []
    monkeypatch.setattr(backup, "STATE", tmp_path)
    monkeypatch.setattr(backup, "database_state", state)
    monkeypatch.setattr(backup, "information", lambda: (stanza, sets))
    monkeypatch.setattr(backup, "native", lambda *args: calls.append(args))
    result = backup.run("backup", "v0.6.66")
    assert result["repository_bytes"] == 1000
    assert result["scope"] == "database_only"
    assert "--annotation=lumora-revision=d48ec560b89a" in calls[0]
    assert json.loads((tmp_path / "last-success.json").read_text())["backup"] == SET


def test_restore_exports_time_target_with_archiving_disabled(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(backup, "RESTORE_ROOT", tmp_path)
    monkeypatch.setattr(backup, "information", repository)
    monkeypatch.setattr(backup, "native", lambda *args: calls.append(args))
    result = backup.restore(SET, "2026-11-11T13:00:00+01:00", tmp_path)
    assert "--archive-mode=off" in calls[0]
    assert "--target-action=pause" in calls[0]
    assert "--target=2026-11-11 12:00:00+00:00" in calls[0]
    assert result["base_revision"] == "d48ec560b89a"
    assert result["application_start_permitted"] is False


@pytest.mark.parametrize(
    "failure",
    [
        "nonempty",
        "missing_metadata",
        "invalid_release",
        "null_revision",
        "naive_target",
    ],
)
def test_restore_rejects_incomplete_or_unsafe_export(tmp_path, monkeypatch, failure):
    stanza, sets = repository()
    if failure == "nonempty":
        (tmp_path / "existing").touch()
    if failure == "missing_metadata":
        sets[0]["annotation"] = {}
    if failure == "invalid_release":
        sets[0]["annotation"]["lumora-release"] = "private-untrusted-value"
    if failure == "null_revision":
        sets[0]["annotation"]["lumora-revision"] = None
    monkeypatch.setattr(backup, "RESTORE_ROOT", tmp_path)
    monkeypatch.setattr(backup, "information", lambda: (stanza, sets))
    monkeypatch.setattr(
        backup,
        "native",
        lambda *args: pytest.fail("unsafe restore reached native tool"),
    )
    with pytest.raises(backup.BackupError):
        backup.restore(
            SET, "2026-11-11T13:00:00" if failure == "naive_target" else None, tmp_path
        )


def test_timeout_stops_child_workers_before_returning(tmp_path):
    marker = tmp_path / "orphan-write"
    child = f"import time;from pathlib import Path;time.sleep(.4);Path({str(marker)!r}).touch()"
    parent = f"import subprocess,sys,time;subprocess.Popen([sys.executable,'-c',{child!r}]);time.sleep(5)"
    with pytest.raises(backup.BackupError) as error:
        backup.checked([sys.executable, "-c", parent], timeout=0.1)
    assert error.value.code == "backup.tool_timeout"
    time.sleep(0.5)
    assert not marker.exists()


def test_silent_native_failure_preserves_pgbackrest_exit_code(monkeypatch):
    real_popen = subprocess.Popen
    monkeypatch.setattr(
        backup.subprocess,
        "Popen",
        lambda argv, **kwargs: real_popen(
            [sys.executable, "-c", "raise SystemExit(82)"], **kwargs
        ),
    )
    with pytest.raises(backup.BackupError) as error:
        backup.native("info")
    assert error.value.native_code == 82


def test_archive_rejects_files_outside_pgdata(monkeypatch):
    monkeypatch.setattr(
        backup,
        "native",
        lambda *args: pytest.fail("unsafe archive reached native tool"),
    )
    with pytest.raises(backup.BackupError) as error:
        backup.run("archive-push", wal_path="/private/000000010000000000000001")
    assert error.value.code == "backup.invalid_wal_path"


def shell(tmp_path, commands):
    source = (RUNTIME / "noquitlingo").read_text().rsplit('\nmain "$@"', 1)[0]
    library = tmp_path / "library"
    library.write_text(source)
    environment = {
        **os.environ,
        "NOQUITLINGO_ROOT": str(tmp_path / "root"),
        "NOQUITLINGO_RUNTIME_ROOT": str(RUNTIME),
        "NOQUITLINGO_BIN_PATH": str(tmp_path / "bin/noquitlingo"),
        "NOQUITLINGO_CRON_ROOT": str(tmp_path / "cron"),
    }
    return subprocess.run(
        ["bash", "-c", 'source "$1"\n' + commands, "test", str(library)],
        env=environment,
        text=True,
        capture_output=True,
    )


def test_restore_export_directories_are_private(tmp_path):
    result = shell(
        tmp_path,
        r"""
umask 0022
pgbackrest_image() { echo tools:fixture; }
verify_backup_destination() { :; }
env_value() { printf '%s/backups\n' "$NOQUITLINGO_ROOT"; }
docker() {
  printf '%s\n' "$@" >> "$NOQUITLINGO_ROOT/docker-arguments"
  if [[ "$*" == *'--entrypoint python3'* ]]; then
    printf '{"status":"exported"}\n'
  fi
}
cmd_pgbackrest_restore --set 20261111-120000F \
  --repo-target-time 2026-11-11T14:00:00Z \
  --destination "$NOQUITLINGO_ROOT/backups/physical-exports/restore"
""",
    )
    assert result.returncode == 0, result.stderr
    destination = tmp_path / "root/backups/physical-exports/restore"
    assert destination.stat().st_mode & 0o777 == 0o700
    assert (destination / "pgdata").stat().st_mode & 0o777 == 0o700
    assert (destination / "database-export.json").stat().st_mode & 0o777 == 0o600
    args = (tmp_path / "root/docker-arguments").read_text().splitlines()
    assert args[args.index("--repo-target-time") + 1] == "2026-11-11T14:00:00Z"


def test_repository_info_is_offline_and_forwards_historical_view(tmp_path):
    result = shell(
        tmp_path,
        r"""
pgbackrest_image() { echo tools:fixture; }
compose_for() { exit 99; }
docker() { printf '%s\n' "$@"; }
cmd_pgbackrest info --repo-target-time 2026-11-11T14:00:00Z
""",
    )
    assert result.returncode == 0, result.stderr
    args = result.stdout.splitlines()
    assert args[args.index("--repo-target-time") + 1] == "2026-11-11T14:00:00Z"
    assert "--read-only" in args
    assert not any("/data/postgres" in arg or "docker.sock" in arg for arg in args)


def test_runtime_image_update_preserves_backup_selection(tmp_path):
    result = shell(
        tmp_path,
        r"""
mkdir -p "$SHARED_ROOT"
printf 'PGBACKREST_ENABLED=true\nPGBACKREST_IMAGE=physical:17\nPOSTGRES_IMAGE=old:17\n' > "$RUNTIME_ENV"
write_runtime_image physical:17 "sha256:$(printf 'a%.0s' {1..64})"
cat "$RUNTIME_ENV"
""",
    )
    assert result.returncode == 0, result.stderr
    assert "PGBACKREST_ENABLED=true\n" in result.stdout
    assert "PGBACKREST_IMAGE=physical:17\n" in result.stdout
    assert result.stdout.count("POSTGRES_IMAGE=") == 1


def test_online_schedule_installs_observation_and_disabled_removes_it(tmp_path):
    result = shell(
        tmp_path,
        r"""
mkdir -p "$SHARED_ROOT"
printf 'PGBACKREST_ENABLED=true\n' > "$RUNTIME_ENV"
printf 'BACKUP_SCHEDULE=0 2 * * *\n' > "$USER_ENV"
configure_backup_schedule
cat "$NOQUITLINGO_CRON_ROOT/lumoralingo-lumoralingo"
printf 'BACKUP_SCHEDULE=disabled\n' > "$USER_ENV"
configure_backup_schedule
[[ ! -e "$NOQUITLINGO_CRON_ROOT/lumoralingo-lumoralingo" ]]
""",
    )
    assert result.returncode == 0, result.stderr
    assert "pgbackrest backup --scheduled" in result.stdout
    assert "pgbackrest status --check --quiet" in result.stdout


def test_failed_enable_can_retry_and_resume_cannot_bypass_first_backup(tmp_path):
    setup = r"""
mkdir -p "$SHARED_ROOT/pgbackrest"
if [[ ! -f "$RUNTIME_ENV" ]]; then
  printf 'PGBACKREST_ENABLED=false\nPGBACKREST_IMAGE_ID=sha256:%s\n' "$(printf 'a%.0s' {1..64})" > "$RUNTIME_ENV"
fi
current_release() { echo /release; }
pgbackrest_image() { echo tools:fixture; }
ensure_runtime_postgres_identity() { :; }
compose_for() { [[ "$*" != *exec* ]] || printf '70:70:/var/lib/postgresql/data'; }
docker() {
  case "$*" in
    *--entrypoint\ sh*) printf '70:70:/var/lib/postgresql/data' ;;
    *--entrypoint\ postgres*) echo 'postgres (PostgreSQL) 17.11' ;;
  esac
}
observed_postgres_version() { echo 17.11; }
bootstrap_value() { echo v0.6.66; }
confirm_operation() { :; }
enable_maintenance() { mkdir -p "$MAINTENANCE_ROOT"; touch "$MAINTENANCE_ROOT/enabled"; }
stop_writers() { :; }
create_backup() { echo safety >> "$SHARED_ROOT/events"; }
wait_for_service() { :; }
pgbackrest_exec() { [[ "$*" != *stanza-create* || "$TEST_FAIL" != true ]]; }
start_application_services() { require_backup_enable_complete; echo app >> "$SHARED_ROOT/events"; }
complete_health() { rm "$MAINTENANCE_ROOT/enabled"; }
"""
    first = shell(
        tmp_path,
        setup + "\nTEST_FAIL=true\ncmd_pgbackrest enable --passphrase-escrowed --yes\n",
    )
    assert first.returncode != 0
    shared = tmp_path / "root/shared"
    assert (shared / "pgbackrest/enable-incomplete").is_file()
    assert (shared / "maintenance/enabled").exists()
    assert (shared / "events").read_text() == "safety\n"
    resumed = subprocess.run(
        ["bash", str(RUNTIME / "noquitlingo"), "resume"],
        env={**os.environ, "NOQUITLINGO_ROOT": str(tmp_path / "root")},
        capture_output=True,
        text=True,
    )
    assert resumed.returncode == 1
    assert "enablement is incomplete" in resumed.stderr
    second = shell(
        tmp_path,
        setup
        + "\nTEST_FAIL=false\ncmd_pgbackrest enable --passphrase-escrowed --yes\n",
    )
    assert second.returncode == 0, second.stderr
    assert not (shared / "pgbackrest/enable-incomplete").exists()
    assert not (shared / "maintenance/enabled").exists()
    assert (shared / "events").read_text() == "safety\napp\n"


@pytest.mark.parametrize(
    "option,expected",
    [("", "false"), ("--no-auto-expire", "false"), ("--auto-expire", "true")],
)
def test_configure_forwards_expiration_choice_to_private_renderer(
    tmp_path, option, expected
):
    result = shell(
        tmp_path,
        r"""
mkdir -p "$SHARED_ROOT"
touch "$NOQUITLINGO_ROOT/s3.env" "$RUNTIME_ENV"
current_release() { echo /release; }
bootstrap_value() { echo linux/amd64; }
verify_image() { :; }
# The production command invokes Docker through env; keep this fixture offline.
env() { shift 2; docker "$@"; }
docker() {
  case "$1" in
    image) printf '17' ;;
    compose) printf '{}' ;;
    run)
      while [[ "$1" != --auto-expire ]]; do shift; done
      printf '%s' "$2" > "$NOQUITLINGO_ROOT/renderer-expiration"
      cat >/dev/null
      printf '{"status":"configured"}'
      ;;
  esac
}
cmd_pgbackrest configure --s3-env-file "$NOQUITLINGO_ROOT/s3.env" \
  --repo-path /lumoralingo/postgres-backups/fixture-12345678 \
  --image tools:fixture --image-id "sha256:$(printf 'a%.0s' {1..64})" """
        + option,
    )
    assert result.returncode == 0, result.stderr
    assert (tmp_path / "root/renderer-expiration").read_text() == expected


def test_cleanup_reservation_blocks_lifecycle_until_matching_worker_release(tmp_path):
    token = "a" * 64
    started = shell(
        tmp_path,
        r"""
mkdir -p "$SHARED_ROOT/pgbackrest"
current_release() { echo /release; }
pgbackrest_image() { :; }
pgbackrest_exec() { printf '{"retention_days":14}'; }
env_value() { printf 'sha256:%s' "$(printf 'b%.0s' {1..64})"; }
cmd_pgbackrest cleanup-begin --token "$(printf 'a%.0s' {1..64})"
""",
    )
    assert started.returncode == 0, started.stderr
    root = tmp_path / "root"
    marker = root / "shared/pgbackrest/cleanup-incomplete"
    assert marker.read_text().strip() == token
    assert marker.stat().st_mode & 0o777 == 0o600
    environment = {**os.environ, "NOQUITLINGO_ROOT": str(root)}

    def command(*arguments):
        return subprocess.run(
            ["bash", str(RUNTIME / "noquitlingo"), *arguments],
            env=environment,
            capture_output=True,
            text=True,
        )

    scheduled = command("pgbackrest", "backup", "--scheduled")
    assert scheduled.returncode == 0
    assert json.loads(scheduled.stdout)["reason"] == "cleanup_in_progress"
    update = command("update", "/nonexistent-release")
    assert update.returncode != 0
    assert "cleanup is incomplete" in update.stderr
    assert command("version").returncode == 0
    observation = shell(
        tmp_path,
        "current_release() { echo /release; }\n"
        "pgbackrest_exec() { exit 99; }\n"
        "cmd_pgbackrest status --check --quiet\n",
    )
    assert observation.returncode == 1
    assert json.loads(observation.stdout)["error_code"] == "backup.cleanup_incomplete"
    installed = subprocess.run(
        ["bash", str(RUNTIME / "install-runtime.sh"), str(RUNTIME)],
        env=environment,
        capture_output=True,
        text=True,
    )
    assert installed.returncode != 0
    assert "cleanup is incomplete" in installed.stderr
    rejected = command(
        "pgbackrest", "cleanup-end", "--token", "c" * 64, "--worker-stopped", "--yes"
    )
    assert rejected.returncode != 0 and marker.exists()
    released = command(
        "pgbackrest", "cleanup-end", "--token", token, "--worker-stopped", "--yes"
    )
    assert released.returncode == 0, released.stderr
    assert not marker.exists()


def test_scheduled_backup_skips_maintenance_without_contacting_database(tmp_path):
    result = shell(
        tmp_path,
        r"""
mkdir -p "$MAINTENANCE_ROOT"
touch "$MAINTENANCE_ROOT/enabled"
pgbackrest_exec() { exit 99; }
cmd_pgbackrest backup --scheduled
""",
    )
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {
        "status": "skipped",
        "reason": "maintenance_or_recovery",
    }
