"""One App-owned content runtime; requests never create pools or job registries.

Construction validates configuration without a provider request. Upload recovery
and request admission are enabled by the App only after its database checks. On
all lifespan exits, owned preparation jobs drain before storage clients close.
"""

from __future__ import annotations

import asyncio

from app.config import Settings
from app.core.db import AsyncSessionFactory
from app.services.content.upload.module import (
    ContentUploadModule,
    build_content_upload_module,
)
from app.services.core.configured_managed_files import create_managed_files
from app.services.core.managed_files import ManagedFiles
from app.services.core.storage_work import drain_task


class ContentRuntime:
    def __init__(self, files: ManagedFiles, uploads: ContentUploadModule):
        self.files = files
        self.uploads = uploads
        self._shutdown: asyncio.Task | None = None

    @classmethod
    async def create(
        cls, config: Settings, session_factory: AsyncSessionFactory
    ) -> ContentRuntime:
        files = await create_managed_files(config, session_factory)
        try:
            uploads = await files.work.run(
                build_content_upload_module,
                session_factory,
                config=config,
                managed_files=files,
            )
            return cls(files, uploads)
        except BaseException:
            await drain_task(asyncio.create_task(files.aclose()))
            raise

    async def _stop(self) -> None:
        try:
            await self.uploads.shutdown()
        finally:
            await self.files.aclose()

    async def aclose(self) -> None:
        if self._shutdown is None:
            self._shutdown = asyncio.create_task(self._stop())
        try:
            await asyncio.shield(self._shutdown)
        except asyncio.CancelledError:
            await drain_task(self._shutdown)
            raise
