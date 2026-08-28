from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess

import pytest


RUNTIME_SOURCE = Path("deploy/self-host").resolve()
INSTALLER = RUNTIME_SOURCE / "install-runtime.sh"


def test_runtime_source_contains_host_management_files_only() -> None:
    installer = INSTALLER.read_text(encoding="utf-8")

    for required in (
        "runtime-version",
        "lumora",
        "compose.yml",
        "compose.https.yml",
        "compose.postgres17-cutover.yml",
        "compose.override.yml.example",
        ".env.example",
        "scripts/backup.sh",
        "scripts/postgres17_cutover.py",
    ):
        assert required in installer
    assert "gateway/" not in installer
    assert "postgres/" not in installer


@pytest.mark.skipif(
    os.name == "nt", reason="The runtime installer targets Linux hosts."
)
def test_runtime_installer_activates_versioned_cli(tmp_path: Path) -> None:
    root = tmp_path / "lumora"
    binary = tmp_path / "bin" / "lumora"
    environment = {
        **os.environ,
        "LUMORA_ROOT": str(root),
        "LUMORA_BIN_PATH": str(binary),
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
    assert (root / "active-runtime/scripts/postgres17_cutover.py").is_file()


@pytest.mark.skipif(
    os.name == "nt", reason="The runtime installer targets Linux hosts."
)
def test_runtime_installer_refuses_same_version_content_drift(tmp_path: Path) -> None:
    root = tmp_path / "lumora"
    binary = tmp_path / "bin" / "lumora"
    environment = {
        **os.environ,
        "LUMORA_ROOT": str(root),
        "LUMORA_BIN_PATH": str(binary),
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
    os.name == "nt", reason="The runtime installer targets Linux hosts."
)
def test_runtime_installer_ignores_line_ending_only_drift(tmp_path: Path) -> None:
    root = tmp_path / "lumora"
    binary = tmp_path / "bin" / "lumora"
    environment = {
        **os.environ,
        "LUMORA_ROOT": str(root),
        "LUMORA_BIN_PATH": str(binary),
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
    root = tmp_path / "lumora"
    binary = tmp_path / "bin" / "lumora"
    environment = {
        **os.environ,
        "LUMORA_ROOT": str(root),
        "LUMORA_BIN_PATH": str(binary),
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
    assert "Kept newer Lumora runtime" in second.stdout
    version = (RUNTIME_SOURCE / "runtime-version").read_text(encoding="utf-8").strip()
    assert (root / "active-runtime").resolve().name == version
