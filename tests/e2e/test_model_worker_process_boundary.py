from __future__ import annotations

import asyncio
import json
from pathlib import Path
import socket
import subprocess
import sys
import textwrap
import time

import httpx
import pytest


@pytest.fixture(scope="session")
def base_url() -> str:
    """Keep pytest-base-url from starting the unrelated legacy Web E2E stack."""

    return "http://127.0.0.1"


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest.mark.asyncio
async def test_model_worker_runs_across_a_real_http_process_boundary(tmp_path: Path):
    service_root = (
        Path(__file__).resolve().parents[2] / "apps" / "services" / "speech-synthesis"
    )
    app_file = tmp_path / "process_app.py"
    app_file.write_text(
        textwrap.dedent(
            """
            from collections.abc import AsyncIterator

            from qwen3_tts.app import create_app, default_metadata
            from worker_common.engine import EncodedAudio
            from worker_common.host import WorkerSettings

            class Engine:
                metadata = default_metadata()

                async def start(self):
                    return None

                async def close(self):
                    return None

                async def synthesize(self, request):
                    async def chunks() -> AsyncIterator[bytes]:
                        yield b"RIFF"
                        yield b"process-WAVE"
                    return EncodedAudio("audio/wav", 24000, 1, chunks())

            app = create_app(
                engine=Engine(),
                settings=WorkerSettings(
                    api_key="process-key",
                    load_engine_on_startup=False,
                ),
            )
            """
        ),
        encoding="utf-8",
    )
    port = _free_port()
    process = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "process_app:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
        ],
        cwd=tmp_path,
        env={
            **__import__("os").environ,
            "PYTHONPATH": str(service_root),
        },
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    base_url = f"http://127.0.0.1:{port}"
    try:
        async with httpx.AsyncClient(base_url=base_url, timeout=5) as client:
            deadline = time.monotonic() + 10
            while True:
                try:
                    ready = await client.get(
                        "/readyz",
                        headers={"Authorization": "Bearer process-key"},
                    )
                    if ready.status_code == 200:
                        break
                except httpx.RequestError:
                    pass
                if time.monotonic() >= deadline:
                    pytest.fail(
                        "worker did not start before the deadline "
                        f"(returncode={process.poll()})"
                    )
                await asyncio.sleep(0.1)

            unauthorized = await client.get("/readyz")
            synthesis = await client.post(
                "/v1/synthesize",
                headers={"Authorization": "Bearer process-key"},
                files={
                    "request": (
                        None,
                        json.dumps(
                            {
                                "text": "real boundary",
                                "voice": {"mode": "default"},
                                "controls": {},
                                "output_format": "wav",
                            }
                        ),
                        "application/json",
                    )
                },
            )

        assert unauthorized.status_code == 401
        assert ready.json()["engine_id"] == "qwen3_tts_0_6b_base"
        assert synthesis.status_code == 200
        assert synthesis.content == b"RIFFprocess-WAVE"
    finally:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)
