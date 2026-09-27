"""Separate-process fixture for durable local publication (no external services)."""

import asyncio
import json
from pathlib import Path
import sys

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.pragmas import install_sqlite_pragmas
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import FilesystemObjectStore, ManagedStorage


async def run(root: Path, owner: str):
    url = f"sqlite+aiosqlite:///{(root / 'journal.db').as_posix()}"
    engine = create_async_engine(url, pool_size=1, max_overflow=0)
    install_sqlite_pragmas(engine, database_url=url)
    async with engine.begin() as conn:
        for model in (ManagedObject, ManagedObjectPublication, ManagedObjectReference):
            await conn.run_sync(
                lambda c, model=model: model.__table__.create(c, checkfirst=True)
            )
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    files = ManagedFiles(
        sessions, ManagedStorage(FilesystemObjectStore(root / "objects"))
    )
    source = root / "intake"
    source.write_bytes(b"durable synthetic bytes")
    try:
        result = await files.publish(source, operation_key=f"upload-{owner}")
        async with sessions() as db:
            await files.attach(
                db,
                result.object_id,
                owner_kind="content_publication",
                owner_id=owner,
                role="source",
            )
            await files.release_publication(db, f"upload-{owner}")
            if owner == "b":
                await files.detach(
                    db,
                    result.object_id,
                    owner_kind="content_publication",
                    owner_id="a",
                    role="source",
                )
            await db.commit()
        source.unlink()
        payload = await files.read_range(
            result.object_id, start=0, end=result.receipt.size_bytes - 1
        )
        async with sessions() as db:
            objects = list((await db.scalars(select(ManagedObject.id))).all())
            owners = list(
                (await db.scalars(select(ManagedObjectReference.owner_id))).all()
            )
        print(
            json.dumps(
                {
                    "object_id": result.object_id,
                    "objects": len(objects),
                    "owners": owners,
                    "bytes_correct": payload == b"durable synthetic bytes",
                }
            )
        )
    finally:
        source.unlink(missing_ok=True)
        await files.aclose()
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(run(Path(sys.argv[1]), sys.argv[2]))
