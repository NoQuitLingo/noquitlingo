"""POSIX path normalization in caller-owned scratch, not a depth-sized stack.

TOC policy uses literal and OPF-relative aliases, with normalization on only the
same paths as EpubProvider. This module supplies the bounded string operation,
not new href decoding/security rules. Call entirely in a blocking workspace phase;
the caller owns the open scratch handle, its byte reservation and final cleanup.
"""

from dataclasses import dataclass
import hashlib
from typing import BinaryIO, Iterable, Iterator

from app.services.core.managed_storage import StorageError

_CHUNK = 64 * 1024


@dataclass(frozen=True)
class PathSlice:
    start: int
    length: int


def _read(file, start, length):
    file.seek(start)
    value = file.read(length)
    if len(value) != length:
        raise StorageError("storage.local_io_failed")
    return value


def _write(file, start, value):
    file.seek(start)
    if file.write(value) != len(value):
        raise StorageError("storage.local_io_failed")


def write_path(
    file: BinaryIO,
    parts: Iterable[str],
    *,
    maximum: int,
    replace_backslashes: bool = False,
) -> PathSlice:
    """Replace one private scratch value with bounded decoded UTF-8 chunks."""
    if type(maximum) is not int or maximum < 1:
        raise StorageError("storage.invalid_request")
    file.seek(0)
    file.truncate()
    position = 0
    for part in parts:
        for offset in range(0, len(part), _CHUNK):
            value = part[offset : offset + _CHUNK]
            if replace_backslashes:
                value = value.replace("\\", "/")
            encoded = value.encode("utf-8")
            if position + len(encoded) > maximum:
                raise StorageError("storage.capacity_exhausted", retryable=True)
            for start in range(0, len(encoded), _CHUNK):
                chunk = encoded[start : start + _CHUNK]
                _write(file, position, chunk)
                position += len(chunk)
    return PathSlice(0, position)


def _segments_backwards(file, length):
    end = position = length
    while position:
        start = max(position - _CHUNK, 0)
        buffer = _read(file, start, position - start)
        cursor = len(buffer)
        while (slash := buffer.rfind(b"/", 0, cursor)) >= 0:
            boundary = start + slash
            yield boundary + 1, end
            end = boundary
            cursor = slash
        position = start
    yield 0, end


def _move_right(file, start, end, destination_end):
    if destination_end == end:
        return
    if destination_end < end:
        raise StorageError("storage.invalid_request")
    # Work right-to-left for overlapping source/destination. Writes only touch
    # the suffix the segment iterator already visited, never its unread prefix.
    remaining = end - start
    while remaining:
        size = min(_CHUNK, remaining)
        value = _read(file, start + remaining - size, size)
        _write(file, destination_end - (end - start) + remaining - size, value)
        remaining -= size


def normalize_posix_path(file: BinaryIO, value: PathSlice) -> PathSlice:
    """Match posixpath.normpath on a value written by write_path.

    Scan components backwards, counting pending `..` rather than retaining a
    component stack. Compact retained ranges towards the existing file's end;
    even a single giant component is copied in bounded chunks. The returned
    slice names the normalized suffix, not necessarily the whole scratch file.
    Empty input needs one byte, already required by write_path's reservation.
    """
    if value.start != 0 or value.length < 0:
        raise StorageError("storage.invalid_request")
    if not value.length:
        _write(file, 0, b".")
        return PathSlice(0, 1)
    head = _read(file, 0, min(3, value.length))
    rooted = (
        2
        if head.startswith(b"//") and not head.startswith(b"///")
        else int(head.startswith(b"/"))
    )
    end = value.length
    retained = pending = 0
    for start, stop in _segments_backwards(file, value.length):
        size = stop - start
        short = _read(file, start, size) if size <= 2 else None
        if not size or short == b".":
            continue
        if short == b"..":
            pending += 1
        elif pending:
            pending -= 1
        else:
            if retained:
                end -= 1
                _write(file, end, b"/")
            _move_right(file, start, stop, end)
            end -= size
            retained += 1
    if not rooted:
        for _ in range(pending):
            if retained:
                end -= 1
                _write(file, end, b"/")
            end -= 2
            _write(file, end, b"..")
            retained += 1
    if rooted:
        end -= rooted
        _write(file, end, b"/" * rooted)
    elif not retained:
        end -= 1
        _write(file, end, b".")
    if end < 0:
        raise StorageError("storage.local_io_failed")
    return PathSlice(end, value.length - end)


def path_chunks(file: BinaryIO, value: PathSlice) -> Iterator[bytes]:
    offset = 0
    while offset < value.length:
        size = min(_CHUNK, value.length - offset)
        yield _read(file, value.start + offset, size)
        offset += size


def path_digest(file: BinaryIO, value: PathSlice) -> bytes:
    digest = hashlib.sha256()
    for chunk in path_chunks(file, value):
        digest.update(chunk)
    return digest.digest()
