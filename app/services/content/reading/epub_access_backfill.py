from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass

from app.config import settings
from app.services.content.reading.epub_worker import epub_worker_slot
from app.services.content_providers.epub.artifact_store import (
    EpubArtifactAccessBackfillResult,
    FilesystemEpubArtifactStore,
    get_default_epub_artifact_store,
)
from app.services.core.process_isolation import run_in_fresh_process

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class EpubAccessSidecarBackfillSummary:
    active: int = 0
    existing: int = 0
    created: int = 0
    created_bytes: int = 0
    canonical_missing: int = 0
    unavailable: int = 0
    failed: int = 0

    @property
    def processed(self) -> int:
        return (
            self.existing
            + self.created
            + self.canonical_missing
            + self.unavailable
            + self.failed
        )

    def as_stats(self) -> dict[str, int]:
        return {
            "access_sidecars_active": self.active,
            "access_sidecars_existing": self.existing,
            "access_sidecars_created": self.created,
            "access_sidecar_bytes_created": self.created_bytes,
            "access_sidecars_canonical_missing": self.canonical_missing,
            "access_sidecars_unavailable": self.unavailable,
            "access_sidecars_failed": self.failed,
        }


EpubAccessBackfillProgressCallback = Callable[
    [EpubAccessSidecarBackfillSummary, str], Awaitable[None]
]


def _backfill_one_access_sidecar(
    artifact_root: str,
    artifact_key: str,
) -> EpubArtifactAccessBackfillResult:
    return FilesystemEpubArtifactStore(artifact_root).backfill_access_sidecar(
        artifact_key
    )


def _summary(
    *,
    active: int,
    counters: dict[str, int],
) -> EpubAccessSidecarBackfillSummary:
    return EpubAccessSidecarBackfillSummary(
        active=active,
        existing=counters["existing"],
        created=counters["created"],
        created_bytes=counters["created_bytes"],
        canonical_missing=counters["canonical_missing"],
        unavailable=counters["unavailable"],
        failed=counters["failed"],
    )


async def backfill_missing_epub_access_sidecars(
    artifact_keys: Iterable[str],
    *,
    on_progress: EpubAccessBackfillProgressCallback | None = None,
) -> EpubAccessSidecarBackfillSummary:
    """Repair active sidecars sequentially without mutating content state."""

    keys = tuple(sorted(set(artifact_keys)))
    counters = {
        "existing": 0,
        "created": 0,
        "created_bytes": 0,
        "canonical_missing": 0,
        "unavailable": 0,
        "failed": 0,
    }
    if not keys:
        return _summary(active=0, counters=counters)

    try:
        store = get_default_epub_artifact_store()
    except Exception as exc:
        counters["failed"] = len(keys)
        logger.warning("EPUB access sidecar store unavailable: error=%s", exc)
        return _summary(active=len(keys), counters=counters)

    missing: list[str] = []
    for artifact_key in keys:
        try:
            exists = await asyncio.to_thread(
                store.access_sidecar_is_current, artifact_key
            )
        except ValueError:
            counters["failed"] += 1
            logger.warning(
                "EPUB access sidecar backfill rejected invalid active key: %s",
                artifact_key,
            )
            continue
        except Exception as exc:
            counters["failed"] += 1
            logger.warning(
                "EPUB access sidecar backfill could not inspect artifact: "
                "artifact_key=%s error=%s",
                artifact_key,
                exc,
            )
            continue
        if exists:
            counters["existing"] += 1
        else:
            missing.append(artifact_key)

    try:
        publication_available = store.can_publish_access_sidecars()
    except Exception as exc:
        counters["failed"] += len(missing)
        logger.warning("EPUB access sidecar publisher unavailable: error=%s", exc)
        return _summary(active=len(keys), counters=counters)
    if missing and not publication_available:
        counters["unavailable"] += len(missing)
        logger.info(
            "EPUB access sidecar backfill unavailable: active=%s existing=%s missing=%s",
            len(keys),
            counters["existing"],
            len(missing),
        )
        return _summary(active=len(keys), counters=counters)

    for artifact_key in missing:
        try:
            async with epub_worker_slot():
                result = await run_in_fresh_process(
                    _backfill_one_access_sidecar,
                    str(store.root),
                    artifact_key,
                    timeout_seconds=settings.CONTENT_INDEX_EPUB_WORKER_TIMEOUT_SECONDS
                    or None,
                    max_rss_bytes=settings.CONTENT_INDEX_EPUB_WORKER_MAX_RSS_BYTES,
                )
        except Exception as exc:
            counters["failed"] += 1
            logger.warning(
                "EPUB access sidecar backfill failed: artifact_key=%s error=%s",
                artifact_key,
                exc,
            )
        else:
            if result.status == "created":
                counters["created"] += 1
                counters["created_bytes"] += result.access_bytes
                logger.info(
                    "EPUB access sidecar backfill created: artifact_key=%s bytes=%s",
                    artifact_key,
                    result.access_bytes,
                )
            elif result.status == "already_present":
                counters["existing"] += 1
            elif result.status == "canonical_missing":
                counters["canonical_missing"] += 1
                logger.warning(
                    "EPUB access sidecar backfill skipped missing canonical: artifact_key=%s",
                    artifact_key,
                )
            elif result.status == "unavailable":
                counters["unavailable"] += 1
            else:
                counters["failed"] += 1
                logger.warning(
                    "EPUB access sidecar backfill did not publish: artifact_key=%s",
                    artifact_key,
                )

        summary = _summary(active=len(keys), counters=counters)
        if on_progress is not None:
            await on_progress(summary, artifact_key)

    summary = _summary(active=len(keys), counters=counters)
    logger.info("EPUB access sidecar backfill complete: stats=%s", summary.as_stats())
    return summary
