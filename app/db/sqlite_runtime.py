"""SQLite runtime facts shared by the connection policy and frozen release probe."""

from __future__ import annotations

import re


def is_wal_reset_fixed(version: str) -> bool:
    """Accept the upstream fix and only the explicitly fixed backport branches."""
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        return False
    parts = tuple(int(part) for part in version.split("."))
    return (
        parts >= (3, 51, 3)
        or (parts[:2] == (3, 50) and parts[2] >= 7)
        or (parts[:2] == (3, 44) and parts[2] >= 6)
    )
