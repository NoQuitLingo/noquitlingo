"""
Remote transcription engine implementation.

Delegates transcription to a remote server via HTTP API.
Useful for offloading heavy GPU processing to a dedicated worker.
"""

import logging
import re
import time
import httpx
from typing import Optional
from urllib.parse import urlparse

from app.services.core.observability import log_event

from .base import BaseTranscriptionEngine, TranscriptionError
from .schemas import AudioInput, TranscriptionResult

logger = logging.getLogger(__name__)


def build_remote_transcription_headers(api_key: Optional[str]) -> dict[str, str]:
    token = (api_key or "").strip()
    if not token:
        return {}
    return {
        "Authorization": f"Bearer {token}",
        # Keep legacy workers compatible while newer workers can use Authorization.
        "x-api-key": token,
    }


def delegated_worker(
    endpoint: str, *, api_key: str | None = None, local_runtime: bool = False
) -> "RemoteTranscriptionEngine":
    """A caller's own HTTPS worker, or an explicit Desktop loopback hop.

    Never borrow an ASR profile key or the key that authenticated an inbound
    worker request. Neither grants permission to forward a credential.
    """
    endpoint = endpoint.strip().rstrip("/")
    if any(c.isspace() or c in "?#\\" or ord(c) < 32 for c in endpoint):
        raise ValueError("Invalid worker URL")
    url = urlparse(endpoint)
    if not url.hostname or url.username is not None or url.port == 0:
        raise ValueError("Invalid worker URL")
    if local_runtime:
        if (
            url.scheme not in {"http", "https"}
            or url.hostname not in {"localhost", "127.0.0.1", "::1"}
            or url.path != "/api/transcribe"
            or url.params
        ):
            raise ValueError("Only a loopback worker can be delegated without a key")
        return RemoteTranscriptionEngine(endpoint)
    key = (api_key or "").strip()
    if not key or url.scheme != "https":
        raise ValueError("An explicit worker key and HTTPS endpoint are required")
    return RemoteTranscriptionEngine(endpoint, api_key=key)


class RemoteTranscriptionEngine(BaseTranscriptionEngine):
    """
    Remote HTTP-based transcription engine.

    Sends audio file to a remote server and parses the JSON response.
    Expected Remote API:
    - POST /transcribe (or the configured URL)
    - Body: multipart/form-data with 'file' or 'audio_url' field
    - Response: JSON matching TranscriptionResult.to_dict() structure
    """

    supports_url_input = True

    def __init__(self, remote_url: str, api_key: Optional[str] = None):
        """
        Initialize remote engine.

        Args:
            remote_url: Full URL of the transcription endpoint (e.g., "http://gpu-server:8000/transcribe")
            api_key: Optional API key for authentication (sent as x-api-key header)
        """
        self.remote_url = remote_url
        self.api_key = api_key
        self._poll_interval_seconds = 3.0
        self._max_wait_seconds = 3600.0

    @property
    def name(self) -> str:
        return "remote-http"

    def transcribe(
        self, audio: AudioInput, *, on_submitted=None
    ) -> TranscriptionResult:
        """
        Transcribe audio by sending to remote server.

        Args:
            audio: AudioInput instance

        Returns:
            TranscriptionResult from remote server
        """
        self.recognition_language(audio)
        source_url = audio.source_url
        if source_url:
            log_event(
                logger, "transcription.remote.started", fields={"input_kind": "url"}
            )
        else:
            log_event(
                logger, "transcription.remote.started", fields={"input_kind": "file"}
            )

        try:
            headers = build_remote_transcription_headers(self.api_key)

            # In particular, never send a private HTTP worker's key and audio
            # to an ambient HTTP proxy. Poll the same worker directly.
            with httpx.Client(timeout=60.0, trust_env=False) as client:
                if source_url:
                    return self._transcribe_via_async_job(
                        client,
                        headers,
                        payload={"audio_url": source_url},
                        on_submitted=on_submitted,
                    )

                audio_path = audio.to_local_path()
                with open(audio_path, "rb") as f:
                    files = {"file": (audio_path.name, f, "audio/mpeg")}
                    return self._transcribe_via_async_job(
                        client,
                        headers,
                        files=files,
                        on_submitted=on_submitted,
                    )

        except httpx.RequestError:
            raise TranscriptionError(
                "Network error connecting to remote server", engine=self.name
            ) from None
        except TranscriptionError:
            raise
        except Exception:
            raise TranscriptionError(
                "Remote transcription failed", engine=self.name
            ) from None

    def _transcribe_via_async_job(
        self,
        client: httpx.Client,
        headers: dict[str, str],
        files: Optional[dict] = None,
        payload: Optional[dict[str, str]] = None,
        on_submitted=None,
    ) -> TranscriptionResult:
        """One submission; never replay a recording against a different endpoint."""
        base_url = self.remote_url.rstrip("/")
        submit_url = f"{base_url}/jobs"

        if payload:
            submit_response = client.post(submit_url, data=payload, headers=headers)
        else:
            submit_response = client.post(submit_url, files=files, headers=headers)

        if submit_response.status_code != 200:
            raise TranscriptionError(
                f"Remote server returned {submit_response.status_code}",
                engine=self.name,
            )

        submit_data = submit_response.json()
        job_id = submit_data.get("job_id")
        if not isinstance(job_id, str) or not re.fullmatch(
            r"[A-Za-z0-9_-]{1,128}", job_id
        ):
            raise TranscriptionError(
                "Remote async job response missing job_id",
                engine=self.name,
            )

        if on_submitted is not None:
            on_submitted(str(job_id))
        deadline = time.monotonic() + self._max_wait_seconds
        status_url = f"{submit_url}/{job_id}"

        while time.monotonic() < deadline:
            poll_response = client.get(status_url, headers=headers)
            if poll_response.status_code != 200:
                raise TranscriptionError(
                    f"Remote job poll failed ({poll_response.status_code})",
                    engine=self.name,
                )

            poll_data = poll_response.json()
            if poll_data.get("job_id", job_id) != job_id:
                raise TranscriptionError(
                    "Remote job identifier mismatch", engine=self.name
                )
            status = poll_data.get("status")

            if status == "completed":
                result_payload = poll_data.get("result") or poll_data
                return TranscriptionResult.from_dict(result_payload)

            if status == "failed":
                raise TranscriptionError(
                    "Remote job failed",
                    engine=self.name,
                    code=poll_data.get("error_code"),
                )

            time.sleep(self._poll_interval_seconds)

        raise TranscriptionError(
            f"Remote job timed out after {int(self._max_wait_seconds)}s",
            engine=self.name,
        )

    def is_available(self) -> bool:
        """
        Check if remote server is reachable.
        """
        try:
            return bool(self.remote_url)
        except Exception:
            return False
