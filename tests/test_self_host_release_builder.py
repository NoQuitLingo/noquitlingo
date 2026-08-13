from __future__ import annotations

import gzip
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys

from alembic.config import Config
from alembic.script import ScriptDirectory
import pytest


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
"""


def _install_fake_docker(fake_bin: Path) -> None:
    fake_cli = fake_bin / "fake_docker.py"
    fake_cli.write_text(FAKE_DOCKER, encoding="utf-8")

    if os.name == "nt":
        shim = fake_bin / "docker.cmd"
        shim.write_text(
            f'@echo off\n"{sys.executable}" "{fake_cli}" %*\n',
            encoding="utf-8",
        )
        return

    shim = fake_bin / "docker"
    shim.write_text(
        f'#!/bin/sh\nexec "{sys.executable}" "{fake_cli}" "$@"\n',
        encoding="utf-8",
    )
    shim.chmod(shim.stat().st_mode | stat.S_IXUSR)


def _current_alembic_head() -> str:
    scripts = ScriptDirectory.from_config(Config(str(REPO_ROOT / "alembic.ini")))
    [head] = scripts.get_heads()
    return head


def _previous_manifest(path: Path, *, alembic_revision: str) -> None:
    path.write_text(
        json.dumps(
            {
                "manifest_version": 1,
                "runtime_contract": "self-host-v2",
                "release": {
                    "version": "v0.1.0",
                    "source_commit": "a" * 40,
                    "created_at": "2026-07-15T00:00:00Z",
                    "platform": "linux/amd64",
                },
                "images": {
                    "app": {
                        "ref": "lumoralingo/app:v0.1.0-amd64",
                        "image_id": f"sha256:{'1' * 64}",
                    },
                    "gateway": {
                        "ref": "lumoralingo/gateway:v0.1.0-amd64",
                        "image_id": f"sha256:{'2' * 64}",
                    },
                    "postgres": {
                        "ref": "lumoralingo/postgres:16-test-amd64",
                        "image_id": f"sha256:{'3' * 64}",
                        "major": 16,
                    },
                },
                "database": {"alembic_revision": alembic_revision},
            }
        ),
        encoding="utf-8",
    )


@pytest.mark.skipif(
    POWERSHELL is None,
    reason="The single-host image builder requires PowerShell.",
)
def test_self_host_builder_produces_manifest_and_one_image_archive(
    tmp_path: Path,
) -> None:
    version = "v0.2.0"
    release_name = f"lumoralingo-self-host-{version}-linux-amd64"
    output_root = tmp_path / "output"
    previous_manifest = tmp_path / "previous-release-manifest.json"
    alembic_revision = _current_alembic_head()
    _previous_manifest(previous_manifest, alembic_revision=alembic_revision)
    fake_bin = tmp_path / "fake-bin"
    fake_bin.mkdir()
    _install_fake_docker(fake_bin)

    docker_log = tmp_path / "docker.jsonl"
    environment = os.environ.copy()
    environment["PATH"] = f"{fake_bin}{os.pathsep}{environment['PATH']}"
    environment["FAKE_DOCKER_LOG"] = str(docker_log)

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
        release_root / "images" / (f"lumoralingo-images-{version}-linux-amd64.tar.gz")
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
    assert manifest["runtime"] == {"minimum_lumora_version": runtime_version}
    assert manifest["images"]["postgres"] == {
        "ref": "lumoralingo/postgres:16-test-amd64",
        "image_id": f"sha256:{'3' * 64}",
        "major": 16,
    }
    assert manifest["database"] == {"alembic_revision": alembic_revision}

    bootstrap = bootstrap_path.read_text(encoding="utf-8")
    assert "RUNTIME_CONTRACT=single-host-v1" in bootstrap
    assert f"MINIMUM_LUMORA_VERSION={runtime_version}" in bootstrap
    assert "RELEASE_VERSION=v0.2.0" in bootstrap
    assert "IMAGE_ARCHIVE=" not in bootstrap
    assert gzip.decompress(image_archive.read_bytes()) == b"fake docker image archive\n"

    docker_calls = [
        json.loads(line) for line in docker_log.read_text(encoding="utf-8").splitlines()
    ]
    build_calls = [call for call in docker_calls if call[:2] == ["buildx", "build"]]
    assert [call[call.index("--target") + 1] for call in build_calls] == [
        "app",
        "gateway",
    ]
    save_call = next(call for call in docker_calls if call[:1] == ["save"])
    assert "lumoralingo/app:v0.2.0-amd64" in save_call
    assert "lumoralingo/gateway:v0.2.0-amd64" in save_call
    assert not any("postgres" in argument for argument in save_call)
