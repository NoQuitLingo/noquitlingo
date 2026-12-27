"""Process-level acceptance checks for the authenticated Nginx slice cache.

Run explicitly with:

    uv run pytest tests/test_podcast_nginx_slice_cache_e2e.py -m manual -v

The test uses a pinned local Nginx image and a deterministic host-side fake
FastAPI control/data plane. It never contacts a podcast provider.
"""

from __future__ import annotations

import http.client
import shutil
import socket
import subprocess
import threading
import time
import uuid
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest

from tests.helpers.gateway_image import read_gateway_image


pytestmark = pytest.mark.manual

REPO_ROOT = Path(__file__).resolve().parents[2]
SLICE_BYTES = 1024 * 1024
MEDIA_BYTES = bytes(index % 251 for index in range(7 * SLICE_BYTES))


@dataclass
class _FakePodcastPlaneState:
    revision: str = "revision-a"
    auth_requests: int = 0
    media_requests: Counter[tuple[str, str]] = field(default_factory=Counter)
    credential_leaks: list[dict[str, str | None]] = field(default_factory=list)
    delayed_ranges: dict[tuple[str, str], float] = field(default_factory=dict)
    short_ranges: set[tuple[str, str]] = field(default_factory=set)
    streamed_ranges: set[tuple[str, str]] = field(default_factory=set)
    completed_requests: Counter[tuple[str, str]] = field(default_factory=Counter)
    lock: threading.Lock = field(default_factory=threading.Lock)


class _FakePodcastPlaneHandler(BaseHTTPRequestHandler):
    state: _FakePodcastPlaneState

    def log_message(self, _format: str, *_args) -> None:
        return

    def do_GET(self) -> None:  # noqa: N802 - stdlib handler contract
        parsed = urlsplit(self.path)
        if parsed.path.endswith("/authorize"):
            self._authorize()
            return
        if parsed.path.endswith("/media"):
            self._media(parsed.query)
            return
        self.send_error(404)

    def _authorize(self) -> None:
        original_uri = self.headers.get("X-Original-URI", "")
        query = parse_qs(urlsplit(original_uri).query)
        token = query.get("media_token", [None])[0]
        with self.state.lock:
            self.state.auth_requests += 1
            revision = self.state.revision
        if token not in {"token-a", "token-b"}:
            self.send_response(403)
            self.end_headers()
            return
        self.send_response(204)
        self.send_header("X-Media-Revision", revision)
        self.end_headers()

    def _media(self, query: str) -> None:
        requested_range = self.headers.get("Range", "")
        revision = self.headers.get("X-Media-Revision", "")
        request_key = (revision, requested_range)
        with self.state.lock:
            self.state.media_requests[request_key] += 1
            self.state.credential_leaks.append(
                {
                    "authorization": self.headers.get("Authorization"),
                    "cookie": self.headers.get("Cookie"),
                    "local_profile_id": self.headers.get(
                        "X-NoQuitLingo-Local-Profile-Id"
                    ),
                    "query": query or None,
                }
            )
            current_revision = self.state.revision
            delay_seconds = self.state.delayed_ranges.get(request_key, 0.0)
            send_short = request_key in self.state.short_ranges
            stream_slowly = request_key in self.state.streamed_ranges

        if revision != current_revision:
            self.send_response(403)
            self.end_headers()
            return
        if delay_seconds:
            time.sleep(delay_seconds)

        try:
            unit, raw_range = requested_range.split("=", 1)
            start_text, end_text = raw_range.split("-", 1)
            start = int(start_text)
            end = int(end_text)
            if unit.lower() != "bytes" or start < 0 or end < start:
                raise ValueError
        except ValueError:
            self.send_error(400)
            return

        if start >= len(MEDIA_BYTES):
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{len(MEDIA_BYTES)}")
            self.end_headers()
            return

        end = min(end, len(MEDIA_BYTES) - 1)
        body = MEDIA_BYTES[start : end + 1]
        self.send_response(206)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "public, max-age=604800, immutable")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Content-Range", f"bytes {start}-{end}/{len(MEDIA_BYTES)}")
        self.send_header("Content-Type", "audio/mpeg")
        self.send_header("X-Media-Revision", revision)
        self.send_header("X-NoQuitLingo-Podcast-Device-Cache-Tag", "a" * 64)
        self.end_headers()
        if send_short:
            self.wfile.write(body[: len(body) // 2])
            self.wfile.flush()
            self.close_connection = True
            return
        try:
            if stream_slowly:
                for offset in range(0, len(body), 64 * 1024):
                    self.wfile.write(body[offset : offset + 64 * 1024])
                    self.wfile.flush()
                    time.sleep(0.01)
            else:
                self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            return
        with self.state.lock:
            self.state.completed_requests[request_key] += 1


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _docker(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["docker", *args],
        check=check,
        capture_output=True,
        text=True,
        timeout=60,
    )


def _request(
    port: int,
    *,
    token: str,
    range_header: str,
) -> tuple[int, dict[str, str], bytes]:
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        connection.request(
            "GET",
            f"/api/podcast/episode/42/download?media_token={token}",
            headers={
                "Authorization": "Bearer must-stop-at-auth-plane",
                "Cookie": "refresh_token=must-stop-at-auth-plane",
                "X-NoQuitLingo-Local-Profile-Id": "must-stop-at-auth-plane",
                "Range": range_header,
            },
        )
        response = connection.getresponse()
        body = response.read()
        return (
            response.status,
            {key.lower(): value for key, value in response.getheaders()},
            body,
        )
    finally:
        connection.close()


def _wait_until_ready(port: int) -> None:
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        try:
            status, _, _ = _request(
                port,
                token="unauthorized",
                range_header="bytes=0-0",
            )
            if status == 403:
                return
        except (ConnectionError, OSError):
            pass
        time.sleep(0.1)
    raise AssertionError("Nginx test container did not become ready")


def _abort_after_response_starts(
    port: int,
    *,
    token: str,
    range_header: str,
) -> None:
    with socket.create_connection(("127.0.0.1", port), timeout=10) as client:
        client.sendall(
            (
                "GET /api/podcast/episode/42/download?media_token="
                f"{token} HTTP/1.1\r\n"
                "Host: localhost\r\n"
                f"Range: {range_header}\r\n"
                "Connection: close\r\n\r\n"
            ).encode("ascii")
        )
        response_prefix = client.recv(16 * 1024)
        assert b"206 Partial Content" in response_prefix


def _write_nginx_fixture(
    tmp_path: Path,
    *,
    fake_plane_port: int,
) -> tuple[Path, Path]:
    source_include = (
        REPO_ROOT / "deploy/self-host/gateway/podcast-download.conf"
    ).read_text(encoding="utf-8")
    fixture_include = source_include.replace(
        "proxy_read_timeout 35s;",
        "proxy_read_timeout 1s;",
    )
    include_path = tmp_path / "podcast-download.conf"
    include_path.write_text(fixture_include, encoding="utf-8")

    config_path = tmp_path / "nginx.conf"
    config_path.write_text(
        f"""
worker_processes 1;
error_log /dev/stderr info;
pid /tmp/nginx.pid;

events {{ worker_connections 256; }}

http {{
    default_type application/octet-stream;
    access_log off;
    proxy_cache_path /var/cache/nginx/podcast
        levels=1:2
        keys_zone=podcast_slices:8m
        max_size=32m
        inactive=1h
        use_temp_path=off;
    limit_req_zone $binary_remote_addr zone=req_api:1m rate=100r/s;

    upstream lumora_backend {{
        server podcast-test-host:{fake_plane_port};
    }}

    map $host $noquitlingo_request_host {{
        default $host;
    }}
    map $request_method $podcast_cache_bypass {{
        default 0;
        HEAD 1;
    }}
    map $request_method $podcast_upstream_range {{
        default $slice_range;
        HEAD "bytes=0-0";
    }}

    server {{
        listen 8080;
        include /etc/nginx/podcast-download.conf;
    }}
}}
""".strip()
        + "\n",
        encoding="utf-8",
    )
    return config_path, include_path


def test_authenticated_slice_cache_behaves_correctly_across_failures_and_restart(
    tmp_path: Path,
):
    if shutil.which("docker") is None:
        pytest.skip("Docker CLI is unavailable")
    if _docker("info", check=False).returncode != 0:
        pytest.skip("Docker daemon is unavailable")
    nginx_image = read_gateway_image(REPO_ROOT / "Dockerfile")
    if _docker("image", "inspect", nginx_image, check=False).returncode != 0:
        pytest.skip(f"Pinned image is not loaded locally: {nginx_image}")

    state = _FakePodcastPlaneState()
    handler_type = type(
        "BoundFakePodcastPlaneHandler",
        (_FakePodcastPlaneHandler,),
        {"state": state},
    )
    fake_plane = ThreadingHTTPServer(("0.0.0.0", 0), handler_type)
    fake_plane_thread = threading.Thread(
        target=fake_plane.serve_forever,
        daemon=True,
    )
    fake_plane_thread.start()

    nginx_port = _free_port()
    config_path, include_path = _write_nginx_fixture(
        tmp_path,
        fake_plane_port=int(fake_plane.server_port),
    )
    unique = uuid.uuid4().hex[:12]
    container_name = f"noquitlingo-podcast-nginx-test-{unique}"
    volume_name = f"noquitlingo-podcast-cache-test-{unique}"

    def start_nginx() -> None:
        result = _docker(
            "run",
            "--detach",
            "--name",
            container_name,
            "--add-host",
            "podcast-test-host:host-gateway",
            "--publish",
            f"127.0.0.1:{nginx_port}:8080",
            "--volume",
            f"{config_path.resolve()}:/etc/nginx/nginx.conf:ro",
            "--volume",
            f"{include_path.resolve()}:/etc/nginx/podcast-download.conf:ro",
            "--volume",
            f"{volume_name}:/var/cache/nginx",
            "--pull",
            "never",
            nginx_image,
        )
        assert result.returncode == 0, result.stderr
        _wait_until_ready(nginx_port)

    try:
        start_nginx()

        unauthorized_status, _, _ = _request(
            nginx_port,
            token="unauthorized",
            range_header="bytes=1048580-1048595",
        )
        assert unauthorized_status == 403
        assert not state.media_requests

        first_range = "bytes=1048580-1048595"
        status, headers, body = _request(
            nginx_port,
            token="token-a",
            range_header=first_range,
        )
        assert status == 206
        assert headers["x-podcast-cache-status"] == "MISS"
        assert headers["cache-control"] == "private, no-store"
        assert headers["x-noquitlingo-podcast-device-cache-tag"] == "a" * 64
        assert body == MEDIA_BYTES[1_048_580:1_048_596]
        first_slice_key = ("revision-a", "bytes=1048576-2097151")
        assert state.media_requests[first_slice_key] == 1

        auth_before_hit = state.auth_requests
        status, headers, body = _request(
            nginx_port,
            token="token-b",
            range_header="bytes=1048600-1048615",
        )
        assert status == 206
        assert headers["x-podcast-cache-status"] == "HIT"
        assert headers["x-noquitlingo-podcast-device-cache-tag"] == "a" * 64
        assert body == MEDIA_BYTES[1_048_600:1_048_616]
        assert state.auth_requests == auth_before_hit + 1
        assert state.media_requests[first_slice_key] == 1

        status, headers, _ = _request(
            nginx_port,
            token="unauthorized",
            range_header=first_range,
        )
        assert status == 403
        assert "x-noquitlingo-podcast-device-cache-tag" not in headers
        assert state.media_requests[first_slice_key] == 1

        with state.lock:
            state.revision = "revision-b"
        status, headers, _ = _request(
            nginx_port,
            token="token-a",
            range_header=first_range,
        )
        assert status == 206
        assert headers["x-podcast-cache-status"] == "MISS"
        assert state.media_requests[("revision-b", first_slice_key[1])] == 1

        locked_slice_key = ("revision-b", "bytes=2097152-3145727")
        with state.lock:
            state.delayed_ranges[locked_slice_key] = 0.4
        with ThreadPoolExecutor(max_workers=3) as pool:
            results = list(
                pool.map(
                    lambda _index: _request(
                        nginx_port,
                        token="token-a",
                        range_header="bytes=2097160-2097175",
                    ),
                    range(3),
                )
            )
        assert [result[0] for result in results] == [206, 206, 206]
        assert state.media_requests[locked_slice_key] == 1

        short_slice_key = ("revision-b", "bytes=3145728-4194303")
        with state.lock:
            state.short_ranges.add(short_slice_key)
        # Nginx can satisfy this tiny client range from the early portion of
        # the upstream body, but the incomplete 1 MiB fill must not commit.
        status, headers, body = _request(
            nginx_port,
            token="token-a",
            range_header="bytes=3145730-3145745",
        )
        assert status == 206
        assert headers["x-podcast-cache-status"] == "MISS"
        assert body == MEDIA_BYTES[3_145_730:3_145_746]
        with state.lock:
            state.short_ranges.remove(short_slice_key)
        status, headers, _ = _request(
            nginx_port,
            token="token-a",
            range_header="bytes=3145730-3145745",
        )
        assert status == 206
        assert headers["x-podcast-cache-status"] == "MISS"
        assert state.media_requests[short_slice_key] == 2

        aborted_slice_key = ("revision-b", "bytes=5242880-6291455")
        with state.lock:
            state.streamed_ranges.add(aborted_slice_key)
        _abort_after_response_starts(
            nginx_port,
            token="token-a",
            range_header="bytes=5242880-6291455",
        )
        completion_deadline = time.monotonic() + 5
        while time.monotonic() < completion_deadline:
            with state.lock:
                if state.completed_requests[aborted_slice_key] >= 1:
                    break
            time.sleep(0.05)
        else:
            raise AssertionError(
                "Nginx did not finish the bounded slice after client abort"
            )
        status, headers, _ = _request(
            nginx_port,
            token="token-b",
            range_header="bytes=5242890-5242905",
        )
        assert status == 206
        assert headers["x-podcast-cache-status"] == "HIT"
        assert state.media_requests[aborted_slice_key] == 1

        with state.lock:
            leaks = list(state.credential_leaks)
        assert leaks
        assert all(
            leak
            == {
                "authorization": None,
                "cookie": None,
                "local_profile_id": None,
                "query": None,
            }
            for leak in leaks
        )

        timeout_slice_key = ("revision-b", "bytes=4194304-5242879")
        with state.lock:
            state.delayed_ranges[timeout_slice_key] = 1.5
        status, _, _ = _request(
            nginx_port,
            token="token-a",
            range_header="bytes=4194310-4194325",
        )
        # This fixture stalls the transport itself, so Nginx may classify it
        # as 502 or 504. The real FastAPI inner deadline is separately tested
        # to return 504 before the 35-second outer budget.
        assert status in {502, 504}
        with state.lock:
            state.delayed_ranges.pop(timeout_slice_key)
        time.sleep(0.75)

        media_count_before_restart = sum(state.media_requests.values())
        _docker("rm", "--force", container_name)
        time.sleep(0.2)
        start_nginx()
        time.sleep(1.0)

        status, headers, body = _request(
            nginx_port,
            token="token-b",
            range_header=first_range,
        )
        assert status == 206
        assert headers["x-podcast-cache-status"] == "HIT"
        assert body == MEDIA_BYTES[1_048_580:1_048_596]
        assert sum(state.media_requests.values()) == media_count_before_restart

        status, headers, _ = _request(
            nginx_port,
            token="token-a",
            range_header="bytes=4194310-4194325",
        )
        assert status == 206
        assert headers["x-podcast-cache-status"] == "MISS"
        assert state.media_requests[timeout_slice_key] == 2
    except Exception:
        logs = _docker("logs", container_name, check=False)
        print(logs.stdout)
        print(logs.stderr)
        raise
    finally:
        _docker("rm", "--force", container_name, check=False)
        _docker("volume", "rm", "--force", volume_name, check=False)
        fake_plane.shutdown()
        fake_plane.server_close()
        fake_plane_thread.join(timeout=5)
