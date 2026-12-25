from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest


RUNTIME_SOURCE = Path("deploy/self-host").resolve()
INSTALLER = RUNTIME_SOURCE / "install-runtime.sh"
NOQUITLINGO = RUNTIME_SOURCE / "noquitlingo"


def _write_sourceable_noquitlingo(tmp_path: Path) -> Path:
    source = NOQUITLINGO.read_text(encoding="utf-8")
    entrypoint = '\nmain "$@"'
    assert source.count(entrypoint) == 1
    library = tmp_path / "noquitlingo-library"
    library.write_text(source.rsplit(entrypoint, 1)[0] + "\n", encoding="utf-8")
    return library


def test_runtime_source_contains_host_management_files_only() -> None:
    installer = INSTALLER.read_text(encoding="utf-8")

    for required in (
        "runtime-version",
        "noquitlingo",
        "compose.yml",
        "compose.https.yml",
        "compose.guided.yml",
        "scripts/guided-install.sh",
        "scripts/guided-gateway.sh",
        "compose.config.yml",
        "compose.rolling.yml",
        "compose.gateway-blue.yml",
        "compose.gateway-green.yml",
        "scripts/bluegreen.py",
        "compose.pgbackrest.yml",
        "compose.override.yml.example",
        ".env.example",
        "scripts/backup.sh",
        "scripts/database.py",
        "scripts/recovery.py",
        "scripts/pgbackrest.sh",
        "scripts/pgbackrest.py",
    ):
        assert required in installer
    assert "gateway/" not in installer
    assert "postgres/" not in installer
    assert "cutover" not in installer


def test_template_change_requires_staged_runtime_bump(tmp_path, monkeypatch):
    git_local_vars = subprocess.check_output(
        ["git", "rev-parse", "--local-env-vars"], text=True
    )
    for name in git_local_vars.splitlines():
        monkeypatch.delenv(name, raising=False)

    def git(*args):
        subprocess.run(
            ["git", "-c", "core.autocrlf=false", *args],
            cwd=tmp_path,
            check=True,
            capture_output=True,
        )

    git("init", "--quiet", "--template=")
    git("config", "core.hooksPath", ".git/hooks")
    git("config", "user.name", "Runtime Test")
    git("config", "user.email", "runtime-test@example.invalid")
    runtime = tmp_path / "deploy" / "self-host"
    runtime.mkdir(parents=True)
    version = runtime / "runtime-version"
    template = runtime / ".env.example"
    version.write_bytes(b"2.5.9\n")
    template.write_bytes(b"EXAMPLE=before\n")
    git("add", "--", "deploy/self-host")
    git("commit", "--quiet", "--no-gpg-sign", "-m", "Initial Runtime")

    script = RUNTIME_SOURCE.parents[1] / "scripts" / "self_host_runtime.py"

    def check():
        return subprocess.run(
            [sys.executable, str(script)],
            cwd=tmp_path,
            check=False,
            capture_output=True,
            text=True,
        )

    template.write_bytes(b"EXAMPLE=before\r\n")
    git("add", "--", "deploy/self-host/.env.example")
    assert check().returncode == 0

    template.write_bytes(b"EXAMPLE=after\n")
    git("add", "--", "deploy/self-host/.env.example")
    version.write_bytes(b"2.5.10\n")
    rejected = check()
    assert rejected.returncode == 1
    assert (
        "Staged Runtime version 2.5.9 must be higher than 2.5.9 in HEAD"
        in rejected.stderr
    )
    assert "deploy/self-host/.env.example" in rejected.stderr

    git("add", "--", "deploy/self-host/runtime-version")
    version.write_bytes(b"2.5.9\n")
    assert check().returncode == 0


@pytest.mark.skipif(
    os.name == "nt" or shutil.which("bash") is None,
    reason="The self-host runtime targets Linux hosts.",
)
def test_cross_revision_update_uses_target_backup_validator(tmp_path: Path) -> None:
    backup_root = tmp_path / "backups"
    backup_root.mkdir()
    backup = backup_root / "snapshot.sql.gz"
    backup.write_bytes(b"database")
    backup.with_name(f"{backup.name}.manifest.json").write_text(
        "{}\n", encoding="utf-8"
    )
    validator_result = tmp_path / "validator-release"
    library = _write_sourceable_noquitlingo(tmp_path)
    target_release = "/releases/target"
    environment = {
        **os.environ,
        "NOQUITLINGO_ROOT": str(tmp_path / "noquitlingo"),
        "NOQUITLINGO_RUNTIME_ROOT": str(RUNTIME_SOURCE),
        "TEST_BACKUP_ROOT": str(backup_root),
        "TEST_VALIDATOR_RESULT": str(validator_result),
    }
    script = r"""
source "$1"
env_value() {
  case "$2" in
    BACKUP_ROOT) printf '%s\n' "$TEST_BACKUP_ROOT" ;;
    BACKUP_INCLUDE_CONTENT) printf '%s\n' true ;;
    *) return 1 ;;
  esac
}
bootstrap_value() {
  case "$2" in
    RELEASE_VERSION) printf '%s\n' 'v1.0.0' ;;
    ALEMBIC_REVISION) printf '%s\n' 'source_revision' ;;
    *) return 1 ;;
  esac
}
prepare_database_access() { :; }
verify_backup_destination() { :; }
verify_recovery_mounts() { :; }
verify_writers_stopped() { :; }
verify_database_quiescent() { :; }
compose_for() {
  printf '%s\n' 'Database backup complete: /backups/snapshot.sql.gz'
}
metadata_validate_backup() {
  printf '%s\n' "$1" > "$TEST_VALIDATOR_RESULT"
}
create_backup "/releases/source" "pre-update-v2.0.0" \
  "/releases/source" "/releases/target"
"""

    result = subprocess.run(
        ["bash", "-c", script, "noquitlingo-test", str(library)],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    assert result.returncode == 0, result.stderr
    assert validator_result.read_text(encoding="utf-8").strip() == target_release

    noquitlingo_source = NOQUITLINGO.read_text(encoding="utf-8")
    assert (
        'create_backup "$source" "pre-update-$target_version" "$backup_identity" "$target"'
        in noquitlingo_source
    )


@pytest.mark.skipif(os.name == "nt", reason="The runtime targets Linux Bash.")
def test_retention_keeps_latest_database_and_latest_complete_backups(tmp_path):
    backup_root = tmp_path / "backups"
    backup_root.mkdir()
    names = [
        "lumoralingo-20000101-obsolete.sql.gz",
        "lumoralingo-20000102-complete.sql.gz",
        "lumoralingo-20000103-database.sql.gz",
    ]
    for name in names:
        for suffix in ("", ".manifest.json", ".podcast-clips.tar.gz"):
            path = backup_root / (name + suffix)
            path.write_bytes(b"retention fixture")
            os.utime(path, (946684800, 946684800))
    library = _write_sourceable_noquitlingo(tmp_path)
    script = r"""
source "$1"
env_value() {
  case "$2" in
    BACKUP_ROOT) printf '%s\n' "$TEST_BACKUP_ROOT" ;;
    BACKUP_RETENTION_DAYS) printf '%s\n' 14 ;;
    *) return 1 ;;
  esac
}
verify_backup_destination() { :; }
current_release() { printf '%s\n' /release; }
metadata_validate_backup() { [[ "$2" == "$TEST_COMPLETE_BACKUP" ]]; }
cleanup_backup_retention "$TEST_LATEST_BACKUP"
"""
    result = subprocess.run(
        ["bash", "-c", script, "noquitlingo-test", str(library)],
        env={
            **os.environ,
            "NOQUITLINGO_ROOT": str(tmp_path / "noquitlingo"),
            "NOQUITLINGO_RUNTIME_ROOT": str(RUNTIME_SOURCE),
            "TEST_BACKUP_ROOT": str(backup_root),
            "TEST_COMPLETE_BACKUP": str(backup_root / names[1]),
            "TEST_LATEST_BACKUP": str(backup_root / names[2]),
        },
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert sorted(path.name for path in backup_root.glob("*.sql.gz")) == names[1:]
    assert not (backup_root / (names[0] + ".manifest.json")).exists()
    assert not (backup_root / (names[0] + ".podcast-clips.tar.gz")).exists()


@pytest.mark.skipif(os.name == "nt", reason="The runtime targets Linux Bash.")
@pytest.mark.parametrize("failure", ["render", "admin"])
def test_migration_stops_if_database_preparation_fails_in_conditional(
    tmp_path, failure
):
    library = _write_sourceable_noquitlingo(tmp_path)
    commands = tmp_path / "commands"
    script = r"""
source "$1"
prepare_service_environment() {
  [[ "$TEST_FAILURE" != render ]] || return 17
}
compose_for() {
  printf '%s\n' "$*" >> "$TEST_COMMANDS"
  [[ "$*" != *db-admin* || "$TEST_FAILURE" != admin ]] || return 18
}
if run_migrations /release upgrade revision; then
  exit 99
else
  status=$?
fi
[[ "$status" == "$TEST_EXPECTED" ]]
"""
    result = subprocess.run(
        ["bash", "-c", script, "noquitlingo-test", str(library)],
        env={
            **os.environ,
            "NOQUITLINGO_ROOT": str(tmp_path / "noquitlingo"),
            "NOQUITLINGO_RUNTIME_ROOT": str(RUNTIME_SOURCE),
            "TEST_FAILURE": failure,
            "TEST_EXPECTED": "17" if failure == "render" else "18",
            "TEST_COMMANDS": str(commands),
        },
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    recorded = commands.read_text(encoding="utf-8") if commands.exists() else ""
    assert "alembic" not in recorded


@pytest.mark.skipif(
    os.name == "nt", reason="The runtime installer targets Linux hosts."
)
def test_runtime_installer_activates_versioned_cli(tmp_path: Path) -> None:
    root = tmp_path / "noquitlingo"
    binary = tmp_path / "bin" / "noquitlingo"
    environment = {
        **os.environ,
        "NOQUITLINGO_ROOT": str(root),
        "NOQUITLINGO_BIN_PATH": str(binary),
    }

    result = subprocess.run(
        ["bash", str(INSTALLER), str(RUNTIME_SOURCE)],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    assert result.returncode == 0, result.stderr
    assert binary.is_symlink()
    assert (root / "active-runtime").is_symlink()
    version = (RUNTIME_SOURCE / "runtime-version").read_text(encoding="utf-8").strip()
    assert (root / "active-runtime").resolve().name == version

    version_result = subprocess.run(
        ["bash", str(binary), "version"],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert version_result.returncode == 0, version_result.stderr
    assert version_result.stdout.strip() == version
    assert (root / "active-runtime").stat().st_mode & 0o055 == 0o055
    for relative in (
        "compose.pgbackrest.yml",
        "scripts/pgbackrest.sh",
        "scripts/pgbackrest.py",
    ):
        assert (root / "active-runtime" / relative).is_file()


@pytest.mark.skipif(
    os.name == "nt", reason="The runtime installer targets Linux hosts."
)
def test_runtime_installer_refuses_same_version_content_drift(tmp_path: Path) -> None:
    root = tmp_path / "noquitlingo"
    binary = tmp_path / "bin" / "noquitlingo"
    environment = {
        **os.environ,
        "NOQUITLINGO_ROOT": str(root),
        "NOQUITLINGO_BIN_PATH": str(binary),
    }
    first = subprocess.run(
        ["bash", str(INSTALLER), str(RUNTIME_SOURCE)],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert first.returncode == 0, first.stderr

    changed_source = tmp_path / "changed-runtime"
    shutil.copytree(RUNTIME_SOURCE, changed_source)
    (changed_source / "compose.yml").write_text(
        (changed_source / "compose.yml").read_text(encoding="utf-8") + "\n",
        encoding="utf-8",
    )
    second = subprocess.run(
        ["bash", str(INSTALLER), str(changed_source)],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    assert second.returncode != 0
    assert "bump runtime-version" in second.stderr
    assert "compose.yml" in second.stderr


@pytest.mark.skipif(
    os.name == "nt", reason="The Runtime preflight runs on Linux hosts."
)
def test_runtime_preflight_detects_template_conflict_before_install(
    tmp_path, monkeypatch
):
    from scripts import deploy_prod

    snapshot = tmp_path / "committed source"
    source = snapshot / deploy_prod.RUNTIME_SOURCE
    source.parent.mkdir(parents=True)
    deploy_prod._copy_runtime_source(RUNTIME_SOURCE, source)
    version_file = source / "runtime-version"
    version_file.write_bytes(b"2.5.7\n")
    template = source / ".env.example"
    template.write_bytes(b"EXAMPLE=initial\r\n")
    root = tmp_path / "target runtime"
    environment = {
        **os.environ,
        "NOQUITLINGO_ROOT": str(root),
        "NOQUITLINGO_BIN_PATH": str(tmp_path / "bin" / "noquitlingo"),
    }

    def local_bash(runner, command, *, privileged, capture_output, **kwargs):
        assert privileged and capture_output
        return subprocess.run(
            ["bash", "-c", command],
            env=environment,
            capture_output=True,
            text=True,
            check=True,
        )

    def install():
        subprocess.run(
            ["bash", str(source / "install-runtime.sh"), str(source)],
            env=environment,
            capture_output=True,
            text=True,
            check=True,
        )

    monkeypatch.setattr(deploy_prod, "_ssh", local_bash)
    target = deploy_prod.DeploymentTarget("fixture", "target.invalid", "/staging")

    def check():
        deploy_prod._check_target_runtime(None, snapshot, target=target)

    check()
    assert not root.exists()
    install()
    check()  # The installer stored LF; the exported template has CRLF.
    template.write_bytes(b"EXAMPLE=changed\n")
    with pytest.raises(deploy_prod.DeployError, match=r"2\.5\.7.*\.env\.example"):
        check()
    assert (root / "runtimes/2.5.7/.env.example").read_bytes() == b"EXAMPLE=initial\n"
    version_file.write_bytes(b"2.5.8\n")
    check()
    install()
    version_file.write_bytes(b"2.5.7\n")
    check()  # An old manifest can retry when the newer Runtime is already active.
    assert (root / "active-runtime").resolve().name == "2.5.8"


@pytest.mark.skipif(
    os.name == "nt", reason="The runtime installer targets Linux hosts."
)
def test_runtime_installer_ignores_line_ending_only_drift(tmp_path: Path) -> None:
    root = tmp_path / "noquitlingo"
    binary = tmp_path / "bin" / "noquitlingo"
    environment = {
        **os.environ,
        "NOQUITLINGO_ROOT": str(root),
        "NOQUITLINGO_BIN_PATH": str(binary),
    }
    first = subprocess.run(
        ["bash", str(INSTALLER), str(RUNTIME_SOURCE)],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert first.returncode == 0, first.stderr

    changed_source = tmp_path / "line-ending-runtime"
    shutil.copytree(RUNTIME_SOURCE, changed_source)
    version = (RUNTIME_SOURCE / "runtime-version").read_text(encoding="utf-8").strip()
    (changed_source / "runtime-version").write_bytes(f"{version}\r\n".encode("ascii"))
    second = subprocess.run(
        ["bash", str(INSTALLER), str(changed_source)],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    assert second.returncode == 0, second.stderr
    assert (root / "active-runtime").resolve().name == version


@pytest.mark.skipif(
    os.name == "nt", reason="The runtime installer targets Linux hosts."
)
def test_runtime_installer_keeps_newer_active_runtime(tmp_path: Path) -> None:
    root = tmp_path / "noquitlingo"
    binary = tmp_path / "bin" / "noquitlingo"
    environment = {
        **os.environ,
        "NOQUITLINGO_ROOT": str(root),
        "NOQUITLINGO_BIN_PATH": str(binary),
    }
    first = subprocess.run(
        ["bash", str(INSTALLER), str(RUNTIME_SOURCE)],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    assert first.returncode == 0, first.stderr

    older_source = tmp_path / "older-runtime"
    shutil.copytree(RUNTIME_SOURCE, older_source)
    (older_source / "runtime-version").write_text("0.9.0\n", encoding="utf-8")
    second = subprocess.run(
        ["bash", str(INSTALLER), str(older_source)],
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )

    assert second.returncode == 0, second.stderr
    assert "Kept newer NoQuitLingo runtime" in second.stdout
    version = (RUNTIME_SOURCE / "runtime-version").read_text(encoding="utf-8").strip()
    assert (root / "active-runtime").resolve().name == version
