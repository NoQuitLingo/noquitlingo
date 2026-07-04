from __future__ import annotations

from datetime import timedelta
from typing import Any, Dict, Mapping, Sequence

from sqlalchemy import exists, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import set_committed_value

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.orm import (
    ContentReviewItem,
    ContentReviewSession,
    ContentReviewSignal,
    SourceItem,
    SourceItemUnit,
    StudyBasketState,
)
from app.services.content.core.cover_resource_service import (
    build_payload_cover_url,
    build_shelf_cover_resource,
)
from app.services.core.source_id import parse_source_id


STAGE_INTERVAL_DAYS = [1, 3, 7, 14, 30]
REVIEW_TYPES = {"reading_chapter", "podcast_episode"}
SESSION_OUTCOMES = {"completed", "abandoned", "interrupted"}


class ContentReviewItemNotFoundError(ValueError):
    pass


class ContentReviewItemUnavailableError(ValueError):
    pass


class ContentReviewSessionNotFoundError(ValueError):
    pass


class ContentReviewSourceNotFoundError(ValueError):
    pass


def stage_to_interval_days(stage: int) -> int:
    bounded_stage = max(0, min(int(stage), len(STAGE_INTERVAL_DAYS) - 1))
    return STAGE_INTERVAL_DAYS[bounded_stage]


def compute_next_stage(
    review_type: str, *, current_stage: int, outcome: str, signal_count: int
) -> int:
    if review_type not in REVIEW_TYPES:
        raise ValueError(f"Unsupported content review type: {review_type}")
    if outcome not in SESSION_OUTCOMES:
        raise ValueError(f"Unsupported content review outcome: {outcome}")

    stage = max(0, min(int(current_stage), len(STAGE_INTERVAL_DAYS) - 1))
    count = max(int(signal_count), 0)

    if outcome == "interrupted":
        return stage
    if outcome == "abandoned":
        return 0
    if count == 0:
        return min(stage + 1, len(STAGE_INTERVAL_DAYS) - 1)
    if count <= 2:
        return stage
    return max(stage - 1, 0)


def _merge_metadata(
    existing: Mapping[str, Any] | None, updates: Mapping[str, Any] | None
) -> Dict[str, Any]:
    merged = dict(existing or {})
    if updates:
        merged.update(dict(updates))
    return merged


def _clean_optional_string(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    trimmed = value.strip()
    return trimmed or None


def build_review_cover_metadata(
    *,
    existing: Mapping[str, Any] | None,
    cover: Mapping[str, Any] | None,
    cover_url: str | None,
) -> Dict[str, Any]:
    metadata = dict(existing or {})
    cover_payload = dict(cover or {})
    thumbnail_url = _clean_optional_string(cover_payload.get("thumbnail_url"))
    image_url = _clean_optional_string(cover_payload.get("image_url"))
    clean_cover_url = _clean_optional_string(cover_url)

    if thumbnail_url:
        metadata["thumbnail_url"] = thumbnail_url
    if image_url:
        metadata["image_url"] = image_url
    if clean_cover_url:
        metadata["cover_url"] = clean_cover_url
    return metadata


def _set_response_metadata(item: Any, metadata: Mapping[str, Any]) -> None:
    set_committed_value(item, "metadata_json", dict(metadata))


def _normalize_item_response_datetimes(item: ContentReviewItem | None) -> None:
    if item is None:
        return
    for attr in ("next_due_at", "last_reviewed_at", "created_at", "updated_at"):
        normalized = ensure_utc_datetime(getattr(item, attr, None))
        if normalized is not None:
            if hasattr(item, "_sa_instance_state"):
                set_committed_value(item, attr, normalized)
            else:
                setattr(item, attr, normalized)


async def hydrate_review_queue_cover_metadata(
    *, db: AsyncSession, items: Sequence[ContentReviewItem], review_type: str
) -> None:
    if not items:
        return

    if review_type == "reading_chapter":
        source_ids = [str(item.content_scope_id) for item in items if item.content_scope_id]
        if not source_ids:
            return
        source_item_result = await db.execute(
            select(SourceItemUnit.source_id, SourceItem)
            .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
            .where(SourceItemUnit.source_id.in_(source_ids))
        )
        source_items_by_unit = {
            str(source_id): source_item
            for source_id, source_item in source_item_result.all()
        }
        for item in items:
            source_item = source_items_by_unit.get(str(item.content_scope_id))
            if source_item is None:
                continue
            cover = build_shelf_cover_resource(source_item, include_cover=True)
            metadata = build_review_cover_metadata(
                existing=item.metadata_json,
                cover=cover.model_dump(mode="json") if cover else None,
                cover_url=build_payload_cover_url(source_item),
            )
            metadata["source_title"] = source_item.title
            _set_response_metadata(item, metadata)
            set_committed_value(item, "subtitle", source_item.title)
        return

    if review_type == "podcast_episode":
        episode_ids: list[int] = []
        for item in items:
            try:
                episode_ids.append(int(item.content_scope_id))
            except (TypeError, ValueError):
                continue
        if not episode_ids:
            return
        episode_result = await db.execute(
            select(PodcastEpisode.id, PodcastEpisode.image_url, PodcastFeed.image_url)
            .join(PodcastFeed, PodcastFeed.id == PodcastEpisode.feed_id)
            .where(PodcastEpisode.id.in_(episode_ids))
        )
        artwork_by_episode = {
            int(episode_id): episode_image_url or feed_image_url
            for episode_id, episode_image_url, feed_image_url in episode_result.all()
        }
        for item in items:
            try:
                episode_id = int(item.content_scope_id)
            except (TypeError, ValueError):
                continue
            artwork_source_url = artwork_by_episode.get(episode_id)
            if not artwork_source_url:
                continue
            metadata = build_review_cover_metadata(
                existing=item.metadata_json,
                cover={
                    "thumbnail_url": f"/api/podcast/episode/{episode_id}/artwork?variant=thumb",
                    "image_url": f"/api/podcast/episode/{episode_id}/artwork?variant=large",
                },
                cover_url=artwork_source_url,
            )
            _set_response_metadata(item, metadata)


def normalize_podcast_review_progress_state(
    payload: Mapping[str, Any] | None,
) -> Dict[str, Any]:
    raw = dict(payload or {})
    completed_signal_keys = [
        str(value).strip()
        for value in raw.get("completed_signal_keys") or ()
        if str(value).strip()
    ]
    revealed_signal_keys = [
        str(value).strip()
        for value in raw.get("revealed_signal_keys") or ()
        if str(value).strip()
    ]
    context_visible_signal_keys = [
        str(value).strip()
        for value in raw.get("context_visible_signal_keys") or ()
        if str(value).strip()
    ]
    session_fail_counts = {
        str(key).strip(): max(int(value or 0), 0)
        for key, value in dict(raw.get("session_fail_counts") or {}).items()
        if str(key).strip()
    }

    return {
        "review_type": "podcast_episode",
        "active_signal_key": str(raw.get("active_signal_key") or "").strip() or None,
        "completed_signal_keys": list(dict.fromkeys(completed_signal_keys)),
        "session_fail_counts": session_fail_counts,
        "revealed_signal_keys": list(dict.fromkeys(revealed_signal_keys)),
        "context_visible_signal_keys": list(
            dict.fromkeys(context_visible_signal_keys)
        ),
        "review_complete": bool(raw.get("review_complete", False)),
    }


def build_podcast_signal_seed(
    unclear_marks: Sequence[Mapping[str, Any]] | None,
) -> list[Dict[str, Any]]:
    merged: Dict[str, Dict[str, Any]] = {}

    for raw_mark in unclear_marks or ():
        sentence_index_raw = raw_mark.get("sentence_index")
        try:
            sentence_index = int(sentence_index_raw)
        except (TypeError, ValueError):
            continue

        source_id = str(raw_mark.get("source_id") or "").strip()
        parsed = parse_source_id(source_id) if source_id else None
        signal_key = (
            source_id
            if parsed and parsed.source_type == "podcast"
            else f"podcast:unknown:{sentence_index}"
        )

        seed = merged.setdefault(
            signal_key,
            {
                "signal_type": "podcast_unclear_sentence",
                "signal_key": signal_key,
                "sentence_index": sentence_index,
                "sentence_text": str(raw_mark.get("sentence") or ""),
                "signal_text": None,
                "start_time_seconds": raw_mark.get("start_time"),
                "end_time_seconds": raw_mark.get("end_time"),
                "mark_count": 0,
                "review_fail_count": 0,
                "metadata": {},
            },
        )

        seed["mark_count"] += max(int(raw_mark.get("mark_count", 1) or 0), 0)
        seed["sentence_text"] = seed["sentence_text"] or str(
            raw_mark.get("sentence") or ""
        )
        if seed["start_time_seconds"] is None and raw_mark.get("start_time") is not None:
            seed["start_time_seconds"] = raw_mark.get("start_time")
        if seed["end_time_seconds"] is None and raw_mark.get("end_time") is not None:
            seed["end_time_seconds"] = raw_mark.get("end_time")

        seed["metadata"] = _merge_metadata(
            seed.get("metadata"),
            {
                key: raw_mark[key]
                for key in (
                    "marked_at_time",
                    "jump_count",
                    "auto_replay_count_used",
                    "last_marked_at",
                )
                if raw_mark.get(key) is not None
            },
        )

    return sorted(merged.values(), key=lambda item: (item["sentence_index"], item["signal_key"]))


def build_podcast_signal_upserts(
    existing_signals: Sequence[Any],
    seeds: Sequence[Mapping[str, Any]],
) -> list[Dict[str, Any]]:
    existing_by_key = {
        str(getattr(signal, "signal_key", "") or ""): signal
        for signal in existing_signals
        if getattr(signal, "signal_key", None)
    }
    upserts: list[Dict[str, Any]] = []

    for seed in seeds:
        payload = dict(seed)
        existing = existing_by_key.get(str(payload.get("signal_key") or ""))
        if existing is not None:
            existing_mark_count = max(int(getattr(existing, "mark_count", 0) or 0), 0)
            payload["mark_count"] = max(
                int(payload.get("mark_count", 0) or 0) - existing_mark_count,
                0,
            )
        upserts.append(payload)

    return upserts


async def _finalize_write(
    db: AsyncSession, instance: Any, *, commit: bool
) -> None:
    if commit:
        await db.commit()
    else:
        await db.flush()
    await db.refresh(instance)


async def get_content_review_item(
    *, db: AsyncSession, user_id: str, item_id: int
) -> ContentReviewItem | None:
    stmt = select(ContentReviewItem).where(
        ContentReviewItem.id == item_id,
        ContentReviewItem.user_id == user_id,
    )
    result = await db.execute(stmt)
    item = result.scalar_one_or_none()
    _normalize_item_response_datetimes(item)
    return item


async def get_content_review_signals(
    *, db: AsyncSession, user_id: str, item_id: int
) -> list[ContentReviewSignal]:
    stmt = (
        select(ContentReviewSignal)
        .where(
            ContentReviewSignal.review_item_id == item_id,
            ContentReviewSignal.user_id == user_id,
        )
        .order_by(ContentReviewSignal.sentence_index.asc(), ContentReviewSignal.id.asc())
    )
    result = await db.execute(stmt)
    return list(result.scalars().all())


def _apply_queue_availability_filters(stmt, review_type: str):
    if review_type != "reading_chapter":
        return stmt

    readable_epub_unit_exists = exists(
        select(SourceItemUnit.id).where(
            SourceItemUnit.source_id == ContentReviewItem.content_scope_id,
            SourceItemUnit.source_type == "epub",
            SourceItemUnit.status == "active",
            SourceItemUnit.progress_unit == "sentence",
            SourceItemUnit.progress_total > 0,
        )
    )
    return stmt.where(readable_epub_unit_exists)


async def get_due_queue(
    *, db: AsyncSession, user_id: str, review_type: str, limit: int = 20
) -> tuple[list[ContentReviewItem], int, int]:
    now = utc_now()

    due_stmt = (
        select(ContentReviewItem)
        .where(ContentReviewItem.user_id == user_id)
        .where(ContentReviewItem.review_type == review_type)
        .where(ContentReviewItem.status == "active")
        .where(ContentReviewItem.next_due_at <= now)
    )
    due_stmt = _apply_queue_availability_filters(due_stmt, review_type).order_by(
        ContentReviewItem.next_due_at.asc(), ContentReviewItem.id.asc()
    ).limit(limit)
    due_result = await db.execute(due_stmt)
    items = list(due_result.scalars().all())
    for item in items:
        _normalize_item_response_datetimes(item)

    due_count_stmt = (
        select(func.count())
        .select_from(ContentReviewItem)
        .where(ContentReviewItem.user_id == user_id)
        .where(ContentReviewItem.review_type == review_type)
        .where(ContentReviewItem.status == "active")
        .where(ContentReviewItem.next_due_at <= now)
    )
    total_count_stmt = (
        select(func.count())
        .select_from(ContentReviewItem)
        .where(ContentReviewItem.user_id == user_id)
        .where(ContentReviewItem.review_type == review_type)
        .where(ContentReviewItem.status == "active")
    )
    due_count_stmt = _apply_queue_availability_filters(due_count_stmt, review_type)
    total_count_stmt = _apply_queue_availability_filters(total_count_stmt, review_type)

    due_count_result = await db.execute(due_count_stmt)
    total_count_result = await db.execute(total_count_stmt)
    due_count = int(due_count_result.scalar() or 0)
    total_count = int(total_count_result.scalar() or 0)
    await hydrate_review_queue_cover_metadata(db=db, items=items, review_type=review_type)
    return items, due_count, total_count


async def upsert_content_review_item(
    *,
    db: AsyncSession,
    user_id: str,
    review_type: str,
    source_type: str,
    content_scope_id: str,
    title: str,
    subtitle: str | None = None,
    status: str = "active",
    metadata: Mapping[str, Any] | None = None,
    current_stage: int | None = None,
    next_due_at=None,
    commit: bool = True,
) -> tuple[ContentReviewItem, bool]:
    stmt = select(ContentReviewItem).where(
        ContentReviewItem.user_id == user_id,
        ContentReviewItem.review_type == review_type,
        ContentReviewItem.content_scope_id == content_scope_id,
    )
    result = await db.execute(stmt)
    existing = result.scalar_one_or_none()

    if existing:
        existing.source_type = source_type
        existing.title = title
        existing.subtitle = subtitle
        existing.status = status if existing.status != "active" else existing.status
        if existing.status == "archived" and status == "active":
            existing.status = "active"
        if current_stage is not None:
            existing.current_stage = max(
                0, min(int(current_stage), len(STAGE_INTERVAL_DAYS) - 1)
            )
        if next_due_at is not None:
            existing.next_due_at = ensure_utc_datetime(next_due_at) or utc_now()
        existing.metadata_json = _merge_metadata(existing.metadata_json, metadata)
        await _finalize_write(db, existing, commit=commit)
        _normalize_item_response_datetimes(existing)
        return existing, False

    item = ContentReviewItem(
        user_id=user_id,
        review_type=review_type,
        source_type=source_type,
        content_scope_id=content_scope_id,
        title=title,
        subtitle=subtitle,
        status=status,
        current_stage=max(0, min(int(current_stage or 0), len(STAGE_INTERVAL_DAYS) - 1)),
        next_due_at=ensure_utc_datetime(next_due_at) or utc_now(),
        metadata_json=dict(metadata or {}),
    )
    db.add(item)

    try:
        await _finalize_write(db, item, commit=commit)
        _normalize_item_response_datetimes(item)
        return item, True
    except IntegrityError:
        await db.rollback()
        retry_result = await db.execute(stmt)
        retry_existing = retry_result.scalar_one_or_none()
        if retry_existing is None:
            raise
        retry_existing.source_type = source_type
        retry_existing.title = title
        retry_existing.subtitle = subtitle
        if retry_existing.status == "archived" and status == "active":
            retry_existing.status = "active"
        retry_existing.metadata_json = _merge_metadata(
            retry_existing.metadata_json, metadata
        )
        await _finalize_write(db, retry_existing, commit=commit)
        _normalize_item_response_datetimes(retry_existing)
        return retry_existing, False


async def upsert_reading_chapter_item(
    *,
    db: AsyncSession,
    user_id: str,
    source_id: str,
    title: str,
    total_sentences: int,
) -> tuple[ContentReviewItem, bool]:
    parsed = parse_source_id(source_id)
    metadata = {
        "chapter_source_id": source_id,
        "total_sentences": max(int(total_sentences), 0),
    }
    subtitle = None
    if parsed and parsed.source_type == "epub":
        metadata["book_id"] = parsed.item_id
        metadata["chapter_index"] = parsed.unit_index
        subtitle = parsed.item_id

        source_unit_result = await db.execute(
            select(SourceItem)
            .join(SourceItemUnit, SourceItemUnit.source_item_id == SourceItem.id)
            .where(SourceItemUnit.source_id == source_id)
            .limit(1)
        )
        source_item = source_unit_result.scalar_one_or_none()
        if source_item is not None:
            subtitle = source_item.title
            cover = build_shelf_cover_resource(source_item, include_cover=True)
            metadata = build_review_cover_metadata(
                existing=metadata,
                cover=cover.model_dump(mode="json") if cover else None,
                cover_url=build_payload_cover_url(source_item),
            )
            metadata["source_title"] = source_item.title

    return await upsert_content_review_item(
        db=db,
        user_id=user_id,
        review_type="reading_chapter",
        source_type="epub",
        content_scope_id=source_id,
        title=title or source_id,
        subtitle=subtitle,
        metadata=metadata,
    )


async def enqueue_podcast_episode_item(
    *,
    db: AsyncSession,
    user_id: str,
    episode_id: int,
    unclear_marks: Sequence[Mapping[str, Any]] | None = None,
) -> tuple[int, bool]:
    if unclear_marks is None:
        basket_stmt = select(StudyBasketState).where(
            StudyBasketState.user_id == user_id,
            StudyBasketState.source_type == "podcast",
            StudyBasketState.content_id == str(episode_id),
        )
        basket_result = await db.execute(basket_stmt)
        basket_state = basket_result.scalar_one_or_none()
        unclear_marks = list(basket_state.unclear_marks or []) if basket_state else []

    seeds = build_podcast_signal_seed(unclear_marks)
    if not seeds:
        raise ValueError("Podcast review requires at least one unclear sentence")

    episode_stmt = (
        select(PodcastEpisode, PodcastFeed.title, PodcastFeed.image_url)
        .join(PodcastFeed, PodcastFeed.id == PodcastEpisode.feed_id)
        .where(PodcastEpisode.id == int(episode_id))
    )
    episode_result = await db.execute(episode_stmt)
    episode_row = episode_result.one_or_none()
    if episode_row is None:
        raise ContentReviewSourceNotFoundError("Podcast episode not found")

    episode, feed_title, feed_image_url = episode_row
    artwork_source_url = episode.image_url or feed_image_url
    cover = (
        {
            "thumbnail_url": f"/api/podcast/episode/{episode.id}/artwork?variant=thumb",
            "image_url": f"/api/podcast/episode/{episode.id}/artwork?variant=large",
        }
        if artwork_source_url
        else None
    )
    item, created = await upsert_content_review_item(
        db=db,
        user_id=user_id,
        review_type="podcast_episode",
        source_type="podcast",
        content_scope_id=str(episode.id),
        title=episode.title,
        subtitle=feed_title,
        metadata=build_review_cover_metadata(
            existing={
                "episode_id": str(episode.id),
                "episode_title": episode.title,
                "feed_title": feed_title,
                "unclear_sentence_count": len(seeds),
            },
            cover=cover,
            cover_url=artwork_source_url,
        ),
        commit=False,
    )

    existing_signals = []
    if not created:
        existing_signals = await get_content_review_signals(
            db=db,
            user_id=user_id,
            item_id=item.id,
        )

    for seed in build_podcast_signal_upserts(existing_signals, seeds):
        await upsert_content_review_signal(
            db=db,
            review_item_id=item.id,
            user_id=user_id,
            signal_type=str(seed["signal_type"]),
            signal_key=str(seed["signal_key"]),
            sentence_index=int(seed["sentence_index"]),
            sentence_text=str(seed["sentence_text"]),
            signal_text=seed.get("signal_text"),
            start_time_seconds=seed.get("start_time_seconds"),
            end_time_seconds=seed.get("end_time_seconds"),
            mark_count=int(seed.get("mark_count", 0) or 0),
            review_fail_count=int(seed.get("review_fail_count", 0) or 0),
            metadata=seed.get("metadata") or {},
            commit=False,
        )

    await db.commit()
    await db.refresh(item)
    return item.id, created


async def upsert_content_review_signal(
    *,
    db: AsyncSession,
    review_item_id: int,
    user_id: str,
    signal_type: str,
    signal_key: str,
    sentence_index: int,
    sentence_text: str,
    signal_text: str | None = None,
    start_time_seconds: float | None = None,
    end_time_seconds: float | None = None,
    mark_count: int = 0,
    review_fail_count: int = 0,
    metadata: Mapping[str, Any] | None = None,
    commit: bool = True,
) -> tuple[ContentReviewSignal, bool]:
    stmt = select(ContentReviewSignal).where(
        ContentReviewSignal.review_item_id == review_item_id,
        ContentReviewSignal.signal_key == signal_key,
    )
    result = await db.execute(stmt)
    existing = result.scalar_one_or_none()
    now = utc_now()

    if existing:
        existing.sentence_index = sentence_index
        existing.sentence_text = sentence_text
        if signal_text is not None:
            existing.signal_text = signal_text
        if start_time_seconds is not None:
            existing.start_time_seconds = start_time_seconds
        if end_time_seconds is not None:
            existing.end_time_seconds = end_time_seconds
        if mark_count > 0:
            existing.mark_count += int(mark_count)
            existing.last_marked_at = now
        if review_fail_count > 0:
            existing.review_fail_count += int(review_fail_count)
            existing.last_review_failed_at = now
        existing.metadata_json = _merge_metadata(existing.metadata_json, metadata)
        await _finalize_write(db, existing, commit=commit)
        return existing, False

    signal = ContentReviewSignal(
        review_item_id=review_item_id,
        user_id=user_id,
        signal_type=signal_type,
        signal_key=signal_key,
        sentence_index=sentence_index,
        sentence_text=sentence_text,
        signal_text=signal_text,
        start_time_seconds=start_time_seconds,
        end_time_seconds=end_time_seconds,
        mark_count=max(int(mark_count), 0),
        review_fail_count=max(int(review_fail_count), 0),
        last_marked_at=now if mark_count > 0 else None,
        last_review_failed_at=now if review_fail_count > 0 else None,
        metadata_json=dict(metadata or {}),
    )
    db.add(signal)

    try:
        await _finalize_write(db, signal, commit=commit)
        return signal, True
    except IntegrityError:
        await db.rollback()
        retry_result = await db.execute(stmt)
        retry_existing = retry_result.scalar_one_or_none()
        if retry_existing is None:
            raise
        return await upsert_content_review_signal(
            db=db,
            review_item_id=review_item_id,
            user_id=user_id,
            signal_type=signal_type,
            signal_key=signal_key,
            sentence_index=sentence_index,
            sentence_text=sentence_text,
            signal_text=signal_text,
            start_time_seconds=start_time_seconds,
            end_time_seconds=end_time_seconds,
            mark_count=mark_count,
            review_fail_count=review_fail_count,
            metadata=metadata,
            commit=commit,
        )


def build_session_result_payload(
    *, session: ContentReviewSession, review_item_id: int
) -> Dict[str, Any]:
    return {
        "review_item_id": review_item_id,
        "review_session_id": session.id,
        "status": session.status,
        "result_stage": session.result_stage,
        "result_next_due_at": ensure_utc_datetime(session.result_next_due_at),
        "signal_count": int(session.signal_count or 0),
        "result_summary": dict(session.result_summary or {}),
    }


async def start_content_review_session(
    *, db: AsyncSession, user_id: str, item_id: int, commit: bool = True
) -> tuple[ContentReviewItem, ContentReviewSession, bool]:
    item = await get_content_review_item(db=db, user_id=user_id, item_id=item_id)
    if item is None:
        raise ContentReviewItemNotFoundError("Content review item not found")

    now = utc_now()
    if item.status != "active":
        raise ContentReviewItemUnavailableError("Content review item is not active")
    next_due_at = ensure_utc_datetime(item.next_due_at)
    if next_due_at is not None and next_due_at > now:
        raise ContentReviewItemUnavailableError(
            "Content review item is not currently due"
        )

    active_session_stmt = (
        select(ContentReviewSession)
        .where(
            ContentReviewSession.review_item_id == item.id,
            ContentReviewSession.user_id == user_id,
            ContentReviewSession.status == "active",
        )
        .order_by(ContentReviewSession.started_at.desc())
        .limit(1)
    )
    interrupted_session_stmt = (
        select(ContentReviewSession)
        .where(
            ContentReviewSession.review_item_id == item.id,
            ContentReviewSession.user_id == user_id,
            ContentReviewSession.status == "interrupted",
            ContentReviewSession.progress_state.is_not(None),
        )
        .order_by(ContentReviewSession.started_at.desc())
        .limit(1)
    )
    active_result = await db.execute(active_session_stmt)
    active_session = active_result.scalar_one_or_none()
    if active_session is not None:
        return item, active_session, True

    interrupted_result = await db.execute(interrupted_session_stmt)
    interrupted_session = interrupted_result.scalar_one_or_none()
    inherited_progress_state = (
        dict(interrupted_session.progress_state or {})
        if interrupted_session is not None and interrupted_session.progress_state
        else None
    )

    session = ContentReviewSession(
        review_item_id=item.id,
        user_id=user_id,
        review_type=item.review_type,
        status="active",
        progress_state=inherited_progress_state,
        progress_updated_at=now if inherited_progress_state else None,
    )
    db.add(session)
    try:
        await _finalize_write(db, session, commit=commit)
    except IntegrityError:
        await db.rollback()
        retry_result = await db.execute(active_session_stmt)
        retry_session = retry_result.scalar_one_or_none()
        if retry_session is None:
            raise
        return item, retry_session, True
    await db.refresh(item)
    _normalize_item_response_datetimes(item)
    return item, session, bool(inherited_progress_state)


async def update_content_review_session_progress(
    *,
    db: AsyncSession,
    user_id: str,
    item_id: int,
    review_session_id: int,
    progress_state: Mapping[str, Any] | None,
    commit: bool = True,
) -> Dict[str, Any]:
    item = await get_content_review_item(db=db, user_id=user_id, item_id=item_id)
    if item is None:
        raise ContentReviewItemNotFoundError("Content review item not found")

    session_stmt = select(ContentReviewSession).where(
        ContentReviewSession.id == review_session_id,
        ContentReviewSession.review_item_id == item_id,
        ContentReviewSession.user_id == user_id,
    )
    session_result = await db.execute(session_stmt)
    session = session_result.scalar_one_or_none()
    if session is None:
        raise ContentReviewSessionNotFoundError("Content review session not found")
    if session.status != "active":
        raise ContentReviewItemUnavailableError("Content review session is not active")

    normalized_progress_state = normalize_podcast_review_progress_state(progress_state)
    session.progress_state = normalized_progress_state
    session.progress_updated_at = utc_now()
    if commit:
        await db.commit()
    else:
        await db.flush()
    await db.refresh(session)
    return {
        "review_session_id": session.id,
        "progress_state": dict(session.progress_state or {}),
    }


async def _apply_session_outcome(
    *,
    db: AsyncSession,
    user_id: str,
    item_id: int,
    review_session_id: int,
    outcome: str,
    signal_count: int = 0,
    signals: Sequence[Mapping[str, Any]] | None = None,
    result_summary: Mapping[str, Any] | None = None,
    commit: bool = True,
) -> Dict[str, Any]:
    item = await get_content_review_item(db=db, user_id=user_id, item_id=item_id)
    if item is None:
        raise ContentReviewItemNotFoundError("Content review item not found")

    session_stmt = select(ContentReviewSession).where(
        ContentReviewSession.id == review_session_id,
        ContentReviewSession.review_item_id == item_id,
        ContentReviewSession.user_id == user_id,
    )
    session_result = await db.execute(session_stmt)
    session = session_result.scalar_one_or_none()
    if session is None:
        raise ContentReviewSessionNotFoundError("Content review session not found")

    if session.status != "active":
        return build_session_result_payload(session=session, review_item_id=item.id)

    materialized_signals = [dict(signal_payload) for signal_payload in (signals or ())]
    explicit_signal_count = max(int(signal_count), 0)
    if item.review_type == "podcast_episode":
        derived_signal_count = sum(
            1
            for payload in materialized_signals
            if int(payload.get("review_fail_count", 0) or 0) >= 2
        )
    else:
        derived_signal_count = len(materialized_signals)
    normalized_signal_count = max(explicit_signal_count, derived_signal_count)
    for payload in materialized_signals:
        await upsert_content_review_signal(
            db=db,
            review_item_id=item.id,
            user_id=user_id,
            signal_type=str(payload["signal_type"]),
            signal_key=str(payload["signal_key"]),
            sentence_index=int(payload.get("sentence_index", 0)),
            sentence_text=str(payload.get("sentence_text", "")),
            signal_text=payload.get("signal_text"),
            start_time_seconds=payload.get("start_time_seconds"),
            end_time_seconds=payload.get("end_time_seconds"),
            mark_count=int(payload.get("mark_count", 0) or 0),
            review_fail_count=int(payload.get("review_fail_count", 0) or 0),
            metadata=payload.get("metadata") or {},
            commit=False,
        )

    next_stage = compute_next_stage(
        item.review_type,
        current_stage=item.current_stage,
        outcome=outcome,
        signal_count=normalized_signal_count,
    )
    now = utc_now()
    next_due_at = now + timedelta(days=stage_to_interval_days(next_stage))

    item.current_stage = next_stage
    item.last_reviewed_at = now
    item.next_due_at = next_due_at

    session.status = outcome
    session.ended_at = now
    session.signal_count = normalized_signal_count
    session.result_stage = next_stage
    session.result_next_due_at = next_due_at
    session.result_summary = _merge_metadata(
        {"signal_count": normalized_signal_count}, result_summary
    )

    if commit:
        await db.commit()
    else:
        await db.flush()
    await db.refresh(item)
    await db.refresh(session)
    return build_session_result_payload(session=session, review_item_id=item.id)


async def complete_content_review_session(
    *,
    db: AsyncSession,
    user_id: str,
    item_id: int,
    review_session_id: int,
    signal_count: int = 0,
    signals: Sequence[Mapping[str, Any]] | None = None,
    result_summary: Mapping[str, Any] | None = None,
    commit: bool = True,
) -> Dict[str, Any]:
    return await _apply_session_outcome(
        db=db,
        user_id=user_id,
        item_id=item_id,
        review_session_id=review_session_id,
        outcome="completed",
        signal_count=signal_count,
        signals=signals,
        result_summary=result_summary,
        commit=commit,
    )


async def abandon_content_review_session(
    *,
    db: AsyncSession,
    user_id: str,
    item_id: int,
    review_session_id: int,
    result_summary: Mapping[str, Any] | None = None,
    commit: bool = True,
) -> Dict[str, Any]:
    return await _apply_session_outcome(
        db=db,
        user_id=user_id,
        item_id=item_id,
        review_session_id=review_session_id,
        outcome="abandoned",
        signal_count=0,
        signals=(),
        result_summary=result_summary,
        commit=commit,
    )
