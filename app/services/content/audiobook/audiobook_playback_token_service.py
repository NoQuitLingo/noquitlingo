"""Short-lived, resource-scoped tokens for managed audiobook media requests."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Literal

import jwt

from app.config import settings

AUDIOBOOK_PLAYBACK_TOKEN_TYPE = "audiobook_playback"
RSS_AUDIOBOOK_PLAYBACK_TOKEN_TYPE = "audiobook_rss_playback"
AudiobookMediaPurpose = Literal["audio", "cover"]


class RssAudiobookPlaybackClaims(tuple):
    """Typed lightweight claims without introducing another token DTO."""

    __slots__ = ()

    @property
    def user_id(self) -> str:
        return self[0]

    @property
    def media_revision(self) -> str:
        return self[1]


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


def create_rss_audiobook_playback_token(
    *,
    user_id: str,
    book_id: str,
    track_id: str,
    media_revision: str,
    expires_delta: timedelta | None = None,
) -> tuple[str, datetime]:
    expires_at = datetime.now(timezone.utc) + (
        expires_delta
        or timedelta(minutes=settings.AUDIOBOOK_PLAYBACK_TOKEN_EXPIRE_MINUTES)
    )
    token = jwt.encode(
        {
            "type": RSS_AUDIOBOOK_PLAYBACK_TOKEN_TYPE,
            "user_id": str(user_id),
            "book_id": str(book_id),
            "track_id": str(track_id),
            "media_revision": str(media_revision),
            "exp": expires_at,
        },
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )
    return token, expires_at


def verify_rss_audiobook_playback_token(
    token: str,
    *,
    book_id: str,
    track_id: str,
) -> RssAudiobookPlaybackClaims | None:
    if not token:
        return None
    try:
        payload = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
        )
        if payload.get("type") != RSS_AUDIOBOOK_PLAYBACK_TOKEN_TYPE:
            return None
        if payload.get("book_id") != str(book_id):
            return None
        if payload.get("track_id") != str(track_id):
            return None
        user_id = str(payload["user_id"])
        revision = str(payload["media_revision"])
        if not user_id or not revision:
            return None
        return RssAudiobookPlaybackClaims((user_id, revision))
    except (TypeError, ValueError, KeyError, jwt.InvalidTokenError):
        return None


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
