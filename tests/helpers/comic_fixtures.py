from pathlib import Path
import struct
import zlib
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def write_comic_zip_fixture(path: Path, entries: dict[str, bytes]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, "w", compression=ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            info = ZipInfo("entry")
            info.filename = name
            info.compress_type = ZIP_DEFLATED
            zf.writestr(info, data)
    return path


def write_stored_rar_fixture(path: Path, entries: dict[str, bytes]) -> Path:
    """Synthetic RAR4 stored blocks for real 7-Zip tests; no downloaded corpus.

    This is a deliberately tiny fixture encoder, not application RAR support.
    Each ASCII-name entry carries its real payload CRC and a valid header CRC.
    """

    def header(kind, flags, payload):
        body = struct.pack("<BHH", kind, flags, 7 + len(payload)) + payload
        return struct.pack("<H", zlib.crc32(body) & 0xFFFF) + body

    data = bytearray(b"Rar!\x1a\x07\x00")
    data.extend(header(0x73, 0, b"\x00" * 6))
    for name, payload in entries.items():
        encoded = name.encode("ascii")
        fields = struct.pack(
            "<IIBIIBBHI",
            len(payload),
            len(payload),
            2,
            zlib.crc32(payload),
            0,
            20,
            0x30,
            len(encoded),
            0x20,
        )
        data.extend(header(0x74, 0x8000, fields + encoded))
        data.extend(payload)
    data.extend(header(0x7B, 0, b""))
    path.write_bytes(data)
    return path
