import asyncio
import logging
from typing import Any

from sqlalchemy import select

from app.config import settings
from app.core.db import AsyncSessionLocal
from app.models.orm import ContentIndexState
from app.services.content.audiobook.audiobook_content_indexer import (
    index_audiobook_content,
    scan_audiobook_content,
)
from app.services.content.comic.comic_content_indexer import (
    index_comic_content,
    scan_comic_content,
)
from app.services.content.index.content_index_coordinator import (
    ContentIndexCoordinator,
    ContentIndexRunContext,
)
from app.services.content.index.content_index_repository import (
    ContentIndexDatabaseStateRepository,
)
from app.services.content.reading.reading_content_indexer import (
    index_reading_content,
    refresh_builtin_reading_source_items,
)


logger = logging.getLogger(__name__)

CONTENT_INDEX_SCOPES = ("reading", "visual-reading", "audiobook")
CONTENT_INDEX_PUBLIC_SCOPES = ("reading", "pdf", "visual-reading", "audiobook")


async def _run_indexer_in_new_session(
    scope: str,
    generation: int,
    *,
    force_candidate_retry: bool = False,
) -> dict[str, Any]:
    # Catalog parsing and per-book track reads must not occupy the local writer.
    comic_books = await scan_comic_content() if scope == "visual-reading" else []
    audiobook_scan = await scan_audiobook_content() if scope == "audiobook" else None
    async with AsyncSessionLocal() as db:
        try:
            if scope == "reading":
                stats = await index_reading_content(
                    db,
                    generation=generation,
                    commit_progress=True,
                    force_candidate_retry=force_candidate_retry,
                )
            elif scope == "visual-reading":
                stats = await index_comic_content(
                    db, generation=generation, books=comic_books
                )
            elif scope == "audiobook":
                assert audiobook_scan is not None
                stats = await index_audiobook_content(
                    db, generation=generation, scan=audiobook_scan
                )
            else:
                raise ValueError(f"Unsupported content index scope: {scope}")
            await db.commit()
            return stats
        except Exception:
            await db.rollback()
            raise


async def _scan_scope(context: ContentIndexRunContext) -> dict[str, Any]:
    return await _run_indexer_in_new_session(
        context.scope,
        context.generation,
        force_candidate_retry=context.reason == "manual",
    )


content_index_state_repository = ContentIndexDatabaseStateRepository(AsyncSessionLocal)
content_index_coordinator = ContentIndexCoordinator(content_index_state_repository)
for _scope in CONTENT_INDEX_SCOPES:
    content_index_coordinator.register_scanner(_scope, _scan_scope)


def expand_content_index_scope(scope: str) -> list[str]:
    normalized = (scope or "all").strip().lower()
    if normalized == "all":
        return list(CONTENT_INDEX_SCOPES)
    if normalized not in CONTENT_INDEX_PUBLIC_SCOPES:
        raise ValueError(f"Unsupported content index scope: {scope}")
    return [normalized]


async def refresh_reading_shelf_metadata() -> int:
    async with AsyncSessionLocal() as db:
        try:
            changed = await refresh_builtin_reading_source_items(db)
            await db.commit()
            return changed
        except Exception:
            await db.rollback()
            raise


async def refresh_content_index(
    *,
    scope: str = "all",
    wait: bool = False,
    reason: str = "manual",
) -> dict[str, Any]:
    scopes = expand_content_index_scope(scope)
    results: dict[str, Any] = {}
    for selected_scope in scopes:
        coordinator_scope = "reading" if selected_scope == "pdf" else selected_scope
        refreshed_source_items: int | None = None
        if selected_scope == "reading" or selected_scope == "pdf":
            refreshed_source_items = await refresh_reading_shelf_metadata()
        if wait:
            results[selected_scope] = await content_index_coordinator.run_now(
                coordinator_scope,
                reason=reason,
            )
        else:
            await content_index_coordinator.trigger(coordinator_scope, reason=reason)
            results[selected_scope] = {"status": "scheduled"}
        if refreshed_source_items is not None:
            results[selected_scope]["refreshed_source_items"] = refreshed_source_items
    return {
        "schema_version": "1.0",
        "scope": scope,
        "scopes": scopes,
        "wait": wait,
        "results": results,
    }


async def get_content_index_status(*, scope: str = "reading") -> dict[str, Any]:
    selected_scope = (scope or "reading").strip().lower()
    if selected_scope not in CONTENT_INDEX_PUBLIC_SCOPES:
        raise ValueError(f"Unsupported content index scope: {scope}")
    state_scope = "reading" if selected_scope == "pdf" else selected_scope

    async with AsyncSessionLocal() as db:
        state = await db.scalar(
            select(ContentIndexState).where(ContentIndexState.scope == state_scope)
        )
    runtime_running = content_index_coordinator.is_running(state_scope)

    return _content_index_status_payload(
        selected_scope,
        state,
        runtime_running=runtime_running,
    )


def _content_index_status_payload(
    scope: str,
    state: ContentIndexState | None,
    *,
    runtime_running: bool,
) -> dict[str, Any]:
    if state is None:
        return {
            "schema_version": "1.0",
            "scope": scope,
            "status": "running" if runtime_running else "idle",
            "rerun_requested": False,
            "generation": 0,
            "started_at": None,
            "completed_at": None,
            "last_error": None,
            "stats": {},
        }

    state_status = state.status or "idle"
    last_error = state.last_error
    if runtime_running and state_status != "failed":
        status = "running"
    elif state_status == "running":
        status = "failed"
        last_error = last_error or "Content index run was interrupted. Please retry."
    else:
        status = state_status

    return {
        "schema_version": "1.0",
        "scope": scope,
        "status": status,
        "rerun_requested": bool(state.rerun_requested),
        "generation": int(state.generation or 0),
        "started_at": state.started_at,
        "completed_at": state.completed_at,
        "last_error": last_error,
        "stats": dict(state.stats_json or {}),
    }


async def trigger_all_content_index_scopes(*, reason: str) -> None:
    for scope in CONTENT_INDEX_SCOPES:
        try:
            await content_index_coordinator.trigger(scope, reason=reason)
        except Exception:
            logger.warning(
                "Failed to trigger content index scope %s", scope, exc_info=True
            )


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
