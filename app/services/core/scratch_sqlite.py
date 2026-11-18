"""Native handles for generated, request-owned SQLite scratch operations.

Only synchronous worker operations use this owner. It neither reserves capacity
nor opens paths: the domain must admit RAM/disk and create private files first.
No uploaded SQLite database is an input. Failed closes stay owned for bounded
teardown retry; callers must not unlink while handles remain live.
"""

import sqlite3

from app.services.core.managed_storage import StorageError


def sqlite_storage_error(exc):
    code = getattr(exc, "sqlite_errorcode", 0) & 0xFF
    if code in {sqlite3.SQLITE_FULL, sqlite3.SQLITE_NOMEM}:
        return StorageError("storage.capacity_exhausted", retryable=True)
    if code in {sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED}:
        return StorageError("storage.busy", retryable=True)
    if code in {
        sqlite3.SQLITE_IOERR,
        sqlite3.SQLITE_CANTOPEN,
        sqlite3.SQLITE_READONLY,
        sqlite3.SQLITE_PERM,
    }:
        return StorageError("storage.local_io_failed")
    return StorageError("storage.integrity_failed")


class ScratchHandles:
    """Keep failed closes owned until cleanup retries; never unlink beneath them."""

    def __init__(self):
        self.handles = []
        self.db = None

    def own(self, handle):
        self.handles.append(handle)
        return handle

    def release(self, handle):
        handle.close()
        self.handles = [value for value in self.handles if value is not handle]

    def execute(self, statement, parameters=()):
        cursor = self.own(self.db.execute(statement, parameters))
        self.release(cursor)

    def close(self):
        error = None
        for handle in tuple(reversed(self.handles)):
            if handle is self.db and error is not None:
                continue  # A failed cursor must retain a live connection.
            try:
                self.release(handle)
            except BaseException as exc:
                error = error or exc
        if error is not None:
            raise error
        self.db = None

    def __enter__(self):
        return self

    def __exit__(self, kind, *_):
        try:
            self.close()
        except BaseException:
            # A bounded teardown retry, not a read/rebuild retry. Keep persistent
            # failures owned and never delete beneath an unclosed native handle.
            try:
                self.close()
            except BaseException:
                pass
            if kind is None:
                raise
