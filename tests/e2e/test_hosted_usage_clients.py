"""Actual browser/Electron UI against the isolated backend/vendor processes."""

import json
import os
from pathlib import Path
import subprocess

import pytest

from tests.e2e.test_hosted_usage_process import ProcessAcceptance, ROOT


@pytest.mark.e2e
def test_hosted_usage_client_acceptance(tmp_path):
    # Supplied explicitly by run_usage_acceptance.py; no inherited ENV is copied.
    node = Path(os.environ["USAGE_ACCEPTANCE_NODE"])
    assert node.is_file(), "Pass --node pointing to the installed Node executable"
    fixture = ProcessAcceptance(tmp_path)
    fixture.tokens = fixture.command("init")["tokens"]
    try:
        with fixture.process("upstream"):
            for phase in ("enabled", "disabled", "self_hosted"):
                with fixture.process("backend", phase):
                    output = tmp_path / ("clients-" + phase)
                    output.mkdir()
                    config = tmp_path / ("clients-" + phase + ".json")
                    config.write_text(
                        json.dumps(
                            {
                                "backend": fixture.base,
                                "token": fixture.tokens["1"],
                                "phase": phase,
                                "output": str(output),
                                "desktop": True,
                                "buildDesktop": phase == "enabled",
                            }
                        ),
                        encoding="utf-8",
                    )
                    env = {
                        **fixture.env,
                        "PATH": str(node.parent) + ";C:/Windows/System32;C:/Windows",
                    }
                    with (output / "driver.log").open("w", encoding="utf-8") as log:
                        result = subprocess.run(
                            [
                                node,
                                ROOT / "tests/helpers/usage_process_clients.mjs",
                                config,
                            ],
                            cwd=ROOT,
                            env=env,
                            stdout=log,
                            stderr=subprocess.STDOUT,
                            timeout=180,
                        )
                    assert result.returncode == 0, (output / "driver.log").read_text(
                        encoding="utf-8"
                    )[-16000:]
                    assert json.loads((output / "ui-evidence.json").read_text())[
                        "passed"
                    ]
    finally:
        fixture.client.close()
        fixture.command("drop")
