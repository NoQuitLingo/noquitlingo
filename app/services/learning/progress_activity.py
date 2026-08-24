from datetime import datetime
from typing import Any


def progress_activity_at(progress: Any) -> datetime | None:
    """Return the last user-driven progress time."""

    return getattr(progress, "last_activity_at", None) or getattr(
        progress, "created_at", None
    )
