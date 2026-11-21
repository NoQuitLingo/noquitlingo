from __future__ import annotations

import hashlib
from io import BytesIO, StringIO
from pathlib import Path
from threading import Barrier
from types import SimpleNamespace

import pytest

from scripts import deploy_s3_download


@pytest.fixture
def range_server(monkeypatch):
    state = SimpleNamespace(
        content=b"a deployment image archive\n",
        mode="valid",
        barrier=None,
        requests=[],
    )

    def fetch(request, timeout):
        assert timeout == 15
        start, end = map(
            int, request.get_header("Range").removeprefix("bytes=").split("-")
        )
        state.requests.append((start, end))
        body = state.content[start : end + 1]
        headers = {
            "Content-Range": f"bytes {start}-{end}/{len(state.content)}",
            "Content-Length": str(len(body)),
        }
        if state.mode == "wrong-range":
            headers["Content-Range"] = f"bytes 0-0/{len(state.content)}"
        elif state.mode == "wrong-length":
            headers["Content-Length"] = str(len(body) + 1)
        elif state.mode == "truncated":
            body = body[:-1]
        elif state.mode == "oversized":
            body += b"!"
        elif state.mode == "corrupt":
            body = bytes([body[0] ^ 1]) + body[1:]
        if state.barrier is not None and start < 16:
            state.barrier.wait(timeout=5)
        response = BytesIO(body)
        response.status = 200 if state.mode == "ignores-range" else 206
        response.headers = headers
        return response

    monkeypatch.setattr(
        deploy_s3_download,
        "build_opener",
        lambda *handlers: SimpleNamespace(open=fetch),
    )
    return state


def _download(destination: Path, content: bytes):
    deploy_s3_download.download_archive(
        destination,
        url="https://storage.example/archive?signature=secret-canary",
        sha256=hashlib.sha256(content).hexdigest(),
        size=len(content),
        part_bytes=4,
        workers=4,
    )


def test_parallel_ranges_publish_one_verified_archive_and_remove_temporary_files(
    tmp_path, range_server
):
    destination = tmp_path / "images.tar.gz"
    range_server.barrier = Barrier(4)
    _download(destination, range_server.content)
    assert destination.read_bytes() == range_server.content
    assert sorted(range_server.requests) == [
        (0, 3),
        (4, 7),
        (8, 11),
        (12, 15),
        (16, 19),
        (20, 23),
        (24, 26),
    ]
    assert list(tmp_path.iterdir()) == [destination]


@pytest.mark.parametrize(
    "mode",
    [
        "ignores-range",
        "wrong-range",
        "wrong-length",
        "truncated",
        "oversized",
        "corrupt",
    ],
)
def test_invalid_ranges_never_replace_archive_and_remove_temporary_files(
    tmp_path, range_server, mode
):
    destination = tmp_path / "images.tar.gz"
    destination.write_bytes(b"previous archive")
    range_server.mode = mode
    error = (
        deploy_s3_download.ArchiveChecksumMismatch if mode == "corrupt" else ValueError
    )
    with pytest.raises(error):
        _download(destination, range_server.content)
    assert destination.read_bytes() == b"previous archive"
    assert list(tmp_path.iterdir()) == [destination]


def test_download_failure_does_not_log_the_signed_url(tmp_path, monkeypatch, capsys):
    url = "https://storage.example/archive?signature=secret-canary"
    monkeypatch.setattr(
        deploy_s3_download.sys, "argv", ["download", str(tmp_path / "archive")]
    )
    monkeypatch.setattr(deploy_s3_download.sys, "stdin", StringIO("{}"))

    def fail(*args, **kwargs):
        raise OSError(f"Cannot download {url}")

    monkeypatch.setattr(deploy_s3_download, "download_archive", fail)
    assert deploy_s3_download.main() == 1
    output = capsys.readouterr()
    assert url not in output.out + output.err
