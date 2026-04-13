from __future__ import annotations

import subprocess
import sys
from pathlib import Path


def test_dictionary_package_builds_wheel(tmp_path: Path):
    repo_root = Path(__file__).resolve().parents[1]
    package_dir = repo_root / "packages" / "python" / "lumoralingo_dictionary"
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "build",
            str(package_dir),
            "--wheel",
            "--outdir",
            str(tmp_path),
        ],
        capture_output=True,
        text=True,
        cwd=repo_root,
    )

    assert result.returncode == 0, result.stderr
    assert any(path.suffix == ".whl" for path in tmp_path.iterdir())
