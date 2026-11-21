#!/usr/bin/env python3
"""Standalone, standard-library-only downloader staged on the selected SSH host."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
from pathlib import Path
import re
import sys
import tempfile
import time
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class ArchiveChecksumMismatch(ValueError):
    pass


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        # Never follow a signed URL to another endpoint or an insecure transport.
        return None


def _download_range(opener, url, archive, size, start, length, deadline):
    end = start + length - 1
    request = Request(
        url,
        headers={"Range": f"bytes={start}-{end}", "Accept-Encoding": "identity"},
    )
    if time.monotonic() >= deadline:
        raise TimeoutError("Image archive download timed out.")
    with opener.open(request, timeout=15) as response:
        if response.status != 206 or response.headers.get("Content-Range") != (
            f"bytes {start}-{end}/{size}"
        ):
            raise ValueError("The archive response did not match its requested range.")
        content_length = response.headers.get("Content-Length")
        if content_length is not None and int(content_length) != length:
            raise ValueError("The archive range had an unexpected length.")
        with archive.open("r+b") as output:
            output.seek(start)
            remaining = length
            while remaining:
                if time.monotonic() >= deadline:
                    raise TimeoutError("Image archive download timed out.")
                block = response.read1(min(1024 * 1024, remaining))
                if not block:
                    raise ValueError("The archive range was truncated.")
                output.write(block)
                remaining -= len(block)
            if response.read1(1):
                raise ValueError("The archive range exceeded its expected length.")


def download_archive(
    destination: Path,
    *,
    url: str,
    sha256: str,
    size: int,
    part_bytes: int,
    workers: int,
) -> None:
    if (
        urlsplit(url).scheme != "https"
        or re.fullmatch(r"[a-f0-9]{64}", sha256) is None
        or min(size, part_bytes, workers) <= 0
    ):
        raise ValueError("Invalid archive download parameters.")
    deadline = time.monotonic() + 1800
    opener = build_opener(_NoRedirect())
    with tempfile.TemporaryDirectory(
        prefix=f".{destination.name}.parts-", dir=destination.parent
    ) as directory:
        partial = Path(directory) / "archive"
        with partial.open("wb") as output:
            output.truncate(size)
        with ThreadPoolExecutor(max_workers=workers) as executor:
            futures = [
                executor.submit(
                    _download_range,
                    opener,
                    url,
                    partial,
                    size,
                    start,
                    min(part_bytes, size - start),
                    deadline,
                )
                for start in range(0, size, part_bytes)
            ]
            try:
                for future in as_completed(futures):
                    future.result()
            finally:
                for future in futures:
                    future.cancel()
        checksum = hashlib.sha256()
        with partial.open("rb") as source:
            while block := source.read(1024 * 1024):
                checksum.update(block)
        if checksum.hexdigest() != sha256:
            raise ArchiveChecksumMismatch("Image archive SHA-256 mismatch.")
        partial.replace(destination)


def main() -> int:
    try:
        # Signed URLs enter only over SSH stdin, never arguments or diagnostics.
        download_archive(Path(sys.argv[1]), **json.load(sys.stdin))
    except ArchiveChecksumMismatch:
        return 65
    except Exception:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
