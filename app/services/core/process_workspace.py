"""Private temporary-volume routing and supervision for one fresh worker.

This is an admission/supervision boundary, not an OS filesystem sandbox or a
hard project quota. Native output can grow between observations. Callers reserve
the ceiling in the shared DiskBudget and retain free-space headroom; every native
process is stopped before a failed workspace may be removed or reused.
"""

from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import shutil
import stat
import tempfile

_worker_temporary_directory: Path | None = None


def worker_temporary_directory() -> Path | None:
    return _worker_temporary_directory


@dataclass(frozen=True, repr=False)
class ProcessWorkspace:
    root: Path
    max_bytes: int
    min_free_bytes: int = 0
    max_entries: int = 50_000

    def __post_init__(self):
        if (
            not self.root.is_absolute()
            or type(self.max_bytes) is not int
            or self.max_bytes < 1
            or type(self.min_free_bytes) is not int
            or self.min_free_bytes < 0
            or type(self.max_entries) is not int
            or self.max_entries < 1
        ):
            raise ValueError("Invalid worker workspace")

    def __repr__(self):
        return "ProcessWorkspace(<owned>)"


class WorkspaceLimitError(RuntimeError):
    def __init__(self, kind: str, limit: int, observed: int):
        self.kind, self.limit, self.observed = kind, limit, observed
        super().__init__(f"Worker workspace {kind} limit exceeded")


def inspect_workspace(workspace: ProcessWorkspace) -> int:
    """Run off the loop; include actual SQLite/native scratch, not just outputs."""
    root = workspace.root
    if root.is_symlink() or root.is_junction() or not root.is_dir():
        raise ValueError("Invalid worker workspace")
    pending = [root]
    count = total = 0
    while pending:
        directory = pending.pop()
        try:
            entries = os.scandir(directory)
        except FileNotFoundError:
            if directory == root:
                raise
            continue
        with entries:
            for entry in entries:
                count += 1
                if count > workspace.max_entries:
                    raise WorkspaceLimitError("entries", workspace.max_entries, count)
                try:
                    # Windows DirEntry.stat can reuse enumeration metadata that
                    # does not reflect an open native writer's growing file.
                    info = os.stat(entry.path, follow_symlinks=False)
                except FileNotFoundError:
                    continue  # a worker may release disposable scratch during inspection
                if entry.is_symlink() or entry.is_junction():
                    raise ValueError("Worker workspace contains a link")
                if stat.S_ISDIR(info.st_mode):
                    pending.append(Path(entry.path))
                elif stat.S_ISREG(info.st_mode):
                    total += info.st_size
                    if total > workspace.max_bytes:
                        raise WorkspaceLimitError("disk", workspace.max_bytes, total)
                else:
                    raise ValueError("Worker workspace contains a special file")
    free = shutil.disk_usage(root).free
    if free < workspace.min_free_bytes:
        raise WorkspaceLimitError("free_disk", workspace.min_free_bytes, free)
    return total


def configure_worker_workspace(workspace: ProcessWorkspace) -> None:
    """Only in the dedicated worker, before it can launch native tools.

    Explicit parser databases live here too. SQLITE_TMPDIR covers SQLite's own
    temporary sort files on POSIX; TEMP/TMP cover Windows and native tools. No
    process-global environment/cwd is changed in the FastAPI parent.
    """
    global _worker_temporary_directory
    temporary = workspace.root / ".tmp"
    temporary.mkdir(exist_ok=True, mode=0o700)
    _worker_temporary_directory = temporary
    for key in ("TMPDIR", "TEMP", "TMP", "SQLITE_TMPDIR"):
        os.environ[key] = str(temporary)
    tempfile.tempdir = str(temporary)
    os.chdir(workspace.root)
