"""Import-qualified ZIP member extents, shared by EPUB and Comic importers.

This is not a remote filesystem. The caller supplies a verified, worker-owned
immutable input and domain limits, then persists the returned extent against that
exact managed object. Only stored/raw-deflate bytes qualify for direct delivery.
Other codecs already supported by Python's ZIP reader use a bounded prepared file.
Archive paths are internal lookup keys and never become output filesystem paths.
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path
import re
import stat
import struct
import zlib
from zipfile import BadZipFile, ZipFile

from app.content_contracts.content_publication_schemas import ZipMemberDelivery

_CHUNK = 64 * 1024
_LOCAL = struct.Struct("<4s5H3I2H")
_DRIVE = re.compile(r"^[A-Za-z]:")


class ZipMemberError(ValueError):
    """Safe failure category; do not expose filenames or ZIP-library diagnostics."""

    def __init__(self, code: str = "content.invalid_archive"):
        self.code = code
        super().__init__(code)


class ZipMemberMissingError(ZipMemberError):
    """A safe exact name is absent, not corrupt or an unqualified codec."""


class ZipMemberReadUnsupportedError(ZipMemberError):
    """An optional bounded read cannot qualify this codec's output stream."""


@dataclass(frozen=True)
class ZipMemberLimits:
    max_entries: int
    max_entry_bytes: int
    max_expanded_bytes: int
    max_ratio: int

    def __post_init__(self):
        if (
            min(
                self.max_entries,
                self.max_entry_bytes,
                self.max_expanded_bytes,
                self.max_ratio,
            )
            < 1
        ):
            raise ValueError("ZIP limits must be positive")


def _safe_name(name: str) -> str:
    if (
        not name
        or name.startswith("/")
        or "\\" in name
        or _DRIVE.match(name)
        or any(ord(char) < 32 for char in name)
        or any(part in {".", "..", ""} for part in name.rstrip("/").split("/"))
    ):
        raise ZipMemberError()
    return name


def iter_zip_member_bytes(
    chunks: Iterable[bytes], delivery: ZipMemberDelivery
) -> Iterator[bytes]:
    """Decode an exact qualified span with bounded output and ZIP's existing CRC.

    No whole-source hash or new per-range checksum. The caller must cap compressed
    input chunks and keep its storage/cache lease until this iterator is closed.
    Never decode an arbitrary untrusted client offset; use an admitted stored map.
    """
    compressed = decoded = crc = 0
    inflater = zlib.decompressobj(-15) if delivery.method == "deflate" else None
    try:
        for chunk in chunks:
            compressed += len(chunk)
            if len(chunk) > _CHUNK or compressed > delivery.length:
                raise ZipMemberError("content.invalid_member")
            pending = chunk
            while pending:
                if inflater is None:
                    output, pending = pending, b""
                else:
                    if inflater.eof:
                        raise ZipMemberError("content.invalid_member")
                    output = inflater.decompress(pending, _CHUNK)
                    pending = inflater.unconsumed_tail
                    if inflater.unused_data:
                        raise ZipMemberError("content.invalid_member")
                decoded += len(output)
                if decoded > delivery.decoded_length:
                    raise ZipMemberError("content.invalid_member")
                crc = zlib.crc32(output, crc)
                if output:
                    yield output
        if (
            compressed != delivery.length
            or decoded != delivery.decoded_length
            or crc != delivery.crc32
            or (inflater is not None and not inflater.eof)
        ):
            raise ZipMemberError("content.invalid_member")
    except zlib.error:
        raise ZipMemberError("content.invalid_member") from None


class ZipMemberArchive:
    """One bounded import-time ZIP inspection; not shared between worker threads."""

    def __init__(self, path: Path, *, limits: ZipMemberLimits):
        self.path = path
        self.limits = limits
        self._zip: ZipFile | None = None

    def __enter__(self):
        try:
            self._zip = ZipFile(self.path)
            infos = self._zip.infolist()
            if len(infos) > self.limits.max_entries:
                raise ZipMemberError("content.archive_limit")
            self._infos = {}
            total = 0
            offsets = []
            for info in infos:
                name = _safe_name(info.orig_filename)
                if name != info.filename or name.rstrip("/") in self._infos:
                    raise ZipMemberError()
                self._infos[name.rstrip("/")] = info
                if info.flag_bits & (1 | 0x40 | 0x2000):  # encrypted/masked headers
                    raise ZipMemberError()
                mode = info.external_attr >> 16
                if info.create_system == 3 and stat.S_ISLNK(mode):
                    raise ZipMemberError()
                total += info.file_size
                if (
                    info.file_size > self.limits.max_entry_bytes
                    or total > self.limits.max_expanded_bytes
                    or (info.file_size and not info.compress_size)
                    or info.file_size > info.compress_size * self.limits.max_ratio
                ):
                    raise ZipMemberError("content.archive_limit")
                offsets.append(info.header_offset)
            if len(set(offsets)) != len(offsets):
                raise ZipMemberError()
            offsets.sort()
            # zipfile adjusts this boundary for prepended/SFX data and ZIP64.
            # Pin this stdlib contract with both archive forms in the tests.
            end = self._zip.start_dir
            if any(offset < 0 or offset >= end for offset in offsets):
                raise ZipMemberError()
            self._ends = dict(zip(offsets, [*offsets[1:], end]))
            return self
        except (BadZipFile, NotImplementedError, UnicodeError, RuntimeError):
            self.close()
            raise ZipMemberError() from None
        except BaseException:
            self.close()
            raise

    def __exit__(self, *args):
        self.close()

    def close(self):
        if self._zip is not None:
            self._zip.close()
            self._zip = None

    def _extent(self, info) -> tuple[int, bool]:
        assert self._zip is not None and self._zip.fp is not None
        stream = self._zip.fp
        stream.seek(info.header_offset)
        header = stream.read(_LOCAL.size)
        if len(header) != _LOCAL.size:
            raise ZipMemberError()
        signature, version, flags, method, _, _, crc, size, decoded, names, extras = (
            _LOCAL.unpack(header)
        )
        if (
            signature != b"PK\x03\x04"
            or method != info.compress_type
            or flags != info.flag_bits
            or version != info.extract_version
        ):
            raise ZipMemberError()
        end = self._ends[info.header_offset]
        offset = info.header_offset + _LOCAL.size + names + extras
        if offset + info.compress_size > end:
            raise ZipMemberError()
        raw_name = stream.read(names)
        try:
            name = raw_name.decode("utf-8" if flags & 0x800 else "cp437")
        except UnicodeError:
            raise ZipMemberError() from None
        if name != info.orig_filename:
            raise ZipMemberError()
        extra = stream.read(extras)
        zip64 = size == 0xFFFFFFFF or decoded == 0xFFFFFFFF
        zip64_fields = None
        while extra:
            if len(extra) < 4:
                raise ZipMemberError()
            tag, count = struct.unpack_from("<HH", extra)
            if count + 4 > len(extra):
                raise ZipMemberError()
            if tag == 1:
                if zip64_fields is not None:
                    raise ZipMemberError()
                zip64_fields = extra[4 : count + 4]
            extra = extra[count + 4 :]
        if zip64:
            values = zip64_fields or b""
            if decoded == 0xFFFFFFFF:
                if len(values) < 8:
                    raise ZipMemberError()
                decoded = struct.unpack_from("<Q", values)[0]
                values = values[8:]
            if size == 0xFFFFFFFF:
                if len(values) < 8:
                    raise ZipMemberError()
                size = struct.unpack_from("<Q", values)[0]
        if flags & 8:
            if (
                crc not in {0, info.CRC}
                or size not in {0, info.compress_size}
                or decoded not in {0, info.file_size}
            ):
                raise ZipMemberError()
            stream.seek(offset + info.compress_size)
            descriptor_size = 20 if zip64 else 12
            # Optional signature; CRC can itself equal the signature, so compare
            # both complete forms rather than guessing from its first four bytes.
            data = stream.read(min(descriptor_size + 4, end - stream.tell()))
            fmt = "<IQQ" if zip64 else "<III"
            expected = (info.CRC, info.compress_size, info.file_size)
            unsigned = (
                len(data) >= descriptor_size
                and struct.unpack_from(fmt, data) == expected
            )
            signed = (
                len(data) >= descriptor_size + 4
                and data[:4] == b"PK\x07\x08"
                and struct.unpack_from(fmt, data, 4) == expected
            )
            if not (unsigned or signed):
                raise ZipMemberError()
        elif (crc, size, decoded) != (info.CRC, info.compress_size, info.file_size):
            raise ZipMemberError()
        direct = method in {0, 8} and not (flags & ~(0x800 | 8 | 6))
        return offset, direct

    def _info(self, name: str):
        if self._zip is None:
            raise RuntimeError("ZIP inspection is closed")
        info = self._infos.get(_safe_name(name))
        if info is None:
            raise ZipMemberMissingError()
        if info.is_dir():
            raise ZipMemberError()
        return info

    def declared_size(self, name: str) -> int:
        """Bounded directory claim; bytes are not verified until qualify/prepare."""
        return self._info(name).file_size

    def read_bounded(self, name: str, *, max_bytes: int) -> bytes | None:
        """Read one small inspected member without extracting a second file.

        None is an optional caller-budget refusal, never archive qualification.
        Header, CRC and decoded-size failures remain errors. Only direct stored
        and raw-deflate streams have this bounded output proof. Other codecs
        retain their existing prepared-file path, not this optional read lane.
        """
        if (
            isinstance(max_bytes, bool)
            or not isinstance(max_bytes, int)
            or max_bytes < 1
        ):
            raise ValueError("max_bytes must be a positive integer")
        info = self._info(name)
        if info.file_size > max_bytes:
            return None
        # ZipExtFile may decompress an alternate codec without an output bound
        # and truncate it to the directory's claimed size. Do not use that as
        # decoded-size/CRC proof, even for a supposedly small source image.
        if self.qualify(name) is None:
            raise ZipMemberReadUnsupportedError("content.member_read_unavailable")
        assert self._zip is not None
        try:
            parts = []
            size = 0
            with self._zip.open(info) as source:
                while chunk := source.read(min(_CHUNK, max_bytes - size + 1)):
                    size += len(chunk)
                    if size > max_bytes or size > info.file_size:
                        raise ZipMemberError("content.invalid_member")
                    parts.append(chunk)
            if size != info.file_size:
                raise ZipMemberError("content.invalid_member")
            return b"".join(parts)
        except (BadZipFile, NotImplementedError, UnicodeError, RuntimeError, EOFError):
            raise ZipMemberError() from None

    def qualify(self, name: str) -> ZipMemberDelivery | None:
        """Verify a direct member, without eagerly extracting alternate codecs.

        None is an *unprepared* member, not permission to publish it as ready.
        Its caller must later prepare and verify the standalone original. This
        permits a sequential page-sized workspace rather than an expanded book.
        """
        info = self._info(name)
        try:
            offset, direct = self._extent(info)
            if not direct:
                return None
            if info.compress_type == 0 and info.compress_size != info.file_size:
                raise ZipMemberError()
            delivery = ZipMemberDelivery(
                method="stored" if info.compress_type == 0 else "deflate",
                offset=offset,
                length=info.compress_size,
                decoded_length=info.file_size,
                crc32=info.CRC,
            )
            assert self._zip is not None and self._zip.fp is not None
            stream = self._zip.fp
            stream.seek(offset)

            def chunks():
                remaining = info.compress_size
                while remaining:
                    chunk = stream.read(min(_CHUNK, remaining))
                    if not chunk:
                        raise ZipMemberError()
                    remaining -= len(chunk)
                    yield chunk

            for _ in iter_zip_member_bytes(chunks(), delivery):
                pass
            return delivery
        except (BadZipFile, NotImplementedError, UnicodeError, RuntimeError, EOFError):
            raise ZipMemberError() from None

    def prepare(self, name: str, *, fallback_path: Path) -> ZipMemberDelivery | None:
        """Verify selected bytes; write fallback only if no direct mapping qualifies.

        A non-None result leaves no extracted duplicate. None means a validated
        standalone file was written to the caller's new worker-owned path. Caller
        owns its capacity reservation/publication. Corrupt/unsafe input never
        falls back; a supported alternate ZIP codec is not archive corruption.
        """
        delivery = self.qualify(name)
        if delivery is not None:
            return delivery
        info = self._info(name)
        assert self._zip is not None
        owned = False
        try:
            with fallback_path.open("xb") as output:
                owned = True
                size = 0
                with self._zip.open(info) as source:
                    while chunk := source.read(_CHUNK):
                        size += len(chunk)
                        if size > info.file_size:
                            raise ZipMemberError()
                        output.write(chunk)
                if size != info.file_size:
                    raise ZipMemberError()
            return None
        except (BadZipFile, NotImplementedError, UnicodeError, RuntimeError, EOFError):
            if owned:
                fallback_path.unlink(missing_ok=True)
            raise ZipMemberError() from None
        except BaseException:
            if owned:
                fallback_path.unlink(missing_ok=True)
            raise
