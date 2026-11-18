"""Exact provider POSIX normalization without per-component retained state."""

import hashlib
from io import BytesIO
import itertools
import posixpath
from random import Random
import tracemalloc

import pytest

from app.services.content_providers.epub.path_projection import (
    PathSlice,
    normalize_posix_path,
    path_chunks,
    path_digest,
    write_path,
)
from app.services.core.managed_storage import StorageError


def normalized(value, *, replace=False):
    file = BytesIO()
    written = write_path(
        file,
        (value[i : i + 3] for i in range(0, len(value), 3)),
        maximum=max(len(value.encode()) + 1, 1),
        replace_backslashes=replace,
    )
    result = normalize_posix_path(file, written)
    assert result.start >= 0 and result.start + result.length <= max(written.length, 1)
    return b"".join(path_chunks(file, result)).decode()


@pytest.mark.parametrize("replace", [False, True])
def test_path_normalization_matches_posix_rules_and_only_requested_slash_replacement(
    replace,
):
    examples = [
        "",
        "/",
        "//",
        "///",
        ".",
        "..",
        "a/../../b",
        "//../a",
        "////a",
        "a/..",
        "a/../",
        "a//b",
        "a#frag/../z",
        "%2f/../x",
        "OEBPS\\x.xhtml",
        "文/../🍀",
        "\x00/..",
    ]
    examples += [
        "/".join(parts)
        for n in range(1, 5)
        for parts in itertools.product(["", ".", "..", "a", "b", "文"], repeat=n)
    ]
    rng = Random(871)
    examples += [
        "/" * rng.randrange(5)
        + "/".join(
            rng.choices(
                [".", "..", "a", "bc", "", "文", "🍀", "a#f", "a\\b", "%2e%2e"],
                k=rng.randrange(1, 20),
            )
        )
        for _ in range(3000)
    ]
    for value in examples:
        expected = posixpath.normpath(value.replace("\\", "/") if replace else value)
        assert normalized(value, replace=replace) == expected, ascii(value)


@pytest.mark.parametrize("length", [65533, 65534, 65535, 65536, 65537, 131072])
def test_component_boundaries_and_overlapping_right_moves(tmp_path, length):
    value = "文" * length + "/b/.."
    with (tmp_path / "path.bin").open("w+b", buffering=0) as file:
        written = write_path(file, [value], maximum=len(value.encode()) + 1)
        result = normalize_posix_path(file, written)
        assert b"".join(path_chunks(file, result)).decode() == posixpath.normpath(value)
        assert (
            path_digest(file, result)
            == hashlib.sha256(("文" * length).encode()).digest()
        )
        assert not file.closed


def test_giant_component_and_many_components_use_bounded_python_memory(tmp_path):
    part = "a" * (64 * 1024)
    expected = hashlib.sha256()
    for _ in range(128):
        expected.update(part.encode())
    tracemalloc.start()
    try:
        with (tmp_path / "path.bin").open("w+b", buffering=0) as file:

            def chunks():
                for _ in range(128):
                    yield part
                yield "/b/.."

            written = write_path(file, chunks(), maximum=16 * 1024**2)
            result = normalize_posix_path(file, written)
            assert result.length == 8 * 1024**2
            assert path_digest(file, result) == expected.digest()
            # Component count cannot turn into a depth-sized Python stack.
            written = write_path(file, ("a/../" for _ in range(20000)), maximum=1024**2)
            result = normalize_posix_path(file, written)
            assert b"".join(path_chunks(file, result)) == b"."
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 2 * 1024**2


def test_all_io_is_bounded_and_output_stays_within_admitted_scratch(tmp_path):
    class Checked:
        def __init__(self, file):
            self.file = file

        def __getattr__(self, name):
            return getattr(self.file, name)

        def read(self, size):
            assert 0 <= size <= 64 * 1024
            return self.file.read(size)

        def write(self, value):
            assert len(value) <= 64 * 1024
            assert self.file.tell() + len(value) <= 1024**2
            return self.file.write(value)

    with (tmp_path / "path.bin").open("w+b", buffering=0) as raw:
        file = Checked(raw)
        written = write_path(file, ["文" * 200000, "/a/.."], maximum=1024**2)
        result = normalize_posix_path(file, written)
        assert (
            path_digest(file, result)
            == hashlib.sha256(("文" * 200000).encode()).digest()
        )
        assert not raw.closed


def test_capacity_short_reads_and_short_writes_do_not_close_caller_handle():
    file = BytesIO()
    with pytest.raises(StorageError) as error:
        write_path(file, ["x" * 200000], maximum=100)
    assert error.value.code == "storage.capacity_exhausted" and error.value.retryable
    assert len(file.getvalue()) <= 100 and not file.closed
    with pytest.raises(StorageError) as error:
        normalize_posix_path(file, PathSlice(0, 100))
    assert error.value.code == "storage.local_io_failed"

    class Short(BytesIO):
        def write(self, value):
            return max(len(value) - 1, 0)

    short = Short()
    with pytest.raises(StorageError) as error:
        write_path(short, ["x"], maximum=100)
    assert error.value.code == "storage.local_io_failed" and not short.closed
