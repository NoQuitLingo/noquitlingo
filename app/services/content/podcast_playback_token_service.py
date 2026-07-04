"""Scoped tokens for native podcast proxy playback URLs."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Optional, Tuple

import jwt

from app.config import settings

logger = logging.getLogger(__name__)

PODCAST_PLAYBACK_TOKEN_TYPE = "podcast_playback"


def create_podcast_playback_token(
    *,
    user_id: str | int,
    episode_id: int,
    expires_delta: Optional[timedelta] = None,
) -> Tuple[str, datetime]:
    expire = datetime.now(timezone.utc) + (
        expires_delta
        or timedelta(minutes=settings.PODCAST_PLAYBACK_TOKEN_EXPIRE_MINUTES)
    )
    payload = {
        "sub": str(user_id),
        "episode_id": int(episode_id),
        "type": PODCAST_PLAYBACK_TOKEN_TYPE,
        "exp": expire,
    }
    token = jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM)
    return token, expire


def verify_podcast_playback_token(token: str, *, episode_id: int) -> Optional[str]:
    if not token:
        return None
    try:
        payload = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
        )
        if payload.get("type") != PODCAST_PLAYBACK_TOKEN_TYPE:
            return None
        if int(payload.get("episode_id")) != int(episode_id):
            return None
        subject = payload.get("sub")
        if not isinstance(subject, str) or not subject.strip():
            return None
        return subject.strip()
    except (TypeError, ValueError, KeyError, jwt.InvalidTokenError) as exc:
        logger.debug("Podcast playback token verification failed: %s", exc)
        return None
