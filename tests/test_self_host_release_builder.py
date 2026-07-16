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
elif arguments[:2] == ["image", "inspect"]:
    image = arguments[-1]
    image_id = {
        "app": "1",
        "gateway": "2",
        "postgres": "3",
    }["postgres" if "postgres" in image else "gateway" if "gateway" in image else "app"]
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
def test_self_host_release_builder_produces_an_immutable_v2_bundle(
    tmp_path: Path,
) -> None:
    version = "v0.2.0"
    platform_name = "linux-amd64"
    release_name = f"lumoralingo-self-host-{version}-{platform_name}"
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
            "-Platform",
            "linux/amd64",
            "-OutputRoot",
            str(output_root),
            "-InitialBaseline",
            "-AllowDirty",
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
    assert (output_root / f"{bundle_path.name}.sha256").is_file()
    assert (output_root / "lumora").is_file()
    assert (output_root / "lumora.sha256").is_file()
    assert (output_root / "lumora.env.example").is_file()

    outer_hash = hashlib.sha256(bundle_path.read_bytes()).hexdigest()
    assert (output_root / f"{bundle_path.name}.sha256").read_text(
        encoding="utf-8"
    ) == f"{outer_hash}  {bundle_path.name}\n"
    standalone_cli = output_root / "lumora"
    standalone_hash = hashlib.sha256(standalone_cli.read_bytes()).hexdigest()
    assert (output_root / "lumora.sha256").read_text(encoding="utf-8") == (
        f"{standalone_hash}  lumora\n"
    )

    with tarfile.open(bundle_path, mode="r:gz") as bundle:
        names = _normalized_member_names(bundle)
        prefix = f"{release_name}/"
        top_level = {
            name.removeprefix(prefix).split("/", 1)[0]
            for name in names
            if name.startswith(prefix)
        }
        assert top_level == {
            "LICENSE",
            "README.md",
            "SHA256SUMS",
            "compose.https.yml",
            "compose.override.yml.example",
            "compose.yml",
            "gateway",
            "images",
            "lumora",
            "postgres",
            "release-bootstrap.env",
            "release-manifest.json",
            "scripts",
        }
        assert {".env", "data", "cache", "backups"}.isdisjoint(top_level)

        manifest_file = bundle.extractfile(f"{release_name}/release-manifest.json")
        assert manifest_file is not None
        manifest = json.loads(manifest_file.read())
        assert manifest["manifest_version"] == 1
        assert manifest["runtime_contract"] == "self-host-v2"
        assert manifest["release"]["version"] == version
        assert manifest["release"]["platform"] == "linux/amd64"
        assert manifest["database"]["alembic_revision"] == "e3b7c1d9a5f2"
        assert manifest["images"]["app"] == {
            "ref": "lumoralingo/app:v0.2.0-amd64",
            "image_id": f"sha256:{'1' * 64}",
        }
        assert manifest["images"]["gateway"] == {
            "ref": "lumoralingo/gateway:v0.2.0-amd64",
            "image_id": f"sha256:{'2' * 64}",
        }
        assert manifest["images"]["postgres"]["major"] == 16

        bootstrap_file = bundle.extractfile(f"{release_name}/release-bootstrap.env")
        assert bootstrap_file is not None
        bootstrap = bootstrap_file.read().decode("utf-8")
        assert "RUNTIME_CONTRACT=self-host-v2" in bootstrap
        assert "RELEASE_VERSION=v0.2.0" in bootstrap
        assert "RELEASE_PLATFORM=linux/amd64" in bootstrap
        assert "APP_IMAGE_REF=lumoralingo/app:v0.2.0-amd64" in bootstrap
        assert "ALEMBIC_REVISION=e3b7c1d9a5f2" in bootstrap

        checksums_file = bundle.extractfile(f"{release_name}/SHA256SUMS")
        assert checksums_file is not None
        checksum_entries = {}
        for line in checksums_file.read().decode("utf-8").splitlines():
            digest, relative_path = line.split("  ", 1)
            checksum_entries[relative_path] = digest

        regular_files = set()
        for member in bundle.getmembers():
            member_name = member.name.replace("\\", "/")
            while member_name.startswith("./"):
                member_name = member_name[2:]
            if not member.isfile() or not member_name.startswith(prefix):
                continue
            relative_path = member_name.removeprefix(prefix)
            if relative_path != "SHA256SUMS":
                regular_files.add(relative_path)

        assert set(checksum_entries) == regular_files
        for relative_path, expected_digest in checksum_entries.items():
            archived_file = bundle.extractfile(f"{release_name}/{relative_path}")
            assert archived_file is not None
            assert hashlib.sha256(archived_file.read()).hexdigest() == expected_digest

    docker_calls = [
        json.loads(line) for line in docker_log.read_text(encoding="utf-8").splitlines()
    ]
    build_calls = [call for call in docker_calls if call[:2] == ["buildx", "build"]]
    assert [call[call.index("--target") + 1] for call in build_calls] == [
        "app",
        "gateway",
    ]
    assert all("linux/amd64" in call for call in build_calls)

    save_call = next(call for call in docker_calls if call[:1] == ["save"])
    assert "lumoralingo/app:v0.2.0-amd64" in save_call
    assert "lumoralingo/gateway:v0.2.0-amd64" in save_call
    assert any(image.startswith("lumoralingo/postgres:") for image in save_call)
