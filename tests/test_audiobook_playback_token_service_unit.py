from datetime import timedelta

import jwt
import pytest

from app.config import settings
from app.services.content.audiobook.audiobook_playback_token_service import (
    create_audiobook_playback_token,
    verify_audiobook_playback_token,
)


def test_audiobook_media_token_binds_account_and_resource():
    book_id = "managed-12345678-1234-4567-89ab-123456789abc"
    token, _expires_at = create_audiobook_playback_token(
        user_id="owner",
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
    assert payload["user_id"] == "owner"
    claims = verify_audiobook_playback_token(
        token,
        book_id=book_id,
        purpose="audio",
        track_index=2,
    )
    assert claims.user_id == "owner"
    assert claims.package_revision is None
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


@pytest.mark.parametrize("missing", ["user_id", "exp"])
def test_audiobook_media_token_rejects_legacy_or_incomplete_grants(missing):
    token, _ = create_audiobook_playback_token(
        user_id="owner", book_id="book", purpose="audio"
    )
    payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    del payload[missing]
    incomplete = jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM)
    assert (
        verify_audiobook_playback_token(incomplete, book_id="book", purpose="audio")
        is None
    )
    payload["type"] = "audiobook_playback"
    legacy = jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM)
    assert (
        verify_audiobook_playback_token(legacy, book_id="book", purpose="audio") is None
    )


@pytest.mark.parametrize("purpose", ["audio", "cover"])
def test_managed_audiobook_token_retains_exact_package_revision(purpose):
    token, _ = create_audiobook_playback_token(
        user_id="owner",
        book_id="book",
        purpose=purpose,
        package_revision="a" * 64,
    )
    claims = verify_audiobook_playback_token(token, book_id="book", purpose=purpose)
    assert claims.user_id == "owner" and claims.package_revision == "a" * 64


@pytest.mark.parametrize(
    "revision", [None, "", "sha256:" + "a" * 64, "A" * 64, 123, ["a" * 64]]
)
def test_managed_audiobook_token_rejects_malformed_revision_claim(revision):
    token, _ = create_audiobook_playback_token(
        user_id="owner", book_id="book", purpose="audio"
    )
    payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
    payload["package_revision"] = revision
    malformed = jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM)
    assert (
        verify_audiobook_playback_token(malformed, book_id="book", purpose="audio")
        is None
    )
    if revision is not None:
        with pytest.raises(ValueError):
            create_audiobook_playback_token(
                user_id="owner",
                book_id="book",
                purpose="audio",
                package_revision=revision,
            )


def test_audiobook_media_token_rejects_expired_token():
    token, _expires_at = create_audiobook_playback_token(
        user_id="owner",
        book_id="managed-12345678-1234-4567-89ab-123456789abc",
        purpose="cover",
        expires_delta=timedelta(seconds=-1),
    )

    assert not verify_audiobook_playback_token(
        token,
        book_id="managed-12345678-1234-4567-89ab-123456789abc",
        purpose="cover",
    )
