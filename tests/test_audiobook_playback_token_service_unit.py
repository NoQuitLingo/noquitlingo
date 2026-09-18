from datetime import timedelta

import jwt

from app.config import settings
from app.services.content.audiobook.audiobook_playback_token_service import (
    create_audiobook_playback_token,
    verify_audiobook_playback_token,
)


def test_audiobook_media_token_is_resource_scoped_without_user_identity():
    book_id = "managed-12345678-1234-4567-89ab-123456789abc"
    token, _expires_at = create_audiobook_playback_token(
        book_id=book_id,
        purpose="audio",
        track_index=2,
    )

    payload = jwt.decode(
        token,
        settings.SECRET_KEY,
        algorithms=[settings.ALGORITHM],
    )
    assert "sub" not in payload
    assert "user_id" not in payload
    assert verify_audiobook_playback_token(
        token,
        book_id=book_id,
        purpose="audio",
        track_index=2,
    )
    assert not verify_audiobook_playback_token(
        token,
        book_id=book_id,
        purpose="audio",
        track_index=1,
    )
    assert not verify_audiobook_playback_token(
        token,
        book_id=book_id,
        purpose="cover",
    )


def test_audiobook_media_token_rejects_expired_token():
    token, _expires_at = create_audiobook_playback_token(
        book_id="managed-12345678-1234-4567-89ab-123456789abc",
        purpose="cover",
        expires_delta=timedelta(seconds=-1),
    )

    assert not verify_audiobook_playback_token(
        token,
        book_id="managed-12345678-1234-4567-89ab-123456789abc",
        purpose="cover",
    )
