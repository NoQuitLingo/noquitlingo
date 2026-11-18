from __future__ import annotations

import logging
import posixpath
import unicodedata
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Iterable, Mapping, Sequence
from urllib.parse import unquote
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.learning.reading_target_review_orm import ReadingReviewTargetOrigin
from app.models.orm import (
    ContentProgress,
    ContentProgressCursor,
    ReadingReviewItem,
    SentenceReviewItem,
)
from app.services.content.reading.content_note_locator_migration import (
    migrate_epub_content_note_locators,
)
from app.services.content.reading.reading_review_locator_migration import (
    ReadingReviewLocatorMigrationError,
    plan_reading_review_locators,
)
from app.services.content.reading.reading_target_locator_migration import (
    migrate_epub_reading_target_locators,
)
from app.services.core.source_id import EPUB_UNIT_MODEL_VERSION, parse_source_id
from app.services.learning.progress_cursor_service import (
    build_sentence_progress_locator,
)
from app.services.learning.progress_activity import progress_activity_at

logger = logging.getLogger(__name__)

EPUB_UNIT_ALIAS_SCHEMA_VERSION = 1
EPUB_UNIT_ALIAS_DETAIL_KEY = "epub_unit_aliases"
# Version 1 required complete exact sentence correspondence. Version 2 permits
# explicit proportional fallback inside a uniquely matched logical unit while
# retaining exact mappings wherever they exist. Version 3 brings user-authored
# note locators into the same fail-closed migration transaction. Version 4 also
# admits an independently unique, exact preserved sentence span when recovery
# adds previously unselected content elsewhere in the same physical document.
# Version 5 migrates live Reading Review evidence/session coordinates and keys
# with exact-only ownership, preserving completed history and deduplication.
# Version 6 also admits complete one-to-many physical partitions certified by
# the producer against the actual full-document sentence stream. Version 7
# reconciles historical Reading Review key sources only with exact alias proof.
# Version 8 moves unified Reading targets through exact aliases without changing
# UUIDs, attempts or retained original aggregate/history records.
# Version 9 retains explicitly unresolved target material as historical-only,
# without refusing otherwise proven canonical relocation or changing originals.
EPUB_REFERENCE_MIGRATION_POLICY_VERSION = 9
# Retained aliases may traverse every older generation, including unversioned
# v1 ids. Keep a finite budget that does not strand a valid chain at v10+.
_EPUB_UNIT_ALIAS_MAX_HOPS = max(8, EPUB_UNIT_MODEL_VERSION)
_EPUB_REVIEW_PROBLEM_LOG_LIMIT = 50
_EXACT_SENTENCE_SEGMENT_REASONS = frozenset(
    {
        "physical_sentence_range",
        "preserved_sentence_anchor_digest",
        "previous_sentence_anchor_pairs",
        "previous_sentence_anchor_map",
    }
)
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
    exact_text_review_items: int = 0
    conflicted_review_items: int = 0
    unmapped_review_items: int = 0
    migrated_reading_review_items: int = 0
    conflicted_reading_review_items: int = 0
    unmapped_reading_review_items: int = 0
    migrated_reading_targets: int = 0
    conflicted_reading_targets: int = 0
    unmapped_reading_targets: int = 0
    unresolved_reading_targets: int = 0
    migrated_notes: int = 0
    conflicted_notes: int = 0
    unmapped_notes: int = 0

    def as_dict(self) -> dict[str, int]:
        return {
            "migrated_progress": self.migrated_progress,
            "merged_progress": self.merged_progress,
            "unmapped_progress": self.unmapped_progress,
            "migrated_cursors": self.migrated_cursors,
            "merged_cursors": self.merged_cursors,
            "unmapped_cursors": self.unmapped_cursors,
            "migrated_review_items": self.migrated_review_items,
            "exact_text_review_items": self.exact_text_review_items,
            "conflicted_review_items": self.conflicted_review_items,
            "unmapped_review_items": self.unmapped_review_items,
            "migrated_reading_review_items": self.migrated_reading_review_items,
            "conflicted_reading_review_items": self.conflicted_reading_review_items,
            "unmapped_reading_review_items": self.unmapped_reading_review_items,
            "migrated_reading_targets": self.migrated_reading_targets,
            "conflicted_reading_targets": self.conflicted_reading_targets,
            "unmapped_reading_targets": self.unmapped_reading_targets,
            "unresolved_reading_targets": self.unresolved_reading_targets,
            "migrated_notes": self.migrated_notes,
            "conflicted_notes": self.conflicted_notes,
            "unmapped_notes": self.unmapped_notes,
        }


class EpubReviewReferenceMigrationError(RuntimeError):
    """Raised when automatic reindexing would strand learning references."""


def _raise_if_epub_review_reference_migration_unsafe(
    stats: EpubUnitReferenceMigrationStats,
) -> None:
    unsafe_counts = {
        "unmapped_progress": stats.unmapped_progress,
        "unmapped_cursors": stats.unmapped_cursors,
        "conflicted_review_items": stats.conflicted_review_items,
        "unmapped_review_items": stats.unmapped_review_items,
        "conflicted_reading_review_items": stats.conflicted_reading_review_items,
        "unmapped_reading_review_items": stats.unmapped_reading_review_items,
        "conflicted_reading_targets": stats.conflicted_reading_targets,
        "unmapped_reading_targets": stats.unmapped_reading_targets,
        "conflicted_notes": stats.conflicted_notes,
        "unmapped_notes": stats.unmapped_notes,
    }
    failures = [f"{key}={value}" for key, value in unsafe_counts.items() if value]
    if failures:
        raise EpubReviewReferenceMigrationError(
            "EPUB reference migration cannot commit: " + ", ".join(failures)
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


def _normalized_sentence_text(value: Any) -> str:
    return " ".join(unicodedata.normalize("NFKC", str(value or "")).casefold().split())


def _unique_sentence_text_index(
    sentence_text: Any,
    target_sentences: Sequence[str],
) -> int | None:
    normalized = _normalized_sentence_text(sentence_text)
    if not normalized:
        return None
    matches = [
        index
        for index, candidate in enumerate(target_sentences)
        if _normalized_sentence_text(candidate) == normalized
    ]
    return matches[0] if len(matches) == 1 else None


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
            previous_unit_model_version = int(
                span.get("previous_unit_model_version") or 0
            )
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
                "sentence_anchor_digest": str(span.get("sentence_anchor_digest") or ""),
                "previous_unit_model_version": previous_unit_model_version,
                "previous_sentence_anchor_map": list(
                    span.get("previous_sentence_anchor_map")
                    if isinstance(span.get("previous_sentence_anchor_map"), list)
                    else []
                ),
                "previous_sentence_anchor_pairs": list(
                    span.get("previous_sentence_anchor_pairs")
                    if isinstance(span.get("previous_sentence_anchor_pairs"), list)
                    else []
                ),
            }
        )
    return result


def _unit_sentence_spans(unit: Mapping[str, Any]) -> list[dict[str, Any]]:
    spans = _document_spans(unit)
    if spans:
        return spans

    path = _document_path(unit)
    bounds = _sentence_bounds(unit)
    if not path or bounds is None:
        return []
    physical_start, physical_end = bounds
    logical_end = min(
        max(int(unit.get("progress_total") or 0), 0),
        physical_end - physical_start,
    )
    if logical_end <= 0:
        return []
    detail = _detail(unit)
    try:
        previous_unit_model_version = int(
            detail.get("previous_unit_model_version") or 0
        )
    except (TypeError, ValueError):
        previous_unit_model_version = 0
    return [
        {
            "document_path": path,
            "raw_document_path": str(
                detail.get("document_path")
                or detail.get("href")
                or detail.get("toc_href")
                or ""
            ).split("#", 1)[0],
            "physical_start": physical_start,
            "physical_end": physical_start + logical_end,
            "logical_start": 0,
            "logical_end": logical_end,
            "sentence_anchor_digest": str(detail.get("sentence_anchor_digest") or ""),
            "previous_unit_model_version": previous_unit_model_version,
            "previous_sentence_anchor_map": list(
                detail.get("previous_sentence_anchor_map")
                if isinstance(detail.get("previous_sentence_anchor_map"), list)
                else []
            ),
            "previous_sentence_anchor_pairs": list(
                detail.get("previous_sentence_anchor_pairs")
                if isinstance(detail.get("previous_sentence_anchor_pairs"), list)
                else []
            ),
        }
    ]


def _merged_intervals(
    intervals: Iterable[tuple[int, int]],
) -> tuple[tuple[int, int], ...]:
    normalized = sorted((start, end) for start, end in intervals if end > start)
    if not normalized:
        return ()
    merged: list[tuple[int, int]] = []
    current_start, current_end = normalized[0]
    for start, end in normalized[1:]:
        if start <= current_end:
            current_end = max(current_end, end)
            continue
        merged.append((current_start, current_end))
        current_start, current_end = start, end
    merged.append((current_start, current_end))
    return tuple(merged)


def _document_anchor_layout_is_stable(
    old_spans: Sequence[Mapping[str, Any]],
    new_spans: Sequence[Mapping[str, Any]],
) -> bool:
    old_coverage = _merged_intervals(
        (int(span["physical_start"]), int(span["physical_end"])) for span in old_spans
    )
    new_coverage = _merged_intervals(
        (int(span["physical_start"]), int(span["physical_end"])) for span in new_spans
    )
    if not old_coverage or old_coverage != new_coverage:
        return False

    old_has_digests = any(span.get("sentence_anchor_digest") for span in old_spans)
    new_has_digests = any(span.get("sentence_anchor_digest") for span in new_spans)
    if not old_has_digests or not new_has_digests:
        # Legacy unit models did not persist sentence digests. Equal physical
        # coverage is the strongest identity evidence available for them.
        return True
    if not all(span.get("sentence_anchor_digest") for span in old_spans) or not all(
        span.get("sentence_anchor_digest") for span in new_spans
    ):
        return False

    def digest_signature(
        spans: Sequence[Mapping[str, Any]],
    ) -> tuple[tuple[int, int, str], ...]:
        return tuple(
            sorted(
                (
                    int(span["physical_start"]),
                    int(span["physical_end"]),
                    str(span["sentence_anchor_digest"]),
                )
                for span in spans
            )
        )

    return digest_signature(old_spans) == digest_signature(new_spans)


def _certified_full_document_layouts(
    old_units: Sequence[Any], new_units: Sequence[Mapping[str, Any]]
) -> set[str]:
    """Opt in to a producer-certified repartition, without sanitizing its proof.

    A fragment digest cannot be combined with other SHA-256 digests to prove a
    document. The producer must certify its actual ordered content; this reader
    verifies the complete declarations and matches the old whole-owner digest.
    The anchor policy is unchanged, and absent evidence preserves legacy behavior.
    """
    digest_key = "physical_document_sentence_anchor_digest"
    count_key = "physical_document_sentence_count"

    def value(unit, name, default=None):
        return (
            unit.get(name, default)
            if isinstance(unit, Mapping)
            else getattr(unit, name, default)
        )

    def valid_digest(digest):
        return (
            isinstance(digest, str)
            and len(digest) == 64
            and all(char in "0123456789abcdef" for char in digest)
        )

    def raw_spans(unit):
        detail = value(unit, "detail_json")
        spans = detail.get("document_spans") if isinstance(detail, Mapping) else None
        return spans if isinstance(spans, list) else []

    if not any(
        isinstance(span, Mapping) and (digest_key in span or count_key in span)
        for unit in new_units
        for span in raw_spans(unit)
    ):
        return set()

    def declarations(units):
        identities = set()
        seen_ids = set()
        groups = {}
        blocked = set()
        for unit in units:
            source_id = value(unit, "source_id")
            if not isinstance(source_id, str) or len(source_id.split(":")) != 3:
                return None
            parsed = parse_source_id(source_id)
            if parsed is None or parsed.source_type != "epub" or parsed.unit_index < 0:
                return None
            if source_id in seen_ids:
                return None
            seen_ids.add(source_id)
            identities.add(parsed.item_id)
            detail = value(unit, "detail_json")
            if not isinstance(detail, Mapping):
                return None
            spans = detail.get("document_spans")
            if value(unit, "progress_unit") != "sentence":
                # Page owners can identify their document through the same
                # top-level fallback used by the effective span reader.
                blocked.add(_document_path({"detail_json": dict(detail)}))
                for span in spans if isinstance(spans, list) else []:
                    if isinstance(span, Mapping):
                        blocked.add(_normalized_path(span.get("document_path")))
                continue
            total = value(unit, "progress_total")
            if (
                type(total) is not int
                or total <= 0
                or not isinstance(spans, list)
                or not spans
            ):
                return None
            logical_intervals = []
            for span in spans:
                if not isinstance(span, Mapping):
                    return None
                previous_version = span.get("previous_unit_model_version")
                if previous_version is not None and (
                    type(previous_version) is not int or previous_version < 0
                ):
                    return None
                raw_path = span.get("document_path")
                if (
                    not isinstance(raw_path, str)
                    or not raw_path
                    or not _normalized_path(raw_path)
                ):
                    return None
                fields = [
                    span.get(k)
                    for k in (
                        "physical_start",
                        "physical_end",
                        "logical_start",
                        "logical_end",
                    )
                ]
                if any(type(field) is not int for field in fields):
                    return None
                ps, pe, ls, le = fields
                if (
                    ps < 0
                    or ls < 0
                    or pe <= ps
                    or le <= ls
                    or pe - ps != le - ls
                    or le > total
                ):
                    return None
                if not valid_digest(span.get("sentence_anchor_digest")):
                    return None
                logical_intervals.append((ls, le))
                groups.setdefault(_normalized_path(raw_path), []).append((span, total))
            logical_intervals.sort()
            if any(
                left[1] > right[0]
                for left, right in zip(logical_intervals, logical_intervals[1:])
            ):
                return None
            # Bind this owner's raw proof to the exact non-fallback spans the
            # mapper will consume. A dropped span must not enable unverified
            # top-level coordinates, even if those form a plausible partition.
            effective = _document_spans(snapshot_epub_unit(unit))
            bounds = ("physical_start", "physical_end", "logical_start", "logical_end")
            if len(effective) != len(spans) or any(
                (
                    parsed_span["raw_document_path"],
                    parsed_span["document_path"],
                    *(parsed_span[key] for key in bounds),
                    parsed_span["sentence_anchor_digest"],
                )
                != (
                    raw_span["document_path"],
                    _normalized_path(raw_span["document_path"]),
                    *(raw_span[key] for key in bounds),
                    raw_span["sentence_anchor_digest"],
                )
                for raw_span, parsed_span in zip(spans, effective)
            ):
                return None
        if len(identities) != 1:
            return None
        return identities, groups, blocked

    old = declarations(old_units)
    new = declarations(new_units)
    if old is None or new is None or old[0] != new[0]:
        return set()
    certified = set()
    for path, pieces in new[1].items():
        prior = old[1].get(path, [])
        if len(prior) != 1 or path in old[2] or path in new[2]:
            continue
        original, old_total = prior[0]
        count = original["physical_end"]
        digest = original["sentence_anchor_digest"]
        if (
            original["physical_start"] != 0
            or original["logical_start"] != 0
            or original["logical_end"] != count
            or old_total != count
        ):
            continue
        # Normalized aliases must never conceal two distinct raw documents.
        if {span["document_path"] for span, _ in [*prior, *pieces]} != {
            original["document_path"]
        }:
            continue
        cursor = 0
        for span, _ in sorted(pieces, key=lambda item: item[0]["physical_start"]):
            if (
                span["physical_start"] != cursor
                or span.get(digest_key) != digest
                or type(span.get(count_key)) is not int
                or span[count_key] != count
            ):
                break
            cursor = span["physical_end"]
        else:
            if cursor == count:
                certified.add(path)
    return certified


def _preserved_digest_span_target(
    old_span: Mapping[str, Any],
    old_document_spans: Sequence[Mapping[str, Any]],
    new_document_spans: Sequence[tuple[dict[str, Any], dict[str, Any]]],
) -> tuple[dict[str, Any], dict[str, Any]] | None:
    """Match an entire retained owner, not an inferred physical overlap.

    Whole-document coverage may legitimately grow after selection recovery.
    The exact length-prefixed sentence digest must identify one complete span
    on BOTH sides of this document. Repeated passages, malformed/nonlinear
    spans and overlapping target owners never gain this shortcut.
    """

    def identity(span: Mapping[str, Any]) -> tuple[str, int] | None:
        digest = str(span.get("sentence_anchor_digest") or "")
        count = int(span["physical_end"]) - int(span["physical_start"])
        if (
            len(digest) != 64
            or any(character not in "0123456789abcdef" for character in digest)
            or count <= 0
            or int(span["physical_start"]) < 0
            or int(span["logical_start"]) < 0
            or int(span["logical_end"]) - int(span["logical_start"]) != count
        ):
            return None
        return digest, count

    key = identity(old_span)
    if key is None or sum(identity(span) == key for span in old_document_spans) != 1:
        return None
    matches = [
        (unit, span)
        for unit, span in new_document_spans
        if unit.get("progress_unit") == "sentence" and identity(span) == key
    ]
    if len(matches) != 1:
        return None
    target, target_span = matches[0]
    if int(target_span["logical_end"]) > int(target.get("progress_total") or 0):
        return None
    for other_unit, other_span in new_document_spans:
        if other_span is target_span and other_unit is target:
            continue
        if max(
            int(target_span["physical_start"]), int(other_span["physical_start"])
        ) < min(int(target_span["physical_end"]), int(other_span["physical_end"])):
            return None
    return target, target_span


def _previous_model_segments(
    *,
    old_span: Mapping[str, Any],
    target: Mapping[str, Any],
    target_span: Mapping[str, Any],
    old_model_version: int,
) -> list[dict[str, Any]]:
    """Build only explicitly proven previous-model sentence mappings.

    Pair metadata uses whole-physical-document sentence ordinals and therefore
    survives both logical-unit splits and merges. The older dense map format is
    retained for compatibility with v4-to-v5 indexes.
    """

    try:
        previous_model_version = int(
            target_span.get("previous_unit_model_version") or 0
        )
    except (TypeError, ValueError):
        return []
    if previous_model_version != old_model_version:
        return []

    old_physical_start = int(old_span["physical_start"])
    old_physical_end = int(old_span["physical_end"])
    target_physical_start = int(target_span["physical_start"])
    target_physical_end = int(target_span["physical_end"])
    if old_physical_start < 0 or old_physical_end < old_physical_start:
        return []
    if target_physical_start < 0 or target_physical_end < target_physical_start:
        return []

    pairs: list[tuple[int, int]] = []
    reason = "previous_sentence_anchor_pairs"
    raw_pairs = target_span.get("previous_sentence_anchor_pairs")
    if isinstance(raw_pairs, list) and raw_pairs:
        physical_pairs: list[tuple[int, int]] = []
        try:
            for raw_pair in raw_pairs:
                if not isinstance(raw_pair, (list, tuple)) or len(raw_pair) != 2:
                    return []
                physical_pairs.append((int(raw_pair[0]), int(raw_pair[1])))
        except (TypeError, ValueError):
            return []
        if any(old < 0 or new < 0 for old, new in physical_pairs):
            return []
        if any(
            old >= next_old or new >= next_new
            for (old, new), (next_old, next_new) in zip(
                physical_pairs, physical_pairs[1:]
            )
        ):
            return []
        pairs = [
            (
                int(old_span["logical_start"]) + old - old_physical_start,
                int(target_span["logical_start"]) + new - target_physical_start,
            )
            for old, new in physical_pairs
            if old_physical_start <= old < old_physical_end
            and target_physical_start <= new < target_physical_end
        ]
    else:
        raw_anchor_map = target_span.get("previous_sentence_anchor_map")
        if not isinstance(raw_anchor_map, list):
            return []
        try:
            anchor_map = [int(value) for value in raw_anchor_map]
        except (TypeError, ValueError):
            return []
        if any(value < 0 for value in anchor_map) or any(
            current >= following
            for current, following in zip(anchor_map, anchor_map[1:])
        ):
            return []
        old_physical_count = old_physical_end - old_physical_start
        if old_physical_count != len(anchor_map):
            return []
        reason = "previous_sentence_anchor_map"
        pairs = [
            (
                int(old_span["logical_start"]) + old_offset,
                int(target_span["logical_start"])
                + target_physical_index
                - target_physical_start,
            )
            for old_offset, target_physical_index in enumerate(anchor_map)
            if target_physical_start <= target_physical_index < target_physical_end
        ]

    if not pairs:
        return []

    runs: list[tuple[int, int, int]] = []
    run_old_start, run_new_start = pairs[0]
    previous_old, previous_new = pairs[0]
    for old_anchor, new_anchor in pairs[1:]:
        if old_anchor == previous_old + 1 and new_anchor == previous_new + 1:
            previous_old, previous_new = old_anchor, new_anchor
            continue
        runs.append((run_old_start, previous_old + 1, run_new_start))
        run_old_start, run_new_start = old_anchor, new_anchor
        previous_old, previous_new = old_anchor, new_anchor
    runs.append((run_old_start, previous_old + 1, run_new_start))

    segments: list[dict[str, Any]] = []
    for old_start, old_end, new_start in runs:
        segment = _segment(
            old_start=old_start,
            old_end=old_end,
            target=target,
            new_start=new_start,
            reason=reason,
        )
        segment["document_path"] = target_span["raw_document_path"]
        segment["href"] = target_span["raw_document_path"]
        segment["physical_sentence_start"] = target_physical_start - int(
            target_span["logical_start"]
        )
        segments.append(segment)
    return segments


def build_epub_unit_identity_signatures(
    units: Sequence[Any],
) -> tuple[tuple[Any, ...], ...]:
    def normalized_int(value: Any) -> int | None:
        try:
            return int(value)
        except (TypeError, ValueError):
            return None

    signatures: list[tuple[Any, ...]] = []
    for unit in (snapshot_epub_unit(value) for value in units):
        detail = _detail(unit)
        document_spans = tuple(
            (
                span["document_path"],
                span["physical_start"],
                span["physical_end"],
                span["logical_start"],
                span["logical_end"],
                span["sentence_anchor_digest"],
            )
            for span in _document_spans(unit)
        )
        signatures.append(
            (
                str(unit.get("source_id") or ""),
                int(unit.get("unit_index") or 0),
                str(unit.get("progress_unit") or "sentence"),
                int(unit.get("progress_total") or 0),
                _normalized_path(detail.get("document_path")),
                _normalized_href(detail.get("href")),
                _normalized_href(detail.get("toc_href")),
                str(detail.get("start_fragment") or ""),
                str(detail.get("end_fragment") or ""),
                normalized_int(detail.get("physical_sentence_start")),
                normalized_int(detail.get("physical_sentence_end")),
                str(detail.get("sentence_anchor_digest") or ""),
                document_spans,
            )
        )
    return tuple(sorted(signatures, key=lambda value: (value[1], value[0])))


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


def _span_declares_previous_mapping(
    span: Mapping[str, Any],
    old_model_version: int,
) -> bool:
    try:
        previous_version = int(span.get("previous_unit_model_version") or 0)
    except (TypeError, ValueError):
        return False
    if previous_version != old_model_version:
        return False
    return bool(span.get("previous_sentence_anchor_pairs")) or bool(
        span.get("previous_sentence_anchor_map")
    )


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

    new_by_document: dict[str, list[tuple[dict[str, Any], dict[str, Any]]]] = {}
    for unit in new_snapshots:
        for span in _unit_sentence_spans(unit):
            new_by_document.setdefault(span["document_path"], []).append((unit, span))

    old_by_document: dict[str, list[dict[str, Any]]] = {}
    for unit in old_snapshots:
        for span in _unit_sentence_spans(unit):
            old_by_document.setdefault(span["document_path"], []).append(span)

    stable_documents = {
        document_path
        for document_path, old_spans in old_by_document.items()
        if document_path in new_by_document
        and _document_anchor_layout_is_stable(
            old_spans,
            [span for _, span in new_by_document[document_path]],
        )
    }
    # Validate original values before snapshot/span coercion can hide malformed
    # proof, then use the existing exact physical-coordinate mapping below.
    stable_documents.update(_certified_full_document_layouts(old_units, new_entries))

    for old in old_snapshots:
        old_source_id = str(old.get("source_id") or "")
        if not old_source_id:
            continue
        old_total = max(int(old.get("progress_total") or 0), 0)
        is_sentence = str(old.get("progress_unit") or "") == "sentence"
        parsed_old_source_id = parse_source_id(old_source_id)
        old_model_version = int(
            parsed_old_source_id.unit_model_version or 1
            if parsed_old_source_id is not None
            else 1
        )
        if is_sentence:
            total_sentence_anchors += old_total
        segments: list[dict[str, Any]] = []
        old_spans = _unit_sentence_spans(old) if is_sentence else []
        for old_span in old_spans:
            old_path = str(old_span["document_path"])
            old_physical_start = int(old_span["physical_start"])
            old_physical_end = int(old_span["physical_end"])
            preserved = (
                _preserved_digest_span_target(
                    old_span,
                    old_by_document[old_path],
                    new_by_document.get(old_path, []),
                )
                if old_path not in stable_documents
                else None
            )
            if preserved is not None:
                target, target_span = preserved
                old_start = int(old_span["logical_start"])
                old_end = min(old_total, int(old_span["logical_end"]))
                if old_start < old_end:
                    segment = _segment(
                        old_start=old_start,
                        old_end=old_end,
                        target=target,
                        new_start=int(target_span["logical_start"]),
                        reason="preserved_sentence_anchor_digest",
                    )
                    segment["document_path"] = target_span["raw_document_path"]
                    segment["href"] = target_span["raw_document_path"]
                    segment["physical_sentence_start"] = int(
                        target_span["physical_start"]
                    ) - int(target_span["logical_start"])
                    segments.append(segment)
                continue
            for target, target_span in new_by_document.get(old_path, []):
                if str(target.get("progress_unit") or "") != "sentence":
                    continue
                if old_path not in stable_documents:
                    segments.extend(
                        _previous_model_segments(
                            old_span=old_span,
                            target=target,
                            target_span=target_span,
                            old_model_version=old_model_version,
                        )
                    )
                    continue
                target_bounds = (
                    int(target_span["physical_start"]),
                    int(target_span["physical_end"]),
                )
                overlap_start = max(old_physical_start, target_bounds[0])
                overlap_end = min(old_physical_end, target_bounds[1])
                old_local_start = int(old_span["logical_start"]) + (
                    overlap_start - old_physical_start
                )
                old_local_end = min(
                    old_total,
                    int(old_span["logical_start"]) + overlap_end - old_physical_start,
                )
                if old_local_end <= old_local_start:
                    continue
                segment = _segment(
                    old_start=old_local_start,
                    old_end=old_local_end,
                    target=target,
                    new_start=int(target_span["logical_start"])
                    + overlap_start
                    - target_bounds[0],
                    reason="physical_sentence_range",
                )
                segment["document_path"] = target_span["raw_document_path"]
                segment["href"] = target_span["raw_document_path"]
                segment["physical_sentence_start"] = int(
                    target_span["physical_start"]
                ) - int(target_span["logical_start"])
                segments.append(segment)

        target = _direct_match(old, new_snapshots)
        target_spans = _unit_sentence_spans(target) if target is not None else []
        has_invalid_declared_previous_mapping = False
        if target is not None:
            for old_span in old_spans:
                for target_span in target_spans:
                    if old_span["document_path"] != target_span[
                        "document_path"
                    ] or not _span_declares_previous_mapping(
                        target_span,
                        old_model_version,
                    ):
                        continue
                    if not _previous_model_segments(
                        old_span=old_span,
                        target=target,
                        target_span=target_span,
                        old_model_version=old_model_version,
                    ):
                        has_invalid_declared_previous_mapping = True

        if (
            is_sentence
            and old_spans
            and old_total > 0
            and target is not None
            and not has_invalid_declared_previous_mapping
        ):
            covered = _merged_intervals(
                (
                    max(int(segment["old_start"]), 0),
                    min(int(segment["old_end"]), old_total),
                )
                for segment in segments
            )
            uncovered: list[tuple[int, int]] = []
            cursor = 0
            for covered_start, covered_end in covered:
                if covered_start > cursor:
                    uncovered.append((cursor, covered_start))
                cursor = max(cursor, covered_end)
            if cursor < old_total:
                uncovered.append((cursor, old_total))
            for gap_start, gap_end in uncovered:
                segment = _segment(
                    old_start=gap_start,
                    old_end=gap_end,
                    target=target,
                    new_start=0,
                    reason="approximate_sentence_position",
                )
                segment.update(
                    {
                        "mapping_mode": "proportional",
                        "mapping_old_start": 0,
                        "mapping_old_end": old_total,
                    }
                )
                segments.append(segment)
        elif not segments and target is not None and (not is_sentence or not old_spans):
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

    stats = {
        "old_units": len(old_snapshots),
        "mapped_units": len(aliases),
        "unmapped_units": len(unmapped),
        "mapped_sentence_anchors": mapped_sentence_anchors,
        "total_sentence_anchors": total_sentence_anchors,
    }
    approximate_sentence_anchors = sum(
        _merged_interval_size(
            (int(segment["old_start"]), int(segment["old_end"]))
            for segment in alias.get("segments") or []
            if isinstance(segment, Mapping)
            and segment.get("reason") == "approximate_sentence_position"
        )
        for alias in aliases.values()
        if isinstance(alias, Mapping)
    )
    if approximate_sentence_anchors:
        stats["approximate_sentence_anchors"] = approximate_sentence_anchors
    return {
        "schema_version": EPUB_UNIT_ALIAS_SCHEMA_VERSION,
        "target_unit_model_version": EPUB_UNIT_MODEL_VERSION,
        "aliases": aliases,
        "unmapped_source_ids": sorted(unmapped),
        "stats": stats,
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


def _resolve_epub_unit_alias_hop(
    alias: Mapping[str, Any],
    anchor_index: int | None = None,
    *,
    strict_anchor: bool = False,
    require_exact: bool = False,
) -> ResolvedEpubUnitAlias | None:
    segments = [
        segment
        for segment in alias.get("segments") or []
        if isinstance(segment, Mapping)
        and segment.get("source_id")
        and int(segment.get("old_end") or 0) > int(segment.get("old_start") or 0)
    ]
    if not segments:
        return None
    if require_exact and (
        not isinstance(anchor_index, int)
        or isinstance(anchor_index, bool)
        or not 0 <= anchor_index < int(alias.get("old_total") or 0)
    ):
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
            if require_exact and len(containing) != 1:
                return None
            selected = containing[0]
            effective_old_anchor = requested_anchor
        elif strict_anchor or require_exact:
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
    if require_exact and (
        # Canonical exact-offset producers omit mapping_mode. Their reason is
        # the proof contract; stable-locator/title fallback is not such proof.
        selected.get("mapping_mode", "exact") != "exact"
        or selected.get("reason") not in _EXACT_SENTENCE_SEGMENT_REASONS
        or int(selected["old_start"]) < 0
        or int(selected["old_end"]) > int(alias.get("old_total") or 0)
        or int(selected.get("new_start") or 0) < 0
        or int(selected.get("new_start") or 0)
        + int(selected["old_end"])
        - int(selected["old_start"])
        > new_total
    ):
        return None
    if selected.get("mapping_mode") == "proportional":
        mapping_old_start = int(selected.get("mapping_old_start") or 0)
        mapping_old_end = int(
            selected.get("mapping_old_end") or selected.get("old_end") or 0
        )
        old_span = max(mapping_old_end - mapping_old_start - 1, 0)
        new_span = max(new_total - 1, 0)
        old_offset = min(
            max(effective_old_anchor - mapping_old_start, 0),
            old_span,
        )
        scaled_offset = (
            0 if old_span == 0 else (old_offset * new_span + old_span // 2) // old_span
        )
        new_anchor = int(selected.get("new_start") or 0) + scaled_offset
    else:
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


def resolve_epub_unit_alias(
    payload: Mapping[str, Any] | None,
    source_id: str,
    anchor_index: int | None = None,
    *,
    strict_anchor: bool = False,
    require_exact: bool = False,
) -> ResolvedEpubUnitAlias | None:
    """Resolve retained aliases; exact mode also rejects ambiguous/scaled hops."""
    if not isinstance(payload, Mapping):
        return None
    if int(payload.get("schema_version") or 0) != EPUB_UNIT_ALIAS_SCHEMA_VERSION:
        return None

    aliases = dict(payload.get("aliases") or {})
    unmapped_source_ids = {
        str(value) for value in payload.get("unmapped_source_ids") or []
    }
    current_source_id = source_id
    current_anchor_index = anchor_index
    visited: set[str] = set()
    resolved: ResolvedEpubUnitAlias | None = None

    for _ in range(_EPUB_UNIT_ALIAS_MAX_HOPS):
        if current_source_id in visited or current_source_id in unmapped_source_ids:
            return None
        if current_source_id not in aliases:
            return resolved
        alias = aliases.get(current_source_id)
        if not isinstance(alias, Mapping):
            return None
        visited.add(current_source_id)
        resolved = _resolve_epub_unit_alias_hop(
            alias,
            current_anchor_index,
            strict_anchor=strict_anchor,
            require_exact=require_exact,
        )
        if resolved is None:
            return None
        current_source_id = resolved.source_id
        current_anchor_index = resolved.anchor_index

    if current_source_id in aliases or current_source_id in unmapped_source_ids:
        return None
    return resolved


def _timestamp_value(value: datetime | None) -> float:
    if value is None:
        return 0.0
    try:
        return value.timestamp()
    except (OSError, OverflowError, ValueError):
        return 0.0


def _candidate_is_newer(
    candidate_activity_at: datetime | None,
    candidate_anchor: int,
    existing_activity_at: datetime | None,
    existing_anchor: int,
) -> bool:
    return (
        _timestamp_value(candidate_activity_at),
        int(candidate_anchor),
    ) > (
        _timestamp_value(existing_activity_at),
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


def _log_review_reference_problem(
    *,
    alias_payload: Mapping[str, Any],
    migration_run_id: str,
    entity_type: str,
    entity_id: int,
    user_id: str,
    old_source_id: str,
    reason: str,
    old_sentence_index: int | None = None,
    target_source_id: str | None = None,
    target_sentence_index: int | None = None,
    conflicting_entity_id: int | None = None,
    sentence_preview: str | None = None,
) -> None:
    logger.error(
        "EPUB review reference migration blocked: entity_type=%s entity_id=%s "
        "old_source_id=%s old_sentence_index=%s reason=%s",
        entity_type,
        entity_id,
        old_source_id,
        old_sentence_index,
        reason,
        extra={
            "event": "epub_review_reference_migration_blocked",
            "migration_run_id": migration_run_id,
            "entity_type": entity_type,
            "entity_id": entity_id,
            "user_id": user_id,
            "old_source_id": old_source_id,
            "old_sentence_index": old_sentence_index,
            "reason": reason,
            "target_source_id": target_source_id,
            "target_sentence_index": target_sentence_index,
            "conflicting_entity_id": conflicting_entity_id,
            "sentence_preview": sentence_preview,
            "target_unit_model_version": alias_payload.get("target_unit_model_version"),
        },
    )


def _log_review_reference_success(
    *,
    alias_payload: Mapping[str, Any],
    migration_run_id: str,
    entity_type: str,
    entity_id: int,
    user_id: str,
    old_source_id: str,
    target_source_id: str,
    old_sentence_index: int | None = None,
    target_sentence_index: int | None = None,
    resolution_method: str,
) -> None:
    logger.info(
        "EPUB review reference migrated: entity_type=%s entity_id=%s "
        "old_source_id=%s old_sentence_index=%s target_source_id=%s "
        "target_sentence_index=%s resolution_method=%s",
        entity_type,
        entity_id,
        old_source_id,
        old_sentence_index,
        target_source_id,
        target_sentence_index,
        resolution_method,
        extra={
            "event": "epub_review_reference_migration_succeeded",
            "migration_run_id": migration_run_id,
            "entity_type": entity_type,
            "entity_id": entity_id,
            "user_id": user_id,
            "old_source_id": old_source_id,
            "old_sentence_index": old_sentence_index,
            "target_source_id": target_source_id,
            "target_sentence_index": target_sentence_index,
            "resolution_method": resolution_method,
            "target_unit_model_version": alias_payload.get("target_unit_model_version"),
        },
    )


async def _migrate_epub_review_records(
    db: AsyncSession,
    alias_payload: Mapping[str, Any],
    *,
    migration_run_id: str,
    target_sentence_texts: Mapping[str, Sequence[str]] | None = None,
) -> EpubUnitReferenceMigrationStats:
    # Local import avoids the content-query/learning service import cycle. This
    # is the pure canonical key builder, never enrollment or event replay.
    from app.services.learning.reading_review_service import build_reading_evidence_key

    aliases = dict(alias_payload.get("aliases") or {})
    old_source_ids = sorted(
        set(aliases) | set(alias_payload.get("unmapped_source_ids") or [])
    )
    target_source_ids = _target_source_ids(aliases)
    canonical_review_rows = list(
        (
            await db.scalars(
                select(SentenceReviewItem).where(
                    SentenceReviewItem.source_id.in_(target_source_ids)
                )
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
                select(SentenceReviewItem)
                .where(
                    SentenceReviewItem.source_id.in_(old_source_ids),
                    # Converted originals are immutable lineage, not live locator
                    # owners. In particular, never rewrite their snapshots.
                    ~select(ReadingReviewTargetOrigin.id)
                    .where(
                        ReadingReviewTargetOrigin.origin_kind == "sentence",
                        ReadingReviewTargetOrigin.legacy_item_id
                        == SentenceReviewItem.id,
                        ReadingReviewTargetOrigin.user_id == SentenceReviewItem.user_id,
                    )
                    .exists(),
                )
                .order_by(SentenceReviewItem.id.asc())
            )
        ).all()
    )
    migrated_review_items = 0
    exact_text_review_items = 0
    conflicted_review_items = 0
    unmapped_review_items = 0
    emitted_problem_logs = 0
    suppressed_problem_logs = 0
    unresolved_items: list[dict[str, Any]] = []

    def log_problem(**kwargs: Any) -> None:
        nonlocal emitted_problem_logs, suppressed_problem_logs
        unresolved_items.append(
            {
                key: value
                for key, value in kwargs.items()
                if value is not None
                and key
                in {
                    "entity_type",
                    "entity_id",
                    "user_id",
                    "old_source_id",
                    "old_sentence_index",
                    "target_source_id",
                    "target_sentence_index",
                    "conflicting_entity_id",
                    "reason",
                    "sentence_preview",
                }
            }
        )
        if emitted_problem_logs >= _EPUB_REVIEW_PROBLEM_LOG_LIMIT:
            suppressed_problem_logs += 1
            return
        _log_review_reference_problem(
            alias_payload=alias_payload,
            migration_run_id=migration_run_id,
            **kwargs,
        )
        emitted_problem_logs += 1

    for row in review_rows:
        old_source_id = row.source_id
        old_sentence_index = int(row.sentence_index)
        resolved = resolve_epub_unit_alias(
            alias_payload,
            old_source_id,
            old_sentence_index,
            strict_anchor=True,
        )
        if resolved is None:
            unmapped_review_items += 1
            log_problem(
                entity_type="sentence_review_item",
                entity_id=row.id,
                user_id=row.user_id,
                old_source_id=row.source_id,
                old_sentence_index=int(row.sentence_index),
                reason="unmapped_locator",
                sentence_preview=row.sentence_text[:160],
            )
            continue
        used_exact_text = False
        target_sentences = (
            target_sentence_texts.get(resolved.source_id, ())
            if target_sentence_texts is not None
            else ()
        )
        exact_text_index = _unique_sentence_text_index(
            row.sentence_text,
            target_sentences,
        )
        if exact_text_index is not None and exact_text_index < resolved.total:
            exact_key = (row.user_id, resolved.source_id, exact_text_index)
            approximate_key = (
                row.user_id,
                resolved.source_id,
                resolved.anchor_index,
            )
            if exact_key not in review_by_key or approximate_key in review_by_key:
                resolved = ResolvedEpubUnitAlias(
                    source_id=resolved.source_id,
                    anchor_index=exact_text_index,
                    total=resolved.total,
                    physical_sentence_index=None,
                    locator_context=resolved.locator_context,
                )
                used_exact_text = True
        review_key = (row.user_id, resolved.source_id, resolved.anchor_index)
        existing = review_by_key.get(review_key)
        if existing is not None and existing is not row:
            conflicted_review_items += 1
            log_problem(
                entity_type="sentence_review_item",
                entity_id=row.id,
                user_id=row.user_id,
                old_source_id=row.source_id,
                old_sentence_index=int(row.sentence_index),
                target_source_id=resolved.source_id,
                target_sentence_index=resolved.anchor_index,
                conflicting_entity_id=existing.id,
                reason="target_locator_conflict",
                sentence_preview=row.sentence_text[:160],
            )
            continue
        row.source_id = resolved.source_id
        row.sentence_index = resolved.anchor_index
        review_by_key[review_key] = row
        migrated_review_items += 1
        if used_exact_text:
            exact_text_review_items += 1
        _log_review_reference_success(
            alias_payload=alias_payload,
            migration_run_id=migration_run_id,
            entity_type="sentence_review_item",
            entity_id=row.id,
            user_id=row.user_id,
            old_source_id=old_source_id,
            old_sentence_index=old_sentence_index,
            target_source_id=resolved.source_id,
            target_sentence_index=resolved.anchor_index,
            resolution_method="exact_sentence_text"
            if used_exact_text
            else "unit_alias",
        )

    canonical_reading_review_stmt = (
        select(ReadingReviewItem)
        .where(ReadingReviewItem.unit_source_id.in_(target_source_ids))
        .order_by(ReadingReviewItem.id.asc())
    )
    canonical_reading_review_rows = list(
        (await db.scalars(canonical_reading_review_stmt)).all()
        if target_source_ids
        else []
    )
    reading_review_by_key = {
        (row.user_id, row.unit_source_id): row for row in canonical_reading_review_rows
    }
    reading_review_stmt = (
        select(ReadingReviewItem)
        .where(
            ReadingReviewItem.unit_source_id.in_(old_source_ids),
            # Multiple original evidence keys can converge onto one target. They
            # remain original rows/keys; do not pass them to the in-place helper.
            ~select(ReadingReviewTargetOrigin.id)
            .where(
                ReadingReviewTargetOrigin.origin_kind == "reading",
                ReadingReviewTargetOrigin.legacy_item_id == ReadingReviewItem.id,
                ReadingReviewTargetOrigin.user_id == ReadingReviewItem.user_id,
            )
            .exists(),
        )
        .order_by(ReadingReviewItem.id.asc())
    )
    reading_review_rows = list((await db.scalars(reading_review_stmt)).all())
    migrated_reading_review_items = 0
    conflicted_reading_review_items = 0
    unmapped_reading_review_items = 0
    resolved_reading_review_groups: dict[tuple[str, str], list[ReadingReviewItem]] = {}
    reading_review_targets: dict[int, ResolvedEpubUnitAlias] = {}
    for row in reading_review_rows:
        resolved = resolve_epub_unit_alias(alias_payload, row.unit_source_id)
        if resolved is None:
            unmapped_reading_review_items += 1
            log_problem(
                entity_type="reading_review_item",
                entity_id=row.id,
                user_id=row.user_id,
                old_source_id=row.unit_source_id,
                reason="unmapped_unit_source",
            )
            continue
        reading_review_key = (row.user_id, resolved.source_id)
        resolved_reading_review_groups.setdefault(reading_review_key, []).append(row)
        reading_review_targets[row.id] = resolved

    for reading_review_key, legacy_rows in resolved_reading_review_groups.items():
        existing = reading_review_by_key.get(reading_review_key)
        for row in legacy_rows:
            old_source_id = row.unit_source_id
            if existing is not None and existing is not row:
                conflicted_reading_review_items += 1
                log_problem(
                    entity_type="reading_review_item",
                    entity_id=row.id,
                    user_id=row.user_id,
                    old_source_id=row.unit_source_id,
                    target_source_id=reading_review_key[1],
                    conflicting_entity_id=existing.id,
                    reason="target_unit_source_conflict",
                )
                continue
            try:
                locator_plan = await plan_reading_review_locators(
                    db,
                    item=row,
                    target_source_id=reading_review_key[1],
                    target_total=reading_review_targets[row.id].total,
                    resolve_exact=lambda source_id, index: resolve_epub_unit_alias(
                        alias_payload,
                        source_id,
                        index,
                        strict_anchor=True,
                        require_exact=True,
                    ),
                    build_key=build_reading_evidence_key,
                )
            except ReadingReviewLocatorMigrationError as exc:
                unmapped_reading_review_items += 1
                log_problem(
                    entity_type="reading_review_item",
                    entity_id=row.id,
                    user_id=row.user_id,
                    old_source_id=old_source_id,
                    target_source_id=reading_review_key[1],
                    reason=str(exc),
                )
                continue
            locator_plan.apply(row)
            row.unit_source_id = reading_review_key[1]
            reading_review_by_key[reading_review_key] = row
            existing = row
            migrated_reading_review_items += 1
            _log_review_reference_success(
                alias_payload=alias_payload,
                migration_run_id=migration_run_id,
                entity_type="reading_review_item",
                entity_id=row.id,
                user_id=row.user_id,
                old_source_id=old_source_id,
                target_source_id=reading_review_key[1],
                resolution_method="unit_alias",
            )

    if suppressed_problem_logs:
        logger.error(
            "EPUB review reference migration problem logs truncated: "
            "emitted=%s suppressed=%s",
            emitted_problem_logs,
            suppressed_problem_logs,
            extra={
                "event": "epub_review_reference_migration_log_summary",
                "migration_run_id": migration_run_id,
                "emitted_count": emitted_problem_logs,
                "suppressed_count": suppressed_problem_logs,
                "target_unit_model_version": alias_payload.get(
                    "target_unit_model_version"
                ),
            },
        )

    succeeded_count = migrated_review_items + migrated_reading_review_items
    failed_count = (
        conflicted_review_items
        + unmapped_review_items
        + conflicted_reading_review_items
        + unmapped_reading_review_items
    )
    skipped_count = 0
    logger.info(
        "EPUB review reference migration totals: run_id=%s succeeded=%s "
        "failed=%s skipped=%s",
        migration_run_id,
        succeeded_count,
        failed_count,
        skipped_count,
        extra={
            "event": "epub_review_reference_migration_totals",
            "migration_run_id": migration_run_id,
            "succeeded_count": succeeded_count,
            "failed_count": failed_count,
            "skipped_count": skipped_count,
            "target_unit_model_version": alias_payload.get("target_unit_model_version"),
        },
    )
    logger.log(
        logging.ERROR if unresolved_items else logging.INFO,
        "EPUB review reference migration unresolved-item report: "
        "run_id=%s unresolved=%s",
        migration_run_id,
        len(unresolved_items),
        extra={
            "event": "epub_review_reference_migration_unresolved_report",
            "migration_run_id": migration_run_id,
            "unresolved_count": len(unresolved_items),
            "unresolved_items": unresolved_items,
            "target_unit_model_version": alias_payload.get("target_unit_model_version"),
        },
    )

    return EpubUnitReferenceMigrationStats(
        migrated_review_items=migrated_review_items,
        exact_text_review_items=exact_text_review_items,
        conflicted_review_items=conflicted_review_items,
        unmapped_review_items=unmapped_review_items,
        migrated_reading_review_items=migrated_reading_review_items,
        conflicted_reading_review_items=conflicted_reading_review_items,
        unmapped_reading_review_items=unmapped_reading_review_items,
    )


async def _migrate_epub_progress_records(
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
            strict_anchor=True,
        )
        if resolved is None:
            unmapped_progress += 1
            continue
        resolved_anchor = (
            resolved.total - 1 if bool(row.is_completed) else resolved.anchor_index
        )
        if row.source_id == resolved.source_id and row.anchor_index == resolved_anchor:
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
                strict_anchor=True,
            )
            if counted is not None and counted.source_id == resolved.source_id:
                counted_anchor = counted.anchor_index

        if existing is None:
            row.source_id = resolved.source_id
            row.anchor_index = resolved_anchor
            row.word_counted_anchor_index = counted_anchor
            if counted_anchor is None:
                row.word_counted_total = 0
            progress_by_key[progress_key] = row
            migrated_progress += 1
            continue

        completed_at_values = [
            value
            for value in (existing.completed_at, row.completed_at)
            if value is not None
        ]
        merged_is_completed = bool(existing.is_completed or row.is_completed)
        row_activity_at = progress_activity_at(row)
        existing_activity_at = progress_activity_at(existing)
        if _candidate_is_newer(
            row_activity_at,
            resolved_anchor,
            existing_activity_at,
            existing.anchor_index,
        ):
            existing.anchor_kind = row.anchor_kind
            existing.anchor_index = resolved_anchor
            existing.word_counted_anchor_index = counted_anchor
            existing.word_counted_total = (
                int(row.word_counted_total or 0) if counted_anchor is not None else 0
            )
            if row_activity_at is not None:
                existing.last_activity_at = row_activity_at
        existing.is_completed = merged_is_completed
        if merged_is_completed:
            existing.anchor_index = resolved.total - 1
            existing.completed_at = (
                min(completed_at_values) if completed_at_values else None
            )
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
        resolved = resolve_epub_unit_alias(
            alias_payload,
            row.content_id,
            old_anchor,
            strict_anchor=True,
        )
        if resolved is None:
            unmapped_cursors += 1
            continue
        resolved_anchor = (
            resolved.total - 1 if bool(row.is_finished) else resolved.anchor_index
        )
        if row.content_id == resolved.source_id and old_anchor == resolved_anchor:
            continue
        canonical_locator = build_sentence_progress_locator(
            resolved.source_id,
            resolved_anchor,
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
            row.position_seconds = float(resolved_anchor + 1)
            row.duration_seconds = float(resolved.total)
            row.is_finished = bool(
                row.is_finished or resolved_anchor + 1 >= resolved.total
            )
            row.locator = canonical_locator
            cursor_by_key[cursor_key] = row
            migrated_cursors += 1
            continue

        merged_is_finished = bool(existing.is_finished or row.is_finished)
        row_activity_at = progress_activity_at(row)
        existing_activity_at = progress_activity_at(existing)
        if _candidate_is_newer(
            row_activity_at,
            resolved_anchor,
            existing_activity_at,
            max(int(round(float(existing.position_seconds or 0))) - 1, 0),
        ):
            existing.track_index = 0
            existing.position_seconds = float(resolved_anchor + 1)
            existing.duration_seconds = float(resolved.total)
            existing.last_mode = row.last_mode
            existing.locator = canonical_locator
            if row_activity_at is not None:
                existing.last_activity_at = row_activity_at
        existing.is_finished = merged_is_finished
        if merged_is_finished:
            existing.position_seconds = float(resolved.total)
            existing.duration_seconds = float(resolved.total)
            existing.locator = build_sentence_progress_locator(
                resolved.source_id,
                resolved.total - 1,
                resolved.total,
                locator_context=resolved.locator_context,
            )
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


async def migrate_epub_unit_references_or_raise(
    db: AsyncSession,
    alias_payload: Mapping[str, Any],
    *,
    target_sentence_texts: Mapping[str, Sequence[str]] | None = None,
) -> EpubUnitReferenceMigrationStats:
    """Migrate references inside the caller's transaction/book publication fence."""

    migration_run_id = uuid4().hex
    progress = await _migrate_epub_progress_records(db, alias_payload)
    reviews = await _migrate_epub_review_records(
        db,
        alias_payload,
        migration_run_id=migration_run_id,
        target_sentence_texts=target_sentence_texts,
    )
    targets = await migrate_epub_reading_target_locators(
        db,
        alias_payload,
        resolve_alias=resolve_epub_unit_alias,
        target_sentence_texts=target_sentence_texts,
    )
    notes = await migrate_epub_content_note_locators(
        db,
        alias_payload,
        resolve_alias=resolve_epub_unit_alias,
        target_sentence_texts=target_sentence_texts,
    )
    stats = EpubUnitReferenceMigrationStats(
        migrated_progress=progress.migrated_progress,
        merged_progress=progress.merged_progress,
        unmapped_progress=progress.unmapped_progress,
        migrated_cursors=progress.migrated_cursors,
        merged_cursors=progress.merged_cursors,
        unmapped_cursors=progress.unmapped_cursors,
        migrated_review_items=reviews.migrated_review_items,
        exact_text_review_items=reviews.exact_text_review_items,
        conflicted_review_items=reviews.conflicted_review_items,
        unmapped_review_items=reviews.unmapped_review_items,
        migrated_reading_review_items=reviews.migrated_reading_review_items,
        conflicted_reading_review_items=reviews.conflicted_reading_review_items,
        unmapped_reading_review_items=reviews.unmapped_reading_review_items,
        migrated_reading_targets=targets.migrated_targets,
        conflicted_reading_targets=targets.conflicted_targets,
        unmapped_reading_targets=targets.unmapped_targets,
        unresolved_reading_targets=targets.unresolved_targets,
        migrated_notes=notes.migrated_notes,
        conflicted_notes=notes.conflicted_notes,
        unmapped_notes=notes.unmapped_notes,
    )
    _raise_if_epub_review_reference_migration_unsafe(stats)
    return stats
