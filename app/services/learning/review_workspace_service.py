"""Account-scoped Review directory and bounded read projections.

No reader materialization, audio preparation or learning writes occur here. The
small learning evidence is projected once per request; large SourceItem metadata
and canonical book bodies never cross this query boundary.
"""

from __future__ import annotations

import base64
import hashlib
import json
import unicodedata
from collections import Counter
from dataclasses import dataclass
from types import SimpleNamespace

from pypinyin import lazy_pinyin
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.learning.podcast_review_orm import PodcastReviewClip, PodcastReviewItem
from app.services.learning.podcast_review_projection import clip_response
from app.models.learning.reading_target_review_orm import (
    ReadingReviewTarget,
    ReadingReviewTargetOrigin,
)
from app.models.learning.review_scheduling_orm import ReviewSchedule, ReviewTransition
from app.models.learning.review_workspace_schemas import (
    ReviewCategory,
    ReviewWorkspaceBook,
    ReviewWorkspaceContribution,
    ReviewWorkspaceEntry,
    ReviewWorkspacePage,
    ReviewWorkspaceSource,
    ReviewWorkspaceTask,
    ReviewWorkspaceUnit,
)
from app.services.content.core.cover_resource_service import build_list_cover_url
from app.services.content.core.library_entries import accessible_indexed_item_clause
from app.models.learning.lexical_mastery_orm import UserMasteredLexicalItem
from app.services.learning.source_admission import (
    review_languages,
    learning_source_revision,
    prepared_learning_source_clauses,
)


class WorkspaceCursorChanged(ValueError):
    """The page belongs to an obsolete scope or membership generation."""


def source_index(title: str, override: str | None = None) -> tuple[str, str]:
    text = unicodedata.normalize("NFKC", title).strip()
    while text and unicodedata.category(text[0]).startswith(("P", "Z")):
        text = text[1:]
    romanized = " ".join(lazy_pinyin(text)).casefold()
    sort_key = "".join(
        ch
        for ch in unicodedata.normalize("NFKD", romanized)
        if not unicodedata.combining(ch)
    )
    first = sort_key[:1].upper()
    initial = first if first in "ABCDEFGHIJKLMNOPQRSTUVWXYZ" and first else "#"
    if override and override.upper() in (*"ABCDEFGHIJKLMNOPQRSTUVWXYZ", "#"):
        initial = override.upper()
    return initial, sort_key


def _cycle():
    return (
        select(func.coalesce(func.max(ReviewTransition.id), 0))
        .where(ReviewTransition.schedule_id == ReviewSchedule.id)
        .correlate(ReviewSchedule)
        .scalar_subquery()
    )


def _due(schedule: ReviewSchedule, now) -> bool:
    due_at = ensure_utc_datetime(schedule.due_at)
    return schedule.status == "active" and due_at is not None and due_at <= now


@dataclass
class WorkspaceProjection:
    sources: dict[str, ReviewWorkspaceSource]
    units: dict[str, ReviewWorkspaceUnit]
    entries: list[ReviewWorkspaceEntry]

    def matched(self, *, source_id=None, unit_id=None, query=""):
        needle = unicodedata.normalize("NFKC", query).casefold().strip()
        for entry in self.entries:
            if source_id and entry.task.source_id != source_id:
                continue
            if unit_id and entry.task.unit_id != unit_id:
                continue
            unit = self.units[entry.task.unit_id]
            if needle and not any(
                needle in unicodedata.normalize("NFKC", value).casefold()
                for value in (unit.source_title, unit.title, entry.text, entry.context)
            ):
                continue
            yield entry


def _counts(entries: list[ReviewWorkspaceEntry]) -> tuple[int, int]:
    return len(entries), len({e.task.key for e in entries if e.task.eligible})


def _finish(projection: WorkspaceProjection) -> WorkspaceProjection:
    by_unit: dict[str, list[ReviewWorkspaceEntry]] = {}
    by_source: dict[str, list[ReviewWorkspaceEntry]] = {}
    for entry in projection.entries:
        by_unit.setdefault(entry.task.unit_id, []).append(entry)
        by_source.setdefault(entry.task.source_id, []).append(entry)
    for unit_id in list(projection.units):
        entries = by_unit.get(unit_id, [])
        if not entries:
            del projection.units[unit_id]
            continue
        unit = projection.units[unit_id]
        unit.entry_count, unit.eligible_task_count = _counts(entries)
        unit.preview = entries[0].context or entries[0].text
    for source_id in list(projection.sources):
        entries = by_source.get(source_id, [])
        if not entries:
            del projection.sources[source_id]
            continue
        source = projection.sources[source_id]
        source.entry_count, source.eligible_task_count = _counts(entries)
        source.unit_count = len({entry.task.unit_id for entry in entries})
    projection.entries.sort(
        key=lambda entry: (
            projection.sources[entry.task.source_id].sort_key,
            entry.task.source_id,
            projection.units[entry.task.unit_id].unit_index,
            entry.task.unit_id,
            entry.sentence_index
            if entry.sentence_index is not None
            else entry.start_seconds or 0,
            entry.task.key,
            entry.id,
        )
    )
    return projection


def _book_source(row) -> ReviewWorkspaceSource:
    initial, sort_key = source_index(row["title"], row["index_override"])
    return ReviewWorkspaceSource(
        id=f"book:{row['id']}",
        title=row["title"],
        cover_url=build_list_cover_url(SimpleNamespace(**row)),
        index_initial=initial,
        sort_key=sort_key,
        unit_count=0,
        entry_count=0,
        eligible_task_count=0,
    )


async def _append_unresolved_evidence(db, user_id, projection, rows) -> None:
    """Project account-owned snapshots without interpreting historical locators."""
    if not rows:
        return
    target_ids = sorted(target.id for target, _, _ in rows)
    lineage: dict[str, set[int | None]] = {}
    for start in range(0, len(target_ids), 400):
        origins = await db.execute(
            select(
                ReadingReviewTargetOrigin.target_id,
                ReadingReviewTargetOrigin.resolution,
            ).where(
                ReadingReviewTargetOrigin.user_id == user_id,
                ReadingReviewTargetOrigin.target_id.in_(
                    target_ids[start : start + 400]
                ),
            )
        )
        for target_id, resolution in origins:
            item_id = (
                resolution.get("source_item_id")
                if isinstance(resolution, dict)
                else None
            )
            lineage.setdefault(target_id, set()).add(
                item_id if type(item_id) is int and item_id > 0 else None
            )
    # Every origin must agree on an integer association. A missing, malformed or
    # contradictory origin cannot grant source access or imply book membership.
    target_books = {
        target_id: next(iter(item_ids))
        for target_id, item_ids in lineage.items()
        if len(item_ids) == 1 and None not in item_ids
    }
    metadata = {}
    item_ids = sorted(set(target_books.values()))
    statement = (
        select(
            SourceItem.id,
            SourceItem.item_id,
            SourceItem.title,
            SourceItem.item_type,
            SourceItem.cover_url,
            SourceItem.checksum,
            SourceItem.active_epub_artifact_key,
            SourceItem.catalog_metadata_json.label("detail_json"),
            SourceItem.detail_json["review_index_initial"]
            .as_string()
            .label("index_override"),
        )
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            SourceItem.status == "active",
            ContentSource.status == "active",
            accessible_indexed_item_clause(user_id),
        )
    )
    for start in range(0, len(item_ids), 400):
        books = (
            await db.execute(
                statement.where(SourceItem.id.in_(item_ids[start : start + 400]))
            )
        ).mappings()
        metadata.update((book["id"], book) for book in books)
    for target, schedule, cycle in rows:
        book = metadata.get(target_books.get(target.id))
        if book is not None:
            source = _book_source(book)
            unit_id = f"historical:reading:{source.id}"
        else:
            initial, sort_key = source_index("Historical evidence")
            source = ReviewWorkspaceSource(
                id="historical:reading",
                title="Historical evidence",
                material_status="unresolved",
                index_initial=initial,
                sort_key=sort_key,
                unit_count=0,
                entry_count=0,
                eligible_task_count=0,
            )
            unit_id = "historical:reading:unresolved"
        projection.sources.setdefault(source.id, source)
        projection.units.setdefault(
            unit_id,
            ReviewWorkspaceUnit(
                id=unit_id,
                source_id=source.id,
                source_title=source.title,
                title="Historical evidence",
                cover_url=source.cover_url,
                source_type="historical_evidence",
                material_status="unresolved",
                unit_index=-1,
                revision=None,
                entry_count=0,
                eligible_task_count=0,
                preview="",
            ),
        )
        task = ReviewWorkspaceTask(
            key=f"reading_target:{target.id}",
            kind="reading_target",
            learning_language=target.learning_language,
            item_id=target.id,
            source_id=source.id,
            unit_id=unit_id,
            due_at=schedule.due_at,
            eligible=False,
            cycle=cycle,
        )
        projection.entries.append(
            ReviewWorkspaceEntry(
                id=task.key,
                task=task,
                kind=target.kind,
                text=target.text,
                context=target.sentence_text,
                material_status="unresolved",
                sentence_index=None,
                revision=None,
            )
        )


async def _reading_projection(
    db: AsyncSession, user_id: str, learning_language: str | None
) -> WorkspaceProjection:
    now = utc_now()
    languages = review_languages(learning_language)
    mastered = (
        select(UserMasteredLexicalItem.id)
        .where(
            UserMasteredLexicalItem.user_id == user_id,
            UserMasteredLexicalItem.learning_language
            == ReadingReviewTarget.learning_language,
            UserMasteredLexicalItem.item_type == ReadingReviewTarget.kind,
            UserMasteredLexicalItem.canonical_text == ReadingReviewTarget.lexical_key,
        )
        .exists()
    )
    targets = list(
        (
            await db.execute(
                select(ReadingReviewTarget, ReviewSchedule, _cycle())
                .join(
                    ReviewSchedule, ReviewSchedule.id == ReadingReviewTarget.schedule_id
                )
                .where(
                    ReadingReviewTarget.user_id == user_id,
                    ReadingReviewTarget.learning_language.in_(languages),
                    or_(
                        ReadingReviewTarget.material_status == "unresolved",
                        and_(
                            ReadingReviewTarget.material_status == "canonical",
                            ReviewSchedule.status == "active",
                            ~mastered,
                        ),
                    ),
                )
            )
        ).all()
    )
    source_ids = {
        target.source_id
        for target, _, _ in targets
        if target.material_status == "canonical"
    }
    projection = WorkspaceProjection({}, {}, [])
    if not targets:
        return projection
    # Use scalar catalog metadata instead of loading the diagnostics/alias graph.
    statement = (
        select(
            SourceItemUnit.source_id,
            SourceItemUnit.source_type,
            SourceItemUnit.title.label("unit_title"),
            SourceItemUnit.unit_index,
            SourceItemUnit.progress_total,
            SourceItem.id,
            SourceItem.item_id,
            SourceItem.title,
            SourceItem.item_type,
            SourceItem.cover_url,
            SourceItem.checksum,
            SourceItem.active_epub_artifact_key,
            SourceItem.catalog_metadata_json.label("detail_json"),
            SourceItem.detail_json["review_index_initial"]
            .as_string()
            .label("index_override"),
            learning_source_revision().label("revision"),
        )
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            *prepared_learning_source_clauses(user_id),
            SourceItemUnit.progress_total > 0,
            or_(
                SourceItemUnit.content_profile.is_(None),
                SourceItemUnit.content_profile != "image_pages",
            ),
        )
    )
    metadata = {}
    ordered_ids = sorted(source_ids)
    for start in range(0, len(ordered_ids), 400):
        rows = (
            await db.execute(
                statement.where(
                    SourceItemUnit.source_id.in_(ordered_ids[start : start + 400])
                )
            )
        ).mappings()
        for row in rows:
            metadata[row["source_id"]] = row
            source = _book_source(row)
            projection.sources[source.id] = source
            projection.units[row["source_id"]] = ReviewWorkspaceUnit(
                id=row["source_id"],
                source_id=source.id,
                source_title=row["title"],
                title=row["unit_title"],
                cover_url=source.cover_url,
                source_type=row["source_type"],
                unit_index=row["unit_index"],
                revision=row["revision"],
                entry_count=0,
                eligible_task_count=0,
                preview="",
            )
    for target, schedule, cycle in targets:
        if target.material_status != "canonical":
            continue
        meta = metadata.get(target.source_id)
        if (
            meta is None
            or target.source_type != meta["source_type"]
            or target.sentence_index >= meta["progress_total"]
        ):
            continue
        task = ReviewWorkspaceTask(
            key=f"reading_target:{target.id}",
            kind="reading_target",
            learning_language=target.learning_language,
            item_id=target.id,
            source_id=f"book:{meta['id']}",
            unit_id=target.source_id,
            due_at=schedule.due_at,
            eligible=_due(schedule, now),
            cycle=cycle,
        )
        projection.entries.append(
            ReviewWorkspaceEntry(
                id=task.key,
                task=task,
                kind=target.kind,
                text=target.text,
                context=target.sentence_text,
                sentence_index=target.sentence_index,
                revision=meta["revision"],
            )
        )
    await _append_unresolved_evidence(
        db,
        user_id,
        projection,
        [row for row in targets if row[0].material_status == "unresolved"],
    )
    return _finish(projection)


async def _podcast_projection(
    db: AsyncSession, user_id: str, learning_language: str | None
) -> WorkspaceProjection:
    languages = review_languages(learning_language)
    now = utc_now()
    rows = (
        await db.execute(
            select(
                PodcastReviewClip,
                PodcastEpisode.id,
                PodcastEpisode.title,
                PodcastEpisode.feed_id,
                PodcastFeed.title.label("feed_title"),
                PodcastFeed.image_url,
                ReviewSchedule,
                _cycle(),
            )
            .options(selectinload(PodcastReviewClip.asset))
            .join(PodcastEpisode, PodcastEpisode.id == PodcastReviewClip.episode_id)
            .join(PodcastFeed, PodcastFeed.id == PodcastEpisode.feed_id)
            .outerjoin(
                PodcastReviewItem, PodcastReviewItem.clip_id == PodcastReviewClip.id
            )
            .outerjoin(
                ReviewSchedule, ReviewSchedule.id == PodcastReviewItem.schedule_id
            )
            .where(
                PodcastReviewClip.user_id == user_id,
                PodcastReviewClip.learning_language.in_(languages),
                or_(ReviewSchedule.id.is_(None), ReviewSchedule.status == "active"),
            )
        )
    ).all()
    projection = WorkspaceProjection({}, {}, [])
    for (
        clip,
        episode_id,
        title,
        feed_id,
        feed_title,
        image_url,
        schedule,
        cycle,
    ) in rows:
        source_id, unit_id = f"podcast:{feed_id}", f"episode:{episode_id}"
        cover = (
            f"/api/podcast/feed/{feed_id}/artwork?variant=thumb" if image_url else None
        )
        initial, sort_key = source_index(feed_title)
        projection.sources[source_id] = ReviewWorkspaceSource(
            id=source_id,
            title=feed_title,
            cover_url=cover,
            index_initial=initial,
            sort_key=sort_key,
            unit_count=0,
            entry_count=0,
            eligible_task_count=0,
        )
        projection.units[unit_id] = ReviewWorkspaceUnit(
            id=unit_id,
            source_id=source_id,
            source_title=feed_title,
            title=title,
            cover_url=cover,
            source_type="podcast",
            unit_index=-episode_id,
            entry_count=0,
            eligible_task_count=0,
            preview="",
            episode_id=episode_id,
        )
        ready_new = schedule is None and clip.status == "ready_new"
        task = ReviewWorkspaceTask(
            key=f"podcast_clip:{clip.id}",
            kind="podcast_clip",
            learning_language=clip.learning_language,
            item_id=clip.id,
            source_id=source_id,
            unit_id=unit_id,
            due_at=schedule.due_at if schedule else None,
            eligible=ready_new or (schedule is not None and _due(schedule, now)),
            queue_kind="due" if schedule else "new",
            cycle=cycle,
        )
        projection.entries.append(
            ReviewWorkspaceEntry(
                id=task.key,
                task=task,
                kind="clip",
                text=clip.transcript,
                context=clip.transcript,
                start_seconds=clip.start_seconds,
                end_seconds=clip.end_seconds,
                clip=clip_response(clip, title=title, source_title=feed_title),
            )
        )
    return _finish(projection)


async def project_workspace(
    db: AsyncSession,
    user_id: str,
    category: ReviewCategory,
    learning_language: str | None = None,
):
    return await (
        _reading_projection(db, user_id, learning_language)
        if category == "reading"
        else _podcast_projection(db, user_id, learning_language)
    )


def browse_page(
    projection: WorkspaceProjection,
    *,
    view: str,
    learning_language: str | None = None,
    source_id: str | None = None,
    unit_id: str | None = None,
    query: str = "",
    initial: str | None = None,
    source_query: str = "",
    cursor: str | None = None,
    limit: int = 24,
    probe_task_keys: list[str] | None = None,
):
    initials: dict[str, int] = {}
    if view == "sources":
        # The source directory is independent of content search and selection.
        entries = projection.entries
        initials = dict(
            Counter(source.index_initial for source in projection.sources.values())
        )
    elif view == "books" and query.strip():
        # The search rail can switch away from the current source or unit.
        # Count distinct sources across the whole query before narrowing rows.
        entries = []
        matching_sources: set[str] = set()
        for entry in projection.matched(query=query):
            task = entry.task
            matching_sources.add(task.source_id)
            if (not source_id or task.source_id == source_id) and (
                not unit_id or task.unit_id == unit_id
            ):
                entries.append(entry)
        # Explicit zeros distinguish no matches from legacy missing metadata.
        initials = dict.fromkeys("ABCDEFGHIJKLMNOPQRSTUVWXYZ#", 0)
        for key in matching_sources:
            initials[projection.sources[key].index_initial] += 1
    else:
        entries = list(
            projection.matched(source_id=source_id, unit_id=unit_id, query=query)
        )
    entry_count, eligible_count = _counts(entries)
    if view == "sources":
        source_needle = unicodedata.normalize("NFKC", source_query).casefold().strip()
        items = sorted(
            (
                source
                for source in projection.sources.values()
                if (not initial or source.index_initial == initial)
                and (
                    not source_needle
                    or source_needle
                    in unicodedata.normalize("NFKC", source.title).casefold()
                )
            ),
            key=lambda source: (source.sort_key, source.id),
        )
    elif view in ("units", "books"):
        grouped: dict[str, list[ReviewWorkspaceEntry]] = {}
        for entry in entries:
            grouped.setdefault(entry.task.unit_id, []).append(entry)
        items = []
        for key, group in grouped.items():
            unit = projection.units[key].model_copy()
            unit.entry_count, unit.eligible_task_count = _counts(group)
            unit.preview = group[0].context or group[0].text
            items.append(unit)
        if view == "books":
            # Page whole books, never split their lightweight chapter lists.
            # Use the matched entries above, unlike the search-independent directory.
            by_source: dict[str, list[ReviewWorkspaceUnit]] = {}
            for unit in items:
                by_source.setdefault(unit.source_id, []).append(unit)
            items = [
                ReviewWorkspaceBook(
                    **projection.sources[key].model_dump(
                        exclude={"unit_count", "entry_count", "eligible_task_count"}
                    ),
                    unit_count=len(units),
                    entry_count=sum(unit.entry_count for unit in units),
                    eligible_task_count=sum(unit.eligible_task_count for unit in units),
                    units=sorted(units, key=lambda unit: (unit.unit_index, unit.id)),
                )
                for key, units in by_source.items()
            ]
            items.sort(key=lambda book: (book.sort_key, book.id))
    elif view == "tasks":
        tasks = {entry.task.key: entry.task for entry in entries if entry.task.eligible}
        items = list(tasks.values())
    else:
        items = entries
    serialized = [item.model_dump(mode="json") for item in items]
    eligible_tasks = {
        entry.task.key: entry.task for entry in entries if entry.task.eligible
    }
    contribution_basis = [
        [
            key,
            task.cycle,
            task.source_id,
            task.unit_id,
            task.due_at.isoformat() if task.due_at else None,
        ]
        for key, task in sorted(eligible_tasks.items())
    ]
    version_basis = [
        view,
        learning_language,
        source_id,
        unit_id,
        query,
        initial,
        source_query,
        serialized,
        contribution_basis,
    ]
    if view == "books" and initials:
        # Letter counts also cover sources outside the current row scope.
        version_basis.append(initials)
    version = hashlib.sha256(
        json.dumps(
            version_basis,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode()
    ).hexdigest()[:24]
    offset = 0
    if cursor:
        try:
            payload = json.loads(base64.urlsafe_b64decode(cursor))
            if (
                payload["v"] != version
                or type(payload["o"]) is not int
                or payload["o"] < 0
            ):
                raise ValueError()
            offset = payload["o"]
        except (ValueError, KeyError, TypeError) as exc:
            raise WorkspaceCursorChanged("review_workspace_changed") from exc
    end = offset + min(100, max(1, limit))
    next_cursor = None
    if end < len(items):
        next_cursor = base64.urlsafe_b64encode(
            json.dumps({"v": version, "o": end}).encode()
        ).decode()
    return ReviewWorkspacePage(
        items=items[offset:end],
        total_count=len(items),
        entry_count=entry_count,
        eligible_task_count=eligible_count,
        next_cursor=next_cursor,
        version=version,
        initials=initials,
        contributions=[
            ReviewWorkspaceContribution(
                key=key, counted=key in eligible_tasks, task=eligible_tasks.get(key)
            )
            for key in dict.fromkeys(probe_task_keys or [])
        ],
    )
