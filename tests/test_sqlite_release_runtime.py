import hashlib
import io
import sqlite3
import zipfile

import pytest

from app.db.sqlite_runtime import is_wal_reset_fixed
from app.db.sqlite_runtime_probe import probe_sqlite_runtime
from scripts.prepare_desktop_sqlite_runtime import dll_from_archive


def _archive(entries):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        for name, payload in entries.items():
            archive.writestr(name, payload)
    return data.getvalue()


def test_archive_checksum_and_only_exact_dll_member_are_used():
    payload = _archive(
        {"sqlite3.dll": b"MZruntime", "../../unrelated": b"never extracted"}
    )
    assert (
        dll_from_archive(payload, hashlib.sha3_256(payload).hexdigest()) == b"MZruntime"
    )
    with pytest.raises(RuntimeError, match="checksum"):
        dll_from_archive(payload, "0" * 64)
    unsafe = _archive({"../../sqlite3.dll": b"MZruntime"})
    with pytest.raises(RuntimeError, match="unique"):
        dll_from_archive(unsafe, hashlib.sha3_256(unsafe).hexdigest())


def test_actual_runtime_probe_enforces_fixed_wal_and_integrity():
    report = probe_sqlite_runtime()
    assert report["sqlite_version"] == sqlite3.sqlite_version
    assert report["foreign_keys"] is True
    assert report["synchronous"] == "FULL"
    assert report["busy_timeout_ms"] == 5000
    assert "compile_options" in report
    if is_wal_reset_fixed(sqlite3.sqlite_version) and sqlite3.threadsafety:
        assert report["release_eligible"] is True
        assert report["quick_check"] == ["ok"]
        assert report["concurrent_updates"] == 200
    else:
        assert report["release_eligible"] is False
        assert report["journal_mode"] == "delete"
        assert "concurrent_updates" not in report
