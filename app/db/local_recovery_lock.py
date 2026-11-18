"""Cross-process serialization for trusted local recovery workers."""

from contextlib import contextmanager
import os
from pathlib import Path

from app.db.local_recovery_archive import RecoveryArchiveError
from app.db.local_recovery_install import _owned, _root


@contextmanager
def recovery_worker_lock(user_data: Path):
    root = _root(user_data)
    path = _owned(root, "local", "recovery-worker.lock", create_parent=True)
    with path.open("a+b") as lock:
        os.chmod(path, 0o600)
        if lock.tell() == 0:
            lock.write(b"\0")
            lock.flush()
        lock.seek(0)
        try:
            if os.name == "nt":
                import msvcrt

                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise RecoveryArchiveError("recovery.worker_busy") from exc
        try:
            yield
        finally:
            lock.seek(0)
            if os.name == "nt":
                msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
