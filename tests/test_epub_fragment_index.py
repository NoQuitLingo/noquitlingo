"""Canonical span validation never assembles a large scalar or container."""

import hashlib
from io import BytesIO
import json
import sqlite3
from pathlib import Path
from random import Random
import tracemalloc

import pytest

from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    canonical_json_bytes,
)
from app.services.content_providers.epub.fragment_index import (
    CanonicalFragmentIndex,
    JsonSpan,
    measure_fragment,
)
from app.services.core.managed_storage import StorageError


class Sink:
    def __init__(self):
        self.digest = hashlib.sha256()
        self.size = 0

    def write(self, value):
        assert 0 < len(value) <= 64 * 1024
        self.size += len(value)
        self.digest.update(value)
        return len(value)


def open_index(tmp_path, value=None, *, encoded=None, maximum=16 * 1024**2):
    source, index = tmp_path / "fragment.json", tmp_path / "index.sqlite"
    source.write_bytes(canonical_json_bytes(value) if encoded is None else encoded)
    return CanonicalFragmentIndex(source, index, max_index_bytes=maximum)


def decoded(index, span):
    output = BytesIO()
    index.copy(span, output)
    return json.loads(output.getvalue())


@pytest.mark.parametrize(
    "value", [None, False, True, 0, -4, 1.0, -0.0, 1e-07, 1e20, "", [], {}, [[], {}]]
)
def test_scalar_and_empty_container_offsets(tmp_path, value):
    owner = open_index(tmp_path, value)
    with owner as index:
        assert index.root.start == 0
        assert index.root.end == len(canonical_json_bytes(value))
        assert decoded(index, index.root) == value
    assert not owner.path.exists() and owner.source.exists()


def test_nested_fields_unicode_escapes_and_all_child_spans(tmp_path):
    value = {
        "\x00": "control",
        "\t": {"children": [1, {"文": '🍀/\n\t\\"'}]},
        '"': "quote",
        "\\": "slash",
        "blocks": [{"sentences": ["", "Two sentences.", "Other."]}],
        "é": "accent",
        "文": "CJK",
        "🍀": "astral",
    }
    owner = open_index(tmp_path, value)
    with owner as index:
        assert decoded(index, index.root) == value
        for key, expected in value.items():
            span = index.field(index.root, key)
            assert span is not None and decoded(index, span) == expected
        assert index.field(index.root, "missing") is None
        blocks = index.field(index.root, "blocks")
        [block] = index.children(blocks)
        sentences = index.field(block, "sentences")
        assert [decoded(index, sentence) for sentence in index.children(sentences)] == [
            "",
            "Two sentences.",
            "Other.",
        ]
        assert [decoded(index, child) for child in index.children(index.root)] == [
            value[key] for key in sorted(value)
        ]


@pytest.mark.parametrize("seed", range(12))
def test_generated_canonical_trees_match_standard_codec(tmp_path, seed):
    random = Random(seed)

    def tree(depth):
        if not depth:
            return random.choice(
                [None, True, False, -1, 0, 0.5, 1e-20, "", '\b\f\r\n\t\\"\x01é🍀']
            )
        if random.randrange(2):
            return [tree(depth - 1) for _ in range(random.randrange(8))]
        return {f"{i}文": tree(depth - 1) for i in range(random.randrange(8))}

    value = tree(4)
    with open_index(tmp_path, value) as index:
        assert decoded(index, index.root) == value


@pytest.mark.parametrize(
    "encoded",
    [
        b"",
        b" ",
        b"{}\n",
        b" {}",
        b"[1,]",
        b'{"a":1,}',
        b"[",
        b"{",
        b"[1 2]",
        b'{"a" 1}',
        b'{"a":}',
        b"truefalse",
        b'"unterminated',
        b'"line\nfeed"',
        b'"\\/"',
        b'"\\u0061"',
        b'"\\u00e9"',
        b'"\\u000A"',
        b'"\\ud800"',
        b'"\\x00"',
        b'"\xff"',
        b'"\xf0\x90"',
        b'"\\u000"',
        b'"\\',
        b'{"b":0,"a":1}',
        b'{"a":1,"a":2}',
        b'{"ignored":{"b":0,"a":1}}',
        b'{"ignored":["\\u0061"]}',
        b"01",
        b"-0",
        b"-",
        b"+1",
        b"1.",
        b".1",
        b"1.00",
        b"1E+20",
        b"1e20",
        b"1e+020",
        b"1e+999",
        b"NaN",
        b"Infinity",
        b"-Infinity",
        b"[00]",
        b"[1-2]",
        b"[0..0]",
        b"[1e--2]",
        b"nullx",
        b'{"a":1}{}',
        b"[true,false",
        b'{"a":1,"b":',
    ],
)
def test_invalid_ignored_and_selected_tokens_fail_with_owned_cleanup(tmp_path, encoded):
    owner = open_index(tmp_path, encoded=encoded)
    with pytest.raises(EpubArtifactCodecError):
        with owner:
            pytest.fail("invalid canonical JSON was admitted")
    assert owner.source.read_bytes() == encoded
    assert list(tmp_path.iterdir()) == [owner.source]


@pytest.mark.parametrize("suffix", ["a", "b", "é", "🍀", "\x00"])
def test_large_prefix_keys_sort_by_decoded_unicode_not_escaped_bytes(tmp_path, suffix):
    prefix = "文" * (64 * 1024 + 3)
    value = {prefix + suffix: 1, prefix: 2, "z": 3}
    with open_index(tmp_path, value) as index:
        assert decoded(index, index.field(index.root, prefix + suffix)) == 1
        assert decoded(index, index.field(index.root, prefix)) == 2
    first, second = canonical_json_bytes(prefix + suffix), canonical_json_bytes(prefix)
    with pytest.raises(EpubArtifactCodecError):
        with open_index(tmp_path, encoded=b"{" + first + b":1," + second + b":2}"):
            pass


def test_giant_scalar_key_value_and_nested_container_have_bounded_python_memory(
    tmp_path,
):
    source = tmp_path / "fragment.json"
    part = "long 文 " * 4096 + '"\\\n'
    encoded_part = canonical_json_bytes(part)[1:-1]
    repeats = 192
    expected = Sink()
    with source.open("wb") as output:
        output.write(b'{"a":[')
        for _ in range(1000):
            output.write(b"0,")
        output.write(b'1],"')
        for _ in range(repeats):
            output.write(encoded_part)
        output.write(b'":"')
        expected.write(b'"')
        for _ in range(repeats):
            output.write(encoded_part)
            expected.write(encoded_part)
        output.write(b'"}')
        expected.write(b'"')
    assert source.stat().st_size > 10 * 1024**2
    tracemalloc.start()
    try:
        with CanonicalFragmentIndex(
            source, tmp_path / "index.sqlite", max_index_bytes=1024**2
        ) as index:
            array, giant = index.children(index.root)
            assert len(list(index.children(array))) == 1001
            sink = Sink()
            index.copy(giant, sink)
            assert (
                sink.size == expected.size
                and sink.digest.digest() == expected.digest.digest()
            )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 4 * 1024**2
    assert [path.name for path in tmp_path.iterdir()] == ["fragment.json"]


def test_deep_containers_use_disk_parent_links_not_a_python_recursion_limit(tmp_path):
    depth = 1500
    owner = open_index(tmp_path, encoded=b"[" * depth + b"0" + b"]" * depth)
    with owner as index:
        span = index.root
        for _ in range(depth):
            [span] = index.children(span)
        assert span.kind == "number" and decoded(index, span) == 0


def test_parent_child_and_sibling_navigation_use_disk_relationships(tmp_path):
    with open_index(tmp_path, {"a": [0, {"b": [False, True]}], "z": []}) as index:
        root = index.root
        first = index.child_at(root, 0)
        second = index.next_sibling(first)
        assert decoded(index, first) == [0, {"b": [False, True]}]
        assert decoded(index, second) == []
        assert index.parent(first) == root
        assert index.parent(root) is None and index.next_sibling(root) is None
        assert index.next_sibling(second) is None
        assert index.child_at(root, 2) is None and index.child_at(root, -1) is None
        nested = index.child_at(first, 1)
        assert index.parent(nested) == first
        inner_array = index.field(nested, "b")
        assert index.parent(inner_array) == nested
        assert decoded(index, index.child_at(inner_array, 1)) is True


@pytest.mark.parametrize(
    "value",
    [
        None,
        [None, False, True, -8, 0.5],
        {"key": "文🍀"},
        list(range(4000)),
        [{str(i): [i, i + 1]} for i in range(400)],
    ],
)
def test_lexical_sizing_covers_index_rows_without_counting_payload_as_nodes(
    tmp_path, value
):
    source = tmp_path / "fragment.json"
    encoded = canonical_json_bytes(value)
    source.write_bytes(encoded)
    sizing = measure_fragment(source)
    assert sizing.byte_count == len(encoded)
    with CanonicalFragmentIndex(
        source, tmp_path / "index.sqlite", max_index_bytes=sizing.index_bytes
    ) as index:
        actual_nodes = index.connection.execute(
            "SELECT count(*) FROM nodes"
        ).fetchone()[0]
        assert sizing.token_count >= actual_nodes
        assert index.path.stat().st_size <= sizing.index_bytes


def test_sizing_giant_strings_is_bounded_and_does_not_reserve_payload_amplification(
    tmp_path,
):
    source = tmp_path / "fragment.json"
    with source.open("wb") as output:
        output.write(b'{"text":"')
        for _ in range(512):
            output.write(b"x" * (64 * 1024))
        output.write(b'"}')
    tracemalloc.start()
    try:
        sizing = measure_fragment(source)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert sizing.byte_count == source.stat().st_size > 32 * 1024**2
    assert sizing.token_count == 3
    assert sizing.index_bytes < 128 * 1024 and peak < 2 * 1024**2


def test_lexical_measurement_never_substitutes_for_structural_validation(tmp_path):
    owner = open_index(tmp_path, encoded=b'{"duplicate":1,"duplicate":2}')
    sizing = measure_fragment(owner.source)
    assert sizing.token_count == 5
    with pytest.raises(EpubArtifactCodecError):
        with owner:
            pass


def test_integer_token_is_not_assembled_or_passed_to_int(tmp_path):
    encoded = b"-" + b"8" * 10000
    with open_index(tmp_path, encoded=encoded) as index:
        output = BytesIO()
        index.copy(index.root, output)
        assert output.getvalue() == encoded


@pytest.mark.parametrize("maximum", [1, 4096, 32768])
def test_index_capacity_is_retryable_not_invalid_content(tmp_path, maximum):
    owner = open_index(tmp_path, list(range(2000)), maximum=maximum)
    with pytest.raises(StorageError) as error:
        with owner:
            pass
    assert error.value.code == "storage.capacity_exhausted" and error.value.retryable
    assert owner.source.exists() and not owner.path.exists()
    assert list(tmp_path.iterdir()) == [owner.source]


def test_existing_index_and_input_are_never_overwritten_or_removed(tmp_path):
    owner = open_index(tmp_path, [1, 2])
    owner.path.write_bytes(b"not ours")
    with pytest.raises(FileExistsError):
        with owner:
            pass
    assert owner.path.read_bytes() == b"not ours"
    assert owner.source.read_bytes() == b"[1,2]"


@pytest.mark.parametrize("phase", ["exit", "body", "capacity"])
def test_failed_sqlite_close_retains_ownership_and_primary_cause(
    tmp_path, monkeypatch, phase
):
    owner = open_index(
        tmp_path, [1, 2], maximum=4096 if phase == "capacity" else 1024**2
    )
    original_connect, original_unlink = sqlite3.connect, Path.unlink
    connections, removed = [], []

    class Connection(sqlite3.Connection):
        failed = False
        closed = False

        def close(self):
            if not self.failed:
                self.failed = True
                raise OSError("injected close failure")
            super().close()
            self.closed = True

    def connect(*args, **kwargs):
        value = original_connect(*args, factory=Connection, **kwargs)
        connections.append(value)
        return value

    def unlink(path, **kwargs):
        if path == owner.path:
            assert connections[0].closed, "must not unlink under an unclosed database"
            removed.append(path)
        return original_unlink(path, **kwargs)

    monkeypatch.setattr(sqlite3, "connect", connect)
    monkeypatch.setattr(Path, "unlink", unlink)
    expected = (
        StorageError
        if phase == "capacity"
        else ValueError
        if phase == "body"
        else OSError
    )
    with pytest.raises(expected) as error:
        with owner:
            if phase == "body":
                raise ValueError("primary projection failure")
    if phase == "capacity":
        assert (
            error.value.code == "storage.capacity_exhausted" and error.value.retryable
        )
    assert owner.connection is connections[0]
    assert owner.path.exists() and not removed
    assert owner.connection.execute("SELECT 1").fetchone() == (1,)
    owner.close()
    owner.close()  # Successful ownership release is idempotent.
    assert removed == [owner.path] and not owner.path.exists()
    assert not owner._handles and owner.connection is None
    assert owner.source.read_bytes() == b"[1,2]"


@pytest.mark.parametrize("failures", [1, 2])
@pytest.mark.parametrize("close_first", [False, True])
def test_exclusive_create_is_owned_before_fallible_handle_close(
    tmp_path, monkeypatch, failures, close_first
):
    owner = open_index(tmp_path, [])
    original_open = Path.open
    handles = []

    class Handle:
        def __init__(self, raw):
            self.raw, self.calls = raw, 0

        def close(self):
            self.calls += 1
            if close_first:
                self.raw.close()
            if self.calls <= failures:
                raise OSError("injected create-handle close")
            self.raw.close()

    def open_file(path, mode="r", **kwargs):
        raw = original_open(path, mode, **kwargs)
        if path == owner.path and mode == "xb":
            handle = Handle(raw)
            handles.append(handle)
            return handle
        return raw

    monkeypatch.setattr(Path, "open", open_file)
    with pytest.raises(OSError, match="injected create-handle close"):
        with owner:
            pass
    assert owner.connection is None
    assert owner.path.exists() == (failures == 2)
    owner.close()
    assert handles[0].raw.closed and not owner.path.exists()
    assert not owner._handles and owner.source.exists()


def test_suspended_child_cursor_is_closed_before_database_and_unlink(tmp_path):
    owner = open_index(tmp_path, list(range(1000)))
    with owner as index:
        children = index.children(index.root)
        assert next(children).kind == "number"
    assert not owner.path.exists() and not owner._handles
    children.close()  # Its delayed finally must not touch an already closed DB.


def test_copy_has_bounded_io_and_rejects_bad_spans_or_short_destination(
    tmp_path, monkeypatch
):
    owner = open_index(tmp_path, "x" * 200000)
    original = Path.open
    reads = []

    class Checked:
        def __init__(self, source):
            self.source = source

        def __getattr__(self, name):
            return getattr(self.source, name)

        def __enter__(self):
            return self

        def __exit__(self, *args):
            self.source.close()

        def read(self, size):
            assert 0 < size <= 64 * 1024
            reads.append(size)
            return self.source.read(size)

    def checked(path, mode="r", *args, **kwargs):
        source = original(path, mode, *args, **kwargs)
        return Checked(source) if path == owner.source and mode == "rb" else source

    monkeypatch.setattr(Path, "open", checked)
    with owner as index:
        reads.clear()
        index.copy(index.root, Sink())
        assert len(reads) > 1
        with pytest.raises(EpubArtifactCodecError):
            JsonSpan(1, "string", 2, 1)
        with pytest.raises(EpubArtifactCodecError):
            index.copy(JsonSpan(1, "string", 0, index.root.end + 1), Sink())

        class Short:
            def write(self, value):
                return len(value) - 1

        with pytest.raises(StorageError, match="storage.local_io_failed"):
            index.copy(index.root, Short())
        # A private input unexpectedly truncated after validation cannot produce
        # a successful copy or an unbounded read(-1).
        with original(owner.source, "wb") as source:
            source.write(b'"x"')
        with pytest.raises(StorageError, match="storage.local_io_failed"):
            index.copy(index.root, Sink())
