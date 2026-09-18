import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.models.content.content_upload_orm import (
    ContentUploadAsset,
    ContentUploadClaim,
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
