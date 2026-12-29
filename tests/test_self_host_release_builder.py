from __future__ import annotations

import gzip
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys

from alembic.config import Config
from alembic.script import ScriptDirectory
import pytest

from scripts import deploy_prod, self_host_migration_gate
from scripts.self_host_migration_rehearsal import validate_path


REPO_ROOT = Path(__file__).resolve().parents[1]
BUILD_SCRIPT = REPO_ROOT / "scripts" / "build-self-host-release.ps1"
POWERSHELL = shutil.which("pwsh") or shutil.which("powershell")


FAKE_DOCKER = """\
from __future__ import annotations

import json
import os
from pathlib import Path
import sys


arguments = sys.argv[1:]
with Path(os.environ["FAKE_DOCKER_LOG"]).open("a", encoding="utf-8") as stream:
    stream.write(json.dumps(arguments) + "\\n")

if arguments[:1] == ["save"]:
    output_index = arguments.index("--output") + 1
    Path(arguments[output_index]).write_bytes(b"fake docker image archive\\n")
elif arguments[:2] == ["image", "inspect"]:
    image = arguments[-1]
    image_id = "2" if "gateway" in image else "1"
    print("sha256:" + image_id * 64)
elif arguments[:2] == ["run", "--rm"] and arguments[-1] == "heads":
    print(os.environ["FAKE_ALEMBIC_HEAD"] + " (head)")
"""

FAKE_UV = """\
from __future__ import annotations

import json
import os
from pathlib import Path
import sys


arguments = sys.argv[1:]
with Path(os.environ["FAKE_UV_LOG"]).open("a", encoding="utf-8") as stream:
    stream.write(json.dumps(arguments) + "\\n")

if cwd_log := os.environ.get("FAKE_UV_CWD_LOG"):
    assert Path.cwd() == Path(os.environ["UV_PROJECT"])
    with Path(cwd_log).open("a", encoding="utf-8") as stream:
        stream.write(str(Path.cwd()) + "\\n")

if arguments[:3] != ["run", "--no-project", "python"]:
    print(f"Unexpected fake uv command: {arguments}", file=sys.stderr)
    raise SystemExit(2)
if Path(arguments[3]).name == "self_host_docker.py":
    raise SystemExit(int(os.environ.get("FAKE_DOCKER_PREFLIGHT_EXIT_CODE", "0")))
"""


def _install_fake_cli(fake_bin: Path, name: str, source: str) -> None:
    fake_cli = fake_bin / f"fake_{name}.py"
    fake_cli.write_text(source, encoding="utf-8")

    if os.name == "nt":
        shim = fake_bin / f"{name}.cmd"
        shim.write_text(
            f'@echo off\n"{sys.executable}" "{fake_cli}" %*\n',
            encoding="utf-8",
        )
        return

    shim = fake_bin / name
    shim.write_text(
        f'#!/bin/sh\nexec "{sys.executable}" "{fake_cli}" "$@"\n',
        encoding="utf-8",
    )
    shim.chmod(shim.stat().st_mode | stat.S_IXUSR)


def _normalize_powershell_diagnostic(diagnostic: str) -> str:
    # PowerShell 7 decorates and wraps stderr without changing the diagnostic.
    plain = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", diagnostic)
    plain = re.sub(r"(?m)^\s*(?:\d+\s*)?\|\s*", "", plain)
    return " ".join(plain.split())


@pytest.mark.parametrize(
    "diagnostic",
    [
        "PostgreSQL major upgrades are not supported.",
        "     | PostgreSQL major upgrades\n     | are not supported.\n",
        "\x1b[31;1m     | PostgreSQL major upgrades\x1b[0m\n"
        "\x1b[36;1m     | \x1b[31;1mare not supported.\x1b[0m\n",
    ],
)
def test_powershell_diagnostic_normalization_preserves_rejection(diagnostic):
    assert _normalize_powershell_diagnostic(diagnostic) == (
        "PostgreSQL major upgrades are not supported."
    )
    assert (
        _normalize_powershell_diagnostic(diagnostic.replace("major", "minor"))
        == "PostgreSQL minor upgrades are not supported."
    )


def _current_alembic_revision_pair() -> tuple[str, str]:
    scripts = ScriptDirectory.from_config(Config(str(REPO_ROOT / "alembic.ini")))
    [head] = scripts.get_heads()
    down_revision = scripts.get_revision(head).down_revision
    previous = down_revision[0] if isinstance(down_revision, tuple) else down_revision
    assert isinstance(previous, str)
    return previous, head


def _previous_manifest(
    path: Path, *, alembic_revision: str, postgres_major: int = 17
) -> None:
    path.write_text(
        json.dumps(
            {
                "manifest_version": 2,
                "runtime_contract": "single-host-v1",
                "runtime": {"minimum_noquitlingo_version": "1.0.0"},
                "release": {
                    "version": "v0.1.0",
                    "source_dirty": False,
                    "source_commit": "a" * 40,
                    "created_at": "2026-07-15T00:00:00Z",
                    "platform": "linux/amd64",
                },
                "images": {
                    "app": {
                        "ref": "noquitlingo/app:v0.1.0-amd64",
                        "image_id": f"sha256:{'1' * 64}",
                    },
                    "gateway": {
                        "ref": "noquitlingo/gateway:v0.1.0-amd64",
                        "image_id": f"sha256:{'2' * 64}",
                    },
                    "postgres": {
                        "ref": f"noquitlingo/postgres:{postgres_major}-test-amd64",
                        "image_id": f"sha256:{'3' * 64}",
                        "major": postgres_major,
                    },
                },
                "database": {"alembic_revision": alembic_revision},
            }
        ),
        encoding="utf-8",
    )


def test_self_host_migration_gate_validates_the_latest_revision_path() -> None:
    previous_revision, alembic_revision = _current_alembic_revision_pair()

    validate_path(previous_revision, alembic_revision)


def test_self_host_migration_gate_rejects_a_noop_path() -> None:
    _, alembic_revision = _current_alembic_revision_pair()

    with pytest.raises(RuntimeError, match="requires at least one new revision"):
        validate_path(alembic_revision, alembic_revision)


def test_migration_gate_password_stays_out_of_commands_and_failure_output(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    password = "migration-password-sentinel"
    monkeypatch.setattr(
        self_host_migration_gate.secrets, "token_urlsafe", lambda _: password
    )

    def fail_rehearsal(command: list[str], **kwargs: object):
        assert all(password not in argument for argument in command)
        if command[:3] == ["docker", "run", "-d"]:
            assert kwargs["env"]["POSTGRES_PASSWORD"] == password
            assert command[command.index("--network") + 1] == "none"
        if command[:3] == ["docker", "run", "--rm"]:
            assert command[command.index("--network") + 1].startswith(
                "container:noquitlingo-migration-gate-"
            )
            assert password in kwargs["env"]["DATABASE_URL"]
            assert "127.0.0.1" in kwargs["env"]["DATABASE_URL"]
            assert "-v" not in command and "-p" not in command
            raise subprocess.CalledProcessError(1, command)
        return subprocess.CompletedProcess(command, 0)

    monkeypatch.setattr(self_host_migration_gate.subprocess, "run", fail_rehearsal)
    monkeypatch.setattr(self_host_migration_gate, "wait_for_postgres", lambda _: None)
    with pytest.raises(subprocess.CalledProcessError) as error:
        self_host_migration_gate.round_trip("local-app", "previous", "candidate")

    captured = capsys.readouterr()
    assert password not in captured.out + captured.err + str(error.value)


def test_migration_gate_rejects_archive_without_expected_app_image(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    image = "sha256:" + "1" * 64
    archive = tmp_path / "images.tar.gz"
    checks = []

    def inspect(command, **kwargs):
        assert command[-1] == image
        checks.append("inspect")
        return subprocess.CompletedProcess(command, 1)

    def load(command):
        assert command == ["docker", "image", "load", "--input", str(archive)]
        checks.append("load")

    monkeypatch.setattr(self_host_migration_gate.subprocess, "run", inspect)
    monkeypatch.setattr(self_host_migration_gate, "run", load)
    with pytest.raises(RuntimeError, match="is not available locally"):
        self_host_migration_gate.ensure_app_image(image, archive)
    assert checks == ["inspect", "load", "inspect"]


def test_self_host_migration_gate_removes_its_anonymous_volume(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[list[str], dict[str, object]]] = []

    def record_run(command: list[str], **kwargs: object) -> None:
        calls.append((command, kwargs))

    monkeypatch.setattr(self_host_migration_gate.subprocess, "run", record_run)

    self_host_migration_gate._remove_container_and_anonymous_volumes(
        "noquitlingo-migration-gate-test"
    )

    assert calls == [
        (
            [
                "docker",
                "rm",
                "-f",
                "--volumes",
                "noquitlingo-migration-gate-test",
            ],
            {"capture_output": True, "text": True, "check": False},
        )
    ]


@pytest.mark.parametrize("check_only", [False, True])
def test_migration_gate_checks_the_image_before_rehearsal(
    monkeypatch: pytest.MonkeyPatch,
    check_only: bool,
) -> None:
    steps = []
    arguments = [
        "gate",
        "--app-image",
        "local-app",
        "--from-revision",
        "previous",
        "--to-revision",
        "candidate",
    ]
    if check_only:
        arguments.append("--check-only")
    monkeypatch.setattr(sys, "argv", arguments)
    monkeypatch.setattr(
        self_host_migration_gate, "_run_in_app", lambda *args: steps.append("graph")
    )
    monkeypatch.setattr(
        self_host_migration_gate,
        "ensure_app_image",
        lambda *args: steps.append("image"),
    )
    monkeypatch.setattr(
        self_host_migration_gate, "ensure_docker_ready", lambda: steps.append("docker")
    )
    monkeypatch.setattr(
        self_host_migration_gate, "round_trip", lambda *args: steps.append("round-trip")
    )
    assert self_host_migration_gate.main() == 0
    assert steps == ["docker", "image", "graph" if check_only else "round-trip"]


def test_migration_gate_stops_before_container_creation_when_docker_is_unavailable(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "gate",
            "--app-image",
            "local-app",
            "--from-revision",
            "previous",
            "--to-revision",
            "candidate",
        ],
    )

    def fail_readiness():
        raise RuntimeError("Docker Desktop could not start")

    monkeypatch.setattr(self_host_migration_gate, "ensure_docker_ready", fail_readiness)
    monkeypatch.setattr(
        self_host_migration_gate,
        "round_trip",
        lambda *args: pytest.fail("must not create a container"),
    )
    assert self_host_migration_gate.main() == 1
    assert "Docker Desktop could not start" in capsys.readouterr().err


def test_active_self_host_baseline_is_pg17_only() -> None:
    builder = BUILD_SCRIPT.read_text(encoding="utf-8")
    migration_gate = (REPO_ROOT / "scripts/self_host_migration_gate.py").read_text(
        encoding="utf-8"
    )
    runtime = (REPO_ROOT / "deploy/self-host/noquitlingo").read_text(encoding="utf-8")

    assert "postgres:17-alpine@sha256:a14efa69" in builder
    assert "postgres:17-alpine@sha256:9124959a" in builder
    assert "$postgresMajor = 17" in builder
    assert "postgres:16-alpine" not in builder
    assert "postgres:17-alpine@sha256:" in migration_gate
    assert "84962f84a57fd2e6" in migration_gate
    standalone = (REPO_ROOT / "deploy/compose/compose.yml").read_text(encoding="utf-8")
    assert self_host_migration_gate.POSTGRES_IMAGE in standalone
    assert "postgres:16-alpine" not in migration_gate
    assert "PostgreSQL major changes are not supported by update" in runtime
    assert "Cross-major restore is not supported" in runtime
    assert "postgres17-cutover" not in runtime


@pytest.mark.skipif(
    POWERSHELL is None,
    reason="The single-host image builder requires PowerShell.",
)
@pytest.mark.parametrize("reuse_gateway", [False, True])
def test_self_host_builder_produces_manifest_and_one_image_archive(
    tmp_path: Path,
    reuse_gateway: bool,
) -> None:
    version = "v0.2.0"
    release_name = f"noquitlingo-self-host-{version}-linux-amd64"
    output_root = tmp_path / "output"
    previous_manifest = tmp_path / "previous-release-manifest.json"
    previous_revision, alembic_revision = _current_alembic_revision_pair()
    _previous_manifest(previous_manifest, alembic_revision=previous_revision)
    fake_bin = tmp_path / "fake-bin"
    fake_bin.mkdir()
    _install_fake_cli(fake_bin, "docker", FAKE_DOCKER)
    _install_fake_cli(fake_bin, "uv", FAKE_UV)

    docker_log = tmp_path / "docker.jsonl"
    uv_log = tmp_path / "uv.jsonl"
    environment = os.environ.copy()
    environment["PATH"] = f"{fake_bin}{os.pathsep}{environment['PATH']}"
    environment["FAKE_DOCKER_LOG"] = str(docker_log)
    environment["FAKE_UV_LOG"] = str(uv_log)
    environment["FAKE_ALEMBIC_HEAD"] = alembic_revision

    result = subprocess.run(
        [
            str(POWERSHELL),
            "-NoProfile",
            "-NonInteractive",
            "-File",
            str(BUILD_SCRIPT),
            "-Version",
            version,
            "-Platform",
            "linux/amd64",
            "-OutputRoot",
            str(output_root),
            "-PreviousManifest",
            str(previous_manifest),
            *(["-ReuseGateway"] if reuse_gateway else []),
        ],
        cwd=REPO_ROOT,
        env=environment,
        text=True,
        encoding="utf-8",
        errors="replace",
        capture_output=True,
        check=False,
    )

    assert result.returncode == 0, f"{result.stdout}\n{result.stderr}"

    release_root = output_root / release_name
    manifest_path = release_root / "release-manifest.json"
    bootstrap_path = release_root / "release-bootstrap.env"
    image_archive = (
        release_root / "images" / (f"noquitlingo-images-{version}-linux-amd64.tar.gz")
    )
    assert manifest_path.is_file()
    assert bootstrap_path.is_file()
    assert image_archive.is_file()
    assert not (output_root / f"{release_name}.tar.gz").exists()

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert manifest["manifest_version"] == 2
    assert manifest["runtime_contract"] == "single-host-v1"
    assert manifest["release"]["version"] == version
    assert isinstance(manifest["release"]["source_dirty"], bool)
    runtime_version = (
        (REPO_ROOT / "deploy" / "self-host" / "runtime-version")
        .read_text(encoding="utf-8")
        .strip()
    )
    assert manifest["runtime"] == {"minimum_noquitlingo_version": runtime_version}
    assert manifest["images"]["postgres"] == {
        "ref": "noquitlingo/postgres:17-test-amd64",
        "image_id": f"sha256:{'3' * 64}",
        "major": 17,
    }
    assert manifest["database"] == {"alembic_revision": alembic_revision}

    bootstrap = bootstrap_path.read_text(encoding="utf-8")
    assert "RUNTIME_CONTRACT=single-host-v1" in bootstrap
    assert f"MINIMUM_NOQUITLINGO_VERSION={runtime_version}" in bootstrap
    assert "RELEASE_VERSION=v0.2.0" in bootstrap
    assert "IMAGE_ARCHIVE=" not in bootstrap
    assert gzip.decompress(image_archive.read_bytes()) == b"fake docker image archive\n"

    docker_calls = [
        json.loads(line) for line in docker_log.read_text(encoding="utf-8").splitlines()
    ]
    build_calls = [call for call in docker_calls if call[:2] == ["buildx", "build"]]
    assert [call[call.index("--target") + 1] for call in build_calls] == (
        ["app"] if reuse_gateway else ["app", "gateway"]
    )
    save_call = next(call for call in docker_calls if call[:1] == ["save"])
    assert "noquitlingo/app:v0.2.0-amd64" in save_call
    assert manifest["images"]["app"]["ref"] == "noquitlingo/app:v0.2.0-amd64"
    assert "APP_IMAGE_REF=noquitlingo/app:v0.2.0-amd64" in bootstrap
    if reuse_gateway:
        assert not any("gateway" in argument for argument in save_call)
        assert manifest["images"]["gateway"] == {
            "ref": "noquitlingo/gateway:v0.1.0-amd64",
            "image_id": "sha256:" + "2" * 64,
        }
    else:
        assert "noquitlingo/gateway:v0.2.0-amd64" in save_call
        assert (
            manifest["images"]["gateway"]["ref"] == "noquitlingo/gateway:v0.2.0-amd64"
        )
        assert "GATEWAY_IMAGE_REF=noquitlingo/gateway:v0.2.0-amd64" in bootstrap
    assert not any("postgres" in argument for argument in save_call)

    uv_calls = [
        json.loads(line) for line in uv_log.read_text(encoding="utf-8").splitlines()
    ]
    app_id = "sha256:" + "1" * 64
    heads = [
        "run",
        "--rm",
        "--pull=never",
        "--network",
        "none",
        "--entrypoint",
        "alembic",
        app_id,
        "heads",
    ]
    assert (
        docker_calls.index(build_calls[0])
        < docker_calls.index(heads)
        < docker_calls.index(save_call)
    )
    assert [Path(call[3]).name for call in uv_calls] == [
        "self_host_docker.py",
        "self_host_migration_gate.py",
    ]
    assert uv_calls[1][4:] == [
        "--app-image",
        app_id,
        "--from-revision",
        previous_revision,
        "--to-revision",
        alembic_revision,
    ]


@pytest.mark.skipif(POWERSHELL is None, reason="The Release build requires PowerShell.")
def test_production_build_and_staging_use_only_committed_files(tmp_path, monkeypatch):
    checkout = tmp_path / "checkout"
    scripts = checkout / "scripts"
    scripts.mkdir(parents=True)
    builder = scripts / BUILD_SCRIPT.name
    shutil.copyfile(BUILD_SCRIPT, builder)
    runtime = checkout / "deploy/self-host"
    runtime.parent.mkdir()
    deploy_prod._copy_runtime_source(REPO_ROOT / "deploy/self-host", runtime)
    sources = {
        "Dockerfile": "FROM scratch\n# committed context\n",
        "deploy/self-host/compose.yml": "services: {} # committed Runtime\n",
        "scripts/deploy_s3_download.py": "# committed downloader\n",
        "scripts/self_host_migration_gate.py": "# committed migration gate\n",
        ".gitignore": "*.private\n",
    }
    for name, content in sources.items():
        (checkout / name).write_text(content, encoding="utf-8")

    def git(*args):
        return subprocess.run(
            [
                "git",
                "-c",
                "core.autocrlf=false",
                "-c",
                f"core.hooksPath={tmp_path / 'no-hooks'}",
                "-c",
                "user.name=Release Test",
                "-c",
                "user.email=release@example.invalid",
                "-c",
                "commit.gpgsign=false",
                *args,
            ],
            cwd=checkout,
            text=True,
            capture_output=True,
            check=True,
        ).stdout.strip()

    git("init", "--quiet")
    git("add", "--all")
    git("commit", "-qm", "Fixture source")
    commit = git("rev-parse", "HEAD")
    (checkout / "Dockerfile").write_text(
        "FROM scratch\n# staged edit\n", encoding="utf-8"
    )
    git("add", "Dockerfile")
    builder.write_text('throw "ran the live builder"\n', encoding="utf-8")
    for name in (
        "deploy/self-host/compose.yml",
        "scripts/deploy_s3_download.py",
        "scripts/self_host_migration_gate.py",
        "new.txt",
        "settings.private",
    ):
        (checkout / name).write_text("local only\n", encoding="utf-8")
    before = (
        git("status", "--porcelain", "--ignored"),
        git("diff"),
        git("diff", "--cached"),
    )

    fake_bin = tmp_path / "fake-bin"
    fake_bin.mkdir()
    _install_fake_cli(fake_bin, "docker", FAKE_DOCKER)
    _install_fake_cli(fake_bin, "uv", FAKE_UV)
    docker_log, uv_log, cwd_log = (
        tmp_path / name for name in ("docker.jsonl", "uv.jsonl", "cwd.txt")
    )
    monkeypatch.setenv("PATH", f"{fake_bin}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("FAKE_DOCKER_LOG", str(docker_log))
    monkeypatch.setenv("FAKE_UV_LOG", str(uv_log))
    monkeypatch.setenv("FAKE_UV_CWD_LOG", str(cwd_log))
    monkeypatch.setenv("FAKE_ALEMBIC_HEAD", "candidate")
    previous_manifest = tmp_path / "previous.json"
    _previous_manifest(previous_manifest, alembic_revision="previous")
    output_root = tmp_path / "output"
    monkeypatch.setattr(deploy_prod, "REPO_ROOT", checkout)
    monkeypatch.setattr(deploy_prod, "OUTPUT_ROOT", output_root)
    monkeypatch.setattr(deploy_prod, "_powershell_executable", lambda: POWERSHELL)
    monkeypatch.setattr(
        deploy_prod,
        "_remote_current_manifest",
        lambda *args, **kwargs: json.loads(
            previous_manifest.read_text(encoding="utf-8")
        ),
    )
    target = deploy_prod.DeploymentTarget("test", "test.invalid", "/stage")
    running_postgres = {
        "ref": "local-postgres:17-pinned",
        "image_id": "sha256:" + "7" * 64,
        "major": 17,
    }
    runner = deploy_prod.CommandRunner()
    assert deploy_prod._head_commit(runner) == commit
    with deploy_prod._committed_source(runner, commit) as source:
        assert not any(
            (source / name).exists() for name in (".git", "new.txt", "settings.private")
        )
        descriptor = deploy_prod.build_release_descriptor(
            runner,
            "v0.2.0",
            {
                "current_release": "v0.1.0",
                "postgres_major": "17",
                "postgres_image": running_postgres["ref"],
                "expected_postgres_image_id": running_postgres["image_id"],
                "observed_postgres_image_id": running_postgres["image_id"],
            },
            target=target,
            source_commit=commit,
            source_root=source,
        )
        assert descriptor.root.parent == output_root
        manifest = json.loads(descriptor.manifest_path.read_text(encoding="utf-8"))
        assert manifest["release"]["source_commit"] == commit
        assert manifest["release"]["source_dirty"] is False
        assert manifest["images"]["postgres"] == running_postgres

        calls = [
            json.loads(line)
            for line in docker_log.read_text(encoding="utf-8").splitlines()
        ]
        builds = [call for call in calls if call[:2] == ["buildx", "build"]]
        assert [call[call.index("--target") + 1] for call in builds] == [
            "app",
            "gateway",
        ]
        for call in builds:
            assert Path(call[-1]) == source
            assert (
                Path(call[call.index("--file") + 1]).read_text(encoding="utf-8")
                == sources["Dockerfile"]
            )
            assert f"org.opencontainers.image.revision={commit}" in call
        assert cwd_log.read_text(encoding="utf-8").splitlines() == [str(source)] * 2
        migration = json.loads(uv_log.read_text(encoding="utf-8").splitlines()[-1])
        assert (
            Path(migration[3]).read_text(encoding="utf-8")
            == sources["scripts/self_host_migration_gate.py"]
        )

        class StageRecorder:
            def run(self, command, **options):
                assert command[0] in {"ssh", "scp"}
                if command[0] == "scp":
                    staged_runtime = Path(command[-2])
                    assert (staged_runtime / "compose.yml").read_text(
                        encoding="utf-8"
                    ) == sources["deploy/self-host/compose.yml"]
                    assert (
                        Path(command[-3]).read_text(encoding="utf-8")
                        == sources["scripts/deploy_s3_download.py"]
                    )
                    assert not (staged_runtime / ".env").exists()

        deploy_prod._stage_release(
            StageRecorder(),
            descriptor,
            target=target,
            source_root=source,
            s3_archive=deploy_prod.S3ArchiveDownload(
                "https://test.invalid/archive", "a" * 64, 100
            ),
        )
    assert not source.exists()
    assert git("rev-parse", "HEAD") == commit
    assert (
        git("status", "--porcelain", "--ignored"),
        git("diff"),
        git("diff", "--cached"),
    ) == before
    with pytest.raises(deploy_prod.DeployError, match="available locally"):
        with deploy_prod._committed_source(runner, "f" * 40):
            pytest.fail("unavailable manifest commit must not fall back to HEAD")


@pytest.mark.skipif(
    POWERSHELL is None,
    reason="The single-host image builder requires PowerShell.",
)
def test_self_host_initial_baseline_bundles_pinned_postgres(
    tmp_path: Path,
) -> None:
    version = "v0.6.0"
    output_root = tmp_path / "output"
    _, alembic_revision = _current_alembic_revision_pair()
    fake_bin = tmp_path / "fake-bin"
    fake_bin.mkdir()
    _install_fake_cli(fake_bin, "docker", FAKE_DOCKER)
    _install_fake_cli(fake_bin, "uv", FAKE_UV)
    environment = os.environ.copy()
    environment["PATH"] = f"{fake_bin}{os.pathsep}{environment['PATH']}"
    environment["FAKE_DOCKER_LOG"] = str(tmp_path / "docker.jsonl")
    environment["FAKE_UV_LOG"] = str(tmp_path / "uv.jsonl")
    environment["FAKE_ALEMBIC_HEAD"] = alembic_revision

    result = subprocess.run(
        [
            str(POWERSHELL),
            "-NoProfile",
            "-NonInteractive",
            "-File",
            str(BUILD_SCRIPT),
            "-Version",
            version,
            "-Platform",
            "linux/amd64",
            "-OutputRoot",
            str(output_root),
            "-InitialBaseline",
        ],
        cwd=REPO_ROOT,
        env=environment,
        text=True,
        encoding="utf-8",
        errors="replace",
        capture_output=True,
        check=False,
    )

    assert result.returncode == 0, f"{result.stdout}\n{result.stderr}"
    release_root = output_root / f"noquitlingo-self-host-{version}-linux-amd64"
    manifest = json.loads(
        (release_root / "release-manifest.json").read_text(encoding="utf-8")
    )
    postgres_ref = "noquitlingo/postgres:17-alpine-sha256-a14efa697bb582f5-amd64"
    assert manifest["images"]["postgres"] == {
        "ref": postgres_ref,
        "image_id": f"sha256:{'1' * 64}",
        "major": 17,
    }
    docker_calls = [
        json.loads(line)
        for line in Path(environment["FAKE_DOCKER_LOG"])
        .read_text(encoding="utf-8")
        .splitlines()
    ]
    assert [
        "tag",
        (
            "postgres:17-alpine@sha256:"
            "a14efa697bb582f59212a4f2005ba9429e8d5d1211c0473420c5355b81413006"
        ),
        postgres_ref,
    ] in docker_calls
    save_call = next(call for call in docker_calls if call[:1] == ["save"])
    assert postgres_ref in save_call
    uv_calls = [
        json.loads(line)
        for line in Path(environment["FAKE_UV_LOG"])
        .read_text(encoding="utf-8")
        .splitlines()
    ]
    assert len(uv_calls) == 1
    assert Path(uv_calls[0][3]).name == "self_host_docker.py"


def test_release_source_ignores_inherited_git_directory(tmp_path, monkeypatch):
    expected = deploy_prod._head_commit(deploy_prod.CommandRunner())
    monkeypatch.setenv("GIT_DIR", str(tmp_path / "other.git"))
    assert deploy_prod._head_commit(deploy_prod.CommandRunner()) == expected


@pytest.mark.skipif(
    POWERSHELL is None,
    reason="The single-host image builder requires PowerShell.",
)
def test_self_host_builder_stops_before_docker_operations_when_readiness_fails(
    tmp_path: Path,
) -> None:
    _, alembic_revision = _current_alembic_revision_pair()
    fake_bin = tmp_path / "fake-bin"
    fake_bin.mkdir()
    _install_fake_cli(fake_bin, "docker", FAKE_DOCKER)
    _install_fake_cli(fake_bin, "uv", FAKE_UV)
    docker_log = tmp_path / "docker.jsonl"
    output_root = tmp_path / "output"
    environment = os.environ.copy()
    environment.update(
        {
            "PATH": f"{fake_bin}{os.pathsep}{environment['PATH']}",
            "FAKE_DOCKER_LOG": str(docker_log),
            "FAKE_UV_LOG": str(tmp_path / "uv.jsonl"),
            "FAKE_ALEMBIC_HEAD": alembic_revision,
            "FAKE_DOCKER_PREFLIGHT_EXIT_CODE": "1",
        }
    )
    result = subprocess.run(
        [
            str(POWERSHELL),
            "-NoProfile",
            "-NonInteractive",
            "-File",
            str(BUILD_SCRIPT),
            "-Version",
            "v0.2.0",
            "-OutputRoot",
            str(output_root),
            "-InitialBaseline",
        ],
        cwd=REPO_ROOT,
        env=environment,
        text=True,
        encoding="utf-8",
        errors="replace",
        capture_output=True,
        check=False,
    )
    assert result.returncode != 0
    assert "Local Docker readiness check failed" in _normalize_powershell_diagnostic(
        result.stderr
    )
    assert not docker_log.exists()
    assert not output_root.exists()


@pytest.mark.skipif(
    POWERSHELL is None,
    reason="The single-host image builder requires PowerShell.",
)
@pytest.mark.parametrize(
    ("postgres_major", "missing_runtime", "message"),
    [
        (16, False, "PostgreSQL major upgrades are not supported."),
        (17, True, "Previous manifest requires a NoQuitLingo Runtime minimum."),
    ],
)
def test_self_host_builder_rejects_incompatible_previous_manifest(
    tmp_path: Path, postgres_major: int, missing_runtime: bool, message: str
) -> None:
    version = "v0.2.0"
    previous_manifest = tmp_path / "previous-release-manifest.json"
    _, alembic_revision = _current_alembic_revision_pair()
    _previous_manifest(
        previous_manifest,
        alembic_revision=alembic_revision,
        postgres_major=postgres_major,
    )
    if missing_runtime:
        previous = json.loads(previous_manifest.read_text(encoding="utf-8"))
        previous["runtime"] = {}
        previous_manifest.write_text(json.dumps(previous), encoding="utf-8")
    fake_bin = tmp_path / "fake-bin"
    fake_bin.mkdir()
    _install_fake_cli(fake_bin, "docker", FAKE_DOCKER)
    _install_fake_cli(fake_bin, "uv", FAKE_UV)
    environment = os.environ.copy()
    environment["PATH"] = f"{fake_bin}{os.pathsep}{environment['PATH']}"
    environment["FAKE_DOCKER_LOG"] = str(tmp_path / "docker.jsonl")
    environment["FAKE_UV_LOG"] = str(tmp_path / "uv.jsonl")
    environment["FAKE_ALEMBIC_HEAD"] = alembic_revision

    result = subprocess.run(
        [
            str(POWERSHELL),
            "-NoProfile",
            "-NonInteractive",
            "-File",
            str(BUILD_SCRIPT),
            "-Version",
            version,
            "-Platform",
            "linux/amd64",
            "-OutputRoot",
            str(tmp_path / "output"),
            "-PreviousManifest",
            str(previous_manifest),
        ],
        cwd=REPO_ROOT,
        env=environment,
        text=True,
        encoding="utf-8",
        errors="replace",
        capture_output=True,
        check=False,
    )

    assert result.returncode != 0
    diagnostic = _normalize_powershell_diagnostic(result.stderr)
    assert message in diagnostic
    docker_log = Path(environment["FAKE_DOCKER_LOG"])
    assert not docker_log.exists() or "buildx" not in docker_log.read_text(
        encoding="utf-8"
    )
