# ruff: noqa: F811 -- shared parameterized SQL fixture
"""Upload generation ownership survives a crash without retaining orphan holds."""

from datetime import timedelta
from hashlib import sha256
from uuid import uuid4

import pytest
import pytest_asyncio
from sqlalchemy import select

from app.core.datetime_utils import utc_now
from app.models.content.content_orm import ContentSource, SourceItem
from app.models.content.content_upload_orm import (
    ContentUploadAsset as Asset,
    ContentUploadClaim as Claim,
    ContentUploadSession as Session,
)
from app.models.core.managed_storage_orm import (
    ManagedObject as Object,
    ManagedObjectPublication as Publication,
    ManagedObjectReference as Reference,
)
from app.services.content.upload import file_recovery
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import (
    FilesystemObjectStore,
    ManagedStorage,
    fingerprint,
)
from tests.helpers.managed_storage import fake_s3
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(params=["local", "s3"], loop_scope="function")
async def recovery(library_database, request, tmp_path):
    engine, sessions = library_database
    async with engine.begin() as conn:
        for model in (
            ContentSource,
            SourceItem,
            Asset,
            Claim,
            Session,
            Object,
            Publication,
            Reference,
        ):
            await conn.run_sync(model.__table__.create)
    s3, provider = fake_s3()
    files = ManagedFiles(
        sessions,
        ManagedStorage(
            FilesystemObjectStore(tmp_path / "objects"), s3=s3, default=request.param
        ),
    )
    source = tmp_path / "input"
    source.write_bytes(b"shared bytes independent of private upload outcome")
    try:
        yield files, sessions, provider, source
    finally:
        await files.aclose()


def operation(kind, token, component="source"):
    return f"{kind}-import:upload:{token}:{sha256(component.encode()).hexdigest()}"


async def owner(sessions, *, kind, status, session_status="finalizing", token=None):
    token = token or str(uuid4())
    asset_id, claim_id = str(uuid4()), str(uuid4())
    domain = "reading" if kind in {"epub", "pdf"} else kind
    async with sessions() as db:
        db.add(
            Asset(
                id=asset_id,
                processing_id=token,
                content_kind=domain,
                format=kind,
                media_type="application/octet-stream",
                sha256=sha256(asset_id.encode()).hexdigest(),
                size_bytes=50,
                status=status,
            )
        )
        await db.flush()
        if domain != "reading":
            db.add(
                Claim(
                    id=claim_id,
                    asset_id=asset_id,
                    user_id="alice",
                    original_filename="private",
                    inclusion_pending=status == "indexing",
                )
            )
            await db.flush()
            db.add(
                Session(
                    id=token,
                    user_id="alice",
                    content_kind=domain,
                    input_kind="file",
                    original_name="private",
                    status=session_status,
                    total_size_bytes=50,
                    received_size_bytes=50,
                    file_count=1,
                    claim_id=claim_id,
                    expires_at=utc_now() + timedelta(hours=1),
                )
            )
        await db.commit()
    return asset_id, token


@pytest.mark.asyncio
async def test_keyset_pages_release_terminal_and_stale_generations_only(
    recovery, monkeypatch
):
    files, sessions, _, source = recovery
    monkeypatch.setattr(file_recovery, "_PAGE_SIZE", 3)
    retained, released = set(), set()
    for kind in ("epub", "pdf", "comic", "audiobook"):
        for status in ("indexing", "ready", "failed", "removed"):
            _, token = await owner(sessions, kind=kind, status=status)
            key = operation(kind, token)
            await files.publish(source, operation_key=key)
            (retained if status == "indexing" else released).add(key)
        # A previous generation cannot borrow the new generation's active state.
        asset_id, old = await owner(sessions, kind=kind, status="indexing")
        async with sessions() as db:
            (await db.get(Asset, asset_id)).processing_id = str(uuid4())
            await db.commit()
        stale = operation(kind, old)
        await files.publish(source, operation_key=stale)
        released.add(stale)
    unrelated = "epub-import:operator-import:" + "a" * 64
    malformed = "epub-import:upload:not-a-generation:" + "b" * 64
    for key in (unrelated, malformed):
        await files.publish(source, operation_key=key)
        retained.add(key)
    result = await file_recovery.release_abandoned_upload_preparations(files, sessions)
    assert result.released == len(released)
    assert result.scanned == len(retained | released) - 1
    async with sessions() as db:
        states = dict(
            (
                await db.execute(select(Publication.operation_key, Publication.state))
            ).all()
        )
        assert all(states[key] == "released" for key in released)
        assert all(states[key] == "ready" for key in retained)
        assert set(await db.scalars(select(Object.state))) == {"ready"}
        # Cleanup does not rewrite domain outcomes, grant entries or consume claims.
        assert set(await db.scalars(select(Asset.status))) == {
            "indexing",
            "ready",
            "failed",
            "removed",
        }
    again = await file_recovery.release_abandoned_upload_preparations(files, sessions)
    assert again.released == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "session_status", ["failed", "canceled", "linked", "expired", "receiving"]
)
async def test_nonfinalizing_session_cannot_keep_preparation_alive(
    recovery, session_status
):
    files, sessions, _, source = recovery
    _, token = await owner(
        sessions, kind="audiobook", status="indexing", session_status=session_status
    )
    key = operation("audiobook", token)
    published = await files.publish(source, operation_key=key)
    result = await file_recovery.release_abandoned_upload_preparations(files, sessions)
    assert result.released == 1
    async with sessions() as db:
        assert (await db.get(Publication, key)).state == "released"
        row = await db.get(Object, published.object_id)
        assert row.state == "retired"
        assert row.retire_after > utc_now() + timedelta(days=29)


@pytest.mark.asyncio
async def test_completed_activation_keeps_reference_but_releases_preparation(recovery):
    files, sessions, provider, source = recovery
    _, token = await owner(sessions, kind="epub", status="ready")
    key = operation("epub", token)
    published = await files.publish(source, operation_key=key)
    async with sessions() as db:
        await files.attach(
            db,
            published.object_id,
            owner_kind="content_publication",
            owner_id="active",
            role="source",
        )
        await db.commit()
    before = list(provider.calls)
    assert (
        await file_recovery.release_abandoned_upload_preparations(files, sessions)
    ).released == 1
    assert provider.calls == before  # Domain bookkeeping never reads/deletes bytes.
    assert await files.collect(now=utc_now() + timedelta(days=31)) == 0
    assert await files.read_range(published.object_id, start=0, end=5) == b"shared"


@pytest.mark.asyncio
async def test_abandoned_ambiguous_put_is_retired_not_resurrected(recovery):
    files, sessions, provider, source = recovery
    _, token = await owner(sessions, kind="comic", status="failed")
    key = operation("comic", token)
    object_id, created, intent = await files._reserve(
        key, fingerprint(source), "application/octet-stream"
    )
    assert created
    await files.work.run(files.storage.publish, source, intent)
    before = list(provider.calls)
    assert (
        await file_recovery.release_abandoned_upload_preparations(files, sessions)
    ).released == 1
    assert provider.calls == before
    await files.reconcile(object_id)
    async with sessions() as db:
        assert (await db.get(Publication, key)).state == "failed"
        row = await db.get(Object, object_id)
        assert row.state == "retired" and row.receipt_json is not None
        assert row.retire_after > utc_now() + timedelta(days=29)
        assert (await db.scalar(select(Asset.status))) == "failed"
    assert [call for call in provider.calls if call[0] == "put"] == [
        call for call in before if call[0] == "put"
    ]
