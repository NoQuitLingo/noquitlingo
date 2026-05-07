from dataclasses import dataclass
from datetime import date

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.content.content_schemas import ContentAnchor, SourceType
from app.models.orm import ContentActivityDaily, ContentProgress
from app.services.content import content_catalog_service, source_subscription_service
from app.services.content_providers.comic.provider import ComicProvider
from app.services.content_providers.epub_provider import EpubProvider
from app.services.core.cache_service import cache_service
from app.services.core.source_id import parse_epub_source_id, parse_source_id
from app.services.learning import content_review_service
from app.services.learning.progress_cursor_service import (
    build_sentence_progress_locator,
    upsert_progress_cursor,
)


SUPPORTED_PROGRESS_SOURCE_TYPES = {"epub", "comic"}
SUPPORTED_ACTIVITY_SOURCE_TYPES = {"epub", "comic"}
SUPPORTED_ACTIVITY_MODES = {"reading", "sentence_study"}
MAX_ACTIVITY_DELTA_SECONDS = 300


@dataclass(frozen=True)
class ContentUnitProgressMetadata:
    canonical_source_id: str
    progress_unit: str
    total: int
    title: str | None = None


def expected_anchor_kind(progress_unit: str) -> str:
    if progress_unit == "page":
        return "page"
    if progress_unit == "sentence":
        return "sentence"
    raise HTTPException(
        status_code=400,
        detail=f"Unsupported progress_unit: {progress_unit}",
    )


def validate_anchor_for_unit(
    *,
    anchor_kind: str,
    anchor_index: int,
    expected_progress_unit: str,
    total: int,
) -> None:
    expected_kind = expected_anchor_kind(expected_progress_unit)
    if anchor_kind != expected_kind:
        raise HTTPException(
            status_code=400,
            detail="Anchor kind does not match content unit",
        )
    if total <= 0:
        raise HTTPException(
            status_code=400,
            detail="Content unit has no progress units",
        )
    if anchor_index < 0 or anchor_index >= total:
        raise HTTPException(status_code=400, detail="Anchor index out of range")


def _validate_source_type(source_type: str) -> None:
    if source_type not in SUPPORTED_PROGRESS_SOURCE_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported progress source_type: {source_type}",
        )


def _validate_activity_source_type(source_type: str) -> None:
    if source_type not in SUPPORTED_ACTIVITY_SOURCE_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported activity source_type: {source_type}",
        )


async def get_content_progress(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    source_id: str,
) -> ContentProgress | None:
    _validate_source_type(source_type)
    result = await db.execute(
        select(ContentProgress).where(
            ContentProgress.user_id == user_id,
            ContentProgress.source_type == source_type,
            ContentProgress.source_id == source_id,
        )
    )
    return result.scalar_one_or_none()


async def resolve_content_unit_progress_metadata(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    source_id: str,
) -> ContentUnitProgressMetadata:
    if source_type == SourceType.COMIC.value:
        return await _resolve_comic_unit_progress_metadata(source_id=source_id)
    if source_type != SourceType.EPUB.value:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported progress source_type: {source_type}",
        )

    parsed = parse_epub_source_id(source_id)
    if not parsed:
        raise HTTPException(status_code=400, detail="Invalid EPUB source_id")
    item_id, chapter_index = parsed

    resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
        db,
        user_id=user_id,
        item_reference=item_id,
    )
    if not resolved:
        raise HTTPException(
            status_code=404,
            detail="EPUB not found or not accessible",
        )

    provider = EpubProvider()
    canonical_item_id = provider.get_book_id(resolved) or resolved
    canonical_source_id = f"epub:{canonical_item_id}:{chapter_index}"
    articles = provider.get_articles(resolved)
    if chapter_index < 0 or chapter_index >= len(articles):
        raise HTTPException(status_code=404, detail="Content unit not found")

    article = articles[chapter_index]
    sentence_count = provider.get_block_sentence_count(article)
    content_profile = content_catalog_service.get_article_content_profile(
        article,
        sentence_count,
    )
    progress_unit = article.get(
        "progress_unit"
    ) or content_catalog_service.get_article_progress_unit(content_profile)
    if progress_unit == "region":
        progress_unit = "page"
    total = content_catalog_service.get_article_progress_total(
        article,
        sentence_count,
        progress_unit,
    )
    return ContentUnitProgressMetadata(
        canonical_source_id=canonical_source_id,
        progress_unit=progress_unit,
        total=total,
        title=article.get("title"),
    )


async def _resolve_comic_unit_progress_metadata(
    *,
    source_id: str,
) -> ContentUnitProgressMetadata:
    parsed = parse_source_id(source_id)
    if not parsed or parsed.source_type != SourceType.COMIC.value:
        raise HTTPException(status_code=400, detail="Invalid comic source_id")
    provider = ComicProvider()
    resolved = provider.resolve_item_reference(parsed.item_id)
    if not resolved:
        raise HTTPException(status_code=404, detail="Comic not found or not accessible")
    units_payload = provider.get_units(resolved)
    units = units_payload.get("units") or []
    if parsed.unit_index < 0 or parsed.unit_index >= len(units):
        raise HTTPException(status_code=404, detail="Content unit not found")
    unit = units[parsed.unit_index]
    total = int(unit.get("progress_total") or 0)
    return ContentUnitProgressMetadata(
        canonical_source_id=str(unit.get("source_id") or source_id),
        progress_unit=str(unit.get("progress_unit") or "page"),
        total=total,
        title=unit.get("title"),
    )


async def _sync_epub_progress_cursor(
    db: AsyncSession,
    *,
    user_id: str,
    progress: ContentProgress,
    total: int,
) -> bool:
    if (
        progress.source_type != SourceType.EPUB.value
        or progress.anchor_kind != "sentence"
    ):
        return False

    progress_index = max(int(progress.anchor_index or 0), 0)
    await upsert_progress_cursor(
        db,
        user_id=user_id,
        source_type=SourceType.EPUB.value,
        content_id=progress.source_id,
        track_index=0,
        position_seconds=float(progress_index + 1),
        duration_seconds=float(total),
        is_finished=progress_index + 1 >= total,
        last_mode="reading",
        locator=build_sentence_progress_locator(
            progress.source_id,
            progress_index,
            total,
        ),
        keep_max_position=True,
    )
    return True


async def save_content_progress(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    source_id: str,
    anchor: ContentAnchor,
) -> ContentProgress:
    _validate_source_type(source_type)
    metadata = await resolve_content_unit_progress_metadata(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=source_id,
    )
    validate_anchor_for_unit(
        anchor_kind=anchor.kind,
        anchor_index=anchor.index,
        expected_progress_unit=metadata.progress_unit,
        total=metadata.total,
    )
    now = utc_now()
    is_completed = (
        source_type == SourceType.COMIC.value and anchor.index + 1 >= metadata.total
    )
    stmt = pg_insert(ContentProgress).values(
        user_id=user_id,
        source_type=source_type,
        source_id=metadata.canonical_source_id,
        anchor_kind=anchor.kind,
        anchor_index=anchor.index,
        is_completed=is_completed,
        completed_at=now if is_completed else None,
        created_at=now,
        updated_at=now,
    )
    update_values = {
        "anchor_kind": anchor.kind,
        "anchor_index": anchor.index,
        "updated_at": now,
    }
    if source_type == SourceType.COMIC.value:
        stmt = stmt.on_conflict_do_update(
            constraint="uq_content_progress_user_source",
            set_={
                **update_values,
                "is_completed": ContentProgress.is_completed
                | stmt.excluded.is_completed,
                "completed_at": func.coalesce(
                    ContentProgress.completed_at,
                    stmt.excluded.completed_at,
                ),
            },
        ).returning(ContentProgress)
    else:
        stmt = stmt.on_conflict_do_update(
            constraint="uq_content_progress_user_source",
            set_=update_values,
        ).returning(ContentProgress)
    result = await db.execute(stmt)
    progress = result.scalar_one_or_none()
    if progress is None:
        await db.commit()
        existing = await get_content_progress(
            db,
            user_id=user_id,
            source_type=source_type,
            source_id=metadata.canonical_source_id,
        )
        if existing is None:
            raise HTTPException(status_code=500, detail="Content progress write failed")
        if await _sync_epub_progress_cursor(
            db,
            user_id=user_id,
            progress=existing,
            total=metadata.total,
        ):
            await db.commit()
            await cache_service.bump_version("content", user_id)
        return existing
    await _sync_epub_progress_cursor(
        db,
        user_id=user_id,
        progress=progress,
        total=metadata.total,
    )
    await db.commit()
    await cache_service.bump_version("content", user_id)
    if source_type == SourceType.EPUB.value and anchor.index + 1 >= metadata.total:
        await content_review_service.upsert_reading_chapter_item(
            db=db,
            user_id=user_id,
            source_id=metadata.canonical_source_id,
            title=metadata.title or metadata.canonical_source_id,
            total_sentences=metadata.total,
        )
    return progress


def _validate_activity_delta(active_seconds_delta: int) -> None:
    if active_seconds_delta <= 0 or active_seconds_delta > MAX_ACTIVITY_DELTA_SECONDS:
        raise HTTPException(status_code=400, detail="Invalid active seconds delta")


def _validate_activity_mode(mode: str) -> None:
    if mode not in SUPPORTED_ACTIVITY_MODES:
        raise HTTPException(status_code=400, detail=f"Unsupported activity mode: {mode}")


async def record_content_activity(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    source_id: str,
    mode: str,
    local_date: date,
    active_seconds_delta: int,
) -> ContentActivityDaily:
    _validate_activity_source_type(source_type)
    _validate_activity_mode(mode)
    _validate_activity_delta(active_seconds_delta)
    metadata = await resolve_content_unit_progress_metadata(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=source_id,
    )
    now = utc_now()
    stmt = pg_insert(ContentActivityDaily).values(
        user_id=user_id,
        source_type=source_type,
        source_id=metadata.canonical_source_id,
        mode=mode,
        local_date=local_date,
        active_seconds=active_seconds_delta,
        created_at=now,
        updated_at=now,
    )
    stmt = stmt.on_conflict_do_update(
        constraint="uq_content_activity_daily_user_source_mode_date",
        set_={
            "active_seconds": ContentActivityDaily.active_seconds
            + active_seconds_delta,
            "updated_at": now,
        },
    ).returning(ContentActivityDaily)
    result = await db.execute(stmt)
    activity = result.scalar_one()
    await db.commit()
    await cache_service.bump_version_throttled("stats", user_id, 30)
    return activity
