from collections.abc import Callable
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.core.datetime_utils import utc_now
from app.models.orm import ContentIndexState, SourceItemUnit


async def _get_state(db: AsyncSession, scope: str) -> ContentIndexState | None:
    return await db.scalar(
        select(ContentIndexState).where(ContentIndexState.scope == scope)
    )


async def _ensure_state(db: AsyncSession, scope: str) -> ContentIndexState:
    state = await _get_state(db, scope)
    if state is not None:
        return state
    state = ContentIndexState(scope=scope, generation=0, status="idle")
    db.add(state)
    await db.flush()
    return state


async def allocate_generation(db: AsyncSession, scope: str, reason: str) -> int:
    state = await _ensure_state(db, scope)
    now = utc_now()
    state.generation = int(state.generation or 0) + 1
    state.status = "running"
    state.rerun_requested = False
    state.last_reason = reason
    state.last_error = None
    state.started_at = now
    state.completed_at = None
    state.updated_at = now
    await db.flush()
    return state.generation


async def finish_generation(
    db: AsyncSession, scope: str, generation: int, stats: dict[str, Any]
) -> None:
    state = await _ensure_state(db, scope)
    now = utc_now()
    if int(state.generation or 0) <= generation:
        state.generation = generation
        state.status = "idle"
        state.last_error = None
        state.stats_json = dict(stats or {})
        state.completed_at = now
        state.updated_at = now
    await db.flush()


async def fail_generation(
    db: AsyncSession, scope: str, generation: int, error: str
) -> None:
    state = await _ensure_state(db, scope)
    now = utc_now()
    if int(state.generation or 0) <= generation:
        state.generation = generation
        state.status = "failed"
        state.last_error = error
        state.completed_at = now
        state.updated_at = now
    await db.flush()


async def update_generation_progress(
    db: AsyncSession,
    scope: str,
    generation: int,
    stats: dict[str, Any],
) -> None:
    state = await _get_state(db, scope)
    if state is None or int(state.generation or 0) != generation:
        return
    state.status = "running"
    state.stats_json = dict(stats or {})
    state.updated_at = utc_now()
    await db.flush()


async def request_rerun(db: AsyncSession, scope: str, reason: str) -> None:
    state = await _ensure_state(db, scope)
    state.rerun_requested = True
    state.last_reason = reason
    state.updated_at = utc_now()
    await db.flush()


async def consume_rerun(db: AsyncSession, scope: str) -> bool:
    state = await _ensure_state(db, scope)
    requested = bool(state.rerun_requested)
    state.rerun_requested = False
    state.updated_at = utc_now()
    await db.flush()
    return requested


async def upsert_source_item_unit(
    db: AsyncSession,
    *,
    source_item_id: int,
    unit_index: int,
    payload: dict[str, Any],
    generation: int,
) -> SourceItemUnit:
    unit = await db.scalar(
        select(SourceItemUnit)
        .options(defer(SourceItemUnit.detail_json))
        .where(
            SourceItemUnit.source_item_id == source_item_id,
            SourceItemUnit.unit_index == unit_index,
        )
    )
    if unit is None:
        unit = SourceItemUnit(source_item_id=source_item_id, unit_index=unit_index)
        db.add(unit)

    now = utc_now()
    unit.source_id = str(payload["source_id"])
    unit.source_type = str(payload["source_type"])
    unit.title = str(payload["title"])
    unit.preview = payload.get("preview")
    unit.progress_unit = str(payload["progress_unit"])
    unit.progress_total = int(payload.get("progress_total") or 0)
    unit.word_count = int(payload.get("word_count") or 0)
    unit.content_profile = payload.get("content_profile")
    unit.capabilities_json = dict(payload.get("capabilities_json") or {})
    unit.detail_json = dict(payload.get("detail_json") or {})
    unit.status = str(payload.get("status") or "active")
    unit.indexed_generation = generation
    unit.indexed_at = now
    unit.updated_at = now
    await db.flush()
    return unit


async def cleanup_stale_units(
    db: AsyncSession,
    *,
    scope: str,
    source_item_ids: list[int],
    generation: int,
) -> int:
    if not source_item_ids:
        return 0
    state = await _get_state(db, scope)
    if state is None or int(state.generation or 0) != generation:
        return 0

    result = await db.execute(
        update(SourceItemUnit)
        .where(
            SourceItemUnit.source_item_id.in_(source_item_ids),
            SourceItemUnit.indexed_generation != generation,
            SourceItemUnit.status != "inactive",
        )
        .values(status="inactive", updated_at=utc_now())
    )
    await db.flush()
    return int(result.rowcount or 0)


class ContentIndexDatabaseStateRepository:
    def __init__(self, session_factory: Callable[[], AsyncSession]) -> None:
        self._session_factory = session_factory

    async def allocate_generation(self, scope: str, reason: str) -> int:
        async with self._session_factory() as db:
            generation = await allocate_generation(db, scope, reason)
            await db.commit()
            return generation

    async def finish_generation(
        self, scope: str, generation: int, stats: dict[str, Any]
    ) -> None:
        async with self._session_factory() as db:
            await finish_generation(db, scope, generation, stats)
            await db.commit()

    async def fail_generation(self, scope: str, generation: int, error: str) -> None:
        async with self._session_factory() as db:
            await fail_generation(db, scope, generation, error)
            await db.commit()

    async def request_rerun(self, scope: str, reason: str) -> None:
        async with self._session_factory() as db:
            await request_rerun(db, scope, reason)
            await db.commit()

    async def consume_rerun(self, scope: str) -> bool:
        async with self._session_factory() as db:
            requested = await consume_rerun(db, scope)
            await db.commit()
            return requested
