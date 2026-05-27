import asyncio
import logging
from typing import Any

from app.config import settings
from app.core.db import AsyncSessionLocal
from app.services.content.audiobook.audiobook_content_indexer import index_audiobook_content
from app.services.content.comic.comic_content_indexer import index_comic_content
from app.services.content.index.content_index_coordinator import (
    ContentIndexCoordinator,
    ContentIndexRunContext,
)
from app.services.content.index.content_index_repository import (
    ContentIndexDatabaseStateRepository,
)
from app.services.content.reading.reading_content_indexer import index_reading_content


logger = logging.getLogger(__name__)

CONTENT_INDEX_SCOPES = ("reading", "visual-reading", "audiobook")


async def _run_indexer_in_new_session(scope: str, generation: int) -> dict[str, Any]:
    async with AsyncSessionLocal() as db:
        try:
            if scope == "reading":
                stats = await index_reading_content(db, generation=generation)
            elif scope == "visual-reading":
                stats = await index_comic_content(db, generation=generation)
            elif scope == "audiobook":
                stats = await index_audiobook_content(db, generation=generation)
            else:
                raise ValueError(f"Unsupported content index scope: {scope}")
            await db.commit()
            return stats
        except Exception:
            await db.rollback()
            raise


async def _scan_scope(context: ContentIndexRunContext) -> dict[str, Any]:
    return await _run_indexer_in_new_session(context.scope, context.generation)


content_index_state_repository = ContentIndexDatabaseStateRepository(AsyncSessionLocal)
content_index_coordinator = ContentIndexCoordinator(content_index_state_repository)
for _scope in CONTENT_INDEX_SCOPES:
    content_index_coordinator.register_scanner(_scope, _scan_scope)


def expand_content_index_scope(scope: str) -> list[str]:
    normalized = (scope or "all").strip().lower()
    if normalized == "all":
        return list(CONTENT_INDEX_SCOPES)
    if normalized not in CONTENT_INDEX_SCOPES:
        raise ValueError(f"Unsupported content index scope: {scope}")
    return [normalized]


async def refresh_content_index(
    *,
    scope: str = "all",
    wait: bool = False,
    reason: str = "manual",
) -> dict[str, Any]:
    scopes = expand_content_index_scope(scope)
    results: dict[str, Any] = {}
    for selected_scope in scopes:
        if wait:
            results[selected_scope] = await content_index_coordinator.run_now(
                selected_scope,
                reason=reason,
            )
        else:
            await content_index_coordinator.trigger(selected_scope, reason=reason)
            results[selected_scope] = {"status": "scheduled"}
    return {
        "schema_version": "1.0",
        "scope": scope,
        "scopes": scopes,
        "wait": wait,
        "results": results,
    }


async def trigger_all_content_index_scopes(*, reason: str) -> None:
    for scope in CONTENT_INDEX_SCOPES:
        try:
            await content_index_coordinator.trigger(scope, reason=reason)
        except Exception:
            logger.warning("Failed to trigger content index scope %s", scope, exc_info=True)


async def run_content_index_startup_prewarm() -> None:
    delay = max(int(settings.CONTENT_INDEX_STARTUP_DELAY_SECONDS or 0), 0)
    if delay:
        await asyncio.sleep(delay)
    await trigger_all_content_index_scopes(reason="startup")


async def run_periodic_content_index_scan() -> None:
    interval = int(settings.CONTENT_INDEX_SCAN_INTERVAL_SECONDS or 0)
    if interval <= 0:
        return
    while True:
        await asyncio.sleep(interval)
        await trigger_all_content_index_scopes(reason="periodic")
