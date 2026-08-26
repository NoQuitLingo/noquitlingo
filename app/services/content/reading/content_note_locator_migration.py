from __future__ import annotations

import unicodedata
from dataclasses import dataclass
from typing import Any, Mapping, Protocol, Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.content.content_note_schemas import (
    CONTENT_NOTE_SENTENCE_MAX_LENGTH,
    ContentNoteResponse,
)
from app.models.orm import ContentNote
from app.services.core.source_id import parse_source_id
from app.services.desktop_local_mutation_service import (
    append_desktop_local_mutation_without_commit,
)


_ALIAS_MAX_HOPS = 8
_SELECTOR_CONTEXT_LENGTH = 64
_LOCATOR_CONTEXT_FIELDS = (
    "document_path",
    "href",
    "toc_href",
    "start_fragment",
    "end_fragment",
    "physical_sentence_index",
)


class ResolvedNoteAlias(Protocol):
    source_id: str
    anchor_index: int
    total: int
    locator_context: dict[str, Any]


class ResolveNoteAlias(Protocol):
    def __call__(
        self,
        payload: Mapping[str, Any] | None,
        source_id: str,
        anchor_index: int | None = None,
        *,
        strict_anchor: bool = False,
    ) -> ResolvedNoteAlias | None: ...


@dataclass(frozen=True)
class ContentNoteLocatorMigrationStats:
    migrated_notes: int = 0
    conflicted_notes: int = 0
    unmapped_notes: int = 0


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


def _unique_quote_offsets(
    sentence_text: str,
    exact: str,
    *,
    prefix: str | None,
    suffix: str | None,
) -> tuple[int, int] | None:
    if not exact:
        return None
    starts: list[int] = []
    search_from = 0
    while True:
        start = sentence_text.find(exact, search_from)
        if start < 0:
            break
        starts.append(start)
        search_from = start + 1
    if len(starts) == 1:
        return starts[0], starts[0] + len(exact)
    if not starts or not (prefix or suffix):
        return None

    contextual_matches: list[int] = []
    for start in starts:
        end = start + len(exact)
        if prefix and not sentence_text[:start].endswith(prefix):
            continue
        if suffix and not sentence_text[end:].startswith(suffix):
            continue
        contextual_matches.append(start)
    if len(contextual_matches) != 1:
        return None
    start = contextual_matches[0]
    return start, start + len(exact)


def _alias_segments_cover_old_unit(
    alias: Mapping[str, Any],
    segments: Sequence[Mapping[str, Any]],
) -> bool:
    try:
        old_total = int(alias.get("old_total") or 0)
    except (TypeError, ValueError):
        return False
    if old_total <= 0:
        return bool(segments)

    intervals: list[tuple[int, int]] = []
    try:
        for segment in segments:
            start = int(segment["old_start"])
            end = int(segment["old_end"])
            if start < 0 or end <= start or end > old_total:
                return False
            intervals.append((start, end))
    except (KeyError, TypeError, ValueError):
        return False
    intervals.sort()
    covered_until = 0
    for start, end in intervals:
        if start > covered_until:
            return False
        covered_until = max(covered_until, end)
    return covered_until >= old_total


def _terminal_alias_targets(
    alias_payload: Mapping[str, Any],
    source_id: str,
    *,
    visited: frozenset[str] = frozenset(),
    depth: int = 0,
) -> set[str] | None:
    if source_id in visited:
        return None
    if source_id in {
        str(value) for value in alias_payload.get("unmapped_source_ids") or []
    }:
        return None
    aliases = alias_payload.get("aliases")
    if not isinstance(aliases, Mapping) or source_id not in aliases:
        return {source_id}
    if depth >= _ALIAS_MAX_HOPS:
        return None
    alias = aliases.get(source_id)
    if not isinstance(alias, Mapping):
        return None
    segments = [
        segment
        for segment in alias.get("segments") or []
        if isinstance(segment, Mapping) and segment.get("source_id")
    ]
    if not segments or not _alias_segments_cover_old_unit(alias, segments):
        return None

    targets: set[str] = set()
    next_visited = visited | {source_id}
    for segment in segments:
        nested_targets = _terminal_alias_targets(
            alias_payload,
            str(segment["source_id"]),
            visited=next_visited,
            depth=depth + 1,
        )
        if nested_targets is None:
            return None
        targets.update(nested_targets)
    return targets


def _canonical_item_id(*, source_id: str) -> str | None:
    parsed = parse_source_id(source_id)
    if parsed is None or parsed.source_type != "epub" or parsed.unit_index < 0:
        return None
    return parsed.item_id


def _resolved_locator_context(
    resolved: ResolvedNoteAlias,
    *,
    target_sentence_index: int,
) -> dict[str, Any]:
    if target_sentence_index != resolved.anchor_index:
        # Exact-text recovery can move away from the approximate alias segment.
        # Do not retain document/fragment coordinates from the wrong segment.
        return {}
    return {
        field: resolved.locator_context[field]
        for field in _LOCATOR_CONTEXT_FIELDS
        if resolved.locator_context.get(field) not in (None, "")
    }


def _migrate_sentence_locator(
    *,
    locator: Mapping[str, Any],
    resolved: ResolvedNoteAlias,
    target_sentence_texts: Mapping[str, Sequence[str]] | None,
) -> dict[str, Any] | None:
    target_sentences = (
        target_sentence_texts.get(resolved.source_id)
        if target_sentence_texts is not None
        else None
    )
    if target_sentences is None or len(target_sentences) != resolved.total:
        return None

    old_sentence_text = str(locator.get("sentence_text") or "")
    exact_sentence_index = _unique_sentence_text_index(
        old_sentence_text,
        target_sentences,
    )
    target_sentence_index = (
        exact_sentence_index
        if exact_sentence_index is not None
        else resolved.anchor_index
    )
    if not 0 <= target_sentence_index < min(len(target_sentences), resolved.total):
        return None
    target_sentence_text = str(target_sentences[target_sentence_index])
    if (
        not target_sentence_text.strip()
        or len(target_sentence_text) > CONTENT_NOTE_SENTENCE_MAX_LENGTH
    ):
        return None

    kind = str(locator.get("kind") or "")
    context = _resolved_locator_context(
        resolved,
        target_sentence_index=target_sentence_index,
    )
    base = {
        "kind": kind,
        "version": 1,
        "sentence_index": target_sentence_index,
        "total_sentences": resolved.total,
        "sentence_text": target_sentence_text,
        **context,
    }
    if kind == "sentence":
        if exact_sentence_index is None and _normalized_sentence_text(
            target_sentence_text
        ) != _normalized_sentence_text(old_sentence_text):
            return None
        return base
    if kind != "text_range":
        return None

    exact = str(locator.get("exact") or "")
    offsets = _unique_quote_offsets(
        target_sentence_text,
        exact,
        prefix=str(locator.get("prefix") or "") or None,
        suffix=str(locator.get("suffix") or "") or None,
    )
    if offsets is None:
        return None
    start_offset, end_offset = offsets
    prefix = target_sentence_text[
        max(0, start_offset - _SELECTOR_CONTEXT_LENGTH) : start_offset
    ]
    suffix = target_sentence_text[end_offset : end_offset + _SELECTOR_CONTEXT_LENGTH]
    return {
        **base,
        "start_offset": start_offset,
        "end_offset": end_offset,
        "offset_unit": "unicode_code_point",
        "exact": exact,
        "prefix": prefix or None,
        "suffix": suffix or None,
    }


async def _record_migrated_note(
    db: AsyncSession,
    *,
    note: ContentNote,
    base_version: int,
) -> None:
    response = ContentNoteResponse.model_validate(note)
    await append_desktop_local_mutation_without_commit(
        db,
        user_id=note.user_id,
        mutation_class="versioned_user_authored_record",
        domain="content",
        entity_type="note",
        entity_id=note.id,
        operation="update",
        payload=response.model_dump(mode="json"),
        base_version=str(base_version),
        command_id=f"content-note:{note.id}:v{note.version}:update",
    )


async def migrate_epub_content_note_locators(
    db: AsyncSession,
    alias_payload: Mapping[str, Any],
    *,
    resolve_alias: ResolveNoteAlias,
    target_sentence_texts: Mapping[str, Sequence[str]] | None,
) -> ContentNoteLocatorMigrationStats:
    aliases = alias_payload.get("aliases")
    alias_source_ids = (
        {str(value) for value in aliases} if isinstance(aliases, Mapping) else set()
    )
    old_source_ids = sorted(
        alias_source_ids
        | {str(value) for value in alias_payload.get("unmapped_source_ids") or []}
    )
    if not old_source_ids:
        return ContentNoteLocatorMigrationStats()

    notes = list(
        (
            await db.scalars(
                select(ContentNote)
                .where(
                    ContentNote.source_type == "epub",
                    ContentNote.source_id.in_(old_source_ids),
                    ContentNote.deleted_at.is_(None),
                )
                .order_by(ContentNote.id.asc())
            )
        ).all()
    )
    migrated_notes = 0
    conflicted_notes = 0
    unmapped_notes = 0

    for note in notes:
        locator = dict(note.locator or {})
        kind = str(locator.get("kind") or "")
        if kind == "chapter":
            targets = _terminal_alias_targets(alias_payload, note.source_id)
            if targets is None or not targets:
                unmapped_notes += 1
                continue
            if len(targets) != 1:
                conflicted_notes += 1
                continue
            target_source_id = next(iter(targets))
            migrated_locator: dict[str, Any] | None = {
                "kind": "chapter",
                "version": 1,
            }
        elif kind in {"sentence", "text_range"}:
            try:
                old_sentence_index = int(locator["sentence_index"])
            except (KeyError, TypeError, ValueError):
                conflicted_notes += 1
                continue
            resolved = resolve_alias(
                alias_payload,
                note.source_id,
                old_sentence_index,
                strict_anchor=True,
            )
            if resolved is None:
                unmapped_notes += 1
                continue
            target_source_id = resolved.source_id
            migrated_locator = _migrate_sentence_locator(
                locator=locator,
                resolved=resolved,
                target_sentence_texts=target_sentence_texts,
            )
            if migrated_locator is None:
                conflicted_notes += 1
                continue
        else:
            conflicted_notes += 1
            continue

        item_id = _canonical_item_id(source_id=target_source_id)
        if item_id is None:
            conflicted_notes += 1
            continue
        base_version = int(note.version)
        note.source_id = target_source_id
        note.item_id = item_id
        note.locator = migrated_locator
        note.version = base_version + 1
        note.updated_at = utc_now()
        await _record_migrated_note(
            db,
            note=note,
            base_version=base_version,
        )
        migrated_notes += 1

    return ContentNoteLocatorMigrationStats(
        migrated_notes=migrated_notes,
        conflicted_notes=conflicted_notes,
        unmapped_notes=unmapped_notes,
    )
