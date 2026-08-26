from __future__ import annotations

import sys
import zlib
from pathlib import Path
from struct import pack
from types import ModuleType, SimpleNamespace

import pytest

from lumoralingo_dictionary.importers import mdict as importer


def test_lzokay_compat_module_adapts_python_lzo_header_and_restores_module(
    monkeypatch: pytest.MonkeyPatch,
):
    calls: list[tuple[bytes, int]] = []
    backend = ModuleType("lzokay")

    def decompress(payload: bytes, expected_size: int) -> bytes:
        calls.append((payload, expected_size))
        return b"expanded"

    backend.decompress = decompress  # type: ignore[attr-defined]
    previous = ModuleType("lzo")
    monkeypatch.setitem(sys.modules, "lzo", previous)

    with importer._installed_lzokay_compat_module(backend):
        shim = sys.modules["lzo"]
        assert shim.decompress(b"\xf0" + pack(">I", 8) + b"payload") == b"expanded"

    assert calls == [(b"payload", 8)]
    assert sys.modules["lzo"] is previous


def test_lzokay_compat_module_rejects_oversized_blocks():
    backend = ModuleType("lzokay")
    backend.decompress = lambda _payload, _size: b""  # type: ignore[attr-defined]

    with importer._installed_lzokay_compat_module(backend):
        with pytest.raises(ValueError, match="safety limit"):
            sys.modules["lzo"].decompress(
                b"\xf0" + pack(">I", importer._MAX_LZO_BLOCK_BYTES + 1)
            )


def test_iter_mdx_items_walks_record_blocks_once_and_closes_reader(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    source = tmp_path / "sample.mdx"
    source.write_bytes(b"fixture")
    stream = SimpleNamespace(closed=False)
    stream.close = lambda: setattr(stream, "closed", True)
    block_calls: list[tuple[int, list[tuple[int, bytes]]]] = []

    class Reader:
        def __init__(self, path: Path):
            assert path == source
            self.headers = {"Encoding": "UTF-8", "Encrypted": "0"}
            self.key_list = [(0, b"alpha"), (5, b"beta"), (10, b"gamma")]
            self.record_info = [
                {"record_offset": 0, "decompressed_size": 10},
                {"record_offset": 10, "decompressed_size": 4},
            ]
            self.file_type = "mdx"
            self.__buffer__ = SimpleNamespace(io=stream)

        @property
        def records(self):
            raise AssertionError("quadratic mdict-py records path must not be used")

    class RecordBlock:
        @classmethod
        def read(
            cls,
            *,
            headers,
            info,
            key_list,
            buffer,
            block_id,
            file_type,
        ):
            assert headers["Encrypted"] == "0"
            assert buffer.io is stream
            assert file_type == "mdx"
            block_calls.append((block_id, list(key_list)))
            for offset, key in key_list:
                yield key, offset, offset + 1, 0, 1, 1, block_id, b"value:" + key

    backend = ModuleType("lzokay")
    monkeypatch.setattr(importer, "_load_build_dependencies", lambda: (Reader, backend))
    monkeypatch.setattr(
        importer, "_load_record_block_type", lambda: RecordBlock, raising=False
    )

    assert list(importer.iter_mdx_items(source)) == [
        (b"alpha", b"value:alpha"),
        (b"beta", b"value:beta"),
        (b"gamma", b"value:gamma"),
    ]
    assert block_calls == [
        (0, [(0, b"alpha"), (5, b"beta")]),
        (1, [(10, b"gamma")]),
    ]
    assert stream.closed is True


@pytest.mark.parametrize("suffix", [".mdx", ".mdd"])
def test_mdict_importer_reads_lzokay_compressed_v2_fixture(suffix: str, tmp_path: Path):
    lzokay = pytest.importorskip("lzokay")
    pytest.importorskip("mdict")
    source = tmp_path / f"sample{suffix}"
    expected = [
        (b"alpha", b"<p>First definition</p>"),
        (b"beta", b"second-resource-bytes"),
    ]
    _write_mdict_v2_fixture(source, expected, lzokay=lzokay)

    if suffix == ".mdx":
        actual = list(importer.iter_mdx_items(source))
    else:
        actual = list(importer.iter_mdd_items(source))

    assert actual == expected


def test_mdict_importer_accepts_textual_unencrypted_header(tmp_path: Path):
    lzokay = pytest.importorskip("lzokay")
    pytest.importorskip("mdict")
    source = tmp_path / "textual-unencrypted.mdx"
    expected = [(b"word", b"definition")]
    _write_mdict_v2_fixture(source, expected, lzokay=lzokay, encrypted="No")

    assert list(importer.iter_mdx_items(source)) == expected


def test_mdict_importer_preserves_empty_records_with_duplicate_offsets(
    tmp_path: Path,
):
    lzokay = pytest.importorskip("lzokay")
    pytest.importorskip("mdict")
    source = tmp_path / "empty-resource.mdd"
    expected = [
        (b"empty-resource", b""),
        (b"populated-resource", b"resource-bytes"),
    ]
    _write_mdict_v2_fixture(source, expected, lzokay=lzokay)

    assert list(importer.iter_mdd_items(source)) == expected


def _write_mdict_v2_fixture(
    path: Path,
    items: list[tuple[bytes, bytes]],
    *,
    lzokay: ModuleType,
    encrypted: str = "0",
) -> None:
    header_text = (
        '<Dictionary GeneratedByEngineVersion="2.0" '
        f'Encoding="UTF-8" Encrypted="{encrypted}"></Dictionary>'
    )
    header = header_text.encode("utf-16") + b"\x00\x00"

    record_payload = bytearray()
    key_payload = bytearray()
    for key, value in items:
        key_payload.extend(pack(">Q", len(record_payload)))
        key_payload.extend(key)
        key_payload.append(0)
        record_payload.extend(value)

    key_block = _lzokay_block(bytes(key_payload), lzokay=lzokay)
    first_key = items[0][0]
    last_key = items[-1][0]
    key_info_payload = b"".join(
        (
            pack(">Q", len(items)),
            pack(">H", len(first_key)),
            first_key,
            b"\x00",
            pack(">H", len(last_key)),
            last_key,
            b"\x00",
            pack(">Q", len(key_block)),
            pack(">Q", len(key_payload)),
        )
    )
    key_info = b"".join(
        (
            b"\x02\x00\x00\x00",
            pack(">I", zlib.adler32(key_info_payload) & 0xFFFFFFFF),
            zlib.compress(key_info_payload),
        )
    )
    key_meta_payload = b"".join(
        (
            pack(">Q", 1),
            pack(">Q", len(items)),
            pack(">Q", len(key_info_payload)),
            pack(">Q", len(key_info)),
            pack(">Q", len(key_block)),
        )
    )

    record_block = _lzokay_block(bytes(record_payload), lzokay=lzokay)
    record_info = pack(">Q", len(record_block)) + pack(">Q", len(record_payload))
    record_meta = b"".join(
        (
            pack(">Q", 1),
            pack(">Q", len(items)),
            pack(">Q", len(record_info)),
            pack(">Q", len(record_block)),
        )
    )

    path.write_bytes(
        b"".join(
            (
                pack(">I", len(header)),
                header,
                pack("<I", zlib.adler32(header) & 0xFFFFFFFF),
                key_meta_payload,
                pack(">I", zlib.adler32(key_meta_payload) & 0xFFFFFFFF),
                key_info,
                key_block,
                record_meta,
                record_info,
                record_block,
            )
        )
    )


def _lzokay_block(payload: bytes, *, lzokay: ModuleType) -> bytes:
    return b"".join(
        (
            b"\x01\x00\x00\x00",
            pack(">I", zlib.adler32(payload) & 0xFFFFFFFF),
            lzokay.compress(payload),
        )
    )
