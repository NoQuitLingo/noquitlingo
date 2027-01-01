# ruff: noqa: F811 -- shared parameterized database fixture.
"""Independent upload owners sharing one real database and staging area."""

import asyncio
from datetime import timedelta

import pytest
import pytest_asyncio
from sqlalchemy import select

from app.config import Settings
from app.core.datetime_utils import utc_now
from app.db.content_upload_limits_v1 import (
    downgrade_upload_limits,
    upgrade_upload_limits,
)
from app.models.content.content_orm import ContentSource, SourceItem
from app.models.content.content_upload_orm import (
    ContentUploadAsset,
    ContentUploadClaim,
    ContentUploadSession,
    ContentUploadSessionFile,
)
from app.models.content.content_upload_schemas import ContentUploadSessionCreate
from app.services.content.core.resource_paths import ContentResourcePaths
from app.services.content.upload.module import (
    ContentUploadModule,
    ContentUploadModuleError,
)
from app.services.content.upload.store import FilesystemContentUploadStore
from app.services.policy.contract import Policies, UploadLimits
from tests.helpers.content_upload_fixtures import memory_upload
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = pytest.mark.integration


class Limits:
    def upload_limits(self, *, actor_id, content_kind):
        return UploadLimits(
            max_per_month=0 if content_kind == "comic" else 1, max_bytes=5
        )


def package(size=5, kind="audiobook"):
    name = "album.mp3" if kind == "audiobook" else "issue.cbz"
    return ContentUploadSessionCreate.model_validate(
        {
            "content_kind": kind,
            "input_kind": "file",
            "name": name,
            "files": [{"relative_path": name, "size_bytes": size}],
        }
    )


@pytest_asyncio.fixture(loop_scope="function")
async def owners(library_database, tmp_path):
    engine, sessions = library_database
    async with engine.begin() as conn:
        for model in (
            ContentSource,
            SourceItem,
            ContentUploadAsset,
            ContentUploadClaim,
            ContentUploadSession,
            ContentUploadSessionFile,
        ):
            await conn.run_sync(model.__table__.create)
    config = Settings(_env_file=None, CONTENT_UPLOAD_MIN_FREE_BYTES=0)
    store = FilesystemContentUploadStore(
        ContentResourcePaths.from_root(tmp_path / "content")
    )
    workers = [
        ContentUploadModule(
            session_factory=sessions,
            store=store,
            config=config,
            schedule_background=False,
            policies=Policies(uploads=Limits()),
        )
        for _ in range(2)
    ]
    try:
        yield workers
    finally:
        await asyncio.gather(*(module.shutdown() for module in workers))


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["reading", "audiobook"])
async def test_last_slot_is_atomic_across_workers_and_scoped_to_actor_and_kind(
    owners, kind
):
    async def submit(worker, user, data):
        if kind == "reading":
            return await worker.accept(
                user_id=user, upload=memory_upload("book.pdf", data)
            )
        return await worker.create_session(user_id=user, request=package())

    results = await asyncio.gather(
        submit(owners[0], "alice", b"first"),
        submit(owners[1], "alice", b"other"),
        return_exceptions=True,
    )
    assert [
        result.code
        for result in results
        if isinstance(result, ContentUploadModuleError)
    ] == ["content_upload.monthly_limit"]
    assert sum(not isinstance(result, BaseException) for result in results) == 1
    await submit(owners[0], "bob", b"first")
    if kind == "reading":
        await owners[1].create_session(user_id="alice", request=package())
    else:
        await owners[1].accept(
            user_id="alice", upload=memory_upload("book.pdf", b"first")
        )


@pytest.mark.asyncio
async def test_session_holds_release_on_cancel_expiry_and_invalid_package(
    owners, library_database
):
    _, sessions = library_database
    first, second = owners
    with pytest.raises(
        ContentUploadModuleError, match="content_upload.disabled"
    ) as disabled:
        await first.create_session(user_id="alice", request=package(kind="comic"))
    assert disabled.value.status_code == 403
    with pytest.raises(ContentUploadModuleError, match="content_upload.too_large"):
        await first.create_session(user_id="alice", request=package(size=6))
    canceled = await first.create_session(user_id="alice", request=package())
    await second.cancel_session(user_id="alice", session_id=canceled.session_id)
    stale = await second.create_session(user_id="alice", request=package())
    async with sessions() as db:
        row = await db.get(ContentUploadSession, stale.session_id)
        row.expires_at = utc_now() - timedelta(seconds=1)
        await db.commit()
    invalid = await first.create_session(user_id="alice", request=package())
    await first.append_session_chunk(
        user_id="alice",
        session_id=invalid.session_id,
        file_id=invalid.files[0].file_id,
        offset=0,
        payload=b"wrong",
    )
    await first.complete_session(user_id="alice", session_id=invalid.session_id)
    with pytest.raises(ContentUploadModuleError, match="content_upload.monthly_limit"):
        await second.create_session(user_id="alice", request=package())
    await second._finalize_session(invalid.session_id)
    failed = await first.get_session(user_id="alice", session_id=invalid.session_id)
    assert failed.status == "failed"
    await first.create_session(user_id="alice", request=package())


@pytest.mark.asyncio
async def test_additive_migration_preserves_history_and_guards_recorded_usage(
    owners, library_database
):
    engine, sessions = library_database
    module = owners[0]
    async with engine.begin() as conn:
        await conn.run_sync(downgrade_upload_limits)
        await conn.execute(
            ContentUploadSession.__table__.insert().values(
                id="old",
                user_id="alice",
                content_kind="audiobook",
                input_kind="file",
                original_name="old.mp3",
                total_size_bytes=3,
                file_count=1,
                status="failed",
                expires_at=utc_now(),
            )
        )
        await conn.run_sync(upgrade_upload_limits)
    await module.create_session(user_id="alice", request=package())
    async with sessions() as db:
        rows = (
            await db.scalars(
                select(ContentUploadSession).order_by(ContentUploadSession.status)
            )
        ).all()
        assert rows[0].id == "old" and rows[0].quota_month is None
        assert rows[1].quota_max_bytes == 5
    with pytest.raises(RuntimeError, match="Cannot discard"):
        async with engine.begin() as conn:
            await conn.run_sync(downgrade_upload_limits)
