"""Build test-only language rules outside the checkout before importing the API."""

import shutil
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parents[1]


def main():
    with TemporaryDirectory(prefix="noquitlingo-language-check-") as folder:
        subprocess.run(
            [
                sys.executable,
                ROOT / "scripts/generate-language-core.py",
                "--test-output",
                folder,
            ],
            check=True,
        )
        target = Path(folder) / "app/language_core"
        for source in (ROOT / "app/language_core").glob("*.py"):
            if source.name != "_generated.py":
                shutil.copyfile(source, target / source.name)
        sys.path.insert(0, str(ROOT))
        import app

        app.__path__.insert(0, str(target.parent))
        from app.language_core import LANGUAGE_NAMES

        assert set(LANGUAGE_NAMES) == {"en", "es", "fr", "ja"}
        import pytest

        return pytest.main(
            [
                "-q",
                "--tb=short",
                "-m",
                "integration",
                str(ROOT / "tests/integration/test_language_learning_flow.py"),
            ]
        )


if __name__ == "__main__":
    raise SystemExit(main())
