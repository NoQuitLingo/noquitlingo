from datetime import timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.core.datetime_utils import utc_now
from app.models.content.content_upload_orm import (
    CONTENT_UPLOAD_KINDS,
    ContentUploadAsset,
    ContentUploadClaim,
    ContentUploadSession,
    ContentUploadSessionFile,
)


@pytest.mark.asyncio
async def test_content_upload_asset_and_claim_round_trip(db_session):
    asset = ContentUploadAsset(
        sha256="a" * 64,
        format="epub",
        media_type="application/epub+zip",
        size_bytes=1234,
    )
    db_session.add(asset)
    await db_session.flush()

    claim = ContentUploadClaim(
        asset_id=asset.id,
        user_id="account-1",
        original_filename="private-name.epub",
    )
    db_session.add(claim)
    await db_session.flush()

    stored = await db_session.scalar(
        select(ContentUploadClaim).where(ContentUploadClaim.id == claim.id)
    )

    assert stored is not None
    assert stored.asset_id == asset.id
    assert asset.status == "queued"
    assert asset.content_kind == "reading"
    assert asset.error_retryable is False


@pytest.mark.asyncio
async def test_content_upload_claim_is_unique_per_user_and_asset(db_session):
    asset = ContentUploadAsset(
        sha256="b" * 64,
        format="pdf",
        media_type="application/pdf",
        size_bytes=4321,
    )
    db_session.add(asset)
    await db_session.flush()
    db_session.add(
        ContentUploadClaim(
            asset_id=asset.id,
            user_id="account-1",
            original_filename="first.pdf",
        )
    )
    await db_session.flush()

    nested = await db_session.begin_nested()
    db_session.add(
        ContentUploadClaim(
            asset_id=asset.id,
            user_id="account-1",
            original_filename="second.pdf",
        )
    )
    with pytest.raises(IntegrityError):
        await db_session.flush()
    await nested.rollback()


@pytest.mark.asyncio
async def test_content_upload_session_and_files_round_trip(db_session):
    session = ContentUploadSession(
        user_id="account-1",
        content_kind="audiobook",
        input_kind="folder",
        original_name="Fixture Book",
        total_size_bytes=30,
        received_size_bytes=10,
        file_count=2,
        expires_at=utc_now() + timedelta(hours=12),
    )
    db_session.add(session)
    await db_session.flush()
    first = ContentUploadSessionFile(
        session_id=session.id,
        ordinal=0,
        relative_path="Disc 1/01 Intro.mp3",
        size_bytes=10,
        received_size_bytes=10,
    )
    second = ContentUploadSessionFile(
        session_id=session.id,
        ordinal=1,
        relative_path="Disc 1/02 Story.mp3",
        size_bytes=20,
    )
    db_session.add_all([first, second])
    await db_session.flush()

    stored = await db_session.get(ContentUploadSession, session.id)
    assert stored is not None
    await db_session.refresh(stored, ["files"])

    assert stored.status == "receiving"
    assert stored.content_kind == "audiobook"
    assert stored.received_size_bytes == 10
    assert [item.relative_path for item in stored.files] == [
        "Disc 1/01 Intro.mp3",
        "Disc 1/02 Story.mp3",
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["reading", "audiobook", "comic"])
async def test_explicit_upload_domain_persists_in_asset_and_session(db_session, kind):
    assert kind in CONTENT_UPLOAD_KINDS
    asset = ContentUploadAsset(
        content_kind=kind,
        sha256="c" * 64,
        format="epub" if kind != "audiobook" else "audiobook",
        media_type="application/zip",
        size_bytes=120,
    )
    session = ContentUploadSession(
        user_id="account-1",
        content_kind=kind,
        input_kind="file",
        original_name="private.epub",
        total_size_bytes=120,
        received_size_bytes=7,
        file_count=1,
        expires_at=utc_now() + timedelta(hours=12),
    )
    db_session.add_all([asset, session])
    await db_session.flush()
    await db_session.refresh(asset)
    await db_session.refresh(session)
    assert asset.content_kind == session.content_kind == kind
    assert session.received_size_bytes == 7


@pytest.mark.asyncio
@pytest.mark.parametrize("model", [ContentUploadAsset, ContentUploadSession])
async def test_upload_domain_checks_reject_unknown_kinds(db_session, model):
    nested = await db_session.begin_nested()
    if model is ContentUploadAsset:
        row = model(
            content_kind="unknown",
            sha256="d" * 64,
            format="epub",
            media_type="application/zip",
            size_bytes=120,
        )
    else:
        row = model(
            user_id="account-1",
            content_kind="unknown",
            input_kind="file",
            original_name="book.zip",
            total_size_bytes=120,
            file_count=1,
            expires_at=utc_now() + timedelta(hours=12),
        )
    db_session.add(row)
    with pytest.raises(IntegrityError):
        await db_session.flush()
    await nested.rollback()


@pytest.mark.asyncio
async def test_content_upload_session_file_offsets_are_bounded(db_session):
    session = ContentUploadSession(
        user_id="account-1",
        content_kind="audiobook",
        input_kind="file",
        original_name="book.mp3",
        total_size_bytes=10,
        file_count=1,
        expires_at=utc_now() + timedelta(hours=12),
    )
    db_session.add(session)
    await db_session.flush()

    nested = await db_session.begin_nested()
    db_session.add(
        ContentUploadSessionFile(
            session_id=session.id,
            ordinal=0,
            relative_path="book.mp3",
            size_bytes=10,
            received_size_bytes=11,
        )
    )
    with pytest.raises(IntegrityError):
        await db_session.flush()
    await nested.rollback()
