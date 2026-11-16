"""Exact EPUB relocation for the target owner, under the publication fence.

Only live target coordinates move. Stable UUIDs, schedules, attempts/help, origins,
legacy evidence and immutable completion responses never move or merge. A changed
revision remains an attempt conflict; relocation does not rebase pending evidence.
Explicitly unresolved material retains historical coordinates and is counted apart
from unsafe canonical locators, but still occupies its unique context identity.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
import logging
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.upsert import with_for_update_if_supported
from app.models.learning.reading_target_review_orm import ReadingReviewTarget
from app.services.core.source_id import parse_strict_source_id

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ReadingTargetLocatorMigrationStats:
    migrated_targets: int = 0
    conflicted_targets: int = 0
    unmapped_targets: int = 0
    unresolved_targets: int = 0


def _identity(target, source_id, sentence_index):
    return (target.user_id, source_id, sentence_index, target.kind, target.lexical_key)


async def migrate_epub_reading_target_locators(
    db: AsyncSession,
    alias_payload: Mapping[str, Any],
    *,
    resolve_alias: Callable,
    target_sentence_texts: Mapping[str, Sequence[str]] | None,
) -> ReadingTargetLocatorMigrationStats:
    old_sources = set(alias_payload.get("aliases") or {}) | set(
        alias_payload.get("unmapped_source_ids") or []
    )
    if not old_sources:
        return ReadingTargetLocatorMigrationStats()
    targets = list(
        await db.scalars(
            with_for_update_if_supported(
                select(ReadingReviewTarget)
                .where(
                    ReadingReviewTarget.source_type == "epub",
                    ReadingReviewTarget.source_id.in_(old_sources),
                )
                .order_by(ReadingReviewTarget.id),
                db,
            )
        )
    )
    planned = {}
    failed = set()
    unresolved = [
        target for target in targets if target.material_status == "unresolved"
    ]
    for target in targets:
        if target.material_status == "unresolved":
            continue
        resolved = resolve_alias(
            alias_payload,
            target.source_id,
            target.sentence_index,
            strict_anchor=True,
            require_exact=True,
        )
        old_source = parse_strict_source_id(target.source_id)
        new_source = (
            parse_strict_source_id(resolved.source_id) if resolved is not None else None
        )
        sentences = (
            target_sentence_texts.get(resolved.source_id, ())
            if resolved is not None and target_sentence_texts is not None
            else ()
        )
        if (
            resolved is None
            or old_source is None
            or new_source is None
            or target.material_status != "canonical"
            or old_source.source_type != "epub"
            or old_source.item_id != new_source.item_id
            or new_source.source_type != "epub"
            or len(sentences) != resolved.total
            or not 0 <= resolved.anchor_index < len(sentences)
            or sentences[resolved.anchor_index] != target.sentence_text
        ):
            failed.add(target.id)
            continue
        planned[target.id] = (target, resolved.source_id, resolved.anchor_index)
    destinations = {source_id for _, source_id, _ in planned.values()}
    occupants = (
        list(
            await db.scalars(
                with_for_update_if_supported(
                    select(ReadingReviewTarget)
                    .where(
                        ReadingReviewTarget.source_id.in_(destinations),
                    )
                    .order_by(ReadingReviewTarget.id),
                    db,
                )
            )
        )
        if destinations
        else []
    )
    by_identity = {}
    conflicts = set()
    # A row leaving a coordinate is not a collision; use its planned destination.
    # Two trained UUIDs converging are a conflict, never permission to deduplicate.
    for target in {row.id: row for row in [*occupants, *targets]}.values():
        _, source_id, index = planned.get(
            target.id, (target, target.source_id, target.sentence_index)
        )
        key = _identity(target, source_id, index)
        prior = by_identity.get(key)
        if prior is not None and prior != target.id:
            conflicts.update((prior, target.id))
        by_identity[key] = target.id
    if failed or conflicts:
        # Opaque UUIDs only: no sentence previews, lexical keys, account or source.
        logger.error(
            "Reading target relocation refused: unmapped=%s conflicting=%s",
            sorted(failed),
            sorted(conflicts),
        )
        return ReadingTargetLocatorMigrationStats(
            conflicted_targets=len(conflicts),
            unmapped_targets=len(failed),
            unresolved_targets=len(unresolved),
        )
    moving = [
        (target, source_id, index)
        for target, source_id, index in planned.values()
        if (target.source_id, target.sentence_index) != (source_id, index)
    ]
    # Unique context keys may swap within a unit. Vacate only planned rows before
    # filling final keys, in the same caller transaction; UUIDs never change.
    for target, _, _ in moving:
        target.source_id = f"reading-target-relocation:{target.id}"
    if moving:
        await db.flush()
    for target, source_id, index in moving:
        target.source_id = source_id
        target.sentence_index = index
    if moving:
        await db.flush()
    return ReadingTargetLocatorMigrationStats(
        migrated_targets=len(moving), unresolved_targets=len(unresolved)
    )
