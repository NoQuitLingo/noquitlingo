from __future__ import annotations

import json
from pathlib import Path
import subprocess

from scripts import cleanup_local_self_host_artifacts as cleanup


def _write_release_manifest(path: Path, version: str) -> None:
    path.parent.mkdir(parents=True)
    path.write_text(
        json.dumps(
            {
                "manifest_version": 2,
                "runtime_contract": "single-host-v1",
                "release": {
                    "version": version,
                    "source_commit": "a" * 40,
                    "source_dirty": False,
                    "created_at": "2026-01-02T03:04:05Z",
                    "platform": "linux/amd64",
                },
                "runtime": {"minimum_noquitlingo_version": "1.2.3"},
                "images": {
                    "app": {
                        "ref": f"noquitlingo/app:{version}-amd64",
                        "image_id": f"sha256:{'b' * 64}",
                    },
                    "gateway": {
                        "ref": f"noquitlingo/gateway:{version}-amd64",
                        "image_id": f"sha256:{'c' * 64}",
                    },
                    "postgres": {
                        "ref": "postgres:17-alpine",
                        "image_id": f"sha256:{'d' * 64}",
                        "major": 17,
                    },
                },
                "database": {"alembic_revision": "revision_1"},
            }
        )
        + "\n",
        encoding="utf-8",
    )


def _write_bootstrap(root: Path, version: str, gateway: str) -> None:
    (root / "release-bootstrap.env").write_text(
        "RUNTIME_CONTRACT=single-host-v1\n"
        "MINIMUM_NOQUITLINGO_VERSION=1.2.3\n"
        f"RELEASE_VERSION={version}\n"
        "RELEASE_PLATFORM=linux/amd64\n"
        f"APP_IMAGE_REF=noquitlingo/app:{version}-amd64\n"
        f"APP_IMAGE_ID=sha256:{'b' * 64}\n"
        f"GATEWAY_IMAGE_REF={gateway}\n"
        f"GATEWAY_IMAGE_ID=sha256:{'c' * 64}\n"
        "DEFAULT_POSTGRES_IMAGE=postgres:17-alpine\n"
        f"DEFAULT_POSTGRES_IMAGE_ID=sha256:{'d' * 64}\n"
        "POSTGRES_MAJOR=17\n"
        "ALEMBIC_REVISION=revision_1\n",
        encoding="utf-8",
    )


def _release_root(output_root: Path, version: str) -> Path:
    return output_root / f"noquitlingo-self-host-{version}-linux-amd64"


def test_release_discovery_keeps_selected_and_skips_unsafe_metadata(
    tmp_path: Path,
) -> None:
    kept = _release_root(tmp_path, "v0.6.11")
    old = _release_root(tmp_path, "v0.6.10")
    incomplete = _release_root(tmp_path, "v0.6.9")
    malformed = _release_root(tmp_path, "v0.6.8")
    unrelated = tmp_path / "postgres17-cutover-retention"
    _write_release_manifest(kept / "release-manifest.json", "v0.6.11")
    _write_release_manifest(old / "release-manifest.json", "v0.6.10")
    incomplete.mkdir()
    malformed.mkdir()
    (malformed / "release-manifest.json").write_text("{}\n", encoding="utf-8")
    unrelated.mkdir()

    candidates, warnings, _, _ = cleanup.discover_release_directories(
        tmp_path,
        frozenset({"v0.6.11"}),
    )

    assert candidates == (old, incomplete)
    assert len(warnings) == 1
    assert "invalid manifest" in warnings[0]
    assert kept.exists()
    assert malformed.exists()
    assert unrelated.exists()


def test_deployment_preserves_interrupted_build_and_its_tags(tmp_path, monkeypatch):
    incomplete = _release_root(tmp_path, "v0.6.9")
    (incomplete / "images").mkdir(parents=True)
    (incomplete / "images" / "partial.tar").write_bytes(b"partial")
    old = _release_root(tmp_path, "v0.6.10")
    _write_release_manifest(old / "release-manifest.json", "v0.6.10")
    _write_bootstrap(old, "v0.6.10", "noquitlingo/gateway:v0.6.10-amd64")
    missing_bootstrap = _release_root(tmp_path, "v0.6.8")
    _write_release_manifest(missing_bootstrap / "release-manifest.json", "v0.6.8")
    listing = "".join(f"noquitlingo/app\tv0.6.{patch}-amd64\n" for patch in (8, 9, 10))
    monkeypatch.setattr(
        cleanup,
        "_run",
        lambda command, **kwargs: subprocess.CompletedProcess(
            command, 0, stdout=listing
        ),
    )

    plan = cleanup.build_cleanup_plan(
        tmp_path, frozenset({"v0.6.11"}), keep_incomplete=True
    )

    assert plan.release_directories == (old,)
    assert plan.image_refs == ("noquitlingo/app:v0.6.10-amd64",)


def test_kept_releases_protect_reused_gateway_tags(tmp_path, monkeypatch):
    for version, gateway in (
        ("v0.6.11", "docker.io/noquitlingo/gateway:v0.6.10-amd64"),
        ("v0.6.12", "noquitlingo/gateway:v0.6.9-amd64"),
    ):
        path = _release_root(tmp_path, version) / "release-manifest.json"
        _write_release_manifest(path, version)
        manifest = json.loads(path.read_text())
        manifest["images"]["gateway"]["ref"] = gateway
        path.write_text(json.dumps(manifest))
        if version == "v0.6.11":
            _write_bootstrap(path.parent, version, gateway)

    listing = (
        "noquitlingo/gateway\tv0.6.9-amd64\n"
        "noquitlingo/gateway\tv0.6.10-amd64\n"
        "noquitlingo/app\tv0.6.10-amd64\n"
    )
    monkeypatch.setattr(
        cleanup,
        "_run",
        lambda command, **kwargs: subprocess.CompletedProcess(
            command, 0, stdout=listing
        ),
    )

    # Keep the selected Release and the one still missing its final bootstrap.
    plan = cleanup.build_cleanup_plan(
        tmp_path, frozenset({"v0.6.11"}), keep_incomplete=True
    )
    assert plan.image_refs == ("noquitlingo/app:v0.6.10-amd64",)


def test_image_discovery_only_selects_retired_local_release_tags(monkeypatch) -> None:
    listing = "\n".join(
        (
            "noquitlingo/app\tv0.6.10-amd64",
            "noquitlingo/app\tv0.6.11-amd64",
            "noquitlingo/gateway\tv0.6.10-amd64",
            "noquitlingo/gateway\tv0.6.10-arm64",
            "noquitlingo/postgres\tv0.6.10-amd64",
            "lumoralingo/app\tv0.6.10-amd64",
            "lumoralingo/gateway\tv0.6.10-amd64",
            "unrelated/app\tv0.6.10-amd64",
            "noquitlingo/app\tlatest",
        )
    )

    def fake_run(command: list[str], *, capture_output: bool = False):
        assert command == [
            "docker",
            "image",
            "ls",
            "--format",
            "{{.Repository}}\t{{.Tag}}",
        ]
        assert capture_output is True
        return subprocess.CompletedProcess(command, 0, stdout=listing, stderr="")

    monkeypatch.setattr(cleanup, "_run", fake_run)

    assert cleanup.discover_image_refs(frozenset({"v0.6.11"})) == (
        "noquitlingo/app:v0.6.10-amd64",
        "noquitlingo/gateway:v0.6.10-amd64",
    )


def test_apply_cleanup_removes_only_planned_paths_and_caps_build_cache(
    monkeypatch,
    tmp_path: Path,
) -> None:
    old = _release_root(tmp_path, "v0.6.10")
    kept = _release_root(tmp_path, "v0.6.11")
    old.mkdir()
    kept.mkdir()
    commands: list[list[str]] = []

    def fake_run(command: list[str], *, capture_output: bool = False):
        commands.append(command)
        return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

    monkeypatch.setattr(cleanup, "_run", fake_run)
    plan = cleanup.CleanupPlan(
        output_root=tmp_path,
        keep_versions=frozenset({"v0.6.11"}),
        release_directories=(old,),
        image_refs=(
            "noquitlingo/app:v0.6.10-amd64",
            "noquitlingo/gateway:v0.6.10-amd64",
        ),
        warnings=(),
    )

    assert cleanup.apply_cleanup(plan, "20GB") == ()
    assert not old.exists()
    assert kept.exists()
    assert commands == [
        ["docker", "image", "rm", "noquitlingo/app:v0.6.10-amd64"],
        ["docker", "image", "rm", "noquitlingo/gateway:v0.6.10-amd64"],
        [
            "docker",
            "buildx",
            "prune",
            "--force",
            "--all",
            "--max-used-space",
            "20GB",
        ],
    ]


def test_cleanup_accepts_zero_retention(monkeypatch, tmp_path: Path) -> None:
    old = _release_root(tmp_path, "v0.6.10")
    old.mkdir()
    monkeypatch.setattr(
        cleanup,
        "_run",
        lambda command, *, capture_output=False: subprocess.CompletedProcess(
            command,
            0,
            stdout="noquitlingo/app\tv0.6.10-amd64\n",
            stderr="",
        ),
    )

    plan = cleanup.build_cleanup_plan(tmp_path, frozenset())

    assert plan.keep_versions == frozenset()
    assert plan.release_directories == (old,)
    assert plan.image_refs == ("noquitlingo/app:v0.6.10-amd64",)


def test_cleanup_rejects_invalid_keep_version(tmp_path: Path) -> None:
    try:
        cleanup.build_cleanup_plan(tmp_path, frozenset({"0.6.11"}))
    except cleanup.CleanupError as exc:
        assert "Invalid keep version" in str(exc)
    else:
        raise AssertionError("invalid retention version was accepted")
