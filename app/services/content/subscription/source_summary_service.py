from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import AsyncSessionLocal
from app.models.content.source_subscription_schemas import (
    ContentSourceSummaryResponse,
    LibraryFolderMetadata,
    LocalSourceLibraryItem,
    LocalSourceLibraryResponse,
    LocalSourceLibrarySource,
    SourceCollectionPreviewItem,
    SourceCollectionSummary,
)
from app.models.orm import ContentIndexState, ContentSource, SourceItem
from app.services.content.core.cover_resource_service import (
    build_payload_cover_url,
    build_shelf_cover_resource,
)
from app.services.content.reading.remote_reading_cover_repair_service import (
    ensure_remote_reading_cover_resource,
)
from app.services.content.subscription import library_collection_service
from app.services.content.subscription import source_subscription_service
from app.services.content.podcast.podcast_service import podcast_service
from app.services.core.cache_service import cache_service
from app.services.core.swr_cache import swr_cache


COLLECTION_IDS = ("reading", "podcast", "audiobook", "visual-reading")
SOURCE_SUMMARY_CACHE_FRESH_SECONDS = 30
SOURCE_SUMMARY_CACHE_STALE_SECONDS = 15 * 60
SOURCE_SUMMARY_INDEX_SCOPES = {
    "reading": ("reading",),
    "audiobook": ("audiobook",),
    "visual-reading": ("visual-reading",),
}
LOCAL_SOURCE_IDS = (
    "builtin:reading:local",
    "builtin:visual-reading:local",
    "builtin:audiobook:local",
)


def _empty_collections() -> dict[str, SourceCollectionSummary]:
    return {key: SourceCollectionSummary() for key in COLLECTION_IDS}


def _can_open_reading_item(item: SourceItem) -> bool:
    capabilities = source_subscription_service.parse_mode_capabilities(
        item.capabilities_json
    )
    if not capabilities:
        return True
    reading = capabilities.get(source_subscription_service.LearningMode.READING)
    sentence_study = capabilities.get(
        source_subscription_service.LearningMode.SENTENCE_STUDY
    )
    if reading is None and sentence_study is None:
        return True
    unsupported = source_subscription_service.ModeCapabilityState.UNSUPPORTED
    return reading != unsupported or sentence_study != unsupported


def _preview_limit(previews: list[SourceCollectionPreviewItem], limit: int) -> bool:
    return len(previews) < max(limit, 0)


async def _source_items_by_source_db_id(
    db: AsyncSession,
    source_db_ids: list[int],
) -> dict[int, list[SourceItem]]:
    if not source_db_ids:
        return {}

    result = await db.execute(
        select(SourceItem)
        .where(SourceItem.source_db_id.in_(source_db_ids))
        .where(SourceItem.status == "active")
    )
    grouped: dict[int, list[SourceItem]] = {}
    for item in result.scalars().all():
        grouped.setdefault(item.source_db_id, []).append(item)

    return {
        source_db_id: source_subscription_service._sort_shelf_source_items(items)
        for source_db_id, items in grouped.items()
    }


async def _active_sources_by_collection(
    db: AsyncSession,
    target_collections: set[str],
) -> list[ContentSource]:
    source_types = [
        source_type
        for source_type in target_collections
        if source_type in {"reading", "audiobook", "visual-reading"}
    ]
    if not source_types:
        return []
    result = await db.execute(
        select(ContentSource)
        .where(ContentSource.source_type.in_(source_types))
        .where(ContentSource.status == "active")
        .order_by(ContentSource.updated_at.desc(), ContentSource.id.desc())
    )
    return list(result.scalars().all())


async def get_local_source_library(
    db: AsyncSession,
    *,
    user_id: str,
    schedule_collection_generation: (
        library_collection_service.ScheduleCollectionGeneration | None
    ) = None,
) -> LocalSourceLibraryResponse:
    result = await db.execute(
        select(ContentSource)
        .where(ContentSource.source_id.in_(LOCAL_SOURCE_IDS))
        .where(ContentSource.status == "active")
        .order_by(ContentSource.source_id)
    )
    sources = [
        source
        for source in result.scalars().all()
        if source_subscription_service._is_builtin_local_source(source)
    ]
    item_groups = await _source_items_by_source_db_id(db, [source.id for source in sources])

    order = {source_id: index for index, source_id in enumerate(LOCAL_SOURCE_IDS)}
    response_sources: list[LocalSourceLibrarySource] = []
    for source in sorted(sources, key=lambda item: order.get(item.source_id, 999)):
        source_items = item_groups.get(source.id, [])
        library_collections = (
            await library_collection_service.ensure_source_library_collections(
                db,
                user_id=user_id,
                source=source,
                items=source_items,
                schedule_generation=schedule_collection_generation,
            )
        )
        library_items: list[LocalSourceLibraryItem] = []
        for item in source_items:
            detail = item.detail_json if isinstance(item.detail_json, dict) else {}
            published_at = detail.get("published_at") if isinstance(detail.get("published_at"), str) else None
            library_items.append(
                LocalSourceLibraryItem(
                    item_db_id=item.id,
                    item_id=item.item_id,
                    title=_safe_title(item.title, "Untitled"),
                    item_type=item.item_type,
                    cover_url=build_payload_cover_url(item),
                    cover=build_shelf_cover_resource(item, include_cover=True),
                    summary=item.summary,
                    mode_capabilities=_local_library_mode_capabilities(
                        item.capabilities_json
                    ),
                    resources=(
                        dict(item.resources_json)
                        if isinstance(item.resources_json, dict)
                        else {}
                    ),
                    library_folder=_library_folder_metadata(detail),
                    index_status=(
                        detail.get("index_status")
                        if isinstance(detail.get("index_status"), str)
                        else None
                    ),
                    index_error=(
                        detail.get("index_error")
                        if isinstance(detail.get("index_error"), str)
                        else None
                    ),
                    indexed_units=(
                        detail.get("indexed_units")
                        if isinstance(detail.get("indexed_units"), int)
                        else None
                    ),
                    source_format=(
                        detail.get("source_format")
                        if isinstance(detail.get("source_format"), str)
                        else None
                    ),
                    published_at=published_at,
                    updated_at=item.updated_at,
                )
            )
        response_sources.append(
            LocalSourceLibrarySource(
                source_db_id=source.id,
                source_id=source.source_id,
                source_type=source.source_type,
                title=_safe_title(source.title, "Local Source"),
                summary=source.summary,
                cover_url=source.cover_url,
                library_collections=library_collections,
                items=library_items,
            )
        )

    return LocalSourceLibraryResponse(sources=response_sources)


def _safe_title(value: Any, fallback: str) -> str:
    if isinstance(value, str) and value.strip():
        return value.strip()
    return fallback


def _local_library_mode_capabilities(raw: Any) -> dict[str, str]:
    capabilities = source_subscription_service.parse_mode_capabilities(
        raw if isinstance(raw, dict) else None
    )
    return {mode.value: state.value for mode, state in capabilities.items()}


def _library_folder_metadata(detail: dict[str, Any]) -> LibraryFolderMetadata | None:
    root_kind = detail.get("library_root_kind")
    folder_key = detail.get("library_folder_key")
    rel_path = detail.get("library_rel_path")
    parent_dirs_raw = detail.get("original_parent_dirs")
    parent_dirs = (
        [value for value in parent_dirs_raw if isinstance(value, str)]
        if isinstance(parent_dirs_raw, list)
        else []
    )
    has_metadata = any(
        isinstance(value, str) and value.strip()
        for value in (root_kind, folder_key, rel_path)
    ) or bool(parent_dirs)
    if not has_metadata:
        return None
    return LibraryFolderMetadata(
        root_kind=root_kind if isinstance(root_kind, str) else None,
        folder_key=folder_key if isinstance(folder_key, str) else None,
        rel_path=rel_path if isinstance(rel_path, str) else None,
        parent_dirs=parent_dirs,
    )


def _failed_reading_item_problem(detail: dict[str, Any]) -> dict[str, Any] | None:
    if detail.get("index_status") != "failed":
        return None

    source_format = _safe_title(detail.get("source_format"), "").upper()
    index_error = _safe_title(detail.get("index_error"), "")
    is_drm_blocked = "drm" in index_error.lower()
    if is_drm_blocked:
        problem_detail = (
            f"{source_format} DRM blocked. Import a DRM-free EPUB instead."
            if source_format and source_format != "EPUB"
            else "DRM blocked. Import a DRM-free EPUB instead."
        )
        return {
            "summary": problem_detail,
            "stat": "DRM blocked",
            "is_problem": True,
            "problem_label": "DRM blocked",
            "problem_detail": problem_detail,
        }

    problem_detail = (
        f"{source_format} conversion failed. Import a DRM-free EPUB instead."
        if source_format and source_format != "EPUB"
        else "This local book couldn't be indexed. Import a valid DRM-free EPUB instead."
    )
    return {
        "summary": problem_detail,
        "stat": "Conversion failed",
        "is_problem": True,
        "problem_label": "Conversion failed",
        "problem_detail": problem_detail,
    }


def _visual_reading_item_problem(detail: dict[str, Any]) -> dict[str, Any] | None:
    page_count = detail.get("page_count")
    metadata = detail.get("metadata") if isinstance(detail.get("metadata"), dict) else {}
    is_unreadable = detail.get("index_status") == "unreadable" or (
        isinstance(page_count, int) and page_count <= 0
    )
    if not is_unreadable:
        return None

    label = _safe_title(metadata.get("problem_label"), "Unreadable archive")
    problem_detail = _safe_title(
        metadata.get("problem_detail"),
        _safe_title(metadata.get("error"), "This Visual Reading file cannot be opened."),
    )
    return {
        "summary": problem_detail,
        "stat": label,
        "is_problem": True,
        "problem_label": label,
        "problem_detail": problem_detail,
    }


async def get_content_source_summary(
    db: AsyncSession,
    *,
    user_id: str,
    preview_limit: int = 3,
    collection: str | None = None,
) -> ContentSourceSummaryResponse:
    if collection is not None and collection not in COLLECTION_IDS:
        raise ValueError(f"Unsupported collection: {collection}")

    content_ver = await cache_service.get_version("content", user_id)
    index_generation_parts = await _content_index_generation_cache_parts(
        db,
        collection=collection,
    )
    cache_key = cache_service.namespaced(
        "content",
        "source-summary",
        "local-reading-v1",
        "u",
        user_id,
        "ver",
        str(content_ver),
        *index_generation_parts,
        "preview",
        str(preview_limit),
        "collection",
        collection or "all",
    )
    cached, state = await swr_cache.get(cache_key)
    if state == "fresh":
        if isinstance(cached, ContentSourceSummaryResponse):
            return cached
        return ContentSourceSummaryResponse.model_validate(cached)
    if state == "stale":
        await swr_cache.refresh_in_background(
            cache_key,
            lambda: _build_content_source_summary_in_new_session(
                user_id=user_id,
                preview_limit=preview_limit,
                collection=collection,
            ),
            fresh_seconds=SOURCE_SUMMARY_CACHE_FRESH_SECONDS,
            stale_seconds=SOURCE_SUMMARY_CACHE_STALE_SECONDS,
        )
        if isinstance(cached, ContentSourceSummaryResponse):
            return cached
        return ContentSourceSummaryResponse.model_validate(cached)

    response = await _build_content_source_summary(
        db,
        user_id=user_id,
        preview_limit=preview_limit,
        collection=collection,
    )
    await swr_cache.set(
        cache_key,
        response,
        fresh_seconds=SOURCE_SUMMARY_CACHE_FRESH_SECONDS,
        stale_seconds=SOURCE_SUMMARY_CACHE_STALE_SECONDS,
    )
    return response


async def _content_index_generation_cache_parts(
    db: AsyncSession,
    *,
    collection: str | None,
) -> tuple[str, str]:
    if not hasattr(db, "execute"):
        return ("idx", "unavailable")

    if collection is None:
        scopes = tuple(sorted(scope for values in SOURCE_SUMMARY_INDEX_SCOPES.values() for scope in values))
    else:
        scopes = SOURCE_SUMMARY_INDEX_SCOPES.get(collection, ())
    if not scopes:
        return ("idx", "none")

    result = await db.execute(
        select(ContentIndexState.scope, ContentIndexState.generation).where(
            ContentIndexState.scope.in_(scopes)
        )
    )
    generations = {scope: int(generation or 0) for scope, generation in result.all()}
    token = ",".join(f"{scope}:{generations.get(scope, 0)}" for scope in scopes)
    return ("idx", token)


async def _build_content_source_summary_in_new_session(
    *,
    user_id: str,
    preview_limit: int,
    collection: str | None = None,
) -> ContentSourceSummaryResponse:
    async with AsyncSessionLocal() as db:
        return await _build_content_source_summary(
            db,
            user_id=user_id,
            preview_limit=preview_limit,
            collection=collection,
        )


async def _build_content_source_summary(
    db: AsyncSession,
    *,
    user_id: str,
    preview_limit: int = 3,
    collection: str | None = None,
) -> ContentSourceSummaryResponse:
    if collection is not None and collection not in COLLECTION_IDS:
        raise ValueError(f"Unsupported collection: {collection}")

    target_collections = {collection} if collection else set(COLLECTION_IDS)
    collections = _empty_collections()
    sources = await _active_sources_by_collection(db, target_collections)
    source_db_ids = [source.id for source in sources]
    item_groups = await _source_items_by_source_db_id(db, source_db_ids)

    seen_reading_item_ids: set[str] = set()
    cover_repaired = False

    for source in sources:
        source_type = source.source_type
        items = item_groups.get(source.id, [])
        is_builtin_local = source_subscription_service._is_builtin_local_source(source)

        if source_type == "reading":
            if not is_builtin_local:
                continue
            for item in items:
                if item.item_id in seen_reading_item_ids:
                    continue
                if not _can_open_reading_item(item):
                    continue

                detail = item.detail_json if isinstance(item.detail_json, dict) else {}
                problem = _failed_reading_item_problem(detail) or {}
                seen_reading_item_ids.add(item.item_id)
                collections["reading"].count += 1
                if _preview_limit(collections["reading"].previews, preview_limit):
                    cover, repaired = await ensure_remote_reading_cover_resource(
                        item,
                        source,
                    )
                    cover_repaired = cover_repaired or repaired
                    collections["reading"].previews.append(
                        SourceCollectionPreviewItem(
                            id=f"epub:{item.item_id}",
                            source_type="epub",
                            item_id=item.item_id,
                            title=_safe_title(item.title, "Untitled"),
                            subtitle=_safe_title(source.title, "EPUB source"),
                            cover_url=build_payload_cover_url(item),
                            thumbnail_url=cover.thumbnail_url if cover else None,
                            summary=problem.get("summary") or item.summary,
                            stat=problem.get("stat") or "Ready",
                            is_problem=bool(problem.get("is_problem")),
                            problem_label=problem.get("problem_label"),
                            problem_detail=problem.get("problem_detail"),
                        )
                    )

        if source_type == "audiobook":
            if not is_builtin_local:
                continue
            for item in items:
                collections["audiobook"].count += 1
                if _preview_limit(collections["audiobook"].previews, preview_limit):
                    collections["audiobook"].previews.append(
                        SourceCollectionPreviewItem(
                            id=f"audiobook:{item.item_id}",
                            source_type="audiobook",
                            item_id=item.item_id,
                            title=_safe_title(item.title, "Untitled"),
                            subtitle=_safe_title(source.title, "Audiobook"),
                            cover_url=item.cover_url or source.cover_url,
                            summary=item.summary,
                            stat="Ready",
                        )
                    )

        if source_type == "visual-reading":
            if not is_builtin_local:
                continue
            for item in items:
                detail = item.detail_json if isinstance(item.detail_json, dict) else {}
                problem = _visual_reading_item_problem(detail) or {}
                collections["visual-reading"].count += 1
                if _preview_limit(collections["visual-reading"].previews, preview_limit):
                    page_count = detail.get("page_count")
                    collections["visual-reading"].previews.append(
                        SourceCollectionPreviewItem(
                            id=f"comic:{item.item_id}",
                            source_type="comic",
                            item_id=item.item_id,
                            title=_safe_title(item.title, "Untitled comic"),
                            subtitle=_safe_title(detail.get("format"), "comic").upper(),
                            cover_url=item.cover_url,
                            summary=problem.get("summary")
                            or item.summary
                            or "Image-based story with saved page progress.",
                            stat=problem.get("stat") or (
                                f"{page_count} pages"
                                if isinstance(page_count, int)
                                else None
                            ),
                            is_problem=bool(problem.get("is_problem")),
                            problem_label=problem.get("problem_label"),
                            problem_detail=problem.get("problem_detail"),
                        )
                    )

    if "podcast" in target_collections:
        feeds = await podcast_service.get_subscriptions(db, user_id)
        collections["podcast"].count = len(feeds)
        for feed in feeds[: max(preview_limit, 0)]:
            feed_id = feed.get("id")
            collections["podcast"].previews.append(
                SourceCollectionPreviewItem(
                    id=f"podcast:feed:{feed_id}",
                    source_type="podcast",
                    item_id=str(feed_id),
                    title=_safe_title(feed.get("title"), "Podcast"),
                    subtitle="Podcast channel",
                    cover_url=feed.get("image_url"),
                    thumbnail_url=(feed.get("artwork") or {}).get("thumbnail_url")
                    if isinstance(feed.get("artwork"), dict)
                    else None,
                    summary=feed.get("description"),
                    stat=(
                        f"{feed.get('episode_count')} episodes"
                        if isinstance(feed.get("episode_count"), int)
                        else "Subscribed"
                    ),
                )
            )

    if cover_repaired:
        await db.commit()

    return ContentSourceSummaryResponse(collections=collections)
