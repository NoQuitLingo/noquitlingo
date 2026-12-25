from __future__ import annotations

import subprocess
from pathlib import Path
from zipfile import ZipFile


def test_dictionary_package_builds_wheel(tmp_path: Path):
    repo_root = Path(__file__).resolve().parents[1]
    package_dir = repo_root / "packages" / "python" / "noquitlingo_dictionary"
    result = subprocess.run(
        [
            "uv",
            "build",
            str(package_dir),
            "--wheel",
            "--force-pep517",
            "--out-dir",
            str(tmp_path),
        ],
        capture_output=True,
        text=True,
        cwd=repo_root,
    )

    assert result.returncode == 0, result.stderr
    [wheel_path] = list(tmp_path.glob("*.whl"))
    with ZipFile(wheel_path) as wheel:
        modules = [name for name in wheel.namelist() if name.endswith(".py")]
        assert "noquitlingo_dictionary/importers/mdict.py" in modules
        assert {name.partition("/")[0] for name in modules} == {
            "noquitlingo_dictionary"
        }
