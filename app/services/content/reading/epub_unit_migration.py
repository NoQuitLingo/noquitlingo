from __future__ import annotations

import posixpath
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Iterable, Mapping, Sequence
from urllib.parse import unquote

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import (
    ContentProgress,
    ContentProgressCursor,
    ContentReviewItem,
    ContentReviewSession,
    ContentReviewSignal,
    ReviewItem,
)
from app.services.core.source_id import EPUB_UNIT_MODEL_VERSION
from app.services.learning.progress_cursor_service import (
    build_sentence_progress_locator,
)


EPUB_UNIT_ALIAS_SCHEMA_VERSION = 1
EPUB_UNIT_ALIAS_DETAIL_KEY = "epub_unit_aliases"
_LOCATOR_FIELDS = (
    "document_path",
    "href",
    "toc_href",
    "start_fragment",
    "end_fragment",
)


@dataclass(frozen=True)
class ResolvedEpubUnitAlias:
    source_id: str
    anchor_index: int
    total: int
    physical_sentence_index: int | None
    locator_context: dict[str, Any]


@dataclass(frozen=True)
class EpubUnitReferenceMigrationStats:
    migrated_progress: int = 0
    merged_progress: int = 0
    unmapped_progress: int = 0
    migrated_cursors: int = 0
    merged_cursors: int = 0
    unmapped_cursors: int = 0
    migrated_review_items: int = 0
    conflicted_review_items: int = 0
    unmapped_review_items: int = 0
    migrated_content_review_items: int = 0
    merged_content_review_items: int = 0
    conflicted_content_review_items: int = 0
    unmapped_content_review_items: int = 0

    def as_dict(self) -> dict[str, int]:
        return {
            "migrated_progress": self.migrated_progress,
            "merged_progress": self.merged_progress,
            "unmapped_progress": self.unmapped_progress,
            "migrated_cursors": self.migrated_cursors,
            "merged_cursors": self.merged_cursors,
            "unmapped_cursors": self.unmapped_cursors,
            "migrated_review_items": self.migrated_review_items,
            "conflicted_review_items": self.conflicted_review_items,
            "unmapped_review_items": self.unmapped_review_items,
            "migrated_content_review_items": self.migrated_content_review_items,
            "merged_content_review_items": self.merged_content_review_items,
            "conflicted_content_review_items": self.conflicted_content_review_items,
            "unmapped_content_review_items": self.unmapped_content_review_items,
        }


class EpubReviewReferenceMigrationError(RuntimeError):
    """Raised when automatic reindexing would hide unresolved Review rows."""


def ensure_epub_reindex_review_references_safe(
    stats: EpubUnitReferenceMigrationStats,
) -> None:
    unsafe_counts = {
        "conflicted_review_items": stats.conflicted_review_items,
        "unmapped_review_items": stats.unmapped_review_items,
        "conflicted_content_review_items": stats.conflicted_content_review_items,
        "unmapped_content_review_items": stats.unmapped_content_review_items,
    }
    failures = [f"{key}={value}" for key, value in unsafe_counts.items() if value]
    if failures:
        raise EpubReviewReferenceMigrationError(
            "Review reference migration cannot commit: " + ", ".join(failures)
        )


def snapshot_epub_unit(unit: Any) -> dict[str, Any]:
    """Detach the fields needed for migration before an ORM row is overwritten."""

    if isinstance(unit, Mapping):
        return {
            "source_id": str(unit.get("source_id") or ""),
            "source_type": str(unit.get("source_type") or "epub"),
            "unit_index": int(unit.get("unit_index") or 0),
            "title": str(unit.get("title") or ""),
            "progress_unit": str(unit.get("progress_unit") or "sentence"),
            "progress_total": int(unit.get("progress_total") or 0),
            "detail_json": dict(unit.get("detail_json") or {}),
        }
    return {
        "source_id": str(getattr(unit, "source_id", "") or ""),
        "source_type": str(getattr(unit, "source_type", "epub") or "epub"),
        "unit_index": int(getattr(unit, "unit_index", 0) or 0),
        "title": str(getattr(unit, "title", "") or ""),
        "progress_unit": str(getattr(unit, "progress_unit", "sentence") or "sentence"),
        "progress_total": int(getattr(unit, "progress_total", 0) or 0),
        "detail_json": dict(getattr(unit, "detail_json", {}) or {}),
    }


def _normalized_path(value: Any) -> str:
    raw = unquote(str(value or "")).replace("\\", "/").split("#", 1)[0]
    if not raw:
        return ""
    normalized = posixpath.normpath(raw).lstrip("./")
    return "" if normalized == "." else normalized.casefold()


def _normalized_href(value: Any) -> str:
    raw = unquote(str(value or "")).replace("\\", "/")
    path, separator, fragment = raw.partition("#")
    normalized = _normalized_path(path)
    if not normalized:
        return ""
    return f"{normalized}#{fragment}" if separator and fragment else normalized


def _normalized_title(value: Any) -> str:
    return " ".join(str(value or "").casefold().split())


def _detail(unit: Mapping[str, Any]) -> dict[str, Any]:
    return dict(unit.get("detail_json") or {})


def _document_path(unit: Mapping[str, Any]) -> str:
    detail = _detail(unit)
    return _normalized_path(
        detail.get("document_path") or detail.get("href") or detail.get("toc_href")
    )


def _sentence_bounds(unit: Mapping[str, Any]) -> tuple[int, int] | None:
    detail = _detail(unit)
    try:
        start = int(detail.get("physical_sentence_start"))
        end = int(detail.get("physical_sentence_end"))
    except (TypeError, ValueError):
        return None
    if start < 0 or end <= start:
        return None
    return start, end


def _locator_context(unit: Mapping[str, Any]) -> dict[str, Any]:
    detail = _detail(unit)
    return {
        field: detail[field]
        for field in _LOCATOR_FIELDS
        if detail.get(field) not in (None, "")
    }


def _document_spans(unit: Mapping[str, Any]) -> list[dict[str, Any]]:
    spans = _detail(unit).get("document_spans")
    if not isinstance(spans, list):
        return []
    result: list[dict[str, Any]] = []
    for span in spans:
        if not isinstance(span, Mapping):
            continue
        path = _normalized_path(span.get("document_path"))
        if not path:
            continue
        try:
            physical_start = int(span.get("physical_start", 0))
            physical_end = int(span["physical_end"])
            logical_start = int(span.get("logical_start", 0))
            logical_end = int(span["logical_end"])
        except (KeyError, TypeError, ValueError):
            continue
        if physical_end <= physical_start or logical_end <= logical_start:
            continue
        result.append(
            {
                "document_path": path,
                "raw_document_path": str(span.get("document_path") or ""),
                "physical_start": physical_start,
                "physical_end": physical_end,
                "logical_start": logical_start,
                "logical_end": logical_end,
            }
        )
    return result


def _direct_match(
    old: Mapping[str, Any],
    new_units: Sequence[Mapping[str, Any]],
) -> Mapping[str, Any] | None:
    old_detail = _detail(old)
    old_path = _document_path(old)
    same_document = [
        unit for unit in new_units if old_path and _document_path(unit) == old_path
    ]

    old_start_fragment = str(old_detail.get("start_fragment") or "")
    old_end_fragment = str(old_detail.get("end_fragment") or "")
    if old_start_fragment or old_end_fragment:
        fragment_matches = [
            unit
            for unit in same_document
            if str(_detail(unit).get("start_fragment") or "") == old_start_fragment
            and str(_detail(unit).get("end_fragment") or "") == old_end_fragment
        ]
        if len(fragment_matches) == 1:
            return fragment_matches[0]

    for field in ("href", "toc_href"):
        old_href = _normalized_href(old_detail.get(field))
        if not old_href:
            continue
        href_matches = [
            unit
            for unit in new_units
            if _normalized_href(_detail(unit).get(field)) == old_href
        ]
        if len(href_matches) == 1:
            return href_matches[0]

    old_title = _normalized_title(old.get("title"))
    if old_title:
        document_title_matches = [
            unit
            for unit in same_document
            if _normalized_title(unit.get("title")) == old_title
        ]
        if len(document_title_matches) == 1:
            return document_title_matches[0]
        global_title_matches = [
            unit
            for unit in new_units
            if _normalized_title(unit.get("title")) == old_title
        ]
        if len(global_title_matches) == 1:
            return global_title_matches[0]

    if len(same_document) == 1:
        return same_document[0]
    return None


def _segment(
    *,
    old_start: int,
    old_end: int,
    target: Mapping[str, Any],
    new_start: int,
    reason: str,
) -> dict[str, Any]:
    target_detail = _detail(target)
    segment: dict[str, Any] = {
        "old_start": int(old_start),
        "old_end": int(old_end),
        "source_id": str(target["source_id"]),
        "new_start": int(new_start),
        "new_total": max(int(target.get("progress_total") or 0), 0),
        "reason": reason,
    }
    segment.update(_locator_context(target))
    try:
        segment["physical_sentence_start"] = int(
            target_detail.get("physical_sentence_start")
        )
    except (TypeError, ValueError):
        pass
    return segment


def _merged_interval_size(intervals: Iterable[tuple[int, int]]) -> int:
    normalized = sorted((start, end) for start, end in intervals if end > start)
    if not normalized:
        return 0
    total = 0
    current_start, current_end = normalized[0]
    for start, end in normalized[1:]:
        if start <= current_end:
            current_end = max(current_end, end)
            continue
        total += current_end - current_start
        current_start, current_end = start, end
    return total + current_end - current_start


def build_epub_unit_alias_payload(
    old_units: Sequence[Any],
    new_entries: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    old_snapshots = [snapshot_epub_unit(unit) for unit in old_units]
    new_snapshots = [snapshot_epub_unit(unit) for unit in new_entries]
    aliases: dict[str, Any] = {}
    unmapped: list[str] = []
    mapped_sentence_anchors = 0
    total_sentence_anchors = 0

    new_by_document: dict[str, list[tuple[dict[str, Any], dict[str, Any] | None]]] = {}
    for unit in new_snapshots:
        spans = _document_spans(unit)
        if spans:
            for span in spans:
                new_by_document.setdefault(span["document_path"], []).append(
                    (unit, span)
                )
        else:
            new_by_document.setdefault(_document_path(unit), []).append((unit, None))

    for old in old_snapshots:
        old_source_id = str(old.get("source_id") or "")
        if not old_source_id:
            continue
        old_total = max(int(old.get("progress_total") or 0), 0)
        is_sentence = str(old.get("progress_unit") or "") == "sentence"
        if is_sentence:
            total_sentence_anchors += old_total
        segments: list[dict[str, Any]] = []
        old_bounds = _sentence_bounds(old) if is_sentence else None
        old_path = _document_path(old)
        if old_bounds and old_path:
            old_physical_start, old_physical_end = old_bounds
            targets = new_by_document.get(old_path, [])
            for target, span in targets:
                if str(target.get("progress_unit") or "") != "sentence":
                    continue
                target_bounds = _sentence_bounds(target)
                if target_bounds is None:
                    continue
                if span is not None:
                    target_bounds = (span["physical_start"], span["physical_end"])
                overlap_start = max(old_physical_start, target_bounds[0])
                overlap_end = min(old_physical_end, target_bounds[1])
                old_local_start = max(0, overlap_start - old_physical_start)
                old_local_end = min(old_total, overlap_end - old_physical_start)
                if old_local_end <= old_local_start:
                    continue
                segment = _segment(
                    old_start=old_local_start,
                    old_end=old_local_end,
                    target=target,
                    new_start=(
                        span["logical_start"] + overlap_start - target_bounds[0]
                        if span is not None
                        else overlap_start - target_bounds[0]
                    ),
                    reason="physical_sentence_range",
                )
                if span is not None:
                    segment["document_path"] = span["raw_document_path"]
                    segment["href"] = span["raw_document_path"]
                    segment["physical_sentence_start"] = (
                        span["physical_start"] - span["logical_start"]
                    )
                segments.append(segment)

        if not segments:
            target = _direct_match(old, new_snapshots)
            if target is not None:
                segments.append(
                    _segment(
                        old_start=0,
                        old_end=max(old_total, 1),
                        target=target,
                        new_start=0,
                        reason="stable_locator",
                    )
                )

        if not segments:
            unmapped.append(old_source_id)
            continue

        segments.sort(
            key=lambda value: (value["old_start"], value["old_end"], value["source_id"])
        )
        mapped_anchor_count = _merged_interval_size(
            (int(segment["old_start"]), int(segment["old_end"])) for segment in segments
        )
        if is_sentence:
            mapped_sentence_anchors += min(mapped_anchor_count, old_total)
        primary = max(
            segments,
            key=lambda value: (
                int(value["old_end"]) - int(value["old_start"]),
                -int(value["old_start"]),
            ),
        )
        aliases[old_source_id] = {
            "progress_unit": str(old.get("progress_unit") or "sentence"),
            "old_total": old_total,
            "default_source_id": primary["source_id"],
            "segments": segments,
        }

    return {
        "schema_version": EPUB_UNIT_ALIAS_SCHEMA_VERSION,
        "target_unit_model_version": EPUB_UNIT_MODEL_VERSION,
        "aliases": aliases,
        "unmapped_source_ids": sorted(unmapped),
        "stats": {
            "old_units": len(old_snapshots),
            "mapped_units": len(aliases),
            "unmapped_units": len(unmapped),
            "mapped_sentence_anchors": mapped_sentence_anchors,
            "total_sentence_anchors": total_sentence_anchors,
        },
    }


def merge_epub_unit_alias_payload(
    existing: Mapping[str, Any] | None,
    current: Mapping[str, Any],
) -> dict[str, Any]:
    existing_aliases = (
        dict(existing.get("aliases") or {})
        if isinstance(existing, Mapping)
        and int(existing.get("schema_version") or 0) == EPUB_UNIT_ALIAS_SCHEMA_VERSION
        else {}
    )
    current_aliases = dict(current.get("aliases") or {})
    merged_aliases = {**existing_aliases, **current_aliases}
    unmapped = set(
        existing.get("unmapped_source_ids") or []
        if isinstance(existing, Mapping)
        else []
    )
    unmapped.update(current.get("unmapped_source_ids") or [])
    unmapped.difference_update(merged_aliases)
    return {
        "schema_version": EPUB_UNIT_ALIAS_SCHEMA_VERSION,
        "target_unit_model_version": EPUB_UNIT_MODEL_VERSION,
        "aliases": merged_aliases,
        "unmapped_source_ids": sorted(unmapped),
        "stats": dict(current.get("stats") or {}),
    }


def resolve_epub_unit_alias(
    payload: Mapping[str, Any] | None,
    source_id: str,
    anchor_index: int | None = None,
    *,
    strict_anchor: bool = False,
) -> ResolvedEpubUnitAlias | None:
    if not isinstance(payload, Mapping):
        return None
    if int(payload.get("schema_version") or 0) != EPUB_UNIT_ALIAS_SCHEMA_VERSION:
        return None
    alias = dict(payload.get("aliases") or {}).get(source_id)
    if not isinstance(alias, Mapping):
        return None
    segments = [
        segment
        for segment in alias.get("segments") or []
        if isinstance(segment, Mapping)
        and segment.get("source_id")
        and int(segment.get("old_end") or 0) > int(segment.get("old_start") or 0)
    ]
    if not segments:
        return None

    if anchor_index is None:
        default_source_id = str(alias.get("default_source_id") or "")
        default_segments = [
            segment
            for segment in segments
            if str(segment.get("source_id") or "") == default_source_id
        ]
        selected = max(
            default_segments or segments,
            key=lambda segment: (
                int(segment["old_end"]) - int(segment["old_start"]),
                -int(segment["old_start"]),
            ),
        )
        requested_anchor = int(selected["old_start"])
        effective_old_anchor = requested_anchor
    else:
        requested_anchor = max(int(anchor_index), 0)
        containing = [
            segment
            for segment in segments
            if int(segment["old_start"]) <= requested_anchor < int(segment["old_end"])
        ]
        if containing:
            selected = containing[0]
            effective_old_anchor = requested_anchor
        elif strict_anchor:
            return None
        else:
            selected = min(
                segments,
                key=lambda segment: min(
                    abs(requested_anchor - int(segment["old_start"])),
                    abs(requested_anchor - (int(segment["old_end"]) - 1)),
                ),
            )
            effective_old_anchor = min(
                max(requested_anchor, int(selected["old_start"])),
                int(selected["old_end"]) - 1,
            )

    new_total = max(int(selected.get("new_total") or 0), 0)
    if new_total <= 0:
        return None
    new_anchor = int(selected.get("new_start") or 0) + (
        effective_old_anchor - int(selected["old_start"])
    )
    new_anchor = min(max(new_anchor, 0), new_total - 1)
    locator_context = {
        field: selected[field]
        for field in _LOCATOR_FIELDS
        if selected.get(field) not in (None, "")
    }
    physical_sentence_index: int | None = None
    try:
        physical_sentence_index = int(selected["physical_sentence_start"]) + new_anchor
        locator_context["physical_sentence_index"] = physical_sentence_index
    except (KeyError, TypeError, ValueError):
        pass
    return ResolvedEpubUnitAlias(
        source_id=str(selected["source_id"]),
        anchor_index=new_anchor,
        total=new_total,
        physical_sentence_index=physical_sentence_index,
        locator_context=locator_context,
    )


def _timestamp_value(value: datetime | None) -> float:
    if value is None:
        return 0.0
    try:
        return value.timestamp()
    except (OSError, OverflowError, ValueError):
        return 0.0


def _candidate_is_newer(
    candidate_updated_at: datetime | None,
    candidate_anchor: int,
    existing_updated_at: datetime | None,
    existing_anchor: int,
) -> bool:
    return (
        _timestamp_value(candidate_updated_at),
        int(candidate_anchor),
    ) > (
        _timestamp_value(existing_updated_at),
        int(existing_anchor),
    )


def _target_source_ids(aliases: Mapping[str, Any]) -> set[str]:
    return {
        str(segment.get("source_id") or "")
        for alias in aliases.values()
        if isinstance(alias, Mapping)
        for segment in alias.get("segments") or []
        if isinstance(segment, Mapping) and segment.get("source_id")
    }


async def migrate_epub_review_records(
    db: AsyncSession,
    alias_payload: Mapping[str, Any],
    *,
    merge_pristine_content_review_conflicts: bool = False,
) -> EpubUnitReferenceMigrationStats:
    aliases = dict(alias_payload.get("aliases") or {})
    old_source_ids = sorted(
        set(aliases) | set(alias_payload.get("unmapped_source_ids") or [])
    )
    if not old_source_ids:
        return EpubUnitReferenceMigrationStats()

    target_source_ids = _target_source_ids(aliases)
    canonical_review_rows = list(
        (
            await db.scalars(
                select(ReviewItem).where(ReviewItem.source_id.in_(target_source_ids))
            )
        ).all()
        if target_source_ids
        else []
    )
    review_by_key = {
        (row.user_id, row.source_id, row.sentence_index): row
        for row in canonical_review_rows
    }
    review_rows = list(
        (
            await db.scalars(
                select(ReviewItem)
                .where(ReviewItem.source_id.in_(old_source_ids))
                .order_by(ReviewItem.id.asc())
            )
        ).all()
    )
    migrated_review_items = 0
    conflicted_review_items = 0
    unmapped_review_items = 0
    for row in review_rows:
        resolved = resolve_epub_unit_alias(
            alias_payload,
            row.source_id,
            int(row.sentence_index),
            strict_anchor=True,
        )
        if resolved is None:
            unmapped_review_items += 1
            continue
        review_key = (row.user_id, resolved.source_id, resolved.anchor_index)
        existing = review_by_key.get(review_key)
        if existing is not None and existing is not row:
            conflicted_review_items += 1
            continue
        row.source_id = resolved.source_id
        row.sentence_index = resolved.anchor_index
        review_by_key[review_key] = row
        migrated_review_items += 1

    canonical_content_review_stmt = (
        select(ContentReviewItem)
        .where(
            ContentReviewItem.review_type == "reading_chapter",
            ContentReviewItem.content_scope_id.in_(target_source_ids),
        )
        .order_by(ContentReviewItem.id.asc())
    )
    if merge_pristine_content_review_conflicts:
        canonical_content_review_stmt = canonical_content_review_stmt.with_for_update()
    canonical_content_review_rows = list(
        (await db.scalars(canonical_content_review_stmt)).all()
        if target_source_ids
        else []
    )
    content_review_by_key = {
        (row.user_id, row.review_type, row.content_scope_id): row
        for row in canonical_content_review_rows
    }
    content_review_stmt = (
        select(ContentReviewItem)
        .where(
            ContentReviewItem.review_type == "reading_chapter",
            ContentReviewItem.content_scope_id.in_(old_source_ids),
        )
        .order_by(ContentReviewItem.id.asc())
    )
    if merge_pristine_content_review_conflicts:
        content_review_stmt = content_review_stmt.with_for_update()
    content_review_rows = list((await db.scalars(content_review_stmt)).all())
    content_review_history_ids: set[int] = set()
    if merge_pristine_content_review_conflicts:
        candidate_ids = {
            int(row.id)
            for row in [*canonical_content_review_rows, *content_review_rows]
        }
        if candidate_ids:
            content_review_history_ids.update(
                int(value)
                for value in (
                    await db.scalars(
                        select(ContentReviewSignal.review_item_id).where(
                            ContentReviewSignal.review_item_id.in_(candidate_ids)
                        )
                    )
                ).all()
            )
            content_review_history_ids.update(
                int(value)
                for value in (
                    await db.scalars(
                        select(ContentReviewSession.review_item_id).where(
                            ContentReviewSession.review_item_id.in_(candidate_ids)
                        )
                    )
                ).all()
            )
    migrated_content_review_items = 0
    merged_content_review_items = 0
    conflicted_content_review_items = 0
    unmapped_content_review_items = 0
    resolved_content_review_groups: dict[
        tuple[str, str, str], list[ContentReviewItem]
    ] = {}
    for row in content_review_rows:
        resolved = resolve_epub_unit_alias(alias_payload, row.content_scope_id)
        if resolved is None:
            unmapped_content_review_items += 1
            continue
        content_review_key = (row.user_id, row.review_type, resolved.source_id)
        resolved_content_review_groups.setdefault(content_review_key, []).append(row)

    for content_review_key, legacy_rows in resolved_content_review_groups.items():
        existing = content_review_by_key.get(content_review_key)
        if not merge_pristine_content_review_conflicts:
            for row in legacy_rows:
                if existing is not None and existing is not row:
                    conflicted_content_review_items += 1
                    continue
                row.content_scope_id = content_review_key[2]
                content_review_by_key[content_review_key] = row
                existing = row
                migrated_content_review_items += 1
            continue

        rows_by_id = {int(row.id): row for row in legacy_rows}
        if existing is not None:
            rows_by_id[int(existing.id)] = existing
        group = sorted(rows_by_id.values(), key=lambda value: int(value.id))

        if len(group) == 1:
            winner = group[0]
            if winner.content_scope_id != content_review_key[2]:
                winner.content_scope_id = content_review_key[2]
                migrated_content_review_items += 1
            content_review_by_key[content_review_key] = winner
            continue

        group_is_pristine = all(
            row.status == "active"
            and int(row.current_stage or 0) == 0
            and row.last_reviewed_at is None
            and int(row.id) not in content_review_history_ids
            for row in group
        )
        if not group_is_pristine:
            conflicted_content_review_items += len(group) - 1
            continue

        earliest_due_row = min(
            group,
            key=lambda value: (
                _timestamp_value(value.next_due_at),
                _timestamp_value(value.created_at),
                int(value.id),
            ),
        )
        winner = existing if existing is not None else earliest_due_row
        if winner is not earliest_due_row:
            winner.next_due_at = earliest_due_row.next_due_at
        for loser in group:
            if loser is not winner:
                await db.delete(loser)
        if winner.content_scope_id != content_review_key[2]:
            winner.content_scope_id = content_review_key[2]
            migrated_content_review_items += 1
        content_review_by_key[content_review_key] = winner
        merged_content_review_items += len(group) - 1

    return EpubUnitReferenceMigrationStats(
        migrated_review_items=migrated_review_items,
        conflicted_review_items=conflicted_review_items,
        unmapped_review_items=unmapped_review_items,
        migrated_content_review_items=migrated_content_review_items,
        merged_content_review_items=merged_content_review_items,
        conflicted_content_review_items=conflicted_content_review_items,
        unmapped_content_review_items=unmapped_content_review_items,
    )


async def migrate_epub_progress_records(
    db: AsyncSession,
    alias_payload: Mapping[str, Any],
) -> EpubUnitReferenceMigrationStats:
    aliases = dict(alias_payload.get("aliases") or {})
    old_source_ids = sorted(
        set(aliases) | set(alias_payload.get("unmapped_source_ids") or [])
    )
    if not old_source_ids:
        return EpubUnitReferenceMigrationStats()

    migrated_progress = 0
    merged_progress = 0
    unmapped_progress = 0
    progress_rows = list(
        (
            await db.scalars(
                select(ContentProgress).where(
                    ContentProgress.source_type == "epub",
                    ContentProgress.source_id.in_(old_source_ids),
                )
            )
        ).all()
    )
    target_progress_ids = _target_source_ids(aliases)
    canonical_progress_rows = list(
        (
            await db.scalars(
                select(ContentProgress).where(
                    ContentProgress.source_type == "epub",
                    ContentProgress.source_id.in_(target_progress_ids),
                )
            )
        ).all()
        if target_progress_ids
        else []
    )
    progress_by_key = {
        (row.user_id, row.source_type, row.source_id): row
        for row in canonical_progress_rows
    }
    for row in progress_rows:
        resolved = resolve_epub_unit_alias(
            alias_payload,
            row.source_id,
            int(row.anchor_index or 0),
        )
        if resolved is None:
            unmapped_progress += 1
            continue
        if (
            row.source_id == resolved.source_id
            and row.anchor_index == resolved.anchor_index
        ):
            continue
        progress_key = (row.user_id, row.source_type, resolved.source_id)
        existing = progress_by_key.get(progress_key)
        if existing is row:
            existing = None
        counted_anchor = None
        if row.word_counted_anchor_index is not None:
            counted = resolve_epub_unit_alias(
                alias_payload,
                row.source_id,
                int(row.word_counted_anchor_index),
            )
            if counted is not None and counted.source_id == resolved.source_id:
                counted_anchor = counted.anchor_index

        if existing is None:
            row.source_id = resolved.source_id
            row.anchor_index = resolved.anchor_index
            row.word_counted_anchor_index = counted_anchor
            if counted_anchor is None:
                row.word_counted_total = 0
            progress_by_key[progress_key] = row
            migrated_progress += 1
            continue

        if _candidate_is_newer(
            row.updated_at,
            resolved.anchor_index,
            existing.updated_at,
            existing.anchor_index,
        ):
            existing.anchor_kind = row.anchor_kind
            existing.anchor_index = resolved.anchor_index
            existing.word_counted_anchor_index = counted_anchor
            existing.word_counted_total = (
                int(row.word_counted_total or 0) if counted_anchor is not None else 0
            )
            existing.is_completed = bool(row.is_completed)
            existing.completed_at = row.completed_at
            existing.updated_at = row.updated_at
        existing.created_at = min(existing.created_at, row.created_at)
        await db.delete(row)
        merged_progress += 1

    migrated_cursors = 0
    merged_cursors = 0
    unmapped_cursors = 0
    cursor_rows = list(
        (
            await db.scalars(
                select(ContentProgressCursor).where(
                    ContentProgressCursor.source_type == "epub",
                    ContentProgressCursor.content_id.in_(old_source_ids),
                )
            )
        ).all()
    )
    target_cursor_ids = target_progress_ids
    canonical_cursor_rows = list(
        (
            await db.scalars(
                select(ContentProgressCursor).where(
                    ContentProgressCursor.source_type == "epub",
                    ContentProgressCursor.content_id.in_(target_cursor_ids),
                )
            )
        ).all()
        if target_cursor_ids
        else []
    )
    cursor_by_key = {
        (row.user_id, row.source_type, row.content_id): row
        for row in canonical_cursor_rows
    }
    for row in cursor_rows:
        locator = dict(row.locator or {})
        raw_anchor = locator.get("sentence_index")
        try:
            old_anchor = int(raw_anchor)
        except (TypeError, ValueError):
            old_anchor = max(int(round(float(row.position_seconds or 0))) - 1, 0)
        resolved = resolve_epub_unit_alias(alias_payload, row.content_id, old_anchor)
        if resolved is None:
            unmapped_cursors += 1
            continue
        if row.content_id == resolved.source_id and old_anchor == resolved.anchor_index:
            continue
        canonical_locator = build_sentence_progress_locator(
            resolved.source_id,
            resolved.anchor_index,
            resolved.total,
            locator_context=resolved.locator_context,
        )
        cursor_key = (row.user_id, row.source_type, resolved.source_id)
        existing = cursor_by_key.get(cursor_key)
        if existing is row:
            existing = None
        if existing is None:
            row.content_id = resolved.source_id
            row.track_index = 0
            row.position_seconds = float(resolved.anchor_index + 1)
            row.duration_seconds = float(resolved.total)
            row.is_finished = bool(resolved.anchor_index + 1 >= resolved.total)
            row.locator = canonical_locator
            cursor_by_key[cursor_key] = row
            migrated_cursors += 1
            continue

        if _candidate_is_newer(
            row.updated_at,
            resolved.anchor_index,
            existing.updated_at,
            max(int(round(float(existing.position_seconds or 0))) - 1, 0),
        ):
            existing.track_index = 0
            existing.position_seconds = float(resolved.anchor_index + 1)
            existing.duration_seconds = float(resolved.total)
            existing.is_finished = bool(resolved.anchor_index + 1 >= resolved.total)
            existing.last_mode = row.last_mode
            existing.locator = canonical_locator
            existing.updated_at = row.updated_at
        existing.created_at = min(existing.created_at, row.created_at)
        await db.delete(row)
        merged_cursors += 1

    return EpubUnitReferenceMigrationStats(
        migrated_progress=migrated_progress,
        merged_progress=merged_progress,
        unmapped_progress=unmapped_progress,
        migrated_cursors=migrated_cursors,
        merged_cursors=merged_cursors,
        unmapped_cursors=unmapped_cursors,
    )


async def migrate_epub_unit_references(
    db: AsyncSession,
    alias_payload: Mapping[str, Any],
) -> EpubUnitReferenceMigrationStats:
    progress = await migrate_epub_progress_records(db, alias_payload)
    reviews = await migrate_epub_review_records(db, alias_payload)
    return EpubUnitReferenceMigrationStats(
        migrated_progress=progress.migrated_progress,
        merged_progress=progress.merged_progress,
        unmapped_progress=progress.unmapped_progress,
        migrated_cursors=progress.migrated_cursors,
        merged_cursors=progress.merged_cursors,
        unmapped_cursors=progress.unmapped_cursors,
        migrated_review_items=reviews.migrated_review_items,
        conflicted_review_items=reviews.conflicted_review_items,
        unmapped_review_items=reviews.unmapped_review_items,
        migrated_content_review_items=reviews.migrated_content_review_items,
        merged_content_review_items=reviews.merged_content_review_items,
        conflicted_content_review_items=reviews.conflicted_content_review_items,
        unmapped_content_review_items=reviews.unmapped_content_review_items,
    )
