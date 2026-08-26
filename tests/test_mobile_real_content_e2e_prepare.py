from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys

import pytest


REPO_ROOT = Path(__file__).resolve().parents[1]
PREPARE_SCRIPT = REPO_ROOT / "scripts" / "prepare_mobile_real_content_e2e.ps1"
POWERSHELL = shutil.which("pwsh") or shutil.which("powershell")


FAKE_UV = """\
from __future__ import annotations

import json
import os
from pathlib import Path
import sys


record = {
    "arguments": sys.argv[1:],
    "content_root": os.environ.get("CONTENT_ROOT"),
}
with Path(os.environ["FAKE_UV_LOG"]).open("a", encoding="utf-8") as stream:
    stream.write(json.dumps(record) + "\\n")
"""


def _install_fake_uv(fake_bin: Path) -> None:
    fake_cli = fake_bin / "fake_uv.py"
    fake_cli.write_text(FAKE_UV, encoding="utf-8")

    if os.name == "nt":
        shim = fake_bin / "uv.cmd"
        shim.write_text(
            f'@echo off\n"{sys.executable}" "{fake_cli}" %*\n',
            encoding="utf-8",
        )
        return

    shim = fake_bin / "uv"
    shim.write_text(
        f'#!/bin/sh\nexec "{sys.executable}" "{fake_cli}" "$@"\n',
        encoding="utf-8",
    )
    shim.chmod(shim.stat().st_mode | stat.S_IXUSR)


@pytest.mark.skipif(
    POWERSHELL is None,
    reason="The Mobile real-content preparation script requires PowerShell.",
)
@pytest.mark.parametrize(
    ("no_force", "expects_force"),
    [(False, True), (True, False)],
)
def test_prepare_mobile_real_content_e2e_runs_the_expected_commands(
    tmp_path: Path,
    no_force: bool,
    expects_force: bool,
) -> None:
    fake_bin = tmp_path / "fake-bin"
    fake_bin.mkdir()
    _install_fake_uv(fake_bin)

    content_root = tmp_path / "content"
    uv_log = tmp_path / "uv.jsonl"
    environment = os.environ.copy()
    environment["PATH"] = f"{fake_bin}{os.pathsep}{environment['PATH']}"
    environment["FAKE_UV_LOG"] = str(uv_log)

    command = [
        str(POWERSHELL),
        "-NoProfile",
        "-NonInteractive",
        "-File",
        str(PREPARE_SCRIPT),
        "-ContentRoot",
        str(content_root),
    ]
    if no_force:
        command.append("-NoForce")

    result = subprocess.run(
        command,
        cwd=REPO_ROOT,
        env=environment,
        text=True,
        encoding="utf-8",
        errors="replace",
        capture_output=True,
        check=False,
    )

    assert result.returncode == 0, f"{result.stdout}\n{result.stderr}"
    records = [
        json.loads(line) for line in uv_log.read_text(encoding="utf-8").splitlines()
    ]
    assert len(records) == 2

    expected_seed_arguments = [
        "run",
        "python",
        "scripts/seed_mobile_e2e_content.py",
        "--content-root",
        str(content_root),
    ]
    if expects_force:
        expected_seed_arguments.append("--force")
    assert records[0]["arguments"] == expected_seed_arguments
    assert records[1]["arguments"] == [
        "run",
        "python",
        "scripts/rebuild_content_index.py",
        "--scope",
        "all",
    ]
    assert {record["content_root"] for record in records} == {str(content_root)}
    assert f"CONTENT_ROOT={content_root}" in result.stdout
    assert "Start or restart the backend with the same CONTENT_ROOT" in result.stdout
