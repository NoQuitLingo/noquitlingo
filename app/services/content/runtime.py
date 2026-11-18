"""One App-owned content runtime; requests never create pools or job registries.

Construction validates configuration without a provider request. Upload recovery
and request admission are enabled by the App only after its database checks. On
all lifespan exits, owned preparation jobs drain before storage clients close.
"""

from __future__ import annotations

import asyncio
import logging

from app.config import Settings
from app.core.db import AsyncSessionFactory
from app.services.content.upload.module import (
    ContentUploadModule,
    build_content_upload_module,
)
from app.services.core.configured_managed_files import create_managed_files
from app.services.content.core.content_delivery import ContentDelivery
from app.services.content.index.managed_rebuild import ManagedRebuilds
from app.services.content.index.content_index_service import ContentIndexService
from app.services.content.ocr.content_ocr_service import ContentOcrService
from app.services.content.ocr.content_ocr_job_service import ContentOcrJobService
from app.services.transcription.job_limiter import (
    BoundedJobLimiter,
    transcription_job_limiter,
)
from app.services.content.audiobook.managed_transcription import (
    ManagedAudiobookTranscription,
)
from app.services.content.audiobook.rss_transcription import RssAudiobookTranscription
from app.services.content.audiobook.transcript_recovery import recover_transcript_work
from app.services.core.managed_files import ManagedFiles
from app.services.core.account_deletion import AccountDeletions
from app.services.core.managed_user_avatar import ManagedUserAvatars
from app.services.ai_tools.image_generation import ImageGenerationService
from app.services.learning.managed_podcast_review_assets import (
    ManagedPodcastReviewAssets,
)
from app.services.core.managed_storage import StorageError
from app.services.core.observability import log_event
from app.services.core.storage_work import drain_task
from app.services.core.deployment_runtime import current as current_deployment

logger = logging.getLogger(__name__)
_MAINTENANCE_SECONDS = 3600


class ContentRuntime:
    def __init__(
        self,
        files: ManagedFiles,
        uploads: ContentUploadModule,
        *,
        ocr: ContentOcrService | None = None,
        ocr_jobs: ContentOcrJobService | None = None,
        audiobook_transcription: ManagedAudiobookTranscription | None = None,
        rss_audiobook_transcription: RssAudiobookTranscription | None = None,
        avatars: ManagedUserAvatars | None = None,
        podcast_review_assets: ManagedPodcastReviewAssets | None = None,
        generated_images: ImageGenerationService | None = None,
        delivery: ContentDelivery | None = None,
        rebuilds: ManagedRebuilds | None = None,
        content_index: ContentIndexService | None = None,
        session_factory: AsyncSessionFactory | None = None,
    ):
        self.files = files
        self.uploads = uploads
        self.ocr = ocr
        self.ocr_jobs = ocr_jobs
        self.audiobook_transcription = audiobook_transcription
        self.rss_audiobook_transcription = rss_audiobook_transcription
        self.avatars = avatars
        self.podcast_review_assets = podcast_review_assets
        self.generated_images = generated_images
        self.delivery = delivery
        self.rebuilds = rebuilds
        self.content_index = content_index
        self.account_deletions = (
            AccountDeletions(session_factory) if session_factory is not None else None
        )
        self._sessions = session_factory
        self._shutdown: asyncio.Task | None = None
        self._recovery: asyncio.Task | None = None
        self._maintenance: asyncio.Task | None = None
        self._stopping = asyncio.Event()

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
                    deployment_name="content-ocr-scan",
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
                    deployment_name="content-ocr-job",
                    max_concurrent=config.CONTENT_OCR_MAX_CONCURRENT_JOBS,
                    max_queued=config.CONTENT_OCR_MAX_QUEUED_JOBS,
                ),
            )
            audiobook_transcription = ManagedAudiobookTranscription(
                files, session_factory, transcription_job_limiter
            )
            rebuilds = ManagedRebuilds(files, session_factory, config)
            return cls(
                files,
                uploads,
                ocr=ocr,
                ocr_jobs=ocr_jobs,
                audiobook_transcription=audiobook_transcription,
                rss_audiobook_transcription=RssAudiobookTranscription(
                    files, session_factory, transcription_job_limiter
                ),
                avatars=ManagedUserAvatars(files, session_factory),
                podcast_review_assets=ManagedPodcastReviewAssets(
                    files, session_factory
                ),
                generated_images=ImageGenerationService(files, session_factory, config),
                delivery=ContentDelivery(files, session_factory, config),
                rebuilds=rebuilds,
                content_index=ContentIndexService(session_factory, rebuilds, config),
                session_factory=session_factory,
            )
        except BaseException:
            await drain_task(asyncio.create_task(files.aclose()))
            raise

    async def recover(self) -> int:
        """After DB/schema checks, reconcile bytes before resuming domain jobs.

        Construction stays provider-free. Only one startup pass can run, and the
        App exposes uploads only after it returns. A provider failure is isolated
        to its journal record; no failed domain operation is resurrected here.
        """
        if self._shutdown is not None:
            raise StorageError("storage.closed")
        if self._recovery is None:
            self._recovery = asyncio.create_task(self._recover())
        try:
            return await asyncio.shield(self._recovery)
        except asyncio.CancelledError:
            await drain_task(self._recovery)
            raise

    async def _recover(self) -> int:
        if self.account_deletions is not None:
            await self.account_deletions.recover()
        if self.rebuilds is not None:
            await self.rebuilds.recover()
        if self._sessions is not None:
            transcripts = await recover_transcript_work(
                self._sessions, should_stop=self._stopping.is_set
            )
            log_event(
                logger,
                "content.transcripts.startup_reconciled",
                fields={
                    "interrupted_count": transcripts.interrupted_jobs,
                    "scanned_count": transcripts.scanned_parts,
                    "removed_count": transcripts.removed_parts,
                },
            )
        if self.avatars is not None:
            await self.avatars.recover()
        if self.podcast_review_assets is not None:
            await self.podcast_review_assets.recover()
        if self.generated_images is not None:
            await self.generated_images.recover()
        prepared = await self.uploads.reconcile_preparations()
        after = None
        scanned = failed = 0
        while not self._stopping.is_set():
            batch = await self.files.reconcile_batch(after_id=after)
            scanned += batch.scanned
            failed += batch.failed
            if batch.last_id is None:
                break
            after = batch.last_id
        log_event(
            logger,
            "content.storage.startup_reconciled",
            level=logging.WARNING if failed else logging.INFO,
            fields={
                "object_count": scanned,
                "failed_count": failed,
                "preparation_count": prepared.scanned,
                "released_count": prepared.released,
            },
        )
        if self._stopping.is_set():
            return 0
        resumed = await self.uploads.resume_pending()
        if not self._stopping.is_set():
            self.start_maintenance()
        return resumed

    def start_maintenance(self):
        deployment = current_deployment()
        if deployment is None:
            self._maintenance = asyncio.create_task(self._maintain())
        else:
            self._maintenance = deployment.start_background(
                "content_maintenance", self._maintain
            )

    def deployment_work(self):
        """Owned tasks and physical resources that must outlive HTTP scopes."""
        tasks = set()
        resources = 0
        owners = (
            self.uploads,
            self.ocr_jobs,
            self.audiobook_transcription,
            self.rss_audiobook_transcription,
            self.avatars,
            self.podcast_review_assets,
            self.generated_images,
            self.rebuilds,
            self.content_index,
            self.account_deletions,
        )
        for owner in owners:
            for name in ("_tasks", "_starts", "_cleanup", "_operations"):
                value = getattr(owner, name, ())
                if isinstance(value, dict):
                    value = value.values()
                elif not isinstance(value, (set, list, tuple)):
                    registry = value
                    resources += len(getattr(registry, "_next", {}))
                    value = getattr(registry, "_tasks", {}).values()
                tasks.update(task for task in value if isinstance(task, asyncio.Task))
            for flight in getattr(owner, "_flights", {}).values():
                tasks.add(flight.task)
        for name in ("_publications", "_maintenance"):
            tasks.update(getattr(self.files, name, ()))
        work = getattr(self.files, "work", None)
        resources += getattr(work, "_admitted", 0) + getattr(work, "_resources", 0)
        resources += sum(getattr(self.files, "_readers", {}).values())
        return {"tasks": tasks, "resources": resources}

    async def _maintain(self) -> None:
        # Collection is bounded and already serializes against references/readers.
        # Recovery (which excludes active publishers) stays in the startup phase;
        # a timer must never fail a live upload merely to inspect its pending PUT.
        while not self._stopping.is_set():
            try:
                if self.account_deletions is not None:
                    await self.account_deletions.recover()
                await self.files.collect(limit=32)
            except Exception as exc:
                log_event(
                    logger,
                    "content.storage.collection_failed",
                    level=logging.WARNING,
                    fields={"exception_class": type(exc).__name__},
                )
            if current_deployment() is not None:
                from app.services.core.deployment_runtime import producer_sleep

                await producer_sleep(_MAINTENANCE_SECONDS)
            else:
                try:
                    await asyncio.wait_for(
                        self._stopping.wait(), timeout=_MAINTENANCE_SECONDS
                    )
                except TimeoutError:
                    pass

    async def _stop(self) -> None:
        self._stopping.set()
        background = [
            task for task in (self._recovery, self._maintenance) if task is not None
        ]
        # Recovery owns whole short SQL sessions, including provisional driver
        # checkout. Let the current page exit instead of canceling initialization;
        # the stopping flag prevents later pages or resumed upload jobs.
        if self._maintenance is not None and not self._maintenance.done():
            self._maintenance.cancel()
        if background:
            await asyncio.gather(*background, return_exceptions=True)
        try:
            try:
                if self.content_index is not None:
                    await self.content_index.aclose()
            finally:
                if self.rebuilds is not None:
                    await self.rebuilds.aclose()
        finally:
            try:
                if self.delivery is not None:
                    await self.delivery.aclose()
            finally:
                await self._stop_domain_owners()

    async def _stop_domain_owners(self) -> None:
        if self.account_deletions is not None:
            await self.account_deletions.aclose()
        try:
            await self.uploads.shutdown()
        finally:
            try:
                if self.ocr_jobs is not None:
                    await self.ocr_jobs.aclose()
            finally:
                try:
                    try:
                        if self.audiobook_transcription is not None:
                            await self.audiobook_transcription.aclose()
                    finally:
                        if self.rss_audiobook_transcription is not None:
                            await self.rss_audiobook_transcription.aclose()
                finally:
                    try:
                        if self.avatars is not None:
                            await self.avatars.aclose()
                    finally:
                        try:
                            if self.podcast_review_assets is not None:
                                await self.podcast_review_assets.aclose()
                        finally:
                            try:
                                if self.generated_images is not None:
                                    await self.generated_images.aclose()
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
