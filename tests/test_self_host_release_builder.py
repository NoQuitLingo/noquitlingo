from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tarfile

import pytest


REPO_ROOT = Path(__file__).resolve().parents[1]
BUILD_SCRIPT = REPO_ROOT / "scripts" / "build-self-host-release.ps1"
POWERSHELL = shutil.which("pwsh") or shutil.which("powershell")
TAR = shutil.which("tar")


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
    Path(arguments[output_index]).write_bytes(b"fake image archive\\n")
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


def _normalized_member_names(bundle: tarfile.TarFile) -> set[str]:
    names: set[str] = set()
    for member in bundle.getmembers():
        name = member.name.replace("\\", "/").rstrip("/")
        while name.startswith("./"):
            name = name[2:]
        names.add(name)
    return names


@pytest.mark.skipif(
    POWERSHELL is None or TAR is None,
    reason="The Self-host release builder requires PowerShell and tar.",
)
def test_self_host_release_builder_produces_a_source_free_data_safe_bundle(
    tmp_path: Path,
) -> None:
    version = "contract-test"
    release_name = f"lumoralingo-self-host-{version}"
    output_root = tmp_path / "output"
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
            "-OutputRoot",
            str(output_root),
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

    bundle_path = output_root / f"{release_name}.tar.gz"
    assert bundle_path.is_file()

    with tarfile.open(bundle_path, mode="r:gz") as bundle:
        names = _normalized_member_names(bundle)
        prefix = f"{release_name}/"
        top_level = {
            name.removeprefix(prefix).split("/", 1)[0]
            for name in names
            if name.startswith(prefix)
        }
        assert top_level == {
            ".env.example",
            "README.md",
            "RELEASE_VERSION",
            "SHA256SUMS",
            "compose.https.yml",
            "compose.override.yml.example",
            "compose.yml",
            "images",
            "postgres",
            "scripts",
        }
        assert {".env", "data", "cache", "backups"}.isdisjoint(top_level)

        env_file = bundle.extractfile(f"{release_name}/.env.example")
        assert env_file is not None
        rendered_env = env_file.read().decode("utf-8")
        assert f"RELEASE_VERSION={version}" in rendered_env
        assert "POSTGRES_IMAGE=lumoralingo/postgres:" in rendered_env
        assert "__RELEASE_VERSION__" not in rendered_env
        assert "__POSTGRES_IMAGE__" not in rendered_env

        checksums_file = bundle.extractfile(f"{release_name}/SHA256SUMS")
        assert checksums_file is not None
        checksums = checksums_file.read().decode("utf-8")
        fake_image_hash = hashlib.sha256(b"fake image archive\n").hexdigest()
        assert checksums == (
            f"{fake_image_hash}  images/lumoralingo-{version}.tar\n"
        )

    docker_calls = [
        json.loads(line) for line in docker_log.read_text(encoding="utf-8").splitlines()
    ]
    build_calls = [call for call in docker_calls if call[:2] == ["buildx", "build"]]
    assert [call[call.index("--target") + 1] for call in build_calls] == [
        "app",
        "gateway",
    ]

    save_call = next(call for call in docker_calls if call[:1] == ["save"])
    assert f"lumoralingo/app:{version}" in save_call
    assert f"lumoralingo/gateway:{version}" in save_call
    assert any(image.startswith("lumoralingo/postgres:") for image in save_call)
