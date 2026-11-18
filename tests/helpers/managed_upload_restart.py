"""Owned process fixture: crash after real local PUT, then resume one EPUB intake."""

import asyncio
from io import BytesIO
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import Settings
from app.core.db import Base
from app.db.pragmas import install_sqlite_pragmas
from app.models.content.content_upload_orm import ContentUploadAsset, ContentUploadClaim
from app.models.core.managed_storage_orm import ManagedObject, ManagedObjectPublication
from app.services.content.runtime import ContentRuntime
from tests.test_epub_import_builder import image_book


async def run(root: Path, phase: str):
    url = f"sqlite+aiosqlite:///{(root / 'journal.db').as_posix()}"
    engine = create_async_engine(url, pool_size=1, max_overflow=0)
    install_sqlite_pragmas(engine, database_url=url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    runtime = await ContentRuntime.create(
        Settings(
            _env_file=None,
            CONTENT_ROOT=str(root / "content"),
            CONTENT_STORAGE_BACKEND="local",
            CONTENT_STORAGE_WORK_BYTES=4 * 1024**3,
            CONTENT_STORAGE_MIN_FREE_BYTES=0,
            CONTENT_UPLOAD_MIN_FREE_BYTES=0,
            AWS_ACCESS_KEY_ID="",
            AWS_SECRET_ACCESS_KEY="",
            AWS_BUCKET_NAME="",
        ),
        sessions,
    )
    # Explicitly drive the first generation rather than race an auto-scheduled job.
    runtime.uploads._schedule_background = phase != "crash"
    try:
        if phase == "crash":
            source, _ = image_book(root / "synthetic.epub")
            original = runtime.files.storage.publish

            def interrupted(*args, **kwargs):
                receipt = original(*args, **kwargs)
                (root / "interrupted-key").write_text(receipt.key, encoding="utf-8")
                # Process death deliberately bypasses Python finally/receipt save.
                # Parser/native descendants have already drained before this PUT.
                os._exit(87)

            runtime.files.storage.publish = interrupted
            accepted = await runtime.uploads.accept(
                user_id="alice",
                upload=SimpleNamespace(
                    filename="synthetic.epub", file=BytesIO(source.read_bytes())
                ),
            )
            await runtime.uploads._process_asset(accepted.asset_id)
            raise AssertionError("injected process crash did not execute")

        before = None
        async with sessions() as db:
            row = (await db.scalars(select(ManagedObject))).one()
            assert row.state == "pending" and row.receipt_json is None
            before = row.id
            claim_id = await db.scalar(select(ContentUploadClaim.id))
            asset_id = await db.scalar(select(ContentUploadAsset.id))
        put_keys = []
        original = runtime.files.storage.publish

        def observed(*args, **kwargs):
            receipt = original(*args, **kwargs)
            put_keys.append(receipt.key)
            return receipt

        runtime.files.storage.publish = observed
        assert await runtime.recover() == 1
        # Await the actual registered owner, without polling product state.
        tasks = tuple(runtime.uploads._tasks._tasks.values())
        assert tasks
        await asyncio.gather(*tasks)
        ready = await runtime.uploads.get(user_id="alice", upload_id=claim_id)
        assert ready.status == "ready", ready.error
        assert ready.asset_id == asset_id
        async with sessions() as db:
            row = await db.get(ManagedObject, before)
            assert row.state == "ready"
            assert row.receipt_json is not None
            assert row.receipt_json["key"] == (root / "interrupted-key").read_text(
                encoding="utf-8"
            )
            assert row.receipt_json["key"] not in put_keys
            assert set(await db.scalars(select(ManagedObjectPublication.state))) == {
                "released"
            }
        print(json.dumps({"ready": True, "same_asset": True, "repeated_put": False}))
    finally:
        await runtime.aclose()
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(run(Path(sys.argv[1]), sys.argv[2]))
