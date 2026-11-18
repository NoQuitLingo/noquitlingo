import io
import random
import struct
import tracemalloc
import zlib
from dataclasses import replace
from zipfile import ZIP_BZIP2, ZIP_DEFLATED, ZIP_LZMA, ZIP_STORED, ZipFile, ZipInfo

import pytest

from app.models.content.content_publication_schemas import ZipMemberDelivery
from app.services.content.core.zip_members import (
    ZipMemberArchive,
    ZipMemberError,
    ZipMemberLimits,
    ZipMemberMissingError,
    iter_zip_member_bytes,
)

LIMITS = ZipMemberLimits(
    max_entries=100,
    max_entry_bytes=64 * 1024 * 1024,
    max_expanded_bytes=128 * 1024 * 1024,
    max_ratio=2000,
)
IMAGE = b"An exact original image's encoded bytes. \x00\xff" * 1000


class NonSeekable(io.BytesIO):
    def seekable(self):
        return False

    def seek(self, *args):
        raise io.UnsupportedOperation()


def write_zip(
    path, *, method=ZIP_DEFLATED, descriptor=False, zip64=False, prefix=False
):
    buffer = NonSeekable() if descriptor else io.BytesIO()
    with ZipFile(buffer, "w", compression=method) as archive:
        with archive.open("images/中文.png", "w", force_zip64=zip64) as entry:
            entry.write(IMAGE)
    path.write_bytes(
        (b"fake SFX prefix\x00\xff" if prefix else b"") + buffer.getvalue()
    )
    return path


def read_mapped(path, mapping):
    with path.open("rb") as stream:
        stream.seek(mapping.offset)
        remaining = mapping.length

        def chunks():
            nonlocal remaining
            while remaining:
                data = stream.read(min(64 * 1024, remaining))
                remaining -= len(data)
                yield data

        return b"".join(iter_zip_member_bytes(chunks(), mapping))


@pytest.mark.parametrize("method", [ZIP_STORED, ZIP_DEFLATED])
@pytest.mark.parametrize("descriptor", [False, True])
@pytest.mark.parametrize("zip64", [False, True])
@pytest.mark.parametrize("prefix", [False, True])
def test_qualified_span_preserves_exact_bytes_without_extracted_duplicate(
    tmp_path, method, descriptor, zip64, prefix
):
    path = write_zip(
        tmp_path / "source.zip",
        method=method,
        descriptor=descriptor,
        zip64=zip64,
        prefix=prefix,
    )
    fallback = tmp_path / "prepared.png"
    with ZipMemberArchive(path, limits=LIMITS) as archive:
        mapping = archive.prepare("images/中文.png", fallback_path=fallback)
    assert isinstance(mapping, ZipMemberDelivery)
    assert not fallback.exists()
    assert mapping.decoded_length == len(IMAGE)
    assert mapping.crc32 == zlib.crc32(IMAGE)
    assert read_mapped(path, mapping) == IMAGE
    assert mapping.offset + mapping.length < path.stat().st_size


@pytest.mark.parametrize("zip64", [False, True])
def test_unsigned_data_descriptor_is_qualified(tmp_path, zip64):
    path = write_zip(tmp_path / "source.zip", descriptor=True, zip64=zip64)
    data = bytearray(path.read_bytes())
    position = data.index(b"PK\x07\x08")
    del data[position : position + 4]
    eocd = data.index(b"PK\x05\x06")
    directory_offset = struct.unpack_from("<I", data, eocd + 16)[0]
    struct.pack_into("<I", data, eocd + 16, directory_offset - 4)
    path.write_bytes(data)
    with ZipMemberArchive(path, limits=LIMITS) as archive:
        mapping = archive.prepare("images/中文.png", fallback_path=tmp_path / "unused")
    assert read_mapped(path, mapping) == IMAGE


@pytest.mark.parametrize("method", [ZIP_BZIP2, ZIP_LZMA])
@pytest.mark.parametrize("descriptor", [False, True])
def test_already_supported_non_direct_codec_prepares_original_once(
    tmp_path, method, descriptor
):
    path = write_zip(tmp_path / "source.zip", method=method, descriptor=descriptor)
    output = tmp_path / "original-image"
    with ZipMemberArchive(path, limits=LIMITS) as archive:
        assert archive.declared_size("images/中文.png") == len(IMAGE)
        assert archive.qualify("images/中文.png") is None
        assert not output.exists()
        assert archive.prepare("images/中文.png", fallback_path=output) is None
        assert output.read_bytes() == IMAGE
        with pytest.raises(FileExistsError):
            archive.prepare("images/中文.png", fallback_path=output)
    assert output.read_bytes() == IMAGE


@pytest.mark.parametrize(
    "corruption",
    ["crc", "size", "decoded", "flags", "method", "version", "name", "extra", "body"],
)
def test_malformed_local_header_or_bytes_never_fall_back(tmp_path, corruption):
    path = write_zip(tmp_path / "source.zip", zip64=corruption == "extra")
    data = bytearray(path.read_bytes())
    offsets = {
        "crc": 14,
        "size": 18,
        "decoded": 22,
        "flags": 6,
        "method": 8,
        "version": 4,
        "name": 30,
    }
    if corruption == "extra":
        # Truncate the declared ZIP64 size payload while keeping the entry extents.
        names = struct.unpack_from("<H", data, 26)[0]
        struct.pack_into("<H", data, 30 + names + 2, 8)
    elif corruption == "body":
        names, extras = struct.unpack_from("<HH", data, 26)
        data[30 + names + extras + 5] ^= 0xFF
    else:
        data[offsets[corruption]] ^= 1
    path.write_bytes(data)
    output = tmp_path / "never"
    with (
        ZipMemberArchive(path, limits=LIMITS) as archive,
        pytest.raises(ZipMemberError) as failure,
    ):
        archive.prepare("images/中文.png", fallback_path=output)
    assert not isinstance(failure.value, ZipMemberMissingError)
    assert not output.exists()


@pytest.mark.parametrize(
    "name,missing",
    [("absent.png", True), ("images", False), ("../absent.png", False)],
)
def test_only_safe_absent_members_have_the_missing_discriminator(
    tmp_path, name, missing
):
    path = tmp_path / "source.zip"
    with ZipFile(path, "w") as archive:
        archive.writestr("images/", b"")
    output = tmp_path / "unused"
    with ZipMemberArchive(path, limits=LIMITS) as archive:
        with pytest.raises(ZipMemberError) as failure:
            archive.prepare(name, fallback_path=output)
    assert isinstance(failure.value, ZipMemberMissingError) is missing
    assert failure.value.code == "content.invalid_archive"
    assert not output.exists()


@pytest.mark.parametrize("zip64", [False, True])
def test_bad_or_truncated_descriptor_is_not_ignored(tmp_path, zip64):
    path = write_zip(tmp_path / "source.zip", descriptor=True, zip64=zip64)
    data = bytearray(path.read_bytes())
    data[data.index(b"PK\x07\x08") + 4] ^= 1
    path.write_bytes(data)
    with (
        ZipMemberArchive(path, limits=LIMITS) as archive,
        pytest.raises(ZipMemberError),
    ):
        archive.prepare("images/中文.png", fallback_path=tmp_path / "never")


@pytest.mark.parametrize(
    "name",
    [
        "../image",
        "a/../image",
        "a/./image",
        "a//image",
        "\\image",
        "/image",
        "C:image",
        "image\x00hidden",
        "image\n",
    ],
)
def test_unsafe_paths_rejected_even_when_not_requested(tmp_path, name):
    path = tmp_path / "source.zip"
    # zipfile truncates a NUL at write time; patch an equal-length ASCII name.
    raw = name.replace("\x00", "_")
    with ZipFile(path, "w") as archive:
        archive.writestr(raw, b"bytes")
    if "\x00" in name:
        path.write_bytes(path.read_bytes().replace(raw.encode(), name.encode()))
    with pytest.raises(ZipMemberError), ZipMemberArchive(path, limits=LIMITS):
        pass


def test_duplicate_path_and_symlink_and_encryption_rejected(tmp_path):
    path = tmp_path / "source.zip"
    with ZipFile(path, "w") as archive:
        archive.writestr("image", b"one")
        with pytest.warns(UserWarning):
            archive.writestr("image", b"two")
    with pytest.raises(ZipMemberError), ZipMemberArchive(path, limits=LIMITS):
        pass
    link = ZipInfo("image")
    link.create_system = 3
    link.external_attr = 0o120777 << 16
    with ZipFile(path, "w") as archive:
        archive.writestr(link, b"../private")
    with pytest.raises(ZipMemberError), ZipMemberArchive(path, limits=LIMITS):
        pass
    write_zip(path)
    data = bytearray(path.read_bytes())
    directory = data.index(b"PK\x01\x02")
    data[directory + 8] |= 1
    path.write_bytes(data)
    with pytest.raises(ZipMemberError), ZipMemberArchive(path, limits=LIMITS):
        pass


@pytest.mark.parametrize(
    "limit", ["max_entries", "max_entry_bytes", "max_expanded_bytes", "max_ratio"]
)
def test_domain_archive_limits_are_enforced_before_body_work(tmp_path, limit):
    path = tmp_path / "source.zip"
    with ZipFile(path, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr("one", IMAGE)
        archive.writestr("two", IMAGE)
    with (
        pytest.raises(ZipMemberError, match="content.archive_limit"),
        ZipMemberArchive(path, limits=replace(LIMITS, **{limit: 1})),
    ):
        pass


def test_member_cannot_overlap_next_local_header(tmp_path):
    path = tmp_path / "overlap.zip"
    with ZipFile(path, "w") as archive:
        archive.writestr("one", b"abc")
        archive.writestr("two", b"xyz")
    data = bytearray(path.read_bytes())
    directory = data.index(b"PK\x01\x02")
    # A central-directory claim is insufficient: require the physical extent
    # to end before the next entry, even when both size declarations agree.
    struct.pack_into("<II", data, 18, 36, 36)
    struct.pack_into("<II", data, directory + 20, 36, 36)
    path.write_bytes(data)
    with (
        ZipMemberArchive(path, limits=LIMITS) as archive,
        pytest.raises(ZipMemberError),
    ):
        archive.prepare("one", fallback_path=tmp_path / "never")


def test_unknown_valid_flags_use_prepared_not_unqualified_range(tmp_path):
    path = write_zip(tmp_path / "source.zip", method=ZIP_STORED)
    data = bytearray(path.read_bytes())
    directory = data.index(b"PK\x01\x02")
    # Reserved bit: zipfile can still decode/CRC-check this valid stored entry,
    # but our narrower direct transport contract does not claim support for it.
    data[7] |= 0x80
    data[directory + 9] |= 0x80
    path.write_bytes(data)
    output = tmp_path / "prepared"
    with ZipMemberArchive(path, limits=LIMITS) as archive:
        assert archive.prepare("images/中文.png", fallback_path=output) is None
    assert output.read_bytes() == IMAGE


def test_corrupt_prepared_codec_cleans_only_owned_output(tmp_path):
    path = write_zip(tmp_path / "source.zip", method=ZIP_BZIP2)
    data = bytearray(path.read_bytes())
    directory = data.index(b"PK\x01\x02")
    # Equal, incorrect CRCs pass structure checks but must fail actual validation.
    struct.pack_into("<I", data, 14, 123)
    struct.pack_into("<I", data, directory + 16, 123)
    path.write_bytes(data)
    output = tmp_path / "prepared"
    with (
        ZipMemberArchive(path, limits=LIMITS) as archive,
        pytest.raises(ZipMemberError),
    ):
        archive.prepare("images/中文.png", fallback_path=output)
    assert not output.exists()


@pytest.mark.parametrize(
    "corruption", ["length", "decoded", "crc", "trailing", "truncated"]
)
def test_delivery_rejects_bad_bounds_crc_and_trailing_deflate(corruption):
    compressor = zlib.compressobj(wbits=-15)
    data = compressor.compress(IMAGE) + compressor.flush()
    values = dict(
        method="deflate",
        offset=0,
        length=len(data),
        decoded_length=len(IMAGE),
        crc32=zlib.crc32(IMAGE),
    )
    if corruption in {"length", "decoded"}:
        values["length" if corruption == "length" else "decoded_length"] -= 1
    elif corruption == "crc":
        values["crc32"] ^= 1
    elif corruption == "trailing":
        data += b"unexpected"
        values["length"] = len(data)
    else:
        data = data[:-1]
        values["length"] = len(data)
    with pytest.raises(ZipMemberError, match="content.invalid_member"):
        list(iter_zip_member_bytes([data], ZipMemberDelivery(**values)))


def test_large_member_validation_is_streamed_with_bounded_decoder_memory(tmp_path):
    path = tmp_path / "large.zip"
    block = random.Random(314).randbytes(65536)
    with ZipFile(path, "w", compression=ZIP_DEFLATED) as archive:
        with archive.open("image", "w") as output:
            for _ in range(400):
                output.write(block)
    tracemalloc.start()
    try:
        with ZipMemberArchive(path, limits=LIMITS) as archive:
            mapping = archive.prepare("image", fallback_path=tmp_path / "unused")
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert mapping.decoded_length == 400 * len(block)
    assert peak < 2 * 1024 * 1024


def test_decoder_refuses_unbounded_input_chunk():
    data = b"x" * (65536 + 1)
    mapping = ZipMemberDelivery(
        method="stored",
        offset=0,
        length=len(data),
        decoded_length=len(data),
        crc32=zlib.crc32(data),
    )
    with pytest.raises(ZipMemberError):
        list(iter_zip_member_bytes([data], mapping))


@pytest.mark.parametrize("method", [ZIP_STORED, ZIP_DEFLATED])
def test_empty_member_and_closed_owner(tmp_path, method):
    path = tmp_path / "empty.zip"
    with ZipFile(path, "w", compression=method) as archive:
        archive.writestr("empty", b"")
    with ZipMemberArchive(path, limits=LIMITS) as archive:
        mapping = archive.prepare("empty", fallback_path=tmp_path / "unused")
    assert read_mapped(path, mapping) == b""
    with pytest.raises(RuntimeError, match="closed"):
        archive.prepare("empty", fallback_path=tmp_path / "unused")
