"""Owned local fixtures only; native spawn/locks, no app settings or providers."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import errno
import json
import multiprocessing
import os
from pathlib import Path
import stat
import subprocess
from threading import Event
import traceback

import pytest

from app.services.content.core import book_migration_journal as journal_module
from app.services.content.core.book_migration_journal import (
    BookMigrationJournal,
    BookMigrationJournalError,
)


def _committed(root: Path) -> None:
    with BookMigrationJournal(root, create=True) as journal:
        journal.write({"generation": 1})


def _hold_in_spawn(root: str, ready, release) -> None:
    # Top-level importable target; process creation only happens inside a test,
    # never while the Windows spawn main is being imported.
    path = Path(root)
    with BookMigrationJournal(path) as journal:
        assert journal.read() == {"generation": 1}
        with (path / "state.json.tmp").open("xb") as pending:
            pending.write(b'{"unfinished":')
            pending.flush()
            os.fsync(pending.fileno())
        ready.set()
        if not release.wait(30):
            raise RuntimeError("test_release_timeout")


def _symlink(path: Path, target: Path, *, directory: bool = False) -> None:
    try:
        path.symlink_to(target, target_is_directory=directory)
    except (OSError, NotImplementedError):
        pytest.skip("Host does not permit this symlink fixture")


def test_create_reopen_and_replace_round_trip(tmp_path):
    root = tmp_path / "journal"
    state = {
        "version": 1,
        "opaque": [None, True, False, 1.5, {"title": "学习 — café"}],
    }
    with BookMigrationJournal(root, create=True) as journal:
        assert journal.root == root.absolute()
        assert journal.root.is_absolute()
        assert journal.read() is None
        journal.write(state)
        assert journal.read() == state
        assert (root / "owner.lock").is_file()
        assert (root / "state.json").is_file()
        assert not (root / "state.json.tmp").exists()
    original_marker = (root / "owner.lock").read_bytes()
    with BookMigrationJournal(root) as journal:
        assert journal.read() == state
        journal.write({"next": 2})
    assert (root / "owner.lock").read_bytes() == original_marker
    with BookMigrationJournal(root) as journal:
        assert journal.read() == {"next": 2}


def test_second_owner_refused_and_context_exception_releases_lock(tmp_path):
    root = tmp_path / "journal"
    with pytest.raises(RuntimeError, match="test_body"):
        with BookMigrationJournal(root, create=True) as first:
            first.write({"generation": 1})
            with pytest.raises(BookMigrationJournalError, match="journal_busy"):
                with BookMigrationJournal(root):
                    pytest.fail("second owner entered")
            assert first.read() == {"generation": 1}
            raise RuntimeError("test_body")
    with BookMigrationJournal(root) as journal:
        assert journal.read() == {"generation": 1}


@pytest.mark.parametrize("stop", ["close", "terminate"])
def test_native_spawn_lock_and_crash_reopen_preserve_commit(tmp_path, stop):
    root = tmp_path / "journal"
    _committed(root)
    context = multiprocessing.get_context("spawn")
    ready, release = context.Event(), context.Event()
    child = context.Process(target=_hold_in_spawn, args=(str(root), ready, release))
    child.start()
    try:
        assert ready.wait(20), "spawn child did not acquire journal"
        with pytest.raises(BookMigrationJournalError, match="journal_busy"):
            BookMigrationJournal(root)
        # A losing owner must not clean even the known temporary.
        assert (root / "state.json.tmp").read_bytes() == b'{"unfinished":'
        if stop == "terminate":
            child.terminate()
        else:
            release.set()
        child.join(20)
        assert not child.is_alive()
        if stop == "close":
            assert child.exitcode == 0
        else:
            assert child.exitcode != 0
        with BookMigrationJournal(root) as journal:
            assert journal.read() == {"generation": 1}
            assert not (root / "state.json.tmp").exists()
            journal.write({"generation": 2})
    finally:
        # Do not notify an Event after killing its waiter: multiprocessing's
        # Condition notification can wait forever for that dead process's ACK.
        if child.is_alive():
            child.terminate()
        child.join(20)
        child.close()


def test_handle_can_move_between_worker_threads(tmp_path):
    root = tmp_path / "journal"
    with ThreadPoolExecutor(1) as first, ThreadPoolExecutor(1) as second:
        journal = first.submit(BookMigrationJournal, root, create=True).result()
        try:
            second.submit(journal.write, {"worker": True}).result()
            assert first.submit(journal.read).result() == {"worker": True}
            with pytest.raises(BookMigrationJournalError, match="journal_busy"):
                BookMigrationJournal(root)
        finally:
            second.submit(journal.close).result()
    with BookMigrationJournal(root) as reopened:
        assert reopened.read() == {"worker": True}


def test_close_cannot_release_lock_during_physical_write(tmp_path, monkeypatch):
    root = tmp_path / "journal"
    journal = BookMigrationJournal(root, create=True)
    entered, release, closing = Event(), Event(), Event()
    original = journal_module._write_all

    def write(handle, value):
        entered.set()
        assert release.wait(10)
        original(handle, value)

    def close():
        closing.set()
        journal.close()

    monkeypatch.setattr(journal_module, "_write_all", write)
    with ThreadPoolExecutor(2) as workers:
        writing = workers.submit(journal.write, {"complete": True})
        try:
            assert entered.wait(10)
            closing_future = workers.submit(close)
            assert closing.wait(10)
            assert not closing_future.done()
            with pytest.raises(BookMigrationJournalError, match="journal_busy"):
                BookMigrationJournal(root)
        finally:
            release.set()
            writing.result(timeout=10)
            journal.close()
        closing_future.result(timeout=10)
    with BookMigrationJournal(root) as reopened:
        assert reopened.read() == {"complete": True}


def test_closed_handle_is_not_reusable(tmp_path):
    journal = BookMigrationJournal(tmp_path / "journal", create=True)
    journal.close()
    journal.close()
    for action in (journal.read, lambda: journal.write({}), journal.__enter__):
        with pytest.raises(BookMigrationJournalError, match="journal_closed"):
            action()


@pytest.mark.parametrize("existing", ["empty", "file", "owned", "unknown"])
def test_create_collision_never_adopts_or_mutates(tmp_path, existing):
    root = tmp_path / "journal"
    if existing == "file":
        root.write_bytes(b"operator data")
    elif existing == "owned":
        _committed(root)
    else:
        root.mkdir()
        if existing == "unknown":
            (root / "source.epub").write_bytes(b"source input")
    before = (
        {p.name: p.read_bytes() for p in root.iterdir()}
        if root.is_dir()
        else root.read_bytes()
    )
    mode = root.stat().st_mode
    with pytest.raises(BookMigrationJournalError, match="journal_exists"):
        BookMigrationJournal(root, create=True)
    after = (
        {p.name: p.read_bytes() for p in root.iterdir()}
        if root.is_dir()
        else root.read_bytes()
    )
    assert after == before
    assert root.stat().st_mode == mode


@pytest.mark.parametrize("existing", [False, True])
def test_reopen_never_creates_or_marks_an_unowned_directory(tmp_path, existing):
    root = tmp_path / "journal"
    if existing:
        root.mkdir()
        (root / "state.json.tmp").write_bytes(b"unknown")
    with pytest.raises(BookMigrationJournalError, match="invalid_journal"):
        BookMigrationJournal(root)
    assert root.exists() is existing
    if existing:
        assert (root / "state.json.tmp").read_bytes() == b"unknown"
        assert not (root / "owner.lock").exists()


@pytest.mark.parametrize("damage", ["missing", "empty", "version", "extra", "copy"])
def test_marker_is_exact_versioned_directory_ownership(tmp_path, damage):
    root = tmp_path / "journal"
    _committed(root)
    marker = root / "owner.lock"
    original = marker.read_bytes()
    pending = root / "state.json.tmp"
    pending.write_bytes(b"partial")
    if damage == "missing":
        marker.unlink()
    elif damage == "empty":
        marker.write_bytes(b"")
    elif damage == "version":
        marker.write_bytes(original.replace(b"journal-v1", b"journal-v2"))
    elif damage == "extra":
        marker.write_bytes(original + b"\n")
    else:
        other = tmp_path / "another-journal"
        _committed(other)
        marker.write_bytes((other / "owner.lock").read_bytes())
    with pytest.raises(BookMigrationJournalError, match="invalid_journal"):
        BookMigrationJournal(root)
    assert pending.read_bytes() == b"partial"
    marker.write_bytes(original)
    # A refused opener must not retain an OS lock.
    with BookMigrationJournal(root) as journal:
        assert journal.read() == {"generation": 1}
        assert not pending.exists()


@pytest.mark.parametrize(
    "encoded",
    [
        b"",
        b"[]",
        b"null",
        b"42",
        b'{"x":1,"x":2}',
        b'{"x":{"a":1,"a":2}}',
        b'{"x":1,"\\u0078":2}',
        b'{"x":NaN}',
        b'{"x":Infinity}',
        b'{"x":-Infinity}',
        b'{"x":1e999}',
        b'{"x":-1e999}',
        b'{"x":"\xff"}',
        b"\xef\xbb\xbf{}",
        b"{} trailing",
        b'{"x":',
        b'{"x":"\\ud800"}',
        b'{"x":' + b"[" * 1100 + b"0" + b"]" * 1100 + b"}",
    ],
    ids=[
        "empty",
        "array",
        "null",
        "number",
        "duplicate",
        "nested-duplicate",
        "escaped-duplicate",
        "nan",
        "infinity",
        "negative-infinity",
        "overflow",
        "negative-overflow",
        "invalid-utf8",
        "bom",
        "trailing",
        "truncated",
        "surrogate",
        "deep",
    ],
)
def test_invalid_state_refuses_reopen_without_cleanup(tmp_path, encoded):
    root = tmp_path / "journal"
    _committed(root)
    (root / "state.json").write_bytes(encoded)
    (root / "state.json.tmp").write_bytes(b"partial")
    with pytest.raises(BookMigrationJournalError, match="invalid_state"):
        with BookMigrationJournal(root) as journal:
            journal.read()
    assert (root / "state.json").read_bytes() == encoded
    assert (root / "state.json.tmp").read_bytes() == b"partial"
    (root / "state.json").write_bytes(b"{}")
    with BookMigrationJournal(root) as journal:
        assert journal.read() == {}


def test_read_validates_state_after_open_too(tmp_path):
    root = tmp_path / "journal"
    with BookMigrationJournal(root, create=True) as journal:
        (root / "state.json").write_bytes(b'{"nested":[NaN]}')
        with pytest.raises(BookMigrationJournalError, match="invalid_state"):
            journal.read()


@pytest.mark.parametrize(
    "value",
    [
        None,
        [],
        1,
        {1: "key"},
        {"x": (1,)},
        {"x": {1}},
        {"x": b"x"},
        {"x": float("nan")},
        {"x": float("inf")},
        {"x": -float("inf")},
        {"x": "\ud800"},
        {"x": object()},
    ],
    ids=[
        "null",
        "array",
        "number",
        "key",
        "tuple",
        "set",
        "bytes",
        "nan",
        "infinity",
        "negative-infinity",
        "surrogate",
        "object",
    ],
)
def test_non_json_values_do_not_replace_prior_state(tmp_path, value):
    root = tmp_path / "journal"
    with BookMigrationJournal(root, create=True) as journal:
        journal.write({"original": True})
        with pytest.raises(BookMigrationJournalError, match="invalid_state"):
            journal.write(value)
        assert journal.read() == {"original": True}
        assert not (root / "state.json.tmp").exists()


def test_cyclic_input_is_safe_error(tmp_path):
    value = {}
    value["cycle"] = value
    with BookMigrationJournal(tmp_path / "journal", create=True) as journal:
        with pytest.raises(BookMigrationJournalError, match="invalid_state"):
            journal.write(value)
        assert journal.read() is None


def test_encoded_limit_is_16_mib_and_counts_utf8_bytes(tmp_path):
    assert journal_module._MAX_STATE_BYTES == 16 * 1024 * 1024
    root = tmp_path / "journal"
    value = {"x": "é" * ((16 * 1024 * 1024 - len(b'{"x":""}')) // 2)}
    with BookMigrationJournal(root, create=True) as journal:
        journal.write(value)
        assert (root / "state.json").stat().st_size == 16 * 1024 * 1024
        assert journal.read() == value
        with pytest.raises(BookMigrationJournalError, match="state_too_large"):
            journal.write({"x": value["x"] + "é"})
        assert journal.read() == value
    with BookMigrationJournal(root) as journal:
        assert journal.read() == value


def test_oversized_existing_state_is_rejected_before_reading(tmp_path, monkeypatch):
    root = tmp_path / "journal"
    _committed(root)
    state = root / "state.json"
    with state.open("wb") as target:
        target.truncate(16 * 1024 * 1024 + 1)
    original = journal_module._open_file

    def open_file(path, **kwargs):
        assert path != state, "oversized state must not be opened"
        return original(path, **kwargs)

    monkeypatch.setattr(journal_module, "_open_file", open_file)
    with pytest.raises(BookMigrationJournalError, match="state_too_large"):
        with BookMigrationJournal(root) as journal:
            journal.read()


def test_open_defers_state_allocation_until_admitted_read(tmp_path, monkeypatch):
    root = tmp_path / "journal"
    _committed(root)
    original = journal_module._open_file

    def marker_only(path, **kwargs):
        assert path.name == "owner.lock", "construction must not decode JSON state"
        return original(path, **kwargs)

    monkeypatch.chdir(tmp_path)
    with monkeypatch.context() as patch:
        patch.setattr(journal_module, "_open_file", marker_only)
        journal = BookMigrationJournal(Path("journal"))
        assert journal.root == root.absolute()
        assert (journal.root / "state.json").stat().st_size > 0
    try:
        assert journal.read() == {"generation": 1}
    finally:
        journal.close()


@pytest.mark.parametrize("name", ["owner.lock", "state.json", "state.json.tmp"])
def test_fixed_entry_hardlinks_are_refused_without_mutation(tmp_path, name):
    root = tmp_path / "journal"
    _committed(root)
    entry = root / name
    if name == "state.json.tmp":
        entry.write_bytes(b"partial")
    outside = tmp_path / "operator-input"
    try:
        os.link(entry, outside)
    except (OSError, NotImplementedError):
        pytest.skip("Host does not permit hardlink fixtures")
    original = outside.read_bytes()
    with pytest.raises(BookMigrationJournalError, match="unsafe_path"):
        BookMigrationJournal(root)
    assert outside.read_bytes() == original
    assert entry.read_bytes() == original
    assert entry.stat().st_nlink == 2


@pytest.mark.parametrize("name", ["owner.lock", "state.json", "state.json.tmp"])
def test_fixed_entry_symlinks_are_never_followed(tmp_path, name):
    root = tmp_path / "journal"
    _committed(root)
    entry = root / name
    outside = tmp_path / "operator-input"
    outside.write_bytes(entry.read_bytes() if entry.exists() else b"keep")
    original = outside.read_bytes()
    entry.unlink(missing_ok=True)
    _symlink(entry, outside)
    with pytest.raises(BookMigrationJournalError, match="unsafe_path"):
        BookMigrationJournal(root)
    assert entry.is_symlink()
    assert outside.read_bytes() == original


@pytest.mark.parametrize("ancestor", [False, True])
@pytest.mark.parametrize("create", [False, True])
def test_root_and_ancestor_symlinks_are_refused(tmp_path, ancestor, create):
    target = tmp_path / "operator-data"
    target.mkdir()
    _committed(target / "journal")
    alias = tmp_path / "alias"
    _symlink(alias, target if ancestor else target / "journal", directory=True)
    root = alias / ("new" if create else "journal") if ancestor else alias
    with pytest.raises(BookMigrationJournalError) as caught:
        BookMigrationJournal(root, create=create)
    assert caught.value.code in {
        "book_migration.unsafe_path",
        "book_migration.journal_exists",
    }
    assert not (target / "new").exists()
    with BookMigrationJournal(target / "journal") as journal:
        assert journal.read() == {"generation": 1}


@pytest.mark.skipif(os.name != "nt", reason="Windows junction semantics")
@pytest.mark.parametrize("ancestor", [False, True])
def test_windows_junctions_are_refused(tmp_path, ancestor):
    target = tmp_path / "operator-data"
    target.mkdir()
    _committed(target / "journal")
    alias = tmp_path / "junction"
    result = subprocess.run(
        [
            "cmd",
            "/c",
            "mklink",
            "/J",
            str(alias),
            str(target if ancestor else target / "journal"),
        ],
        capture_output=True,
        timeout=10,
    )
    if result.returncode:
        pytest.skip("Host does not permit junction fixtures")
    try:
        assert alias.is_junction()
        with pytest.raises(BookMigrationJournalError, match="unsafe_path"):
            BookMigrationJournal(alias / "journal" if ancestor else alias)
        with pytest.raises(BookMigrationJournalError):
            BookMigrationJournal(alias / "new", create=True)
        assert not (target / "new").exists()
        with BookMigrationJournal(target / "journal") as journal:
            assert journal.read() == {"generation": 1}
    finally:
        alias.rmdir()  # Remove only the fixture junction, never its target.


@pytest.mark.parametrize("name", ["owner.lock", "state.json", "state.json.tmp"])
def test_fixed_entries_cannot_be_directories(tmp_path, name):
    root = tmp_path / "journal"
    _committed(root)
    entry = root / name
    entry.unlink(missing_ok=True)
    entry.mkdir()
    (entry / "source.epub").write_bytes(b"retain")
    with pytest.raises(BookMigrationJournalError, match="unsafe_path"):
        BookMigrationJournal(root)
    assert (entry / "source.epub").read_bytes() == b"retain"


@pytest.mark.skipif(not hasattr(os, "mkfifo"), reason="Host has no POSIX FIFO")
@pytest.mark.parametrize("name", ["owner.lock", "state.json", "state.json.tmp"])
def test_special_entries_are_refused_before_open(tmp_path, name):
    root = tmp_path / "journal"
    _committed(root)
    entry = root / name
    entry.unlink(missing_ok=True)
    os.mkfifo(entry)
    with pytest.raises(BookMigrationJournalError, match="unsafe_path"):
        BookMigrationJournal(root)
    assert stat.S_ISFIFO(entry.lstat().st_mode)


def test_parent_traversal_and_file_ancestors_are_refused(tmp_path):
    root = tmp_path / "parent"
    root.mkdir()
    with pytest.raises(BookMigrationJournalError, match="unsafe_path"):
        BookMigrationJournal(root / ".." / "journal", create=True)
    root.rmdir()
    root.write_bytes(b"operator data")
    with pytest.raises(BookMigrationJournalError, match="unsafe_path"):
        BookMigrationJournal(root / "journal", create=True)
    assert root.read_bytes() == b"operator data"


@pytest.mark.parametrize("failure", ["write", "zero-write", "fsync", "replace"])
def test_atomic_failure_retains_last_committed_json(tmp_path, monkeypatch, failure):
    root = tmp_path / "journal"
    _committed(root)
    before = (root / "state.json").read_bytes()
    with BookMigrationJournal(root) as journal:
        original_write = os.write

        def fail_write(descriptor, data):
            if failure == "zero-write":
                return 0
            original_write(descriptor, data[:3])
            raise OSError(errno.EIO, "private-os-detail", "private-source-path")

        def fail(*_args):
            raise OSError(errno.EIO, "private-os-detail", "private-source-path")

        with monkeypatch.context() as patch:
            if failure in ("write", "zero-write"):
                patch.setattr(journal_module.os, "write", fail_write)
            else:
                patch.setattr(journal_module.os, failure, fail)
            with pytest.raises(BookMigrationJournalError) as caught:
                journal.write({"generation": 2})
        assert caught.value.code == "book_migration.journal_io_failed"
        rendered = "".join(traceback.format_exception(caught.value))
        assert "private-os-detail" not in rendered
        assert "private-source-path" not in rendered
        assert (root / "state.json").read_bytes() == before
        assert (root / "state.json.tmp").exists()
    with BookMigrationJournal(root) as reopened:
        assert reopened.read() == {"generation": 1}
        assert not (root / "state.json.tmp").exists()
        reopened.write({"generation": 3})
        assert reopened.read() == {"generation": 3}


def test_short_writes_are_completed_and_fsynced_before_replace(tmp_path, monkeypatch):
    root = tmp_path / "journal"
    with BookMigrationJournal(root, create=True) as journal:
        events = []
        write, fsync, replace = os.write, os.fsync, os.replace

        def short_write(descriptor, data):
            return write(descriptor, data[:3])

        def sync(descriptor):
            events.append(
                "directory" if stat.S_ISDIR(os.fstat(descriptor).st_mode) else "file"
            )
            return fsync(descriptor)

        def swap(source, destination):
            assert Path(source).read_bytes() == b'{"complete":true}'
            events.append("replace")
            return replace(source, destination)

        with monkeypatch.context() as patch:
            patch.setattr(journal_module.os, "write", short_write)
            patch.setattr(journal_module.os, "fsync", sync)
            patch.setattr(journal_module.os, "replace", swap)
            journal.write({"complete": True})
        assert events == (
            ["file", "replace"] if os.name == "nt" else ["file", "replace", "directory"]
        )
        assert journal.read() == {"complete": True}


def test_no_scans_or_unknown_path_cleanup(tmp_path, monkeypatch):
    root = tmp_path / "journal"
    _committed(root)
    (root / "state.json.tmp").write_bytes(b"known partial")
    unknown = root / "state.json.tmp.operator"
    unknown.write_bytes(b"unknown partial")
    source = root / "source.epub"
    source.write_bytes(b"source input")
    nested = root / "operator-data"
    nested.mkdir()
    (nested / "keep").write_bytes(b"keep")
    outside = tmp_path / "other-journal.tmp"
    outside.write_bytes(b"outside")

    def no_scan(*_args, **_kwargs):
        pytest.fail("journal must not enumerate paths")

    with monkeypatch.context() as patch:
        patch.setattr(os, "scandir", no_scan)
        with BookMigrationJournal(root) as journal:
            assert journal.read() == {"generation": 1}
            assert not (root / "state.json.tmp").exists()
            journal.write({"generation": 2})
    assert unknown.read_bytes() == b"unknown partial"
    assert source.read_bytes() == b"source input"
    assert (nested / "keep").read_bytes() == b"keep"
    assert outside.read_bytes() == b"outside"


def test_best_effort_permissions_and_no_raw_error_codes(tmp_path, monkeypatch):
    root = tmp_path / "journal"
    _committed(root)
    if os.name != "nt":
        assert stat.S_IMODE(root.stat().st_mode) == 0o700
        for name in ("owner.lock", "state.json"):
            assert stat.S_IMODE((root / name).stat().st_mode) == 0o600
    modes = []

    def unsupported(_path, mode):
        modes.append(mode)
        raise OSError(errno.ENOTSUP, "private-permission-detail")

    monkeypatch.setattr(journal_module.os, "chmod", unsupported)
    other = tmp_path / "other"
    with BookMigrationJournal(other, create=True) as journal:
        journal.write({"private": True})
        assert journal.read() == {"private": True}
    assert modes == [0o700, 0o600, 0o600]
    error = BookMigrationJournalError("private-path-or-os-message")
    assert error.code == "book_migration.journal_io_failed"
    assert str(error) == error.code
    assert error.args == (error.code,)


def test_interrupted_creation_is_retained_not_adopted(tmp_path, monkeypatch):
    root = tmp_path / "journal"

    def fail(*_args):
        raise OSError(errno.EIO, "private-marker-write")

    with monkeypatch.context() as patch:
        patch.setattr(journal_module, "_write_all", fail)
        with pytest.raises(BookMigrationJournalError, match="journal_io_failed"):
            BookMigrationJournal(root, create=True)
    assert root.is_dir()
    assert (root / "owner.lock").read_bytes() == b""
    with pytest.raises(BookMigrationJournalError, match="invalid_journal"):
        BookMigrationJournal(root)
    with pytest.raises(BookMigrationJournalError, match="journal_exists"):
        BookMigrationJournal(root, create=True)
    assert not (root / "state.json").exists()


def test_live_marker_tampering_is_refused(tmp_path):
    root = tmp_path / "journal"
    with BookMigrationJournal(root, create=True) as journal:
        journal.write({"generation": 1})
        # The owner's descriptor is used deliberately: Windows correctly blocks
        # another handle from writing the locked first byte.
        journal._owner.seek(0)
        journal._owner.write(b"?")
        with pytest.raises(BookMigrationJournalError, match="invalid_journal"):
            journal.read()
        with pytest.raises(BookMigrationJournalError, match="invalid_journal"):
            journal.write({"generation": 2})
    assert json.loads((root / "state.json").read_bytes()) == {"generation": 1}
