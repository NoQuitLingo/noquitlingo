from __future__ import annotations

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace

import pytest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "deploy_prod.py"
_SPEC = spec_from_file_location("deploy_prod_under_test", SCRIPT)
assert _SPEC is not None and _SPEC.loader is not None
_MODULE = module_from_spec(_SPEC)
sys.modules[_SPEC.name] = _MODULE
_SPEC.loader.exec_module(_MODULE)


@pytest.fixture(autouse=True)
def forbid_unmocked_commands(monkeypatch):
    def fail(*args, **kwargs):
        raise AssertionError(
            "Unit tests must not run SSH, builds or deployment commands"
        )

    monkeypatch.setattr(_MODULE.CommandRunner, "run", fail)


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
        )


def test_lower_prerelease_error_explains_semver_ordering() -> None:
    with pytest.raises(_MODULE.DeployError, match="pre-release"):
        _MODULE.build_release_descriptor(
            None,
            "v0.3.0-dev.1",
            {"current_release": "v0.3.0"},
        )


def test_incomplete_release_output_is_rebuilt(
    monkeypatch,
    tmp_path: Path,
    capsys,
) -> None:
    release_root = tmp_path / "lumoralingo-self-host-v0.4.0-linux-amd64"
    (release_root / "images").mkdir(parents=True)
    commands: list[list[str]] = []

    class RecordingRunner:
        def run(self, command, **kwargs):
            commands.append(command)
            return SimpleNamespace(stdout="", stderr="")

    monkeypatch.setattr(_MODULE, "_expected_release_root", lambda version: release_root)
    monkeypatch.setattr(_MODULE, "_local_source", lambda runner: ("a" * 40, False))
    monkeypatch.setattr(_MODULE, "_remote_current_manifest", lambda *args, **kwargs: {})
    monkeypatch.setattr(_MODULE, "_powershell_executable", lambda: "pwsh")
    monkeypatch.setattr(
        _MODULE,
        "validate_release_descriptor",
        lambda *args: SimpleNamespace(source_commit="a" * 40),
    )

    _MODULE.build_release_descriptor(
        RecordingRunner(),
        "v0.4.0",
        {"current_release": "v0.3.0"},
    )

    assert "-Force" in commands[-1]
    assert "interrupted build" in capsys.readouterr().out


def test_runtime_install_failure_explains_unchanged_production(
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
            "/root/lumora-releases/v0.3.1/release-manifest.json",
            None,
            "/root/lumora-releases/v0.3.1/runtime",
        ),
    )
    monkeypatch.setattr(
        _MODULE,
        "_ssh",
        lambda *args, **kwargs: (_ for _ in ()).throw(
            subprocess.CalledProcessError(1, ["ssh"])
        ),
    )

    with pytest.raises(_MODULE.DeployError, match="Production remains on v0.3.0"):
        _MODULE.deploy_release(
            SimpleNamespace(), descriptor, status, origin="https://test.invalid"
        )


def test_main_auto_selects_next_version(monkeypatch, capsys) -> None:
    selected_versions: list[str] = []
    cleaned: list[str] = []

    monkeypatch.setattr(sys, "argv", [str(SCRIPT)])
    monkeypatch.setattr(_MODULE, "_prepare_target", lambda runner, target, **kw: target)
    monkeypatch.setattr(
        _MODULE, "_discover_origin", lambda *args: "https://test.invalid"
    )
    monkeypatch.setattr(
        _MODULE,
        "_select_auto_release_version",
        lambda runner, current, **kw: _MODULE.next_release_version(
            current, bump=kw["bump"]
        ),
    )
    monkeypatch.setattr(
        _MODULE,
        "_remote_status",
        lambda runner, expected_version=None, require_healthy=False, **kwargs: {
            "current_release": "v0.3.0",
            "postgres_major": "17",
        },
    )
    monkeypatch.setattr(
        _MODULE,
        "build_release_descriptor",
        lambda runner, version, status, **kwargs: (
            selected_versions.append(version) or SimpleNamespace(version=version)
        ),
    )
    monkeypatch.setattr(_MODULE, "deploy_release", lambda *args, **kwargs: None)
    monkeypatch.setattr(
        _MODULE,
        "cleanup_local_deploy_artifacts",
        lambda runner, *, deployed_version: cleaned.append(deployed_version),
    )

    assert _MODULE.main() == 0
    assert selected_versions == ["v0.3.1"]
    assert cleaned == ["v0.3.1"]
    assert "Auto-selected Release: v0.3.1" in capsys.readouterr().out


def test_local_cleanup_removes_all_release_artifacts_and_caps_cache() -> None:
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
                "--build-cache-max",
                "20GB",
            ],
            {"timeout": 1800, "cwd": _MODULE.REPO_ROOT},
        )
    ]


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
            origin="https://test.invalid",
            blue_green=True,
            drain_timeout=10,
            min_available_mb=512,
        )
    assert len(commands) == 2
    assert "--blue-green" in commands[1] and "--drain-timeout 10" in commands[1]
    assert "--min-available-mb 512" in commands[1]
    assert all("rm -rf" not in command for command in commands)


def test_drain_cleans_retained_artifacts_only_after_health_verification(monkeypatch):
    events = []
    statuses = iter(
        [
            {"current_release": "v0.3.1", "deployment": {"new_release": "v0.3.1"}},
            {"current_release": "v0.3.1", "deployment": None},
        ]
    )
    monkeypatch.setattr(sys, "argv", ["deploy-prod", "--drain", "--non-interactive"])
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
    assert _MODULE.main() == 0
    assert "drain" in events[0]
    assert events[1] == "verified"
    assert "rm -rf" in events[2] and "v0.3.1" in events[2]
    assert events[3] == "local cleanup"


def test_runtime_staging_contains_bluegreen_assets(tmp_path):
    destination = tmp_path / "runtime"
    _MODULE._copy_runtime_source(destination)
    assert (destination / "compose.rolling.yml").is_file()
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
