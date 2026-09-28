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
from app.services.content.ocr.content_ocr_service import ContentOcrService
from app.services.content.ocr.content_ocr_job_service import ContentOcrJobService
from app.services.transcription.job_limiter import BoundedJobLimiter
from app.services.core.managed_files import ManagedFiles
from app.services.core.storage_work import drain_task


class ContentRuntime:
    def __init__(
        self,
        files: ManagedFiles,
        uploads: ContentUploadModule,
        *,
        ocr: ContentOcrService | None = None,
        ocr_jobs: ContentOcrJobService | None = None,
    ):
        self.files = files
        self.uploads = uploads
        self.ocr = ocr
        self.ocr_jobs = ocr_jobs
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
            ocr = ContentOcrService(
                managed_files=files,
                scan_limiter=BoundedJobLimiter(
                    max_concurrent=config.CONTENT_OCR_MAX_CONCURRENT_SCANS,
                    max_queued=config.CONTENT_OCR_MAX_QUEUED_SCANS,
                ),
                scan_queue_timeout_seconds=config.CONTENT_OCR_SCAN_QUEUE_TIMEOUT_SECONDS,
            )
            ocr_jobs = ContentOcrJobService(
                ocr_service=ocr,
                managed_files=files,
                session_factory=session_factory,
                job_limiter=BoundedJobLimiter(
                    max_concurrent=config.CONTENT_OCR_MAX_CONCURRENT_JOBS,
                    max_queued=config.CONTENT_OCR_MAX_QUEUED_JOBS,
                ),
            )
            return cls(files, uploads, ocr=ocr, ocr_jobs=ocr_jobs)
        except BaseException:
            await drain_task(asyncio.create_task(files.aclose()))
            raise

    async def _stop(self) -> None:
        try:
            await self.uploads.shutdown()
        finally:
            try:
                if self.ocr_jobs is not None:
                    await self.ocr_jobs.aclose()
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
