"""Disk matching keeps exact regex tokens, quotas and owned-path lifetimes."""

from dataclasses import replace
import re
import sqlite3
from pathlib import Path
import tracemalloc

import pytest

from app.services.learning import wordbook_token_index as tokens
from app.services.core.managed_storage import StorageError


def chunks(text, size):
    return (text[start : start + size] for start in range(0, len(text), size))


def write(tmp_path, text, *, size=7, sizing=None):
    sizing = sizing or tokens.measure_wordbook_tokens(chunks(text, size))
    database, output = tmp_path / "tokens.sqlite", tmp_path / "tokens.txt"
    tokens.write_wordbook_token_index(
        chunks(text, size), database=database, text=output, sizing=sizing
    )
    return database, output, sizing


@pytest.mark.parametrize("size", [1, 7, 16384, 65536])
@pytest.mark.parametrize(
    "text",
    [
        "Apple apple, pear pear; don't take-care 2apple _apple apple٣ apple文!",
        "İx xİ Kelvin Σ'a aΣ' İ i\u0307 \u00df ſ a\x00b\u200cb\u200da",
        "",
        "_123文🙂",
        "word",
        " a a a ",
    ],
)
def test_exact_matching_preserves_boundaries_and_candidate_multiplicity(
    tmp_path, size, text
):
    expected = re.findall(r"\b[a-zA-Z]+\b", text.lower())
    database, output, sizing = write(tmp_path, text, size=size)
    assert sizing.token_count == len(expected)
    assert sizing.text_bytes == sum(len(word) for word in expected)
    assert output.read_bytes() == "".join(expected).encode("ascii")
    assert database.stat().st_size <= sizing.index_bytes
    candidates = ["absent", *expected, *reversed(expected), "APPLE", "don't", "文"]
    assert tokens.match_wordbook_token_index(
        database=database, text=output, candidates=candidates
    ) == [word for word in candidates if word in set(expected)]
    # No live native handle remains at either return, including on Windows.
    renamed = database.with_suffix(".closed")
    database.rename(renamed)
    renamed.unlink()
    output.unlink()


def test_provisional_giant_prefix_is_counted_then_truncated_when_its_word_is_invalid(
    tmp_path,
):
    text = "alpha " + "q" * (3 * 16384 + 1) + "9 beta"
    database, output, sizing = write(tmp_path, text)
    assert sizing.token_count == 2
    assert sizing.text_bytes == 9
    assert sizing.peak_text_bytes == 5 + 3 * 16384
    assert output.read_bytes() == b"alphabeta"
    assert tokens.match_wordbook_token_index(
        database=database, text=output, candidates=["alpha", "beta", "q"]
    ) == ["alpha", "beta"]


@pytest.mark.parametrize("kind", ["text", "count", "changed"])
def test_failed_preparation_removes_only_owned_partial_paths(tmp_path, kind):
    text = "alpha beta gamma"
    sizing = tokens.measure_wordbook_tokens([text])
    sizing = {
        "text": replace(sizing, text_bytes=1, peak_text_bytes=1),
        "count": replace(sizing, token_count=1),
        "changed": replace(
            sizing,
            text_bytes=sizing.text_bytes + 1,
            peak_text_bytes=sizing.peak_text_bytes + 1,
        ),
    }[kind]
    with pytest.raises(StorageError) as caught:
        write(tmp_path, text, sizing=sizing)
    assert caught.value.code == (
        "storage.integrity_failed"
        if kind == "changed"
        else "storage.capacity_exhausted"
    )
    assert not list(tmp_path.iterdir())


def test_real_sqlite_page_capacity_failure_removes_partial_outputs(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(
        tokens.WordbookTokenSizing, "index_bytes", property(lambda self: 4096)
    )
    with pytest.raises(StorageError) as caught:
        write(tmp_path, "alpha beta")
    assert caught.value.code == "storage.capacity_exhausted"
    assert caught.value.retryable
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize("preexisting", ["tokens.sqlite", "tokens.txt"])
def test_never_adopts_or_removes_a_preexisting_path(tmp_path, preexisting):
    existing = tmp_path / preexisting
    existing.write_bytes(b"untouched")
    with pytest.raises(FileExistsError):
        write(tmp_path, "alpha beta")
    assert existing.read_bytes() == b"untouched"
    assert list(tmp_path.iterdir()) == [existing]


def test_deliberate_digest_collisions_still_compare_complete_actual_tokens(
    tmp_path, monkeypatch
):
    class CollidingHash:
        def __init__(self, *args):
            pass

        def update(self, data):
            pass

        def digest(self):
            return b"x" * 32

    monkeypatch.setattr(tokens.hashlib, "sha256", CollidingHash)
    database, output, _ = write(tmp_path, "cd xy ab zz cd")
    assert tokens.match_wordbook_token_index(
        database=database, text=output, candidates=["ab", "no", "xy", "cd", "cd", "ZZ"]
    ) == ["ab", "xy", "cd", "cd"]


@pytest.mark.parametrize("corruption", ["truncated", "changed"])
def test_matched_token_bytes_cannot_change_silently(tmp_path, corruption):
    database, output, _ = write(tmp_path, "alpha beta")
    output.write_bytes(b"a" if corruption == "truncated" else b"wrongbeta")
    with pytest.raises(StorageError) as caught:
        tokens.match_wordbook_token_index(
            database=database, text=output, candidates=["alpha"]
        )
    assert caught.value.code == "storage.integrity_failed"


def test_giant_token_and_many_distinct_words_stay_disk_backed(tmp_path):
    def stream():
        yield "first "
        for _ in range(512):
            yield "q" * 8192
        yield " "
        for count in range(20000):
            yield (
                "x"
                + "".join(chr(97 + (count // 26**power) % 26) for power in range(4))
                + " "
            )
        yield "last"

    sizing = tokens.measure_wordbook_tokens(stream())
    database, output = tmp_path / "tokens.sqlite", tmp_path / "tokens.txt"
    tracemalloc.start()
    try:
        tokens.write_wordbook_token_index(
            stream(), database=database, text=output, sizing=sizing
        )
        result = tokens.match_wordbook_token_index(
            database=database, text=output, candidates=["first", "last", "absent"]
        )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert result == ["first", "last"]
    assert output.stat().st_size > 4 * 1024**2
    assert sizing.token_count == 20003
    assert peak < 1024**2


def test_exclusive_creation_is_owned_before_its_handle_close_can_fail(
    tmp_path, monkeypatch
):
    original = Path.open
    database = tmp_path / "tokens.sqlite"

    class FailClose:
        failed = False

        def __init__(self, handle):
            self.handle = handle

        def close(self):
            self.handle.close()
            if not self.failed:
                self.failed = True
                raise OSError("injected creation close failure")

    def opened(path, mode="r", *args, **kwargs):
        handle = original(path, mode, *args, **kwargs)
        return FailClose(handle) if path == database and mode == "xb" else handle

    monkeypatch.setattr(Path, "open", opened)
    with pytest.raises(OSError, match="creation close"):
        write(tmp_path, "alpha")
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize(
    "operation, fault",
    [("write", "connection"), ("match", "connection"), ("match", "cursor")],
)
def test_native_close_is_retried_before_unlink_and_primary_failure_survives(
    tmp_path, monkeypatch, operation, fault
):
    original_connect, original_unlink = sqlite3.connect, Path.unlink
    database, text, sizing = write(tmp_path, "alpha beta")
    if operation == "write":
        database.unlink()
        text.unlink()
        sizing = replace(sizing, token_count=0)
    else:
        text.write_bytes(b"broken")
    handles = []

    class Cursor(sqlite3.Cursor):
        failed = False
        selected = False

        def close(self):
            if fault == "cursor" and self.selected and not self.failed:
                self.failed = True
                raise OSError("injected cursor close failure")
            return super().close()

    class Connection(sqlite3.Connection):
        failed = closed = False

        def execute(self, statement, parameters=()):
            cursor = self.cursor(factory=Cursor)
            cursor.selected = statement.startswith("SELECT")
            return cursor.execute(statement, parameters)

        def close(self):
            if fault == "connection" and not self.failed:
                self.failed = True
                raise OSError("injected connection close failure")
            super().close()
            self.closed = True

    def connect(*args, **kwargs):
        result = original_connect(*args, factory=Connection, **kwargs)
        handles.append(result)
        return result

    def unlink(path, **kwargs):
        assert all(handle.closed for handle in handles), (
            "never unlink beneath native handles"
        )
        return original_unlink(path, **kwargs)

    monkeypatch.setattr(sqlite3, "connect", connect)
    monkeypatch.setattr(Path, "unlink", unlink)
    with pytest.raises(StorageError) as caught:
        if operation == "write":
            tokens.write_wordbook_token_index(
                ["alpha beta"], database=database, text=text, sizing=sizing
            )
        else:
            tokens.match_wordbook_token_index(
                database=database, text=text, candidates=["alpha"]
            )
    assert caught.value.code == (
        "storage.capacity_exhausted"
        if operation == "write"
        else "storage.integrity_failed"
    )
    assert all(handle.closed for handle in handles)
    assert bool(list(tmp_path.iterdir())) == (operation == "match")


def test_persistent_native_close_failure_never_unlinks_under_the_live_handle(
    tmp_path, monkeypatch
):
    original_connect, original_unlink = sqlite3.connect, Path.unlink
    connections = []
    unlinks = []

    class Connection(sqlite3.Connection):
        calls = 0

        def close(self):
            self.calls += 1
            raise OSError("injected persistent close failure")

    def connect(*args, **kwargs):
        result = original_connect(*args, factory=Connection, **kwargs)
        connections.append(result)
        return result

    def unlink(path, **kwargs):
        unlinks.append(path)
        return original_unlink(path, **kwargs)

    monkeypatch.setattr(sqlite3, "connect", connect)
    monkeypatch.setattr(Path, "unlink", unlink)
    try:
        with pytest.raises(StorageError) as caught:
            write(tmp_path, "alpha", sizing=tokens.WordbookTokenSizing(0, 5, 5))
        assert caught.value.code == "storage.capacity_exhausted"
        assert connections[0].calls == 2
        assert unlinks == []
        assert connections[0].execute("SELECT 1").fetchone() == (1,)
    finally:
        for connection in connections:
            sqlite3.Connection.close(connection)


@pytest.mark.parametrize(
    "code, expected, retryable",
    [
        (sqlite3.SQLITE_IOERR | (1 << 8), "storage.local_io_failed", False),
        (sqlite3.SQLITE_CANTOPEN, "storage.local_io_failed", False),
        (sqlite3.SQLITE_FULL, "storage.capacity_exhausted", True),
        (sqlite3.SQLITE_NOMEM, "storage.capacity_exhausted", True),
        (sqlite3.SQLITE_BUSY, "storage.busy", True),
        (sqlite3.SQLITE_LOCKED, "storage.busy", True),
        (sqlite3.SQLITE_CORRUPT, "storage.integrity_failed", False),
        (sqlite3.SQLITE_NOTADB, "storage.integrity_failed", False),
    ],
)
def test_sqlite_operational_failures_are_not_misreported_as_corruption(
    tmp_path, monkeypatch, code, expected, retryable
):
    def failed(*args, **kwargs):
        error = sqlite3.OperationalError("injected SQLite failure")
        error.sqlite_errorcode = code
        raise error

    monkeypatch.setattr(sqlite3, "connect", failed)
    with pytest.raises(StorageError) as caught:
        write(tmp_path, "alpha")
    assert caught.value.code == expected
    assert caught.value.retryable == retryable
    assert not list(tmp_path.iterdir())


def test_failed_unlink_never_masks_the_original_capacity_error(tmp_path, monkeypatch):
    original = Path.unlink

    def failed(*args, **kwargs):
        raise PermissionError("injected cleanup failure")

    monkeypatch.setattr(Path, "unlink", failed)
    with pytest.raises(StorageError) as caught:
        write(tmp_path, "alpha", sizing=tokens.WordbookTokenSizing(0, 5, 5))
    assert caught.value.code == "storage.capacity_exhausted"
    for path in tmp_path.iterdir():
        original(path)
