from __future__ import annotations

import asyncio
import os
from pathlib import Path
import subprocess
from urllib.parse import urlparse

import httpx

from app.config import settings


class ManagedDictionaryServiceController:
    def __init__(
        self,
        base_url: str,
        command: str,
        startup_retries: int = 10,
        startup_delay_seconds: float = 0.5,
    ):
        self.base_url = base_url.rstrip("/")
        self.command = command
        self.startup_retries = startup_retries
        self.startup_delay_seconds = startup_delay_seconds
        self._process: subprocess.Popen | None = None
        self.started_by_controller = False

    def should_manage_locally(self) -> bool:
        parsed = urlparse(self.base_url)
        host = (parsed.hostname or "").strip().lower()
        return host in {"127.0.0.1", "localhost"}

    async def start_if_needed(self) -> None:
        if not self.should_manage_locally():
            return
        if await self._probe_ready():
            return
        await self._spawn_process()
        self.started_by_controller = True

        for _ in range(self.startup_retries):
            if await self._probe_ready():
                return
            await asyncio.sleep(self.startup_delay_seconds)

        await self.stop()
        raise RuntimeError(
            f"Managed dictionary service failed to become ready: {self.base_url}/healthz"
        )

    async def stop(self) -> None:
        process = self._process
        if not self.started_by_controller or process is None:
            self._process = None
            return

        if getattr(process, "returncode", None) is not None:
            self._process = None
            return

        process.terminate()
        try:
            await self._wait_for_exit(process)
        except asyncio.TimeoutError:
            process.kill()
            await self._wait_for_exit(process)
        finally:
            self._process = None

    async def _probe_ready(self) -> bool:
        try:
            async with httpx.AsyncClient(timeout=1.0) as client:
                response = await client.get(f"{self.base_url}/healthz")
            return response.status_code == 200
        except Exception:
            return False

    async def _spawn_process(self) -> None:
        repo_root = Path(__file__).resolve().parents[3]
        env = os.environ.copy()
        existing_pythonpath = env.get("PYTHONPATH", "").strip()
        repo_root_str = str(repo_root)
        env["PYTHONPATH"] = (
            repo_root_str
            if not existing_pythonpath
            else os.pathsep.join([repo_root_str, existing_pythonpath])
        )
        self._process = subprocess.Popen(
            self.command,
            cwd=str(repo_root),
            env=env,
            shell=True,
        )

    async def _wait_for_exit(
        self, process: subprocess.Popen, timeout_seconds: float = 5.0
    ) -> None:
        await asyncio.wait_for(asyncio.to_thread(process.wait), timeout=timeout_seconds)


def create_managed_dictionary_service_controller(
    base_url: str | None = None,
) -> ManagedDictionaryServiceController:
    resolved_base_url = (base_url or settings.DICTIONARY_SERVICE_BASE_URL).rstrip("/")
    parsed = urlparse(resolved_base_url)
    host = parsed.hostname or "127.0.0.1"
    port = parsed.port or 8011
    return ManagedDictionaryServiceController(
        base_url=resolved_base_url,
        command=(
            "uv run uvicorn dictionary_service.main:app "
            f"--app-dir apps/services/dictionary-service --host {host} --port {port}"
        ),
    )
