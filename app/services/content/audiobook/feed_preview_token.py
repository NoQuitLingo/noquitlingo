"""Short-lived proof that a subscription confirms an observed feed revision."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta
from typing import Any

import jwt

from app.config import settings
from app.core.datetime_utils import utc_now

_PREVIEW_TOKEN_TYPE = "audiobook_feed_preview"
_COVER_TOKEN_TYPE = "audiobook_feed_preview_cover"


@dataclass(frozen=True, slots=True)
class AcceptedFeedPreview:
    request_identity: str
    final_identity: str
    revision: str


def create_feed_preview_token(
    *, request_identity: str, final_identity: str, revision: str
) -> str:
    return jwt.encode(
        {
            "type": _PREVIEW_TOKEN_TYPE,
            "request_identity": request_identity,
            "final_identity": final_identity,
            "revision": revision,
            "exp": utc_now() + timedelta(minutes=15),
        },
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )


def verify_feed_preview_token(token: str) -> AcceptedFeedPreview | None:
    try:
        payload: dict[str, Any] = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
        )
        if payload.get("type") != _PREVIEW_TOKEN_TYPE:
            return None
        request_identity = str(payload["request_identity"])
        final_identity = str(payload["final_identity"])
        revision = str(payload["revision"])
        if not request_identity or not final_identity or len(revision) != 64:
            return None
        return AcceptedFeedPreview(request_identity, final_identity, revision)
    except (KeyError, TypeError, ValueError, jwt.InvalidTokenError):
        return None


def create_feed_preview_cover_token(cover_url: str) -> str:
    return jwt.encode(
        {
            "type": _COVER_TOKEN_TYPE,
            "cover_url": cover_url,
            "exp": utc_now() + timedelta(minutes=15),
        },
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )


def verify_feed_preview_cover_token(token: str) -> str | None:
    try:
        payload: dict[str, Any] = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
        )
        if payload.get("type") != _COVER_TOKEN_TYPE:
            return None
        cover_url = payload.get("cover_url")
        return cover_url if isinstance(cover_url, str) and cover_url else None
    except (TypeError, ValueError, jwt.InvalidTokenError):
        return None
