"""Short-lived, resource-scoped tokens for managed audiobook media requests."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Literal

import jwt
import re

from app.config import settings

AUDIOBOOK_PLAYBACK_TOKEN_TYPE = "audiobook_playback_v2"
RSS_AUDIOBOOK_PLAYBACK_TOKEN_TYPE = "audiobook_rss_playback"
AudiobookMediaPurpose = Literal["audio", "cover"]


@dataclass(frozen=True)
class AudiobookPlaybackClaims:
    user_id: str
    package_revision: str | None = None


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
    user_id: str,
    book_id: str,
    purpose: AudiobookMediaPurpose,
    track_index: int | None = None,
    package_revision: str | None = None,
    expires_delta: timedelta | None = None,
) -> tuple[str, datetime]:
    expires_at = datetime.now(timezone.utc) + (
        expires_delta
        or timedelta(minutes=settings.AUDIOBOOK_PLAYBACK_TOKEN_EXPIRE_MINUTES)
    )
    if not isinstance(user_id, str) or not user_id.strip():
        raise ValueError("Audiobook token requires an account")
    payload = {
        "user_id": user_id,
        "book_id": str(book_id),
        "purpose": purpose,
        "type": AUDIOBOOK_PLAYBACK_TOKEN_TYPE,
        "exp": expires_at,
    }
    if purpose == "audio":
        payload["track"] = max(0, int(track_index or 0))
    if package_revision is not None:
        if not isinstance(package_revision, str) or not re.fullmatch(
            r"[0-9a-f]{64}", package_revision
        ):
            raise ValueError("Audiobook token requires an exact package revision")
        payload["package_revision"] = package_revision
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
) -> AudiobookPlaybackClaims | None:
    if not token:
        return None
    try:
        payload = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
            options={"require": ["exp", "user_id", "book_id", "purpose", "type"]},
        )
        if payload.get("type") != AUDIOBOOK_PLAYBACK_TOKEN_TYPE:
            return None
        if payload.get("book_id") != str(book_id):
            return None
        if purpose not in {"audio", "cover"} or payload.get("purpose") != purpose:
            return None
        if purpose == "audio" and (
            type(payload.get("track")) is not int
            or payload["track"] != max(0, int(track_index or 0))
        ):
            return None
        user_id = payload["user_id"]
        if not isinstance(user_id, str) or not user_id.strip():
            return None
        revision = payload.get("package_revision")
        if "package_revision" in payload and (
            not isinstance(revision, str) or not re.fullmatch(r"[0-9a-f]{64}", revision)
        ):
            return None
        # Absence is only syntactic legacy compatibility. The reader must reject
        # such grants whenever the admitted record has managed-storage evidence.
        return AudiobookPlaybackClaims(user_id=user_id, package_revision=revision)
    except (TypeError, ValueError, KeyError, jwt.InvalidTokenError):
        return None
