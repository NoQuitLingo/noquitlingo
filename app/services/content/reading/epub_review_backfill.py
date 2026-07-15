from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
from typing import Any, Collection, Mapping, Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import ContentReviewItem, ReviewItem
from app.services.content.reading.epub_unit_migration import (
    EpubUnitReferenceMigrationStats,
    build_epub_unit_alias_payload,
    merge_epub_unit_alias_payload,
    migrate_epub_review_records,
    snapshot_epub_unit,
)
from app.services.core.source_id import parse_source_id


@dataclass(frozen=True)
class EpubReviewBackfillSummary:
    stage_stats: tuple[dict[str, int], ...]
    migrated_review_items: int
    conflicted_review_items: int
    unmapped_review_items: int
    migrated_content_review_items: int
    merged_content_review_items: int
    conflicted_content_review_items: int
    unmapped_content_review_items: int
    tracked_review_items: int
    readable_review_items: int
    unresolved_review_items: int
    tracked_content_review_items: int
    readable_content_review_items: int
    unresolved_content_review_items: int


def load_epub_index_snapshot(path: Path) -> list[dict[str, Any]]:
    """Load successful benchmark book rows into detached unit snapshots."""

    units: list[dict[str, Any]] = []
    source_ids: set[str] = set()
    for line_number, line in enumerate(
        path.read_text(encoding="utf-8").splitlines(),
        start=1,
    ):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError as exc:
            raise ValueError(f"Invalid JSONL at {path}:{line_number}") from exc
        if row.get("kind") != "book":
            continue
        if row.get("error_type"):
            raise ValueError(
                f"EPUB snapshot contains a failed book at line {line_number}"
            )
        entries = row.get("index_entries")
        if not isinstance(entries, list):
            raise ValueError(
                f"EPUB snapshot has invalid index_entries at line {line_number}"
            )
        for entry in entries:
            if not isinstance(entry, Mapping):
                raise ValueError(
                    f"EPUB snapshot has an invalid index entry at line {line_number}"
                )
            source_id = str(entry.get("source_id") or "")
            parsed = parse_source_id(source_id)
            if parsed is None or parsed.source_type != "epub":
                raise ValueError(
                    f"EPUB snapshot has an invalid source_id at line {line_number}"
                )
            if source_id in source_ids:
                raise ValueError(
                    f"EPUB snapshot repeats source_id at line {line_number}"
                )
            source_ids.add(source_id)
            detail = dict(entry.get("detail_json") or {})
            units.append(
                {
                    "source_id": source_id,
                    "source_type": "epub",
                    "unit_index": int(entry.get("unit_index") or 0),
                    "title": str(entry.get("title") or ""),
                    "progress_unit": "sentence",
                    "progress_total": int(
                        detail.get("sentence_count") or entry.get("progress_total") or 0
                    ),
                    "detail_json": detail,
                }
            )
    if not units:
        raise ValueError(f"EPUB snapshot contains no successful index entries: {path}")
    return units


def _group_epub_units_by_item(units: Sequence[Any]) -> dict[str, list[dict[str, Any]]]:
    grouped: dict[str, list[dict[str, Any]]] = {}
    for unit in units:
        snapshot = snapshot_epub_unit(unit)
        parsed = parse_source_id(snapshot["source_id"])
        if parsed is None or parsed.source_type != "epub":
            continue
        grouped.setdefault(parsed.item_id, []).append(snapshot)
    return grouped


def build_epub_review_alias_chain(
    layers: Sequence[Sequence[Any]],
    *,
    item_ids: Collection[str],
) -> tuple[dict[str, Any], ...]:
    """Build per-book aliases for each adjacent historical unit snapshot."""

    if len(layers) < 2:
        raise ValueError("At least two EPUB unit layers are required")
    scoped_item_ids = {str(value) for value in item_ids if value}
    if not scoped_item_ids:
        raise ValueError("At least one EPUB item_id is required")
    grouped_layers = [_group_epub_units_by_item(layer) for layer in layers]
    for layer_index, grouped in enumerate(grouped_layers):
        missing = sorted(scoped_item_ids - set(grouped))
        if missing:
            raise ValueError(
                f"EPUB unit layer {layer_index} is missing {len(missing)} required item(s)"
            )

    chain: list[dict[str, Any]] = []
    for old_by_item, new_by_item in zip(grouped_layers, grouped_layers[1:]):
        combined: dict[str, Any] | None = None
        for item_id in sorted(scoped_item_ids):
            payload = build_epub_unit_alias_payload(
                old_by_item[item_id],
                new_by_item[item_id],
            )
            combined = (
                payload
                if combined is None
                else merge_epub_unit_alias_payload(combined, payload)
            )
        if combined is None:
            raise ValueError("Unable to build EPUB alias chain")
        chain.append(combined)
    return tuple(chain)


def _payload_source_ids(payload: Mapping[str, Any]) -> set[str]:
    aliases = dict(payload.get("aliases") or {})
    source_ids = set(aliases)
    source_ids.update(str(value) for value in payload.get("unmapped_source_ids") or [])
    source_ids.update(
        str(segment.get("source_id") or "")
        for alias in aliases.values()
        if isinstance(alias, Mapping)
        for segment in alias.get("segments") or []
        if isinstance(segment, Mapping) and segment.get("source_id")
    )
    source_ids.discard("")
    return source_ids


def _source_id_matches_items(source_id: str, item_ids: set[str]) -> bool:
    parsed = parse_source_id(source_id)
    return (
        parsed is not None
        and parsed.source_type == "epub"
        and parsed.item_id in item_ids
    )


def _sum_stat(
    stages: Sequence[EpubUnitReferenceMigrationStats],
    field: str,
) -> int:
    return sum(int(getattr(stage, field)) for stage in stages)


async def backfill_epub_review_references(
    db: AsyncSession,
    *,
    alias_payloads: Sequence[Mapping[str, Any]],
    current_source_ids: Collection[str],
    merge_pristine_content_review_conflicts: bool = False,
) -> EpubReviewBackfillSummary:
    """Migrate Review references through ordered EPUB unit history snapshots.

    Transaction ownership stays with the caller so operational commands can run the
    exact same migration as a rollback-only dry run before committing it.
    """

    stages: list[EpubUnitReferenceMigrationStats] = []
    tracked_source_ids = {str(value) for value in current_source_ids if value}
    for payload in alias_payloads:
        tracked_source_ids.update(_payload_source_ids(payload))
        stage = await migrate_epub_review_records(
            db,
            payload,
            merge_pristine_content_review_conflicts=(
                merge_pristine_content_review_conflicts
            ),
        )
        await db.flush()
        stages.append(stage)

    current_ids = {str(value) for value in current_source_ids if value}
    item_ids = {
        parsed.item_id
        for source_id in tracked_source_ids
        if (parsed := parse_source_id(source_id)) is not None
        and parsed.source_type == "epub"
    }
    review_rows = [
        row
        for row in (
            await db.scalars(
                select(ReviewItem).where(ReviewItem.source_id.like("epub:%"))
            )
        ).all()
        if _source_id_matches_items(row.source_id, item_ids)
    ]
    content_review_rows = [
        row
        for row in (
            await db.scalars(
                select(ContentReviewItem).where(
                    ContentReviewItem.review_type == "reading_chapter",
                    ContentReviewItem.content_scope_id.like("epub:%"),
                )
            )
        ).all()
        if _source_id_matches_items(row.content_scope_id, item_ids)
    ]
    readable_review_items = sum(
        1 for row in review_rows if row.source_id in current_ids
    )
    readable_content_review_items = sum(
        1 for row in content_review_rows if row.content_scope_id in current_ids
    )

    return EpubReviewBackfillSummary(
        stage_stats=tuple(stage.as_dict() for stage in stages),
        migrated_review_items=_sum_stat(stages, "migrated_review_items"),
        conflicted_review_items=_sum_stat(stages, "conflicted_review_items"),
        unmapped_review_items=_sum_stat(stages, "unmapped_review_items"),
        migrated_content_review_items=_sum_stat(
            stages, "migrated_content_review_items"
        ),
        merged_content_review_items=_sum_stat(stages, "merged_content_review_items"),
        conflicted_content_review_items=_sum_stat(
            stages, "conflicted_content_review_items"
        ),
        unmapped_content_review_items=_sum_stat(
            stages, "unmapped_content_review_items"
        ),
        tracked_review_items=len(review_rows),
        readable_review_items=readable_review_items,
        unresolved_review_items=len(review_rows) - readable_review_items,
        tracked_content_review_items=len(content_review_rows),
        readable_content_review_items=readable_content_review_items,
        unresolved_content_review_items=(
            len(content_review_rows) - readable_content_review_items
        ),
    )


def validate_epub_review_backfill(
    summary: EpubReviewBackfillSummary,
    *,
    expected_unresolved_review_items: int = 0,
    expected_unresolved_content_review_items: int = 0,
) -> None:
    """Refuse an apply unless conflicts are zero and unresolved totals are exact."""

    if expected_unresolved_review_items < 0:
        raise ValueError("expected_unresolved_review_items must be non-negative")
    if expected_unresolved_content_review_items < 0:
        raise ValueError(
            "expected_unresolved_content_review_items must be non-negative"
        )

    errors: list[str] = []
    if summary.conflicted_review_items:
        errors.append(
            f"conflicted_review_items={summary.conflicted_review_items}, expected=0"
        )
    if summary.conflicted_content_review_items:
        errors.append(
            "conflicted_content_review_items="
            f"{summary.conflicted_content_review_items}, expected=0"
        )
    if summary.unresolved_review_items != expected_unresolved_review_items:
        errors.append(
            f"unresolved_review_items={summary.unresolved_review_items}, "
            f"expected={expected_unresolved_review_items}"
        )
    if (
        summary.unresolved_content_review_items
        != expected_unresolved_content_review_items
    ):
        errors.append(
            "unresolved_content_review_items="
            f"{summary.unresolved_content_review_items}, "
            f"expected={expected_unresolved_content_review_items}"
        )
    if errors:
        raise ValueError("; ".join(errors))
