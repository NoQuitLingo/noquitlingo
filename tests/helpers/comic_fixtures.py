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


def write_stored_rar5_fixture(path: Path, entries: dict[str, bytes]) -> Path:
    """Synthetic stored RAR5 blocks, qualified by real 7-Zip rather than a decoder.

    UTF-8 names and payload/header CRC32s are independent of the RAR4 encoder.
    This intentionally supports only the tiny fixture subset, not application RAR.
    """

    def vint(value: int) -> bytes:
        encoded = bytearray()
        while value >= 0x80:
            encoded.append((value & 0x7F) | 0x80)
            value >>= 7
        encoded.append(value)
        return bytes(encoded)

    def block(body: bytes) -> bytes:
        checked = vint(len(body)) + body
        return struct.pack("<I", zlib.crc32(checked)) + checked

    data = bytearray(b"Rar!\x1a\x07\x01\x00")
    # Main header: type, common flags, archive flags.
    data.extend(block(vint(1) + vint(0) + vint(0)))
    for name, payload in entries.items():
        encoded = name.encode("utf-8")
        body = (
            vint(2)  # File header.
            + vint(2)  # Data-size field follows the common flags.
            + vint(len(payload))
            + vint(4)  # File flags: payload CRC32 is present.
            + vint(len(payload))  # Unpacked size.
            + vint(0x20)  # Windows archive attribute.
            + struct.pack("<I", zlib.crc32(payload))
            + vint(0)  # Compression info: stored.
            + vint(0)  # Host OS: Windows.
            + vint(len(encoded))
            + encoded
        )
        data.extend(block(body))
        data.extend(payload)
    # End header: type, common flags, end flags.
    data.extend(block(vint(5) + vint(0) + vint(0)))
    path.write_bytes(data)
    return path
