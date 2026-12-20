"""Run hosted usage process acceptance with a synthetic child environment.

This launcher never opens operator settings files or copies inherited variables.
The test creates a unique schema in a task-owned loopback PostgreSQL database and
starts local fake vendors. No production deployment or provider account is used.
"""

from __future__ import annotations

import argparse
from pathlib import Path
import subprocess
import sys


BOOTSTRAP = """import sys
from pydantic_settings.sources import DotEnvSettingsSource, SecretsSettingsSource
DotEnvSettingsSource._load_env_vars = lambda self: {}
DotEnvSettingsSource.__call__ = lambda self: {}
SecretsSettingsSource.__call__ = lambda self: {}
import pytest
raise SystemExit(pytest.main(sys.argv[1:]))
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--artifacts", type=Path, required=True)
    parser.add_argument(
        "--clients", action="store_true", help="Run real Web/Electron UI"
    )
    parser.add_argument(
        "--node", type=Path, help="Explicit Node executable for --clients"
    )
    args = parser.parse_args()
    if args.clients and (args.node is None or not args.node.is_file()):
        parser.error("--clients requires --node pointing to the installed executable")
    root = Path(__file__).resolve().parents[1]
    artifacts = args.artifacts.resolve()
    artifacts.mkdir(parents=True, exist_ok=True)
    # Do not inherit repository pytest settings, which may define operator ENV.
    pytest_config = artifacts / "pytest-usage.ini"
    pytest_config.write_text(
        "[pytest]\nmarkers =\n    e2e: isolated process acceptance\n",
        encoding="utf-8",
    )
    safe = {
        "SystemRoot": "C:/Windows",
        "WINDIR": "C:/Windows",
        "PATH": str(Path(sys.executable).parent) + ";C:/Windows/System32;C:/Windows",
        "TEMP": str(artifacts),
        "TMP": str(artifacts),
        "PYTHONIOENCODING": "utf-8",
        "PYTHONUTF8": "1",
        "PYTHON_DOTENV_DISABLED": "1",
        "LUMORALINGO_ASR_PROCESS_ONLY": "1",
        "DATABASE_URL": "sqlite+aiosqlite:///:memory:",
        "DEBUG": "false",
        "JWT_SECRET_KEY": "usage-acceptance-parent-only-placeholder",
        "USER_HOME": str(artifacts / "home"),
        "CONTENT_ROOT": str(artifacts / "home/content"),
        "AUTH_TURNSTILE_REQUIRED": "false",
    }
    if args.clients:
        safe["USAGE_ACCEPTANCE_NODE"] = str(args.node.resolve())
    return subprocess.call(
        [
            sys.executable,
            "-c",
            BOOTSTRAP,
            "-c",
            str(pytest_config),
            "--rootdir",
            str(root),
            "tests/e2e/test_hosted_usage_clients.py"
            if args.clients
            else "tests/e2e/test_hosted_usage_process.py",
            "-m",
            "not external and not manual",
            "-x",
            "-q",
            "-s",
            "-o",
            "addopts=",
            "--disable-warnings",
            "--basetemp",
            str(artifacts / "pytest"),
        ],
        cwd=root,
        env=safe,
    )


if __name__ == "__main__":
    raise SystemExit(main())
