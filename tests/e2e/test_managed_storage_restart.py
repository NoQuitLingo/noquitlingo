"""File-journal process boundary, not a substitute for future reader/client E2E."""

import json
import os
from pathlib import Path
import subprocess
import sys

import pytest


@pytest.fixture(scope="session")
def base_url():
    """This process test owns its runtime, not the legacy Web E2E servers."""
    return "http://127.0.0.1"


ROOT = Path(__file__).resolve().parents[2]


def test_managed_publication_survives_process_restart_and_reuses_bytes(tmp_path):
    def run(owner):
        completed = subprocess.run(
            [
                sys.executable,
                "tests/helpers/managed_storage_process.py",
                str(tmp_path),
                owner,
            ],
            cwd=ROOT,
            env={
                **os.environ,
                "PYTHONPATH": str(ROOT),
                "DATABASE_URL": f"sqlite+aiosqlite:///{(tmp_path / 'unused-global.db').as_posix()}",
                "AWS_ACCESS_KEY_ID": "",
                "AWS_SECRET_ACCESS_KEY": "",
                "AWS_BUCKET_NAME": "",
            },
            capture_output=True,
            text=True,
            timeout=30,
        )
        assert completed.returncode == 0, completed.stderr
        return json.loads(completed.stdout.splitlines()[-1])

    first = run("a")
    second = run("b")
    replay = run("b")
    assert first["object_id"] == second["object_id"] == replay["object_id"]
    assert first["owners"] == ["a"]
    assert second["owners"] == replay["owners"] == ["b"]
    assert all(
        result["objects"] == 1 and result["bytes_correct"]
        for result in (first, second, replay)
    )
