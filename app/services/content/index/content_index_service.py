"""App-owned entrypoints for rebuilding already-admitted managed content."""

from __future__ import annotations

import asyncio
import logging
from typing import TYPE_CHECKING, Any

from sqlalchemy import select

from app.models.orm import ContentIndexState
from app.services.content.index.content_index_coordinator import (
    CONTENT_INDEX_FAILURE,
    ContentIndexCoordinator,
    ContentIndexRunContext,
    content_index_counts,
)
from app.services.content.index.content_index_repository import (
    ContentIndexDatabaseStateRepository,
)
from app.services.content.index.managed_rebuild_repository import managed_rebuild_status
from app.services.core.observability import log_event

if TYPE_CHECKING:
    from app.config import Settings
    from app.core.db import AsyncSessionFactory
    from app.services.content.index.managed_rebuild import ManagedRebuilds


logger = logging.getLogger(__name__)

CONTENT_INDEX_SCOPES = ("reading", "visual-reading", "audiobook")
CONTENT_INDEX_PUBLIC_SCOPES = ("reading", "pdf", "visual-reading", "audiobook")


def expand_content_index_scope(scope: str) -> list[str]:
    normalized = (scope or "all").strip().lower()
    if normalized == "all":
        return list(CONTENT_INDEX_SCOPES)
    if normalized not in CONTENT_INDEX_PUBLIC_SCOPES:
        raise ValueError("Unsupported content index scope.")
    return [normalized]


class ContentIndexService:
    def __init__(
        self,
        session_factory: AsyncSessionFactory,
        rebuilds: ManagedRebuilds,
        config: Settings,
    ) -> None:
        self._session_factory = session_factory
        self._rebuilds = rebuilds
        self._config = config
        self._stopping = asyncio.Event()
        self._coordinator = ContentIndexCoordinator(
            ContentIndexDatabaseStateRepository(session_factory)
        )
        for scope in CONTENT_INDEX_SCOPES:
            self._coordinator.register_scanner(scope, self._scan_scope)

    async def _scan_scope(self, context: ContentIndexRunContext) -> dict[str, Any]:
        # Manual refresh is not permission to retry a terminal failed build.
        # Discovery, bounded preparation and claims belong to this DB-backed owner.
        return await self._rebuilds.run(scope=context.scope)

    async def refresh(
        self,
        *,
        scope: str = "all",
        wait: bool = False,
        reason: str = "manual",
        user_id: str | None = None,
    ) -> dict[str, Any]:
        scopes = expand_content_index_scope(scope)
        if user_id is not None:
            # Older clients request index maintenance from their shelf Refresh.
            # Keep that acknowledgement compatible without granting an account
            # authority to schedule or rerun global work. Shelf reads revalidate
            # separately; only internal callers without an account dispatch work.
            return {
                "schema_version": "1.0",
                "scope": scope,
                "scopes": scopes,
                "wait": wait,
                "results": {selected: {"status": "completed"} for selected in scopes},
            }
        results: dict[str, Any] = {}
        for selected_scope in scopes:
            coordinator_scope = "reading" if selected_scope == "pdf" else selected_scope
            if wait:
                await self._coordinator.run_now(coordinator_scope, reason=reason)
                results[selected_scope] = {"status": "completed"}
            else:
                await self._coordinator.trigger(coordinator_scope, reason=reason)
                results[selected_scope] = {"status": "scheduled"}
        # Global maintenance diagnostics stay internal; account counts live only
        # in status().
        return {
            "schema_version": "1.0",
            "scope": scope,
            "scopes": scopes,
            "wait": wait,
            "results": results,
        }

    async def status(
        self, *, scope: str = "reading", user_id: str | None = None
    ) -> dict[str, Any]:
        selected_scope = (scope or "reading").strip().lower()
        if selected_scope not in CONTENT_INDEX_PUBLIC_SCOPES:
            raise ValueError("Unsupported content index scope.")
        async with self._session_factory() as db:
            if user_id is not None:
                return await managed_rebuild_status(
                    db, user_id=user_id, scope=selected_scope
                )
            # Internal operator diagnostics only; never use global state for an
            # authenticated public request, even when that account has no items.
            state_scope = "reading" if selected_scope == "pdf" else selected_scope
            state = await db.scalar(
                select(ContentIndexState).where(ContentIndexState.scope == state_scope)
            )
            return _content_index_status_payload(
                selected_scope,
                state,
                runtime_running=self._coordinator.is_running(state_scope),
            )

    async def trigger_all(self, *, reason: str) -> None:
        for scope in CONTENT_INDEX_SCOPES:
            if self._stopping.is_set():
                return
            try:
                await self._coordinator.trigger(scope, reason=reason)
            except Exception as exc:
                log_event(
                    logger,
                    "content.index.trigger_failed",
                    level=logging.WARNING,
                    fields={"scope": scope, "exception_class": type(exc).__name__},
                )

    async def startup_prewarm(self) -> None:
        if not self._config.CONTENT_INDEX_STARTUP_PREWARM_ENABLED:
            return
        delay = max(int(self._config.CONTENT_INDEX_STARTUP_DELAY_SECONDS or 0), 0)
        if not await self._wait_for_stop(delay):
            await self.trigger_all(reason="startup")

    async def periodic_scan(self) -> None:
        interval = int(self._config.CONTENT_INDEX_SCAN_INTERVAL_SECONDS or 0)
        if interval <= 0:
            return
        while not await self._wait_for_stop(interval):
            await self.trigger_all(reason="periodic")

    async def _wait_for_stop(self, seconds: int) -> bool:
        from app.services.core.deployment_runtime import current, producer_sleep

        if current() is not None:
            await producer_sleep(seconds)
            return self._stopping.is_set()
        if self._stopping.is_set():
            return True
        if seconds <= 0:
            return False
        try:
            await asyncio.wait_for(self._stopping.wait(), timeout=seconds)
        except TimeoutError:
            return False
        return True

    async def aclose(self) -> None:
        self._stopping.set()
        await self._coordinator.aclose()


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

    state_status = (
        state.status if state.status in {"idle", "running", "failed"} else "idle"
    )
    last_error = (
        CONTENT_INDEX_FAILURE if state.last_error or state_status == "failed" else None
    )
    if runtime_running and state_status != "failed":
        status = "running"
    elif state_status == "running":
        status = "failed"
        last_error = "Content index run was interrupted. Please retry."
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
        "stats": content_index_counts(state.stats_json or {}),
    }
