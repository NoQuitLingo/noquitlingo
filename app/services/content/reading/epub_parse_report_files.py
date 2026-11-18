"""Bounded diagnostic handoff inside a caller-owned native job workspace."""

from contextlib import asynccontextmanager
import json
from pathlib import Path

from app.services.core.managed_storage import StorageError

PARSE_REPORT_NAME = "parse-report.json"
MAX_PARSE_REPORT_BYTES = 64 * 1024 * 1024


def _report_size(path):
    if not path.exists():
        return 0
    size = path.stat().st_size
    if not 0 < size <= MAX_PARSE_REPORT_BYTES:
        raise StorageError("storage.integrity_failed")
    return size


def _read_report(path, size):
    with path.open("rb") as source:
        encoded = source.read(size + 1)
    if len(encoded) != size:
        raise StorageError("storage.integrity_failed")
    report = json.loads(encoded)
    if not isinstance(report, dict):
        raise StorageError("storage.integrity_failed")
    return report


@asynccontextmanager
async def prepared_parse_report(files, workspace_root):
    """Read after worker drain, before SQL; release the decode charge after use."""
    path = Path(workspace_root) / PARSE_REPORT_NAME
    size = await files.work.run(_report_size, path)
    if not size:
        yield None
        return
    with files.read_cache.reserve(32 * size + 256 * 1024):
        report = await files.work.run(_read_report, path, size)
        try:
            yield report
        finally:
            report = None


@asynccontextmanager
async def capture_failed_parse_report(files, workspace_root, on_failure):
    try:
        yield
    except Exception:
        if on_failure is not None:
            async with prepared_parse_report(files, workspace_root) as report:
                if report is not None:
                    await on_failure(report)
        raise
