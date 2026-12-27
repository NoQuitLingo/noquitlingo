"""Release probe executed *inside* the frozen sidecar, without booting the app."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import time

from sqlalchemy import create_engine, text

from app.db.pragmas import build_engine_pool_options, install_sqlite_pragmas
from app.db.sqlite_runtime import is_wal_reset_fixed


def probe_sqlite_runtime() -> dict:
    report = {
        "sqlite_version": sqlite3.sqlite_version,
        "threadsafety": sqlite3.threadsafety,
        "wal_reset_fixed": is_wal_reset_fixed(sqlite3.sqlite_version),
        "release_eligible": False,
    }
    with TemporaryDirectory(prefix="noquitlingo-sqlite-probe-") as directory:
        path = Path(directory) / "runtime.sqlite"
        url = f"sqlite:///{path.as_posix()}"
        engine = create_engine(url, **build_engine_pool_options(url))
        install_sqlite_pragmas(engine, database_url=url)
        try:
            with engine.begin() as conn:
                report.update(conn.info["sqlite_runtime"])
                report["compile_options"] = list(
                    conn.execute(text("PRAGMA compile_options")).scalars()
                )
                conn.execute(
                    text(
                        "CREATE TABLE counter (id INTEGER PRIMARY KEY, value INTEGER NOT NULL)"
                    )
                )
                conn.execute(text("INSERT INTO counter VALUES (1, 0)"))
        finally:
            engine.dispose()

        # Do not intentionally stress the known-bad WAL implementation. The
        # diagnostic still reports the safe development fallback and fails gate.
        if not report["wal_reset_fixed"] or sqlite3.threadsafety == 0:
            return report

        def write():
            with closing(
                sqlite3.connect(path, timeout=5, isolation_level=None)
            ) as conn:
                conn.execute("PRAGMA synchronous=FULL")
                for _ in range(100):
                    conn.execute("BEGIN IMMEDIATE")
                    value = conn.execute(
                        "SELECT value FROM counter WHERE id=1"
                    ).fetchone()[0]
                    conn.execute("UPDATE counter SET value=? WHERE id=1", (value + 1,))
                    conn.execute("COMMIT")

        def checkpoint():
            with closing(
                sqlite3.connect(path, timeout=5, isolation_level=None)
            ) as conn:
                for _ in range(100):
                    conn.execute("PRAGMA wal_checkpoint(PASSIVE)").fetchone()
                    time.sleep(0.001)

        with ThreadPoolExecutor(max_workers=3) as executor:
            tasks = [
                executor.submit(write),
                executor.submit(write),
                executor.submit(checkpoint),
            ]
            for task in tasks:
                task.result(timeout=30)
        with closing(sqlite3.connect(path)) as conn:
            report["quick_check"] = [
                row[0] for row in conn.execute("PRAGMA quick_check")
            ]
            report["foreign_key_violations"] = len(
                conn.execute("PRAGMA foreign_key_check").fetchall()
            )
            report["concurrent_updates"] = conn.execute(
                "SELECT value FROM counter WHERE id=1"
            ).fetchone()[0]
        report["release_eligible"] = (
            report["journal_mode"] == "wal"
            and report["quick_check"] == ["ok"]
            and report["foreign_key_violations"] == 0
            and report["concurrent_updates"] == 200
        )
    return report
