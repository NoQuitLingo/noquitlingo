"""Fetch the pinned upstream Windows SQLite DLL for the private sidecar bundle.

No installed interpreter or global search path is modified. Hashes are the
SHA3-256 values published at https://www.sqlite.org/download.html (2026-09-07).
"""

from __future__ import annotations

import hashlib
import io
import os
from pathlib import Path
import platform
import struct
import urllib.request
import zipfile

VERSION = "3530400"
ARTIFACTS = {
    "x64": "deddee963c810d1eeac3ce5e15c7c41da21a1c54d7a39cf54fbf577d2f50de3a",
    "arm64": "4b2c43549b9c8d9b9eb4acf3dc524f05a1a0fb05364a93da2ad4dd9317c389c4",
    "x86": "64bf53d675ae2fcee57e180e8f59035e1b2b11ed5a2915450e26d0930a3cb9c8",
}


def dll_from_archive(payload: bytes, expected_hash: str) -> bytes:
    if hashlib.sha3_256(payload).hexdigest() != expected_hash:
        raise RuntimeError("SQLite archive checksum mismatch")
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        matches = [
            info for info in archive.infolist() if info.filename == "sqlite3.dll"
        ]
        if len(matches) != 1 or not 0 < matches[0].file_size <= 16 * 1024 * 1024:
            raise RuntimeError("SQLite archive has no bounded unique runtime library")
        # Read exactly one member; never extract archive paths into the workspace.
        library = archive.read(matches[0])
        if not library.startswith(b"MZ"):
            raise RuntimeError("SQLite runtime library is not a Windows binary")
        return library


def prepare() -> Path:
    if os.name != "nt":
        raise RuntimeError("The pinned DLL is only for Windows sidecar builds")
    arch = (
        "x86"
        if struct.calcsize("P") == 4
        else ("arm64" if platform.machine().lower() in {"arm64", "aarch64"} else "x64")
    )
    name = f"sqlite-dll-win-{arch}-{VERSION}.zip"
    directory = Path(__file__).resolve().parents[1] / "apps/desktop/.tmp/sqlite-runtime"
    directory.mkdir(parents=True, exist_ok=True)
    archive_path = directory / name
    if archive_path.exists():
        payload = archive_path.read_bytes()
    else:
        with urllib.request.urlopen(
            f"https://www.sqlite.org/2026/{name}", timeout=30
        ) as response:
            payload = response.read(8 * 1024 * 1024 + 1)
        if len(payload) > 8 * 1024 * 1024:
            raise RuntimeError("SQLite archive exceeded download limit")
    library = dll_from_archive(payload, ARTIFACTS[arch])
    archive_path.write_bytes(payload)
    target = directory / "sqlite3.dll"
    temporary = directory / "sqlite3.dll.pending"
    temporary.write_bytes(library)
    os.replace(temporary, target)
    return target


if __name__ == "__main__":
    print(prepare())
