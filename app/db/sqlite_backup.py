"""Privileged single-database snapshot, not the full Local-Only recovery format.

Only owner-resolved local paths may reach this module. The caller runs it in a
worker, outside SQLAlchemy transactions. Content/profile coordination belongs to
the enclosing recovery workflow, not a long transaction around file copying.
"""

from __future__ import annotations

from contextlib import closing
import hashlib
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import time
from typing import Callable


def backup_sqlite_database(
    source: Path,
    destination: Path,
    *,
    timeout_seconds: float = 60,
    on_progress: Callable[[int, int], None] | None = None,
) -> dict[str, int | str]:
    """Publish a verified complete snapshot without replacing an existing file.

    The progress callback must be non-blocking. Raising cancels before publish.
    Neither the source main file nor its WAL/SHM files are copied directly.
    """
    if not 0 < timeout_seconds <= 1800:
        raise ValueError("SQLite snapshot deadline must be between 0 and 1800 seconds")
    if source.is_symlink() or not source.is_file():
        raise ValueError("SQLite snapshot source must be a regular owned file")
    source = source.resolve(strict=True)
    destination = destination.absolute()
    if destination.exists() or destination.is_symlink():
        raise FileExistsError("SQLite snapshot destination already exists")
    if not destination.parent.is_dir():
        raise ValueError("SQLite snapshot destination parent must already exist")
    deadline = time.monotonic() + timeout_seconds

    def check_deadline():
        if time.monotonic() >= deadline:
            raise TimeoutError("SQLite snapshot deadline exceeded")

    def progress(_status: int, remaining: int, total: int):
        check_deadline()
        if on_progress is not None:
            on_progress(remaining, total)
        check_deadline()

    with TemporaryDirectory(
        prefix=".noquitlingo-sqlite-backup-", dir=destination.parent
    ) as staging:
        temporary = Path(staging) / "database.sqlite"
        with (
            closing(
                sqlite3.connect(
                    source.as_uri() + "?mode=ro",
                    uri=True,
                    timeout=min(timeout_seconds, 5),
                )
            ) as reader,
            closing(sqlite3.connect(temporary)) as writer,
        ):
            reader.backup(writer, pages=256, progress=progress, sleep=0.01)
            check_deadline()
            # The output is a standalone recovery file, with no required side
            # files, even when the running source remains in WAL mode.
            if writer.execute("PRAGMA journal_mode=DELETE").fetchone() != ("delete",):
                raise RuntimeError("SQLite snapshot is not a standalone database")
            writer.execute("PRAGMA synchronous=FULL")
            writer.set_progress_handler(lambda: int(time.monotonic() >= deadline), 1000)
            try:
                integrity = writer.execute("PRAGMA quick_check").fetchall()
                references = writer.execute("PRAGMA foreign_key_check").fetchone()
            except sqlite3.OperationalError as exc:
                if time.monotonic() >= deadline:
                    raise TimeoutError("SQLite snapshot validation timed out") from exc
                raise
            if integrity != [("ok",)] or references is not None:
                raise ValueError("SQLite snapshot failed integrity validation")
            page_count = writer.execute("PRAGMA page_count").fetchone()[0]
            check_deadline()

        digest = hashlib.sha256()
        byte_size = 0
        os.chmod(temporary, 0o600)
        # Windows fsync requires a writable handle; this is only our private
        # completed staging file, never the live source or an existing backup.
        with temporary.open("r+b") as file:
            while chunk := file.read(1024 * 1024):
                check_deadline()
                digest.update(chunk)
                byte_size += len(chunk)
            os.fsync(file.fileno())
        check_deadline()
        # Same-filesystem hard link is atomic and fails if another operation
        # creates the requested destination. Unlike POSIX rename it cannot
        # silently overwrite a user's previous backup. Unsupported filesystems
        # fail without publishing a partial file.
        os.link(temporary, destination)
        if os.name != "nt":
            descriptor = os.open(destination.parent, os.O_RDONLY)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)
    return {
        "sqlite_version": sqlite3.sqlite_version,
        "page_count": int(page_count),
        "byte_size": byte_size,
        "sha256": digest.hexdigest(),
    }
