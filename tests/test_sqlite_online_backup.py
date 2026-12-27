from contextlib import closing
import hashlib
import sqlite3

import pytest

from app.db.sqlite_backup import backup_sqlite_database
from app.db.sqlite_runtime import is_wal_reset_fixed


def _source(path):
    connection = sqlite3.connect(path, isolation_level=None)
    journal = "WAL" if is_wal_reset_fixed(sqlite3.sqlite_version) else "DELETE"
    connection.execute(f"PRAGMA journal_mode={journal}")
    connection.executescript(
        "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);"
        "CREATE TABLE outbox (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);"
        "BEGIN; INSERT INTO notes VALUES (1, 'authored text');"
        "INSERT INTO outbox VALUES (1, 'pending mutation'); COMMIT;"
    )
    return connection


def test_online_backup_keeps_committed_notes_and_outbox_in_standalone_file(tmp_path):
    source = tmp_path / "source.sqlite"
    destination = tmp_path / "snapshot.sqlite"
    with closing(_source(source)) as live:
        report = backup_sqlite_database(source, destination)
        # Source remains writable and independent after online backup.
        live.execute("INSERT INTO notes VALUES (2, 'after snapshot')")
    with closing(sqlite3.connect(destination)) as restored:
        assert restored.execute("SELECT * FROM notes").fetchall() == [
            (1, "authored text")
        ]
        assert restored.execute("SELECT * FROM outbox").fetchall() == [
            (1, "pending mutation")
        ]
        assert restored.execute("PRAGMA quick_check").fetchone() == ("ok",)
        assert restored.execute("PRAGMA journal_mode").fetchone() == ("delete",)
    assert report["byte_size"] == destination.stat().st_size
    assert report["sha256"] == hashlib.sha256(destination.read_bytes()).hexdigest()
    assert not (tmp_path / "snapshot.sqlite-wal").exists()
    assert not list(tmp_path.glob(".noquitlingo-sqlite-backup-*"))


def test_cancellation_or_failed_validation_publishes_nothing(tmp_path):
    source = tmp_path / "source.sqlite"
    destination = tmp_path / "snapshot.sqlite"
    with closing(_source(source)):

        def cancel(_remaining, _total):
            raise TimeoutError("cancelled by owner")

        with pytest.raises(TimeoutError, match="cancelled"):
            backup_sqlite_database(source, destination, on_progress=cancel)
    assert not destination.exists()
    assert not list(tmp_path.glob(".noquitlingo-sqlite-backup-*"))
    with closing(sqlite3.connect(source)) as corrupt_references:
        corrupt_references.executescript(
            "CREATE TABLE child (parent INTEGER REFERENCES notes(id));"
            "INSERT INTO child VALUES (999);"
        )
    with pytest.raises(ValueError, match="integrity"):
        backup_sqlite_database(source, destination)
    assert not destination.exists()


def test_publication_race_cannot_overwrite_existing_backup(tmp_path):
    source = tmp_path / "source.sqlite"
    destination = tmp_path / "snapshot.sqlite"
    with closing(_source(source)):

        def competing_publish(_remaining, _total):
            if not destination.exists():
                destination.write_bytes(b"another complete owner backup")

        with pytest.raises(FileExistsError):
            backup_sqlite_database(source, destination, on_progress=competing_publish)
    assert destination.read_bytes() == b"another complete owner backup"
    assert not list(tmp_path.glob(".noquitlingo-sqlite-backup-*"))
    with pytest.raises(FileExistsError):
        backup_sqlite_database(source, destination)


def test_corrupt_input_cannot_publish_a_backup(tmp_path):
    source = tmp_path / "corrupt.sqlite"
    source.write_bytes(b"not a sqlite file")
    destination = tmp_path / "snapshot.sqlite"
    with pytest.raises(sqlite3.DatabaseError):
        backup_sqlite_database(source, destination)
    assert not destination.exists()
    assert not list(tmp_path.glob(".noquitlingo-sqlite-backup-*"))
