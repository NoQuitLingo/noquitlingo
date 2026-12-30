from __future__ import annotations

from contextlib import contextmanager, nullcontext
from dataclasses import replace
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace

import pytest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "deploy_app.py"
_SPEC = spec_from_file_location("deploy_app_under_test", SCRIPT)
assert _SPEC is not None and _SPEC.loader is not None
_MODULE = module_from_spec(_SPEC)
sys.modules[_SPEC.name] = _MODULE
_SPEC.loader.exec_module(_MODULE)
TARGET = _MODULE.DeploymentTarget(
    "development",
    "operator@development.example",
    "/home/operator/noquitlingo-releases",
    environment="development",
)


@pytest.fixture
def deployment_config(tmp_path):
    config = tmp_path / "targets.json"
    config.write_text(
        json.dumps(
            {
                "default_target": "development",
                "targets": {
                    "development": {
                        "host": "operator@development.example",
                        "remote_dir": "/home/operator/noquitlingo-releases",
                    },
                    "staging": {
                        "host": "operator@staging.example",
                        "remote_dir": "/srv/noquitlingo-staging/",
                        "use_sudo": True,
                    },
                },
                "aliases": {"local": "development"},
            }
        ),
        encoding="utf-8",
    )
    return config


@pytest.fixture(autouse=True)
def forbid_unmocked_commands(monkeypatch):
    def fail(*args, **kwargs):
        raise AssertionError(
            "Unit tests must not run SSH, builds or deployment commands"
        )

    monkeypatch.setattr(_MODULE.CommandRunner, "run", fail)


@pytest.mark.parametrize(
    ("selected", "expected"),
    [
        (None, TARGET),
        ("local", TARGET),
        (
            "staging",
            _MODULE.DeploymentTarget(
                "staging",
                "operator@staging.example",
                "/srv/noquitlingo-staging",
                use_sudo=True,
                environment="staging",
            ),
        ),
    ],
)
def test_configuration_selects_default_alias_or_explicit_target(
    deployment_config, selected, expected
):
    assert _MODULE.load_deployment_target(deployment_config, selected) == expected


@pytest.mark.parametrize(
    "changes",
    [
        {"host": "-oProxyCommand=unexpected"},
        {"website_host": "-Funexpected"},
        {"website_domain": "https://example.test"},
        {"website_domain": "example.test:443"},
        {"remote_dir": "relative/staging"},
        {"remote_dir": "/srv/../staging"},
        {"use_sudo": "false"},
        {"sudo_password": "must-not-be-stored"},
        {"operator_profile": "../another-target"},
    ],
)
def test_configuration_rejects_unsafe_or_unsupported_target_fields(
    deployment_config, changes
):
    config = json.loads(deployment_config.read_text())
    config["targets"]["development"].update(changes)
    deployment_config.write_text(json.dumps(config), encoding="utf-8")
    with pytest.raises(_MODULE.DeployError):
        _MODULE.load_deployment_target(deployment_config)


def test_configuration_rejects_alias_shadowing(deployment_config):
    config = json.loads(deployment_config.read_text())
    config["aliases"] = {"development": "staging"}
    deployment_config.write_text(json.dumps(config), encoding="utf-8")
    with pytest.raises(_MODULE.DeployError, match="alias"):
        _MODULE.load_deployment_target(deployment_config)


def test_generic_cli_requires_configuration_before_commands():
    with pytest.raises(SystemExit) as exc:
        _MODULE.main(["--health"])
    assert exc.value.code == 2


@pytest.mark.parametrize(
    "option", ["--non-interactive", "--health", "--build-only", "--drain"]
)
def test_admin_setup_rejects_non_deployment_modes(deployment_config, option, capsys):
    with pytest.raises(SystemExit) as exc:
        _MODULE.main(["--setup-admin", option], default_config=deployment_config)
    assert exc.value.code == 2
    assert "--setup-admin requires an interactive deployment" in capsys.readouterr().err


def test_admin_setup_uses_a_separate_ssh_terminal_without_password_input(monkeypatch):
    target = replace(TARGET, use_sudo=True, sudo_password="synthetic-sudo-secret")
    calls = []
    monkeypatch.setattr(
        _MODULE.CommandRunner,
        "run",
        lambda self, command, **kwargs: calls.append((command, kwargs)),
    )
    _MODULE._setup_admin(_MODULE.CommandRunner(), target)
    ((command, options),) = calls
    assert command[-3:] == [
        "-t",
        target.host,
        "sudo -- /usr/local/bin/noquitlingo setup-admin",
    ]
    assert options["interactive"] is True
    assert "input_bytes" not in options
    assert target.sudo_password not in repr(calls)


def test_unknown_target_fails_before_commands(deployment_config, capsys):
    assert (
        _MODULE.main(
            ["--config", str(deployment_config), "--target", "unknown", "--health"]
        )
        == 1
    )
    assert "Unknown deployment target" in capsys.readouterr().err


def test_malformed_configuration_error_does_not_disclose_contents(tmp_path, capsys):
    config = tmp_path / "invalid.json"
    config.write_text('{"sudo_password": "must-not-be-logged",', encoding="utf-8")
    assert _MODULE.main(["--config", str(config), "--health"]) == 1
    error = capsys.readouterr().err
    assert "Cannot read deployment configuration" in error
    assert "must-not-be-logged" not in error


def test_health_routes_explicit_target_and_overrides_skill_configuration(
    deployment_config, monkeypatch
):
    selected = []
    origins = []
    monkeypatch.setattr(_MODULE, "_prepare_target", lambda runner, target, **kw: target)
    monkeypatch.setattr(
        _MODULE, "_discover_origin", lambda *args: "https://staging.example"
    )
    monkeypatch.setattr(
        _MODULE,
        "_remote_status",
        lambda runner, *, target, **kw: selected.append(target),
    )
    monkeypatch.setattr(_MODULE, "verify_public_ingress", origins.append)
    assert (
        _MODULE.main(
            ["--config", str(deployment_config), "--target", "staging", "--health"],
            default_config=Path("missing-skill-configuration.json"),
        )
        == 0
    )
    assert selected == [
        _MODULE.DeploymentTarget(
            "staging",
            "operator@staging.example",
            "/srv/noquitlingo-staging",
            use_sudo=True,
            environment="staging",
        )
    ]
    assert origins == ["https://staging.example"]


def test_shareable_example_is_valid():
    config = SCRIPT.parents[1] / "deploy/deployment-targets.example.json"
    target = _MODULE.load_deployment_target(config)
    assert target.host == "noquitlingo-staging"
    assert target.use_sudo is True


@pytest.mark.parametrize(
    ("current", "bump", "expected"),
    [
        ("v0.3.0", "patch", "v0.3.1"),
        ("v0.3.9", "minor", "v0.4.0"),
        ("v0.3.9", "major", "v1.0.0"),
        ("v0.3.0-dev.2", "patch", "v0.3.0"),
    ],
)
def test_next_release_version(current: str, bump: str, expected: str) -> None:
    assert _MODULE.next_release_version(current, bump=bump) == expected


def test_next_release_version_rejects_invalid_current_version() -> None:
    with pytest.raises(_MODULE.DeployError, match="invalid"):
        _MODULE.next_release_version("v0.3.0.1")


def test_next_release_version_rejects_unknown_bump() -> None:
    with pytest.raises(_MODULE.DeployError, match="bump"):
        _MODULE.next_release_version("v0.3.0", bump="dev")


def test_invalid_release_version_explains_expected_shape() -> None:
    with pytest.raises(_MODULE.DeployError, match="vMAJOR.MINOR.PATCH"):
        _MODULE.build_release_descriptor(
            None,
            "v0.3.0.1",
            {"current_release": "v0.3.0"},
            target=TARGET,
            source_commit="a" * 40,
            source_root=_MODULE.REPO_ROOT,
        )


def test_lower_prerelease_error_explains_semver_ordering() -> None:
    with pytest.raises(_MODULE.DeployError, match="pre-release"):
        _MODULE.build_release_descriptor(
            None,
            "v0.3.0-dev.1",
            {"current_release": "v0.3.0"},
            target=TARGET,
            source_commit="a" * 40,
            source_root=_MODULE.REPO_ROOT,
        )


def test_empty_release_skeleton_is_rebuilt(
    monkeypatch,
    tmp_path: Path,
    capsys,
) -> None:
    release_root = tmp_path / "noquitlingo-self-host-v0.4.0-linux-amd64"
    (release_root / "images").mkdir(parents=True)
    commands: list[list[str]] = []

    class RecordingRunner:
        def run(self, command, **kwargs):
            commands.append(command)
            return SimpleNamespace(stdout="", stderr="")

    monkeypatch.setattr(_MODULE, "_expected_release_root", lambda version: release_root)
    monkeypatch.setattr(
        _MODULE,
        "_remote_current_manifest",
        lambda *args, **kwargs: {"images": {"postgres": {"major": 17}}},
    )
    monkeypatch.setattr(_MODULE, "_powershell_executable", lambda: "pwsh")
    monkeypatch.setattr(
        _MODULE,
        "validate_release_descriptor",
        lambda *args: SimpleNamespace(source_commit="a" * 40),
    )

    _MODULE.build_release_descriptor(
        RecordingRunner(),
        "v0.4.0",
        {
            "current_release": "v0.3.0",
            "postgres_major": "17",
            "postgres_image": "postgres:17-test",
            "expected_postgres_image_id": "sha256:" + "3" * 64,
            "observed_postgres_image_id": "sha256:" + "3" * 64,
        },
        target=TARGET,
        source_commit="a" * 40,
        source_root=tmp_path / "source",
    )

    assert "-Force" in commands[-1]
    assert "interrupted build" in capsys.readouterr().out


def test_runtime_install_failure_explains_unchanged_target(
    monkeypatch,
) -> None:
    status = {
        "current_release": "v0.3.0",
        "observed_alembic_revision": "revision",
    }
    descriptor = SimpleNamespace(
        version="v0.3.1",
        source_commit="a" * 40,
        platform="linux/amd64",
    )

    monkeypatch.setattr(_MODULE, "_remote_status", lambda *args, **kwargs: status)
    monkeypatch.setattr(
        _MODULE,
        "_stage_release",
        lambda *args, **kwargs: (
            "/root/noquitlingo-releases/v0.3.1/release-manifest.json",
            None,
            "/root/noquitlingo-releases/v0.3.1/runtime",
        ),
    )
    monkeypatch.setattr(
        _MODULE,
        "_ssh",
        lambda *args, **kwargs: (_ for _ in ()).throw(
            subprocess.CalledProcessError(1, ["ssh"])
        ),
    )

    with pytest.raises(_MODULE.DeployError, match="Target remains on v0.3.0"):
        _MODULE.deploy_release(
            SimpleNamespace(),
            descriptor,
            status,
            target=TARGET,
            origin="https://test.invalid",
            source_root=_MODULE.REPO_ROOT,
        )


@pytest.mark.parametrize(
    ("use_s3", "runtime_conflict", "reuse"),
    [
        (False, False, False),
        (True, False, False),
        (True, True, False),
        (False, False, True),
    ],
)
def test_main_checks_runtime_before_build_or_reuse(
    monkeypatch, capsys, deployment_config, tmp_path, use_s3, runtime_conflict, reuse
) -> None:
    selected_versions: list[str] = []
    events: list[str] = []
    archive = Path("images.tar.gz")
    download = _MODULE.S3ArchiveDownload(
        "https://storage.example/temporary", "b" * 64, 10
    )

    monkeypatch.setattr(sys, "argv", [str(SCRIPT), *(["--s3"] if use_s3 else [])])
    monkeypatch.setattr(_MODULE, "_prepare_target", lambda runner, target, **kw: target)
    monkeypatch.setattr(
        _MODULE, "_discover_origin", lambda *args: "https://test.invalid"
    )
    monkeypatch.setattr(_MODULE, "OUTPUT_ROOT", tmp_path / "output")
    monkeypatch.setattr(_MODULE, "_head_commit", lambda runner: "a" * 40)
    monkeypatch.setattr(
        _MODULE,
        "_committed_source",
        lambda runner, commit: nullcontext(_MODULE.REPO_ROOT),
    )
    monkeypatch.setattr(
        _MODULE,
        "_remote_status",
        lambda runner, expected_version=None, require_healthy=False, **kwargs: {
            "current_release": "v0.3.0",
            "postgres_major": "17",
        },
    )

    def check_runtime(runner, source_root, *, target):
        events.append("check Runtime")
        if runtime_conflict:
            raise _MODULE.DeployError("Runtime content conflict")

    def build(runner, version, status, **kwargs):
        events.append("build")
        selected_versions.append(version)
        return SimpleNamespace(version=version, image_archive=archive)

    monkeypatch.setattr(_MODULE, "_check_target_runtime", check_runtime)
    monkeypatch.setattr(_MODULE, "build_release_descriptor", build)
    monkeypatch.setattr(
        _MODULE,
        "_reusable_verified_release",
        lambda *args: (
            SimpleNamespace(
                version="v0.3.1",
                manifest_path=Path("release-manifest.json"),
                image_archive=archive,
            )
            if reuse
            else None
        ),
    )

    def approve_reuse(runner, descriptor, *args, **kwargs):
        events.append("approve reuse")
        return descriptor

    monkeypatch.setattr(_MODULE, "_prepare_reused_release", approve_reuse)
    monkeypatch.setattr(
        _MODULE,
        "_remember_verified_release",
        lambda descriptor: events.append("remember"),
    )

    @contextmanager
    def relay(path, env_file):
        assert path == archive
        assert env_file == _MODULE.REPO_ROOT / ".env.apk.s3"
        events.append("upload")
        yield download
        events.append("remove from bucket")

    def deploy(*args, s3_archive, **kwargs):
        assert s3_archive == (download if use_s3 else None)
        events.append("deploy")

    monkeypatch.setattr(_MODULE, "temporary_s3_archive", relay)
    monkeypatch.setattr(_MODULE, "deploy_release", deploy)
    monkeypatch.setattr(
        _MODULE,
        "cleanup_local_deploy_artifacts",
        lambda runner, *, deployed_version: events.append(f"clean {deployed_version}"),
    )

    result = _MODULE.main(default_config=deployment_config)
    if runtime_conflict:
        assert result == 1
        assert not selected_versions
        assert events == ["check Runtime"]
        assert "Runtime content conflict" in capsys.readouterr().err
        return
    assert result == 0
    if reuse:
        assert not selected_versions
        assert events == ["check Runtime", "approve reuse", "deploy", "clean v0.3.1"]
        assert "Reusing verified Release v0.3.1" in capsys.readouterr().out
        return
    assert selected_versions == ["v0.3.1"]
    transfer = ["upload", "deploy", "remove from bucket"] if use_s3 else ["deploy"]
    assert events == ["check Runtime", "build", *transfer, "remember", "clean v0.3.1"]
    assert "Auto-selected Release: v0.3.1" in capsys.readouterr().out


def test_partial_archive_requires_a_new_version(tmp_path, monkeypatch):
    monkeypatch.setattr(_MODULE, "OUTPUT_ROOT", tmp_path)
    images = tmp_path / "noquitlingo-self-host-v0.3.1-linux-amd64" / "images"
    images.mkdir(parents=True)
    partial = images / "noquitlingo-images-v0.3.1-linux-amd64.tar"
    partial.write_bytes(b"interrupted")

    assert _MODULE._select_auto_release_version("v0.3.0", bump="patch") == "v0.3.2"
    with pytest.raises(_MODULE.DeployError, match="choose a new version"):
        _MODULE.build_release_descriptor(
            None,
            "v0.3.1",
            {"current_release": "v0.3.0"},
            target=TARGET,
            source_commit="a" * 40,
            source_root=tmp_path,
        )
    assert partial.read_bytes() == b"interrupted"


def test_auto_version_does_not_reuse_a_legacy_clean_bundle(tmp_path, monkeypatch):
    monkeypatch.setattr(_MODULE, "OUTPUT_ROOT", tmp_path)
    manifest = (
        tmp_path / "noquitlingo-self-host-v0.3.1-linux-amd64" / "release-manifest.json"
    )
    manifest.parent.mkdir()
    original = (
        '{"release": {"source_commit": "' + "a" * 40 + '", "source_dirty": false}}'
    )
    manifest.write_text(original, encoding="utf-8")

    assert _MODULE._select_auto_release_version("v0.3.0", bump="patch") == "v0.3.2"
    assert manifest.read_text(encoding="utf-8") == original


@pytest.mark.parametrize(
    "incompatible",
    [
        None,
        "HEAD changed",
        "already installed",
        "missing archive",
        "manifest changed",
        "wrong gateway",
    ],
)
def test_automatic_reuse_requires_an_exact_verified_compatible_bundle(
    tmp_path, monkeypatch, incompatible
):
    monkeypatch.setattr(_MODULE, "OUTPUT_ROOT", tmp_path)
    version = "v0.3.1"
    root = _MODULE._expected_release_root(version)
    archive = root / "images" / "noquitlingo-images-v0.3.1-linux-amd64.tar.gz"
    archive.parent.mkdir(parents=True)
    archive.write_bytes(b"fake archive")
    manifest = root / "release-manifest.json"
    bootstrap = root / "release-bootstrap.env"
    bootstrap.touch()
    commit = "a" * 40
    postgres = "sha256:" + "b" * 64
    manifest.write_text(
        json.dumps(
            {
                "manifest_version": 2,
                "runtime_contract": "single-host-v1",
                "release": {
                    "version": version,
                    "platform": "linux/amd64",
                    "source_commit": commit,
                    "source_dirty": False,
                },
                "images": {
                    "app": {"ref": f"noquitlingo/app:{version}-amd64"},
                    "gateway": {
                        "ref": "example/gateway:v0.3.1-amd64"
                        if incompatible == "wrong gateway"
                        else f"noquitlingo/gateway:{version}-amd64"
                    },
                    "postgres": {"image_id": postgres},
                },
            }
        ),
        encoding="utf-8",
    )
    expected = _MODULE.ReleaseDescriptor(
        root=root,
        manifest_path=manifest,
        bootstrap_path=bootstrap,
        image_archive=archive,
        version=version,
        platform="linux/amd64",
        source_commit=commit,
    )
    current_version = "v0.3.0"
    runner = SimpleNamespace(run=lambda *args, **kw: None)
    assert _MODULE._reusable_verified_release(runner, commit, current_version) is None
    _MODULE._remember_verified_release(expected)
    if incompatible == "HEAD changed":
        commit = "c" * 40
    elif incompatible == "already installed":
        current_version = version
    elif incompatible == "missing archive":
        archive.unlink()
    elif incompatible == "manifest changed":
        manifest.write_bytes(manifest.read_bytes() + b"\n")
    result = _MODULE._reusable_verified_release(runner, commit, current_version)
    assert result == (expected if incompatible is None else None)


@pytest.mark.parametrize(
    "mode", ["different image", "same image", "manifest pin", "image drift"]
)
def test_verified_archive_reuse_with_selected_targets_postgres(
    tmp_path, deployment_config, monkeypatch, capsys, mode
):
    monkeypatch.setattr(_MODULE, "OUTPUT_ROOT", tmp_path)
    version = "v0.6.86"
    commit = "a" * 40
    root = _MODULE._expected_release_root(version)
    archive = root / "images" / "noquitlingo-images-v0.6.86-linux-amd64.tar.gz"
    archive.parent.mkdir(parents=True)
    archive.write_bytes(b"unchanged App and Gateway archive")
    app = {"ref": "noquitlingo/app:v0.6.86-amd64", "image_id": "sha256:" + "1" * 64}
    gateway = {
        "ref": "noquitlingo/gateway:v0.6.86-amd64",
        "image_id": "sha256:" + "2" * 64,
    }
    postgres = {
        "ref": "local-postgres:17-build",
        "image_id": "sha256:" + "3" * 64,
        "major": 17,
    }
    target_postgres = (
        postgres
        if mode == "same image"
        else {
            "ref": "local-postgres:17-target",
            "image_id": "sha256:" + "4" * 64,
            "major": 17,
        }
    )
    manifest = {
        "manifest_version": 2,
        "runtime_contract": "single-host-v1",
        "release": {
            "version": version,
            "platform": "linux/amd64",
            "source_commit": commit,
            "source_dirty": False,
            "created_at": "2026-01-01T00:00:00Z",
        },
        "runtime": {"minimum_noquitlingo_version": "2.5.8"},
        "images": {"app": app, "gateway": gateway, "postgres": postgres},
        "database": {"alembic_revision": "candidate"},
    }
    manifest_path = root / "release-manifest.json"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    bootstrap = root / "release-bootstrap.env"
    bootstrap.write_text(
        "RUNTIME_CONTRACT=single-host-v1\nMINIMUM_NOQUITLINGO_VERSION=2.5.8\n"
        "RELEASE_VERSION=v0.6.86\nRELEASE_PLATFORM=linux/amd64\n"
        f"APP_IMAGE_REF={app['ref']}\nAPP_IMAGE_ID={app['image_id']}\n"
        f"GATEWAY_IMAGE_REF={gateway['ref']}\nGATEWAY_IMAGE_ID={gateway['image_id']}\n"
        f"DEFAULT_POSTGRES_IMAGE={postgres['ref']}\nDEFAULT_POSTGRES_IMAGE_ID={postgres['image_id']}\n"
        "POSTGRES_MAJOR=17\nALEMBIC_REVISION=candidate\n",
        encoding="utf-8",
    )
    originals = {p: p.read_bytes() for p in (manifest_path, bootstrap, archive)}
    events = []
    temporary_manifests = []

    def run(runner, command, **kwargs):
        if command[1:3] == [str(_MODULE.METADATA_SCRIPT), "validate-release"]:
            subprocess.run(command, check=True, capture_output=True, cwd=kwargs["cwd"])
            return
        assert command == [
            sys.executable,
            str(_MODULE.MIGRATION_GATE_SCRIPT),
            "--app-image",
            app["image_id"],
            "--from-revision",
            "previous",
            "--to-revision",
            "candidate",
            "--image-archive",
            str(archive),
        ]
        events.append("rehearse")

    monkeypatch.setattr(_MODULE.CommandRunner, "run", run)
    _MODULE._remember_verified_release(
        _MODULE.validate_release_descriptor(_MODULE.CommandRunner(), manifest_path)
    )
    status = {
        "current_release": "v0.6.71",
        "observed_alembic_revision": "previous",
        "postgres_major": "17",
        "postgres_image": target_postgres["ref"],
        "expected_postgres_image_id": target_postgres["image_id"],
        "observed_postgres_image_id": (
            "sha256:" + "5" * 64
            if mode == "image drift"
            else target_postgres["image_id"]
        ),
    }
    monkeypatch.setattr(_MODULE, "_prepare_target", lambda runner, target, **kw: target)
    monkeypatch.setattr(
        _MODULE, "_discover_origin", lambda *args: "https://test.invalid"
    )
    monkeypatch.setattr(_MODULE, "_remote_status", lambda *args, **kwargs: status)
    monkeypatch.setattr(_MODULE, "_head_commit", lambda runner: commit)
    monkeypatch.setattr(
        _MODULE, "_committed_source", lambda *args: nullcontext(_MODULE.REPO_ROOT)
    )
    monkeypatch.setattr(
        _MODULE, "_check_target_runtime", lambda *args, **kw: events.append("preflight")
    )
    monkeypatch.setattr(
        _MODULE,
        "build_release_descriptor",
        lambda *args, **kw: pytest.fail("unnecessary rebuild"),
    )
    monkeypatch.setattr(
        _MODULE, "cleanup_local_deploy_artifacts", lambda *args, **kw: None
    )

    def current_manifest(runner, status, *, target):
        assert target.name == "staging"
        # The old descriptor can still list the build host's PostgreSQL image.
        return {
            "images": {"postgres": postgres},
            "database": {"alembic_revision": "previous"},
        }

    monkeypatch.setattr(_MODULE, "_remote_current_manifest", current_manifest)
    download = _MODULE.S3ArchiveDownload(
        "https://storage.example/temporary", "b" * 64, 10
    )

    @contextmanager
    def relay(path, env_file):
        assert path == archive
        events.append("relay original archive")
        yield download

    def deploy(runner, descriptor, status, *, target, s3_archive, **kwargs):
        assert target.name == "staging" and s3_archive == download
        assert descriptor.image_archive == archive
        binding = descriptor.manifest_path
        expected = {
            **manifest,
            "images": {**manifest["images"], "postgres": target_postgres},
        }
        assert json.loads(binding.read_bytes()) == expected
        if mode == "different image":
            assert binding != manifest_path
            temporary_manifests.append(binding)
        else:
            assert binding == manifest_path
        events.append("stage")

    monkeypatch.setattr(_MODULE, "temporary_s3_archive", relay)
    monkeypatch.setattr(_MODULE, "deploy_release", deploy)
    argv = ["--target", "staging", "--s3"]
    if mode == "manifest pin":
        argv += ["--manifest", str(manifest_path)]
    result = _MODULE.main(argv, default_config=deployment_config)

    assert all(p.read_bytes() == contents for p, contents in originals.items())
    if mode in {"manifest pin", "image drift"}:
        assert result == 1
        assert events == ["preflight"]
        message = (
            "Release PostgreSQL identity does not match"
            if mode == "manifest pin"
            else "Could not verify the target's running PostgreSQL image"
        )
        assert message in capsys.readouterr().err
    else:
        assert result == 0
        assert events == ["preflight", "rehearse", "relay original archive", "stage"]
        assert "Reusing verified Release v0.6.86" in capsys.readouterr().out
        assert not any(p.exists() for p in temporary_manifests)


@pytest.mark.parametrize(
    ("dirty", "commit", "message"),
    [
        (True, "a" * 40, "dirty-source bundle"),
        (False, "a" * 12, "exact Git source commit"),
    ],
)
def test_manifest_retry_rejects_dirty_or_inexact_source(
    tmp_path, deployment_config, monkeypatch, capsys, dirty, commit, message
):
    manifest = tmp_path / "release-manifest.json"
    (tmp_path / "release-bootstrap.env").touch()
    manifest.write_text(
        json.dumps(
            {
                "manifest_version": 2,
                "runtime_contract": "single-host-v1",
                "release": {
                    "version": "v0.3.1",
                    "platform": "linux/amd64",
                    "source_commit": commit,
                    "source_dirty": dirty,
                },
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(_MODULE.CommandRunner, "run", lambda *args, **kwargs: None)
    monkeypatch.setattr(
        _MODULE,
        "_prepare_target",
        lambda *args, **kwargs: pytest.fail("invalid manifest reached host"),
    )

    assert (
        _MODULE.main(["--manifest", str(manifest)], default_config=deployment_config)
        == 1
    )
    assert message in capsys.readouterr().err


def test_manifest_retry_validates_and_stages_its_own_source(
    tmp_path, deployment_config, monkeypatch
):
    manifest = tmp_path / "release-manifest.json"
    postgres_id = "sha256:" + "3" * 64
    candidate = {
        "images": {
            "app": {"image_id": "sha256:" + "b" * 64},
            "postgres": {"major": 17, "image_id": postgres_id},
        },
        "database": {"alembic_revision": "candidate"},
    }
    previous = {**candidate, "database": {"alembic_revision": "previous"}}
    manifest.write_text(json.dumps(candidate), encoding="utf-8")
    descriptor = SimpleNamespace(
        manifest_path=manifest,
        source_commit="b" * 40,
        version="v0.3.1",
        image_archive=tmp_path / "images.tar.gz",
    )
    source = tmp_path / "export"
    events = []

    def export(runner, commit):
        assert commit == descriptor.source_commit
        return nullcontext(source)

    def check_runtime(runner, source_root, *, target):
        assert source_root == source
        events.append("check Runtime")

    def migration(runner, command, *, cwd, **kwargs):
        assert command == [
            sys.executable,
            str(_MODULE.MIGRATION_GATE_SCRIPT),
            "--app-image",
            "sha256:" + "b" * 64,
            "--from-revision",
            "expanded",
            "--to-revision",
            "candidate",
            "--image-archive",
            str(descriptor.image_archive),
        ]
        assert cwd == _MODULE.REPO_ROOT
        events.append("migration")

    def deploy(runner, release, status, *, source_root, **kwargs):
        assert release == descriptor
        assert source_root == source
        events.append("stage")

    monkeypatch.setattr(
        _MODULE, "validate_release_descriptor", lambda *args: descriptor
    )
    monkeypatch.setattr(
        _MODULE, "_head_commit", lambda runner: pytest.fail("retry consulted HEAD")
    )
    monkeypatch.setattr(_MODULE, "_committed_source", export)
    monkeypatch.setattr(_MODULE, "_check_target_runtime", check_runtime)
    monkeypatch.setattr(_MODULE, "_prepare_target", lambda runner, target, **kw: target)
    monkeypatch.setattr(
        _MODULE, "_discover_origin", lambda *args: "https://test.invalid"
    )
    monkeypatch.setattr(
        _MODULE,
        "_remote_status",
        lambda *args, **kw: {
            "current_release": "v0.3.0",
            "expected_alembic_revision": "previous",
            "observed_alembic_revision": "expanded",
            "alembic_compatible": True,
            "postgres_major": "17",
            "postgres_image": "postgres:17-test",
            "expected_postgres_image_id": postgres_id,
            "observed_postgres_image_id": postgres_id,
        },
    )
    monkeypatch.setattr(
        _MODULE, "_remote_current_manifest", lambda *args, **kw: previous
    )
    monkeypatch.setattr(_MODULE.CommandRunner, "run", migration)
    monkeypatch.setattr(_MODULE, "deploy_release", deploy)
    monkeypatch.setattr(
        _MODULE, "cleanup_local_deploy_artifacts", lambda *args, **kw: None
    )

    assert (
        _MODULE.main(["--manifest", str(manifest)], default_config=deployment_config)
        == 0
    )
    assert events == ["check Runtime", "migration", "stage"]


def test_local_cleanup_keeps_deployed_release_and_caps_cache() -> None:
    commands: list[tuple[list[str], dict[str, object]]] = []

    class RecordingRunner:
        def run(self, command, **kwargs):
            commands.append((command, kwargs))

    _MODULE.cleanup_local_deploy_artifacts(
        RecordingRunner(),
        deployed_version="v0.6.13",
    )

    assert commands == [
        (
            [
                sys.executable,
                str(_MODULE.LOCAL_CLEANUP_SCRIPT),
                "--apply",
                "--keep-incomplete",
                "--keep-version",
                "v0.6.13",
                "--build-cache-max",
                "20GB",
            ],
            {"timeout": 1800, "cwd": _MODULE.REPO_ROOT},
        )
    ]


def test_postgres_change_during_release_preparation_stops_before_staging(monkeypatch):
    initial_status = {
        "current_release": "v0.6.71",
        "observed_alembic_revision": "same",
        "observed_postgres_image_id": "sha256:" + "3" * 64,
    }
    changed_status = {
        **initial_status,
        "observed_postgres_image_id": "sha256:" + "4" * 64,
    }
    monkeypatch.setattr(_MODULE, "_remote_status", lambda *args, **kw: changed_status)
    monkeypatch.setattr(
        _MODULE, "_stage_release", lambda *args, **kw: pytest.fail("PostgreSQL changed")
    )
    with pytest.raises(_MODULE.DeployError, match="PostgreSQL image changed"):
        _MODULE.deploy_release(
            None,
            SimpleNamespace(
                version="v0.6.86", source_commit="a" * 40, platform="linux/amd64"
            ),
            initial_status,
            target=TARGET,
            origin="https://test.invalid",
            source_root=_MODULE.REPO_ROOT,
        )


def test_bluegreen_forwards_strategy_and_retains_staging_on_drain_timeout(monkeypatch):
    status = {"current_release": "v0.3.0", "observed_alembic_revision": "same"}
    descriptor = SimpleNamespace(
        version="v0.3.1", source_commit="a" * 40, platform="linux/amd64"
    )
    commands = []
    monkeypatch.setattr(_MODULE, "_remote_status", lambda *args, **kw: status)
    monkeypatch.setattr(
        _MODULE,
        "_stage_release",
        lambda *args, **kw: (
            "/stage/manifest.json",
            "/stage/images.tar.gz",
            "/stage/runtime",
        ),
    )

    def ssh(runner, command, **kw):
        commands.append(command)
        if "update" in command:
            raise subprocess.CalledProcessError(3, ["ssh"])

    monkeypatch.setattr(_MODULE, "_ssh", ssh)
    monkeypatch.setattr(
        _MODULE,
        "verify_public_ingress",
        lambda origin: pytest.fail("not a completed deployment"),
    )
    with pytest.raises(_MODULE.DeployError, match="old work is still draining"):
        _MODULE.deploy_release(
            None,
            descriptor,
            status,
            target=TARGET,
            origin="https://test.invalid",
            source_root=_MODULE.REPO_ROOT,
            blue_green=True,
            drain_timeout=10,
            min_available_mb=512,
        )
    assert len(commands) == 2
    assert "--blue-green" in commands[1] and "--drain-timeout 10" in commands[1]
    assert "--min-available-mb 512" in commands[1]
    assert all("rm -rf" not in command for command in commands)


@pytest.mark.parametrize(
    "reply", ["y", "n", "closed stdin", "non-interactive", "legacy rejected"]
)
def test_only_confirmed_maintenance_update_is_retried(monkeypatch, tmp_path, reply):
    status = {
        "current_release": "v0.3.0",
        "observed_alembic_revision": "r1",
        "noquitlingo_version": "2.5.10",
    }
    runtime = tmp_path / _MODULE.RUNTIME_SOURCE
    runtime.mkdir(parents=True)
    (runtime / "runtime-version").write_text(
        "2.5.10" if reply == "legacy rejected" else "2.5.11"
    )
    descriptor = SimpleNamespace(
        version="v0.3.1", source_commit="a" * 40, platform="linux/amd64"
    )
    events = []
    monkeypatch.setattr(_MODULE, "_remote_status", lambda *args, **kw: status)
    monkeypatch.setattr(
        _MODULE,
        "_stage_release",
        lambda *args, **kw: ("/manifest", "/images", "/runtime"),
    )
    monkeypatch.setattr(
        _MODULE, "verify_public_ingress", lambda _: events.append("healthy")
    )

    def ssh(runner, command, **kw):
        if " update " in command:
            if "--yes" not in command:
                assert "--image-archive /images" in command
                events.append("confirmation required")
                raise subprocess.CalledProcessError(4, ["ssh"])
            assert events == ["confirmation required", "prompt"]
            assert "--image-archive" not in command
            events.append("maintenance")

    def confirm(prompt):
        assert reply != "non-interactive"
        assert "v0.3.1" in prompt and "maintenance" in prompt
        events.append("prompt")
        if reply == "closed stdin":
            raise EOFError
        return reply

    monkeypatch.setattr(_MODULE, "_ssh", ssh)
    monkeypatch.setattr("builtins.input", confirm)

    def deploy():
        _MODULE.deploy_release(
            None,
            descriptor,
            status,
            target=TARGET,
            origin="https://test.invalid",
            source_root=tmp_path,
            non_interactive=reply == "non-interactive",
        )

    if reply == "y":
        deploy()
        assert events == ["confirmation required", "prompt", "maintenance", "healthy"]
    else:
        with pytest.raises(
            _MODULE.DeployError, match="cancelled|interactive confirmation"
        ):
            deploy()
        assert events[0] == (
            "prompt" if reply == "legacy rejected" else "confirmation required"
        )
        assert "maintenance" not in events


@pytest.mark.parametrize(
    "mode", ["reload", "offline", "migration failed", "audit failed", "no prompt"]
)
def test_policy_only_never_builds_and_only_resumes_on_success(
    deployment_config, monkeypatch, mode
):
    config = json.loads(deployment_config.read_text())
    config["targets"]["staging"]["operator_profile"] = "demo"
    deployment_config.write_text(json.dumps(config))
    events = []
    monkeypatch.setattr(_MODULE, "_prepare_target", lambda runner, target, **kw: target)
    monkeypatch.setattr(
        _MODULE, "_discover_origin", lambda *args: "https://test.invalid"
    )
    monkeypatch.setattr(
        _MODULE,
        "_remote_status",
        lambda *a, **kw: {
            "current_release": "v1.0.0",
            "observed_alembic_revision": "r1",
            "postgres_major": "17",
        },
    )
    monkeypatch.setattr(
        _MODULE, "_ssh", lambda runner, command, **kw: events.append(command)
    )
    monkeypatch.setattr(
        _MODULE, "verify_public_ingress", lambda _: events.append("healthy")
    )
    monkeypatch.setattr("builtins.input", lambda _: "y")

    def apply():
        events.append("apply")
        if mode == "migration failed":
            raise _MODULE.DeployError("injected migration failure")

    def audit():
        events.append("audit")
        if mode == "audit failed":
            raise _MODULE.DeployError("injected acceptance failure")

    def prepare(runner, target, current, version, source):
        assert source is None
        assert target.operator_profile == "demo" and current == version == "v1.0.0"
        return _MODULE.OperatorUpdate(
            mode != "reload", apply, audit, lambda: events.append("verified")
        )

    args = ["--target", "staging", "--policy-only"]
    if mode == "no prompt":
        args.append("--non-interactive")
    result = _MODULE.main(
        args, default_config=deployment_config, operator_update=prepare
    )
    backup = f"{_MODULE.NOQUITLINGO_BIN} backup --defer-start --yes"
    if mode == "no prompt":
        assert result == 1 and not events
    elif mode == "migration failed":
        assert result == 1 and events == [backup, "apply"]
    elif mode == "audit failed":
        assert result == 1 and events == [backup, "apply", "audit"]
    else:
        expected = (
            ["apply"]
            if mode == "reload"
            else [backup, "apply", "audit", f"{_MODULE.NOQUITLINGO_BIN} resume"]
        )
        assert result == 0 and events == [*expected, "healthy", "verified"]


def test_policy_only_requires_target_opt_in_and_excludes_release_options(
    deployment_config,
):
    def invoke(*extra):
        return _MODULE.main(
            ["--policy-only", *extra],
            default_config=deployment_config,
            operator_update=lambda *args: pytest.fail("must not run"),
        )

    assert invoke() == 1
    with pytest.raises(SystemExit):
        invoke("--build-only")


@pytest.mark.parametrize("change", ["rules", "code", "code and schema", "audit failed"])
def test_combined_deployment_orders_operator_work(monkeypatch, tmp_path, change):
    status = {
        "current_release": "v1.0.0",
        "observed_alembic_revision": "r1",
        "noquitlingo_version": "1.0.14",
    }
    manifest = tmp_path / "release-manifest.json"
    revision = "r2" if change == "code and schema" else "r1"
    manifest.write_text(json.dumps({"database": {"alembic_revision": revision}}))
    descriptor = SimpleNamespace(
        version="v1.0.1",
        source_commit="a" * 40,
        platform="linux/amd64",
        manifest_path=manifest,
    )
    events = []
    monkeypatch.setattr(_MODULE, "_remote_status", lambda *args, **kw: status)
    monkeypatch.setattr(
        _MODULE, "_stage_release", lambda *a, **kw: ("/manifest", "/images", "/runtime")
    )
    monkeypatch.setattr(
        _MODULE, "verify_public_ingress", lambda _: events.append("healthy")
    )
    monkeypatch.setattr("builtins.input", lambda _: "y")

    def ssh(runner, command, **kw):
        if command.startswith(_MODULE.NOQUITLINGO_BIN):
            events.append(command.split()[1])
            if " update " in command:
                assert ("--keep-maintenance --defer-start --yes" in command) == (
                    change != "rules"
                )

    monkeypatch.setattr(_MODULE, "_ssh", ssh)

    def audit():
        events.append("audit")
        if change == "audit failed":
            raise _MODULE.DeployError("database acceptance failed")

    operator = _MODULE.OperatorUpdate(
        change != "rules",
        lambda: events.append("apply"),
        audit,
        lambda: events.append("verify"),
    )

    def deploy():
        _MODULE.deploy_release(
            None,
            descriptor,
            status,
            target=TARGET,
            origin="https://test.invalid",
            source_root=SCRIPT.parents[1],
            operator=operator,
        )

    if change == "audit failed":
        with pytest.raises(_MODULE.DeployError, match="acceptance failed"):
            deploy()
        assert events == ["backup", "update", "apply", "audit"]
        return
    deploy()
    expected = ["backup"] if change == "code" else []
    expected += ["update", "apply"]
    if change != "rules":
        expected.extend(["audit", "resume"])
    assert events == [*expected, "healthy", "verify"]


def test_status_accepts_expanded_schema_only_when_the_host_verified_compatibility():
    status = {
        "current_release": "v1.0.0",
        "platform": "linux/amd64",
        "maintenance": False,
        "expected_alembic_revision": "original",
        "observed_alembic_revision": "expanded",
    }
    with pytest.raises(_MODULE.DeployError, match="Alembic revision"):
        _MODULE.validate_status(status, expected_version=None, require_healthy=False)
    status["alembic_compatible"] = True
    _MODULE.validate_status(status, expected_version=None, require_healthy=False)
    manifest = {
        "manifest_version": 2,
        "runtime_contract": "single-host-v1",
        "release": {"version": "v1.0.0", "platform": "linux/amd64"},
        "database": {"alembic_revision": "original"},
    }
    with pytest.raises(_MODULE.DeployError, match="NoQuitLingo Runtime"):
        _MODULE.validate_previous_manifest(manifest, status)
    manifest["runtime"] = {"minimum_noquitlingo_version": "1.0.0"}
    _MODULE.validate_previous_manifest(manifest, status)


def test_drain_cleans_retained_artifacts_only_after_health_verification(
    monkeypatch, deployment_config
):
    events = []
    statuses = iter(
        [
            {"current_release": "v0.3.1", "deployment": {"new_release": "v0.3.1"}},
            {"current_release": "v0.3.1", "deployment": None},
        ]
    )
    monkeypatch.setattr(sys, "argv", ["deploy-app", "--drain", "--non-interactive"])
    monkeypatch.setattr(_MODULE, "_prepare_target", lambda runner, target, **kw: target)
    monkeypatch.setattr(
        _MODULE, "_discover_origin", lambda *args: "https://test.invalid"
    )
    monkeypatch.setattr(_MODULE, "_remote_status", lambda *args, **kw: next(statuses))
    monkeypatch.setattr(
        _MODULE, "_ssh", lambda runner, command, **kw: events.append(command)
    )
    monkeypatch.setattr(
        _MODULE, "verify_public_ingress", lambda origin: events.append("verified")
    )
    monkeypatch.setattr(
        _MODULE,
        "cleanup_local_deploy_artifacts",
        lambda runner, **kw: events.append("local cleanup"),
    )
    assert _MODULE.main(default_config=deployment_config) == 0
    assert "drain" in events[0]
    assert events[1] == "verified"
    assert "rm -rf" in events[2] and "v0.3.1" in events[2]
    assert events[3] == "local cleanup"


@pytest.mark.parametrize("use_s3", [False, True])
def test_staging_transfers_archive_by_the_selected_route(tmp_path, use_s3):
    archive = tmp_path / "images.tar.gz"
    manifest = tmp_path / "release-manifest.json"
    bootstrap = tmp_path / "release-bootstrap.env"
    descriptor = SimpleNamespace(
        version="v0.3.1",
        image_archive=archive,
        manifest_path=manifest,
        bootstrap_path=bootstrap,
    )
    url = "https://storage.example/path?signature=secret-canary&expires=30"
    download = _MODULE.S3ArchiveDownload(url, "a" * 64, 123) if use_s3 else None
    calls = []
    runner = SimpleNamespace(
        run=lambda command, **options: calls.append((command, options))
    )

    _, remote_archive, _ = _MODULE._stage_release(
        runner,
        descriptor,
        target=TARGET,
        source_root=_MODULE.REPO_ROOT,
        s3_archive=download,
    )

    assert remote_archive == f"{TARGET.remote_dir}/v0.3.1/images.tar.gz"
    scp_command = calls[1][0]
    assert scp_command[0] == "scp"
    assert str(manifest) in scp_command and str(bootstrap) in scp_command
    if use_s3:
        assert str(archive) not in scp_command
        fetch_command, options = calls[2]
        assert fetch_command[0] == "ssh"
        assert all(url not in argument for argument in fetch_command)
        assert (
            str(_MODULE.REPO_ROOT / "scripts" / _MODULE.S3_DOWNLOAD_NAME) in scp_command
        )
        assert "python3" in fetch_command[-1]
        assert "deploy_s3_download.py" in fetch_command[-1]
        assert json.loads(options["input_bytes"]) == {
            "url": url,
            "sha256": "a" * 64,
            "size": 123,
            "part_bytes": 64 * 1024**2,
            "workers": 4,
        }
    else:
        assert str(archive) in scp_command
        assert len(calls) == 2


def test_runtime_staging_contains_bluegreen_assets(tmp_path):
    destination = tmp_path / "runtime"
    source = _MODULE.REPO_ROOT / "deploy" / "self-host"
    _MODULE._copy_runtime_source(source, destination)
    for name in (
        "compose.rolling.yml",
        "compose.gateway-blue.yml",
        "compose.gateway-green.yml",
    ):
        assert (destination / name).read_bytes() == (source / name).read_bytes()
    assert (destination / "scripts/bluegreen.py").is_file()


def test_local_cleanup_failure_is_nonfatal(capsys) -> None:
    class FailingRunner:
        def run(self, command, **kwargs):
            raise subprocess.CalledProcessError(1, command)

    _MODULE.cleanup_local_deploy_artifacts(
        FailingRunner(),
        deployed_version="v0.6.13",
    )

    assert "Deployment succeeded" in capsys.readouterr().err
