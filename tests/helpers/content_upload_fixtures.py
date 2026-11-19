from __future__ import annotations

import asyncio
from dataclasses import dataclass
from io import BytesIO
from types import SimpleNamespace

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import settings
from app.core.db import Base
from app.models.content.content_upload_schemas import ContentUploadResponse
from app.services.content.core.resource_paths import ContentResourcePaths
from app.services.content.upload.module import (
    ContentUploadAdmission,
    ContentUploadModule,
    ContentUploadTaskRegistry,
)
from app.services.content.upload.store import FilesystemContentUploadStore


@dataclass
class ContentUploadTestRuntime:
    engine: object
    session_factory: async_sessionmaker
    store: FilesystemContentUploadStore
    config: object

    async def close(self) -> None:
        await self.engine.dispose()

    def module(self, **overrides) -> ContentUploadModule:
        return ContentUploadModule(
            session_factory=self.session_factory,
            store=self.store,
            config=self.config,
            admission=ContentUploadAdmission(
                max_active_per_user=1,
                max_active_global=2,
                starts_per_hour=100,
            ),
            task_registry=ContentUploadTaskRegistry(),
            **overrides,
        )


async def create_content_upload_runtime(
    tmp_path, *, pool_timeout: float = 0.25
) -> ContentUploadTestRuntime:
    database_path = tmp_path / "content-uploads.db"
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{database_path.as_posix()}",
        pool_size=1,
        max_overflow=0,
        pool_timeout=pool_timeout,
    )
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    session_factory = async_sessionmaker(
        engine,
        expire_on_commit=False,
        autoflush=False,
    )
    store = FilesystemContentUploadStore(
        ContentResourcePaths.from_root(tmp_path / "content")
    )
    config = settings.model_copy(
        update={
            "CONTENT_UPLOADS_ENABLED": True,
            "CONTENT_UPLOAD_MAX_BYTES": 1024 * 1024,
            "CONTENT_UPLOAD_MAX_ACTIVE_PER_USER": 1,
            "CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL": 2,
            "CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR": 100,
            "CONTENT_UPLOAD_MIN_FREE_BYTES": 0,
            "CONTENT_UPLOAD_STALE_PART_SECONDS": 60,
        }
    )
    return ContentUploadTestRuntime(
        engine=engine,
        session_factory=session_factory,
        store=store,
        config=config,
    )


def memory_upload(filename: str, payload: bytes):
    return SimpleNamespace(filename=filename, file=BytesIO(payload))


async def wait_for_upload_status(
    module: ContentUploadModule,
    *,
    user_id: str,
    upload_id: str,
    expected: set[str],
    timeout: float = 2.0,
) -> ContentUploadResponse:
    deadline = asyncio.get_running_loop().time() + timeout
    while True:
        result = await module.get(user_id=user_id, upload_id=upload_id)
        if result.status in expected:
            return result
        if asyncio.get_running_loop().time() >= deadline:
            raise AssertionError(
                f"upload {upload_id} did not reach {sorted(expected)}; "
                f"last status was {result.status}"
            )
        await asyncio.sleep(0.01)
