"""Offline-only MDX/MDD import through mdict-py and lzokay.

``mdict-py`` is an MIT-licensed container reader, but its LZO code imports the
legacy ``lzo`` module dynamically.  This adapter supplies that narrow API with
the MIT-licensed ``lzokay`` implementation while an import is running.  Raw
MDX/MDD parsing deliberately lives outside the runtime reader packages; the
serving application consumes only compiled SQLite artifacts.
"""

from __future__ import annotations

import sys
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from threading import RLock
from types import ModuleType
from typing import Any

_BUILD_EXTRA = "dictionary-build"
_MAX_LZO_BLOCK_BYTES = 256 * 1024 * 1024
_LZO_MODULE_LOCK = RLock()
_MISSING = object()


class MDictImportDependencyError(RuntimeError):
    """Raised when the optional offline MDict toolchain is unavailable."""


def iter_mdx_items(path: str | Path) -> Iterator[tuple[bytes, bytes]]:
    """Yield UTF-8 entry keys and definition bytes from an MDX build input."""

    yield from _iter_mdict_items(path, expected_suffix=".mdx")


def iter_mdd_items(path: str | Path) -> Iterator[tuple[bytes, bytes]]:
    """Yield resource paths and bytes from an MDD build input."""

    yield from _iter_mdict_items(path, expected_suffix=".mdd")


def _iter_mdict_items(
    path: str | Path, *, expected_suffix: str
) -> Iterator[tuple[bytes, bytes]]:
    source_path = Path(path)
    if source_path.suffix.lower() != expected_suffix:
        raise ValueError(
            f"Expected a {expected_suffix} build input, got {source_path.name!r}"
        )
    if not source_path.is_file():
        raise FileNotFoundError(source_path)

    reader_type, lzokay_module = _load_build_dependencies()
    reader: Any | None = None
    try:
        with _installed_lzokay_compat_module(lzokay_module):
            reader = reader_type(source_path)
            _normalize_encrypted_header(reader)
            for record in _iter_reader_records(reader):
                if len(record) < 2:
                    raise ValueError("mdict-py returned an invalid record tuple")
                key, value = record[0], record[-1]
                if not isinstance(key, bytes) or not isinstance(value, bytes):
                    raise TypeError(
                        "mdict-py records must contain byte keys and values"
                    )
                yield key, value
    finally:
        _close_reader(reader)


def _load_build_dependencies() -> tuple[type[Any], ModuleType]:
    try:
        import lzokay
        from mdict.core.mdict import MDictReader
    except ImportError as exc:
        raise MDictImportDependencyError(
            "MDX/MDD inputs are supported only by the offline dictionary build "
            f"toolchain; run `uv sync --extra {_BUILD_EXTRA}`"
        ) from exc
    return MDictReader, lzokay


def _load_record_block_type() -> type[Any]:
    from mdict.core.mdict import MDictRecordBlock

    return MDictRecordBlock


def _normalize_encrypted_header(reader: Any) -> None:
    headers = reader.headers
    if not isinstance(headers, dict):
        raise TypeError("mdict-py returned invalid headers")

    raw_value = headers.get("Encrypted", "0")
    if raw_value is None:
        encrypted_bits = 0
    elif isinstance(raw_value, bool):
        encrypted_bits = int(raw_value)
    elif isinstance(raw_value, int):
        encrypted_bits = raw_value
    else:
        if isinstance(raw_value, bytes):
            raw_value = raw_value.decode("ascii", errors="strict")
        normalized = str(raw_value).strip().casefold()
        textual_values = {
            "": 0,
            "no": 0,
            "false": 0,
            "off": 0,
            "yes": 1,
            "true": 1,
            "on": 1,
        }
        if normalized in textual_values:
            encrypted_bits = textual_values[normalized]
        else:
            try:
                encrypted_bits = int(normalized, 10)
            except ValueError as exc:
                raise ValueError(
                    "Unsupported MDict Encrypted header value "
                    f"{raw_value!r}"
                ) from exc
    if encrypted_bits < 0:
        raise ValueError(
            f"Unsupported MDict Encrypted header value {raw_value!r}"
        )
    headers["Encrypted"] = str(encrypted_bits)


def _iter_reader_records(reader: Any) -> Iterator[tuple[Any, ...]]:
    """Walk record blocks with one monotonic key cursor.

    ``mdict-py``'s ``reader.records`` first builds ``key_lists`` by filtering
    the entire key list once per record block.  That is O(blocks * keys) and
    makes large dictionaries such as TLD effectively stall.  Record offsets
    are ordered, so each key only needs to be visited once.
    """

    record_block_type = _load_record_block_type()
    key_list = reader.key_list
    record_info = reader.record_info
    key_cursor = 0
    previous_block_end = 0

    for block_id, info in enumerate(record_info):
        try:
            block_start = int(info["record_offset"])
            block_size = int(info["decompressed_size"])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError("mdict-py returned invalid record block metadata") from exc
        if block_start < previous_block_end or block_size < 0:
            raise ValueError("mdict-py returned non-monotonic record blocks")
        block_end = block_start + block_size

        first_key = key_cursor
        while key_cursor < len(key_list):
            try:
                key_offset = int(key_list[key_cursor][0])
            except (IndexError, TypeError, ValueError) as exc:
                raise ValueError("mdict-py returned an invalid key offset") from exc
            if key_offset < block_start:
                raise ValueError("MDict key offset falls before its record block")
            if key_offset >= block_end:
                break
            key_cursor += 1

        block_keys = key_list[first_key:key_cursor]
        yield from _iter_record_block(
            record_block_type=record_block_type,
            reader=reader,
            info=info,
            block_keys=block_keys,
            block_id=block_id,
        )
        previous_block_end = block_end

    if key_cursor != len(key_list):
        raise ValueError("MDict key offsets extend beyond the record blocks")


def _iter_record_block(
    *,
    record_block_type: type[Any],
    reader: Any,
    info: dict[str, Any],
    block_keys: list[tuple[int, bytes]],
    block_id: int,
) -> Iterator[tuple[Any, ...]]:
    previous_offset: int | None = None
    has_duplicate_offsets = False
    for raw_offset, _key in block_keys:
        offset = int(raw_offset)
        if previous_offset is not None:
            if offset < previous_offset:
                raise ValueError("MDict key offsets are not monotonic")
            has_duplicate_offsets = has_duplicate_offsets or offset == previous_offset
        previous_offset = offset

    if not has_duplicate_offsets:
        yield from _read_record_block(
            record_block_type=record_block_type,
            reader=reader,
            info=info,
            block_keys=block_keys,
            block_id=block_id,
        )
        return

    groups: list[list[tuple[int, bytes]]] = []
    for key in block_keys:
        if groups and int(groups[-1][0][0]) == int(key[0]):
            groups[-1].append(key)
        else:
            groups.append([key])

    unique_keys = [group[-1] for group in groups]
    decoded_records = iter(
        _read_record_block(
            record_block_type=record_block_type,
            reader=reader,
            info=info,
            block_keys=unique_keys,
            block_id=block_id,
        )
    )
    for group in groups:
        try:
            decoded = next(decoded_records)
        except StopIteration as exc:
            raise ValueError("mdict-py returned too few decoded records") from exc
        for _offset, duplicate_key in group[:-1]:
            yield duplicate_key, b""
        if decoded[0] != group[-1][1]:
            raise ValueError("mdict-py decoded a record for the wrong key")
        yield decoded
    try:
        next(decoded_records)
    except StopIteration:
        return
    raise ValueError("mdict-py returned too many decoded records")


def _read_record_block(
    *,
    record_block_type: type[Any],
    reader: Any,
    info: dict[str, Any],
    block_keys: list[tuple[int, bytes]],
    block_id: int,
) -> Iterator[tuple[Any, ...]]:
    yield from record_block_type.read(
        headers=reader.headers,
        info=info,
        key_list=block_keys,
        buffer=reader.__buffer__,
        block_id=block_id,
        file_type=reader.file_type,
    )


@contextmanager
def _installed_lzokay_compat_module(lzokay_module: ModuleType) -> Iterator[None]:
    shim = ModuleType("lzo")

    def decompress(
        data: bytes,
        initSize: int | None = None,
        blockSize: int | None = None,
    ) -> bytes:
        del blockSize
        payload = data
        expected_size = initSize
        if data.startswith(b"\xf0"):
            if len(data) < 5:
                raise ValueError("Invalid legacy LZO compatibility header")
            expected_size = int.from_bytes(data[1:5], "big")
            payload = data[5:]
        if expected_size is None or expected_size < 0:
            raise ValueError("MDict LZO block is missing its decompressed size")
        if expected_size > _MAX_LZO_BLOCK_BYTES:
            raise ValueError(
                "MDict LZO block exceeds the offline importer safety limit "
                f"({_MAX_LZO_BLOCK_BYTES} bytes)"
            )
        result = lzokay_module.decompress(payload, expected_size)
        if len(result) != expected_size:
            raise ValueError(
                f"MDict LZO block expanded to {len(result)} bytes; "
                f"expected {expected_size}"
            )
        return result

    shim.decompress = decompress  # type: ignore[attr-defined]

    with _LZO_MODULE_LOCK:
        previous = sys.modules.get("lzo", _MISSING)
        sys.modules["lzo"] = shim
        try:
            yield
        finally:
            if previous is _MISSING:
                sys.modules.pop("lzo", None)
            else:
                sys.modules["lzo"] = previous  # type: ignore[assignment]


def _close_reader(reader: Any | None) -> None:
    if reader is None:
        return
    wrapper = getattr(reader, "__buffer__", None)
    stream = getattr(wrapper, "io", None)
    close = getattr(stream, "close", None)
    if callable(close):
        close()
