"""Short-lived, resource-scoped tokens for managed audiobook media requests."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Literal

import jwt

from app.config import settings

AUDIOBOOK_PLAYBACK_TOKEN_TYPE = "audiobook_playback"
AudiobookMediaPurpose = Literal["audio", "cover"]


def create_audiobook_playback_token(
    *,
    book_id: str,
    purpose: AudiobookMediaPurpose,
    track_index: int | None = None,
    expires_delta: timedelta | None = None,
) -> tuple[str, datetime]:
    expires_at = datetime.now(timezone.utc) + (
        expires_delta
        or timedelta(minutes=settings.AUDIOBOOK_PLAYBACK_TOKEN_EXPIRE_MINUTES)
    )
    payload = {
        "book_id": str(book_id),
        "purpose": purpose,
        "type": AUDIOBOOK_PLAYBACK_TOKEN_TYPE,
        "exp": expires_at,
    }
    if purpose == "audio":
        payload["track"] = max(0, int(track_index or 0))
    token = jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM)
    return token, expires_at


def verify_audiobook_playback_token(
    token: str,
    *,
    book_id: str,
    purpose: AudiobookMediaPurpose,
    track_index: int | None = None,
) -> bool:
    if not token:
        return False
    try:
        payload = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
        )
        if payload.get("type") != AUDIOBOOK_PLAYBACK_TOKEN_TYPE:
            return False
        if payload.get("book_id") != str(book_id):
            return False
        if payload.get("purpose") != purpose:
            return False
        if purpose == "audio" and int(payload.get("track")) != max(
            0, int(track_index or 0)
        ):
            return False
        return True
    except (TypeError, ValueError, KeyError, jwt.InvalidTokenError):
        return False
