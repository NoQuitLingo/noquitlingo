"""Finite Windows replacement contention; never retry changed or unsafe inputs."""

import errno
import os
from pathlib import Path

import pytest

from app.services.content.core import book_migration_journal as module
from app.services.content.core.book_migration_journal import (
    BookMigrationJournal,
    BookMigrationJournalError,
)


def _denied(code):
    error = PermissionError(errno.EACCES, "private native detail")
    error.winerror = code
    return error


@pytest.mark.parametrize("code", [5, 32, 33])
def test_transient_windows_replace_reuses_only_the_same_completed_temp(
    tmp_path, monkeypatch, code
):
    with BookMigrationJournal(tmp_path / "journal", create=True) as journal:
        journal.write({"old": True})
        original = os.replace
        calls, delays = [], []

        def replace(source, destination):
            calls.append(
                (
                    Path(source).stat().st_ino,
                    Path(source).read_bytes(),
                    Path(destination).read_bytes(),
                )
            )
            if len(calls) == 1:
                raise _denied(code)
            return original(source, destination)

        monkeypatch.setattr(module, "_WINDOWS_REPLACE_ERRORS", frozenset({5, 32, 33}))
        monkeypatch.setattr(module.os, "replace", replace)
        monkeypatch.setattr(module.time, "sleep", delays.append)
        journal.write({"new": True})
        assert calls[0] == calls[1]
        assert calls[0][1:] == (b'{"new":true}', b'{"old":true}')
        assert delays == [module._REPLACE_DELAYS[0]]
        assert journal.read() == {"new": True}
        assert not (journal.root / "state.json.tmp").exists()


@pytest.mark.parametrize("code", [5, 32, 33])
def test_persistent_denial_is_finite_and_leaves_old_commit_and_temp(
    tmp_path, monkeypatch, code
):
    with BookMigrationJournal(tmp_path / "journal", create=True) as journal:
        journal.write({"old": True})
        calls, delays = [], []

        def replace(*args):
            calls.append(True)
            raise _denied(code)

        monkeypatch.setattr(module, "_WINDOWS_REPLACE_ERRORS", frozenset({5, 32, 33}))
        monkeypatch.setattr(module.os, "replace", replace)
        monkeypatch.setattr(module.time, "sleep", delays.append)
        with pytest.raises(BookMigrationJournalError) as error:
            journal.write({"new": True})
        assert str(error.value) == "book_migration.journal_io_failed"
        assert len(calls) == 1 + len(module._REPLACE_DELAYS)
        assert delays == list(module._REPLACE_DELAYS)
        assert (journal.root / "state.json").read_bytes() == b'{"old":true}'
        assert (journal.root / "state.json.tmp").read_bytes() == b'{"new":true}'


@pytest.mark.parametrize(
    "code,windows", [(None, True), (6, True), (87, True), (5, False)]
)
def test_unrelated_or_posix_errors_are_never_retried(
    tmp_path, monkeypatch, code, windows
):
    with BookMigrationJournal(tmp_path / "journal", create=True) as journal:
        journal.write({"old": True})
        calls, delays = [], []

        def replace(*args):
            calls.append(True)
            raise _denied(code)

        monkeypatch.setattr(
            module,
            "_WINDOWS_REPLACE_ERRORS",
            frozenset({5, 32, 33}) if windows else frozenset(),
        )
        monkeypatch.setattr(module.os, "replace", replace)
        monkeypatch.setattr(module.time, "sleep", delays.append)
        with pytest.raises(BookMigrationJournalError, match="journal_io_failed"):
            journal.write({"new": True})
        assert len(calls) == 1 and not delays
        assert (journal.root / "state.json").read_bytes() == b'{"old":true}'


@pytest.mark.parametrize("changed", ["state.json", "state.json.tmp", "owner.lock"])
def test_changed_identity_after_denial_stops_before_another_replace(
    tmp_path, monkeypatch, changed
):
    with BookMigrationJournal(tmp_path / "journal", create=True) as journal:
        journal.write({"old": True})
        calls = []

        def replace(*args):
            calls.append(True)
            raise _denied(5)

        def change(_delay):
            if changed == "owner.lock":
                journal._owner.seek(0)
                journal._owner.write(b"?")
            else:
                (journal.root / changed).write_bytes(b"changed operator bytes")

        monkeypatch.setattr(module, "_WINDOWS_REPLACE_ERRORS", frozenset({5, 32, 33}))
        monkeypatch.setattr(module.os, "replace", replace)
        monkeypatch.setattr(module.time, "sleep", change)
        with pytest.raises(
            BookMigrationJournalError, match="unsafe_path|invalid_journal"
        ):
            journal.write({"new": True})
        assert len(calls) == 1
        assert (journal.root / "state.json").read_bytes() == (
            b"changed operator bytes" if changed == "state.json" else b'{"old":true}'
        )


@pytest.mark.skipif(os.name != "nt", reason="Windows replacement sharing semantics")
def test_real_windows_reader_handle_can_drain_during_replace(tmp_path, monkeypatch):
    with BookMigrationJournal(tmp_path / "journal", create=True) as journal:
        journal.write({"old": True})
        original = os.replace
        codes, delays = [], []
        # This is a real native handle that does not share DELETE, not a mocked
        # PermissionError. Close it in the retry wait, without timing assumptions.
        handle = module._open_file(journal.root / "state.json")

        def replace(source, destination):
            try:
                return original(source, destination)
            except OSError as error:
                codes.append(error.winerror)
                raise

        def release(delay):
            delays.append(delay)
            handle.close()

        monkeypatch.setattr(module.os, "replace", replace)
        monkeypatch.setattr(module.time, "sleep", release)
        try:
            journal.write({"new": True})
        finally:
            handle.close()
        assert codes and set(codes) <= {5, 32, 33}
        assert 1 <= len(delays) <= len(module._REPLACE_DELAYS)
        assert journal.read() == {"new": True}
