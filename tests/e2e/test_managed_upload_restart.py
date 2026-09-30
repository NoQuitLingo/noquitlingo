"""Real process death between PUT and receipt persistence, without provider access."""

import json
import os
from pathlib import Path
import subprocess
import sys

import pytest

from tests.e2e.test_managed_audiobook_browser import _group_options, _stop_tree

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="session")
def base_url():
    return "http://127.0.0.1"


def test_received_epub_recovers_after_process_dies_after_put(tmp_path):
    allowed = {
        "path",
        "pathext",
        "systemroot",
        "windir",
        "comspec",
        "home",
        "userprofile",
        "appdata",
        "localappdata",
        "temp",
        "tmp",
        "lang",
    }
    env = {key: value for key, value in os.environ.items() if key.lower() in allowed}
    env.update(
        PYTHONPATH=str(ROOT),
        PYTHONUNBUFFERED="1",
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'unused-global.db').as_posix()}",
        CONTENT_ROOT=str(tmp_path / "content"),
        USER_HOME=str(tmp_path / "home"),
        AWS_ACCESS_KEY_ID="",
        AWS_SECRET_ACCESS_KEY="",
        AWS_BUCKET_NAME="",
        LOG_LEVEL="WARNING",
    )

    def run(phase):
        process = subprocess.Popen(
            [
                sys.executable,
                str(ROOT / "tests/helpers/managed_upload_restart.py"),
                str(tmp_path),
                phase,
            ],
            cwd=tmp_path,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            **_group_options(),
        )
        try:
            stdout, stderr = process.communicate(timeout=180)
        finally:
            _stop_tree(process)
        return process.returncode, stdout, stderr

    crashed, _, errors = run("crash")
    assert crashed == 87, errors
    assert (tmp_path / "interrupted-key").is_file()
    restarted, output, errors = run("recover")
    assert restarted == 0, errors
    assert json.loads(output.splitlines()[-1]) == {
        "ready": True,
        "same_asset": True,
        "repeated_put": False,
    }
