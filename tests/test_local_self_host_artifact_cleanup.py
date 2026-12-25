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
                        "ref": f"lumoralingo/app:{version}-amd64",
                        "image_id": f"sha256:{'b' * 64}",
                    },
                    "gateway": {
                        "ref": f"lumoralingo/gateway:{version}-amd64",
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

    candidates, warnings = cleanup.discover_release_directories(
        tmp_path,
        frozenset({"v0.6.11"}),
    )

    assert candidates == (old, incomplete)
    assert len(warnings) == 1
    assert "invalid manifest" in warnings[0]
    assert kept.exists()
    assert malformed.exists()
    assert unrelated.exists()


def test_image_discovery_only_selects_old_lumora_production_tags(monkeypatch) -> None:
    listing = "\n".join(
        (
            "lumoralingo/app\tv0.6.10-amd64",
            "lumoralingo/app\tv0.6.11-amd64",
            "lumoralingo/gateway\tv0.6.10-amd64",
            "lumoralingo/gateway\tv0.6.10-arm64",
            "lumoralingo/postgres\tv0.6.10-amd64",
            "unrelated/app\tv0.6.10-amd64",
            "lumoralingo/app\tlatest",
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
        "lumoralingo/app:v0.6.10-amd64",
        "lumoralingo/gateway:v0.6.10-amd64",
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
            "lumoralingo/app:v0.6.10-amd64",
            "lumoralingo/gateway:v0.6.10-amd64",
        ),
        warnings=(),
    )

    assert cleanup.apply_cleanup(plan, "20GB") == ()
    assert not old.exists()
    assert kept.exists()
    assert commands == [
        ["docker", "image", "rm", "lumoralingo/app:v0.6.10-amd64"],
        ["docker", "image", "rm", "lumoralingo/gateway:v0.6.10-amd64"],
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
            stdout="lumoralingo/app\tv0.6.10-amd64\n",
            stderr="",
        ),
    )

    plan = cleanup.build_cleanup_plan(tmp_path, frozenset())

    assert plan.keep_versions == frozenset()
    assert plan.release_directories == (old,)
    assert plan.image_refs == ("lumoralingo/app:v0.6.10-amd64",)


def test_cleanup_rejects_invalid_keep_version(tmp_path: Path) -> None:
    try:
        cleanup.build_cleanup_plan(tmp_path, frozenset({"0.6.11"}))
    except cleanup.CleanupError as exc:
        assert "Invalid keep version" in str(exc)
    else:
        raise AssertionError("invalid retention version was accepted")
