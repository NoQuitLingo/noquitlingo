import asyncio
import hashlib
import json
import logging
from typing import Annotated, List, Literal, NoReturn, Optional

from fastapi import (
    APIRouter,
    Depends,
    File,
    Header,
    HTTPException,
    Query,
    Request,
    UploadFile,
)
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse, Response, StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.podcast_schemas import (
    BatchEpisodesRequest,
    Category,
    CheckSizeRequest,
    FavoriteEpisodeIdsResponse,
    FavoriteEpisodeItem,
    FavoriteToggleResponse,
    FeedDetailResponse,
    FeedResponse,
    OPMLImportResult,
    PODCAST_EPISODE_PAGE_LIMIT,
    PodcastArtworkResource,
    PodcastDiscoveryCategory,
    PodcastDiscoveryEntry,
    PreviewRequest,
    SubscribeRequest,
)
from app.services.content.podcast.discovery.categories import (
    PRODUCT_PODCAST_CATEGORIES,
    normalize_category_slug,
)
from app.services.content.podcast.discovery.models import (
    PodcastDiscoveryEntry as DiscoveryEntry,
    PodcastSearchQuery,
    PodcastTrendingQuery,
)
from app.services.content.podcast.discovery.policy import (
    get_podcast_discovery_runtime_config,
    podcast_discovery_policy_resolver,
)
from app.services.content.podcast.discovery.provider import (
    DiscoveryError,
    DiscoveryRateLimited,
)
from app.services.content.podcast.discovery.service import podcast_discovery_service
from app.services.content.podcast.podcast_service import (
    InvalidOpmlError,
    podcast_service,
)
from app.services.content.podcast.podcast_episode_import import retry_episode_import
from app.services.content.podcast.podcast_artwork_cache_service import (
    PODCAST_ARTWORK_CACHE_CONTROL,
    PODCAST_ARTWORK_VARIANT_SIZES,
    PodcastArtworkBusyError,
    get_cached_podcast_artwork_asset,
    get_episode_artwork_fallback_feed_id,
    get_or_create_podcast_artwork_variant,
    get_podcast_artwork_asset,
)
from app.services.content.core.local_retention import local_retention_headers
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)

from .podcast_common import (
    build_feed_detail_response,
    build_feed_response,
    proxy_image,
    sign_discovery_artwork_thumb_url,
    verify_discovery_artwork_thumb_token,
    verify_signed_url,
)

router = APIRouter()
logger = logging.getLogger(__name__)
PODCAST_ARTWORK_UNAVAILABLE_CACHE_CONTROL = "no-store"
# Media3 1.10.1's default bitmap loader currently uses an approximately
# eight-second connect/read budget. Reserve time for the redirect/fallback
# request and return the feed cover before the native request expires.
PODCAST_ARTWORK_NATIVE_REQUEST_TIMEOUT_SECONDS = 8.0
PODCAST_ARTWORK_EPISODE_FALLBACK_BUDGET_SECONDS = max(
    PODCAST_ARTWORK_NATIVE_REQUEST_TIMEOUT_SECONDS - 3.0,
    0.5,
)


def _podcast_artwork_unavailable_response() -> Response:
    return Response(
        status_code=404,
        headers={"Cache-Control": PODCAST_ARTWORK_UNAVAILABLE_CACHE_CONTROL},
    )


async def _podcast_artwork_response(
    image_data: bytes,
    content_type: str,
    if_none_match: str | None,
    content_key: str | None = None,
) -> Response:
    # Hash outside the event loop and after the artwork service has released its
    # DB session. The validator identifies actual variant bytes, not a feed ID,
    # file access time, expiring source URL, or an assumed monotonic version.
    digest = await run_in_threadpool(lambda: hashlib.sha256(image_data).hexdigest())
    etag = f'"{digest}"'
    candidates = [part.strip() for part in (if_none_match or "").split(",")]
    unchanged = any(
        value == "*" or value.removeprefix("W/") == etag for value in candidates
    )
    return Response(
        content=None if unchanged else image_data,
        status_code=304 if unchanged else 200,
        media_type=content_type,
        headers=(
            {**local_retention_headers(key=content_key, revision=digest), "ETag": etag}
            if content_key
            else {"Cache-Control": PODCAST_ARTWORK_CACHE_CONTROL, "ETag": etag}
        ),
    )


def _discovery_entry_response(
    entry: DiscoveryEntry,
    *,
    include_backend_artwork: bool = False,
) -> PodcastDiscoveryEntry:
    categories = [
        PodcastDiscoveryCategory(slug=category.slug, name=category.name)
        for category in entry.categories
    ]
    artwork = None
    if include_backend_artwork and entry.artwork_url:
        token = sign_discovery_artwork_thumb_url(entry.artwork_url)
        if token:
            artwork = PodcastArtworkResource(
                thumbnail_url=f"/api/podcast/discovery/artwork?token={token}",
                image_url=entry.artwork_url,
            )
    return PodcastDiscoveryEntry(
        title=entry.title,
        rss_url=entry.rss_url,
        author=entry.author,
        artwork_url=entry.artwork_url,
        artwork=artwork,
        description=entry.description,
        categories=categories,
        language=entry.language,
        episode_count=entry.episode_count,
        explicit=entry.explicit,
        is_subscribed=entry.is_subscribed,
        itunes_id=entry.itunes_id,
        genre=categories[0].name if categories else None,
    )


def _raise_discovery_http_error(error: DiscoveryError) -> NoReturn:
    status_code = 429 if isinstance(error, DiscoveryRateLimited) else 503
    headers = None
    if error.retry_after is not None:
        headers = {"Retry-After": str(error.retry_after)}
    raise HTTPException(
        status_code=status_code,
        detail=error.to_detail(),
        headers=headers,
    ) from error


@router.get("/proxy/image")
async def proxy_external_image(token: str):
    url = verify_signed_url(token)
    if not url:
        raise HTTPException(status_code=400, detail="Invalid or expired token")
    return await proxy_image(url, filename="artwork.jpg")


@router.get("/discovery/artwork")
async def get_discovery_artwork(
    token: Annotated[str, Query(min_length=1, max_length=6144)],
    if_none_match: Annotated[str | None, Header(max_length=8192)] = None,
):
    source_url = verify_discovery_artwork_thumb_token(token)
    if not source_url:
        return _podcast_artwork_unavailable_response()

    try:
        result = await get_or_create_podcast_artwork_variant(
            source_url, variant="thumb"
        )
    except PodcastArtworkBusyError:
        return Response(
            status_code=503, headers={"Cache-Control": "no-store", "Retry-After": "5"}
        )
    if result is None:
        return _podcast_artwork_unavailable_response()
    image_data, content_type = result
    return await _podcast_artwork_response(image_data, content_type, if_none_match)


@router.get("/feed/{feed_id}/image")
async def get_feed_image(feed_id: int, db: AsyncSession = Depends(get_db)):
    image_url = await podcast_service.get_feed_image_url(db, feed_id)
    if not image_url:
        raise HTTPException(status_code=404, detail="Feed has no image")
    return await proxy_image(image_url, f"feed_{feed_id}.jpg")


@router.get("/episode/{episode_id}/image")
async def get_episode_image(episode_id: int, db: AsyncSession = Depends(get_db)):
    image_url = await podcast_service.get_episode_image_url(db, episode_id)
    if not image_url:
        raise HTTPException(status_code=404, detail="Episode has no image")
    return await proxy_image(image_url, f"episode_{episode_id}.jpg")


@router.get("/feed/{feed_id}/artwork")
async def get_feed_artwork(
    feed_id: int,
    variant: str = "thumb",
    db: AsyncSession = Depends(get_db),
    if_none_match: Annotated[str | None, Header(max_length=8192)] = None,
):
    try:
        result = await get_podcast_artwork_asset(
            db, scope="feed", scope_id=feed_id, variant=variant
        )
    except PodcastArtworkBusyError:
        return Response(
            status_code=503, headers={"Cache-Control": "no-store", "Retry-After": "5"}
        )
    if result is None:
        return _podcast_artwork_unavailable_response()
    image_data, content_type = result
    return await _podcast_artwork_response(
        image_data,
        content_type,
        if_none_match,
        content_key=f"podcast-artwork/feed/{feed_id}/{variant}",
    )


async def _get_episode_artwork_with_client_budget(
    episode_id: int,
    variant: str,
    db: AsyncSession,
    *,
    deadline: float,
    wait_for_refresh: bool = True,
) -> tuple[bytes, str] | None:
    try:
        async with asyncio.timeout_at(deadline):
            return await get_podcast_artwork_asset(
                db,
                scope="episode",
                scope_id=episode_id,
                variant=variant,
                wait_for_refresh=wait_for_refresh,
            )
    except TimeoutError:
        logger.info(
            "Podcast episode artwork exceeded native client budget: episode_id=%s variant=%s budget_seconds=%.1f",
            episode_id,
            variant,
            PODCAST_ARTWORK_EPISODE_FALLBACK_BUDGET_SECONDS,
        )
        return None
    except PodcastArtworkBusyError:
        return None


@router.get("/episode/{episode_id}/artwork")
async def get_episode_artwork(
    episode_id: int,
    variant: str = "thumb",
    db: AsyncSession = Depends(get_db),
    if_none_match: Annotated[str | None, Header(max_length=8192)] = None,
):
    if variant not in PODCAST_ARTWORK_VARIANT_SIZES:
        return _podcast_artwork_unavailable_response()

    deadline = (
        asyncio.get_running_loop().time()
        + PODCAST_ARTWORK_EPISODE_FALLBACK_BUDGET_SECONDS
    )
    # Admit the episode refresh without spending the native client's budget on
    # the origin when a cached episode or feed cover can already be displayed.
    result = await _get_episode_artwork_with_client_budget(
        episode_id,
        variant,
        db,
        deadline=deadline,
        wait_for_refresh=False,
    )
    if result is None:
        fallback_feed_id = await get_episode_artwork_fallback_feed_id(db, episode_id)
        fallback_result = None
        if fallback_feed_id is not None:
            try:
                fallback_result = await get_cached_podcast_artwork_asset(
                    db,
                    scope="feed",
                    scope_id=fallback_feed_id,
                    variant=variant,
                )
            except Exception as exc:
                logger.warning(
                    "Podcast feed artwork cache-only fallback failed: feed_id=%s error_type=%s",
                    fallback_feed_id,
                    type(exc).__name__,
                )
        if fallback_result is not None:
            logger.info(
                "Podcast episode artwork fallback selected: episode_id=%s feed_id=%s mode=cached_feed variant=%s",
                episode_id,
                fallback_feed_id,
                variant,
            )
            image_data, content_type = fallback_result
            return Response(
                content=image_data,
                media_type=content_type,
                # Do not cache feed bytes under the episode URL: a later
                # request must be able to promote a newly generated episode
                # cover instead of serving this fallback for seven days.
                headers={"Cache-Control": PODCAST_ARTWORK_UNAVAILABLE_CACHE_CONTROL},
            )

        # With neither cover cached, join the existing generation for the
        # remaining original budget. The service releases the lookup transaction
        # before joining, including when no fallback feed exists.
        result = await _get_episode_artwork_with_client_budget(
            episode_id, variant, db, deadline=deadline
        )
        if result is None:
            if fallback_feed_id is None:
                return _podcast_artwork_unavailable_response()
            logger.info(
                "Podcast episode artwork fallback selected: episode_id=%s feed_id=%s mode=feed_endpoint variant=%s",
                episode_id,
                fallback_feed_id,
                variant,
            )
            return RedirectResponse(
                url=(f"/api/podcast/feed/{fallback_feed_id}/artwork?variant={variant}"),
                status_code=307,
                headers={"Cache-Control": PODCAST_ARTWORK_UNAVAILABLE_CACHE_CONTROL},
            )
    image_data, content_type = result
    return await _podcast_artwork_response(
        image_data,
        content_type,
        if_none_match,
        content_key=f"podcast-artwork/episode/{episode_id}/{variant}",
    )


@router.get("/search")
async def search_podcasts(
    q: Annotated[str, Query(min_length=1, max_length=300)],
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    country: Annotated[str, Query(min_length=2, max_length=2)] = "US",
    category: Annotated[Optional[str], Query(max_length=80)] = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> List[PodcastDiscoveryEntry]:
    try:
        normalized_query = q.strip()
        if not normalized_query:
            raise ValueError("Podcast search query cannot be empty")
        category_slug = normalize_category_slug(category)
        policy = await podcast_discovery_policy_resolver.resolve(db, user_id)
        runtime = get_podcast_discovery_runtime_config()
        results = await podcast_discovery_service.search(
            db,
            user_id,
            policy,
            PodcastSearchQuery(
                query=normalized_query,
                limit=min(limit, runtime.max_results),
                category_slug=category_slug,
                allowed_languages=policy.allowed_languages,
                allow_explicit=policy.allow_explicit,
                country=country.upper(),
            ),
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except DiscoveryError as exc:
        _raise_discovery_http_error(exc)
    return [_discovery_entry_response(item) for item in results]


@router.get("/categories")
async def get_categories() -> List[Category]:
    return [
        Category(slug=category.slug, id=category.slug, name=category.name)
        for category in PRODUCT_PODCAST_CATEGORIES
    ]


@router.post("/preview")
async def preview_podcast(
    req: PreviewRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> FeedDetailResponse:
    try:
        feed = await podcast_service.preview_feed(db, req.rss_url)
        data = await podcast_service.get_feed_with_episodes(db, user_id, feed.id)
        if not data:
            raise HTTPException(status_code=404, detail="Feed not found after creation")
        return build_feed_detail_response(data)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/trending")
async def get_trending_podcasts(
    category: Annotated[Optional[str], Query(max_length=80)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    country: Annotated[str, Query(min_length=2, max_length=2)] = "US",
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> List[PodcastDiscoveryEntry]:
    try:
        category_slug = normalize_category_slug(category)
        policy = await podcast_discovery_policy_resolver.resolve(db, user_id)
        runtime = get_podcast_discovery_runtime_config()
        results = await podcast_discovery_service.trending(
            db,
            user_id,
            policy,
            PodcastTrendingQuery(
                limit=min(limit, runtime.max_results),
                category_slug=category_slug,
                allowed_languages=policy.allowed_languages,
                allow_explicit=policy.allow_explicit,
                country=country.upper(),
            ),
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except DiscoveryError as exc:
        _raise_discovery_http_error(exc)
    return [
        _discovery_entry_response(item, include_backend_artwork=True)
        for item in results
    ]


def _wake_pending_episode_import(request: Request, response: FeedResponse) -> None:
    if response.episode_import_status == "pending":
        importer = getattr(request.app.state, "podcast_episode_importer", None)
        if importer is not None:
            importer.wake()


@router.post("/subscribe")
async def subscribe_to_podcast(
    req: SubscribeRequest,
    request: Request,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> FeedResponse:
    try:
        feed, is_new = await podcast_service.accept_subscription(
            db, user_id, req.rss_url, title=req.title
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    response = build_feed_response(feed, feed.episode_count)
    if is_new:
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="versioned_user_authored_record",
            domain="podcast",
            entity_type="feed_subscription",
            entity_id=str(feed.id),
            operation="subscribe",
            payload=response.model_dump(mode="json", exclude={"episode_import_status"}),
            commit=False,
        )
    # ACK only after membership and import intent are durable. The importer
    # owns the RSS request and never receives this DB session.
    await db.commit()
    _wake_pending_episode_import(request, response)
    return response


@router.delete("/feed/{feed_id}")
async def unsubscribe_from_podcast(
    feed_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    success = await podcast_service.unsubscribe(db, user_id, feed_id)
    if not success:
        raise HTTPException(status_code=404, detail="Feed not found")
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="versioned_user_authored_record",
        domain="podcast",
        entity_type="feed_subscription",
        entity_id=str(feed_id),
        operation="unsubscribe",
        payload={"feed_id": feed_id},
    )
    return {"success": True}


@router.get("/feeds")
async def get_subscriptions(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> List[FeedResponse]:
    feeds = await podcast_service.get_subscriptions(db, user_id)
    return [FeedResponse(**feed) for feed in feeds]


@router.post("/episodes/batch")
async def get_episodes_batch(
    req: BatchEpisodesRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    return await podcast_service.get_episodes_batch(db, user_id, req.episode_ids)


@router.get("/feed/{feed_id}")
async def get_feed_detail(
    feed_id: int,
    limit: Annotated[int, Query(ge=1, le=PODCAST_EPISODE_PAGE_LIMIT)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    q: Annotated[str | None, Query(max_length=300)] = None,
    progress_filter: Literal["all", "unfinished", "finished"] = "all",
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> FeedDetailResponse:
    data = await podcast_service.get_feed_with_episodes(
        db,
        user_id,
        feed_id,
        limit=limit,
        offset=offset,
        query=q,
        progress_filter=progress_filter,
    )
    if not data:
        raise HTTPException(status_code=404, detail="Feed not found")
    return build_feed_detail_response(data)


@router.post("/feed/{feed_id}/episode-import/retry")
async def retry_feed_episode_import(
    feed_id: int,
    request: Request,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> FeedResponse:
    feed = await retry_episode_import(db, user_id=user_id, feed_id=feed_id)
    if feed is None:
        raise HTTPException(status_code=404, detail="Subscription not found")
    response = build_feed_response(feed, feed.episode_count)
    await db.commit()
    _wake_pending_episode_import(request, response)
    return response


@router.post("/feed/{feed_id}/refresh")
async def refresh_feed(
    feed_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    new_count = await podcast_service.refresh_feed(db, user_id, feed_id)
    return {"new_episodes": new_count}


@router.post("/episodes/check-size")
async def check_episode_sizes(
    data: CheckSizeRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    _ = user_id
    updated = await podcast_service.update_episode_sizes(db, data.episode_ids)
    return {"updated": updated}


@router.post("/opml/import")
async def import_opml(
    file: UploadFile = File(...),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> OPMLImportResult:
    content = await file.read()
    try:
        opml_text = content.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(status_code=400, detail="Invalid file encoding") from exc

    try:
        result = await podcast_service.import_opml(db, user_id, opml_text)
    except InvalidOpmlError as exc:
        raise HTTPException(status_code=400, detail="Invalid OPML format") from exc
    if result.get("imported", 0) > 0:
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="versioned_user_authored_record",
            domain="podcast",
            entity_type="opml_subscription_import",
            operation="import",
            payload=result,
        )
    return OPMLImportResult(**result)


@router.post("/opml/import/stream")
async def import_opml_streaming(
    file: UploadFile = File(...),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    content = await file.read()
    try:
        opml_text = content.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(status_code=400, detail="Invalid file encoding") from exc

    try:
        feeds = podcast_service.parse_opml(opml_text)
    except InvalidOpmlError as exc:
        raise HTTPException(status_code=400, detail="Invalid OPML format") from exc

    async def event_generator():
        yield f"data: {json.dumps({'type': 'start', 'total': len(feeds)})}\n\n"

        imported = 0
        skipped = 0
        failed = 0

        existing_urls = set()
        all_rss_urls = [feed.get("rss_url") for feed in feeds if feed.get("rss_url")]
        if all_rss_urls:
            subscriptions = await podcast_service.get_subscriptions(db, user_id)
            existing_urls = {
                item.get("rss_url")
                for item in subscriptions
                if item.get("rss_url") in all_rss_urls
            }

        for index, feed_info in enumerate(feeds):
            title = feed_info.get("title", "Unknown")
            rss_url = feed_info.get("rss_url", "")

            yield (
                "data: "
                + json.dumps(
                    {
                        "type": "progress",
                        "current": index + 1,
                        "total": len(feeds),
                        "title": title,
                        "rss_url": rss_url,
                    }
                )
                + "\n\n"
            )

            if rss_url in existing_urls:
                skipped += 1
                yield (
                    "data: "
                    + json.dumps(
                        {
                            "type": "result",
                            "success": True,
                            "title": title,
                            "status": "skipped",
                        }
                    )
                    + "\n\n"
                )
                continue

            try:
                feed, is_new = await podcast_service.subscribe(db, user_id, rss_url)
                _ = feed
                if is_new:
                    imported += 1
                    status = "imported"
                else:
                    skipped += 1
                    status = "skipped"

                yield (
                    "data: "
                    + json.dumps(
                        {
                            "type": "result",
                            "success": True,
                            "title": title,
                            "status": status,
                        }
                    )
                    + "\n\n"
                )
            except Exception as exc:  # pragma: no cover - network dependent branch
                failed += 1
                yield (
                    "data: "
                    + json.dumps(
                        {
                            "type": "result",
                            "success": False,
                            "title": title,
                            "error": str(exc),
                            "rss_url": rss_url,
                        }
                    )
                    + "\n\n"
                )

        if imported > 0:
            await record_desktop_local_mutation_if_enabled(
                db,
                user_id=user_id,
                mutation_class="versioned_user_authored_record",
                domain="podcast",
                entity_type="opml_subscription_import",
                operation="import_stream",
                payload={
                    "total": len(feeds),
                    "imported": imported,
                    "skipped": skipped,
                    "failed": failed,
                },
            )

        yield (
            "data: "
            + json.dumps(
                {
                    "type": "complete",
                    "imported": imported,
                    "skipped": skipped,
                    "failed": failed,
                    "total": len(feeds),
                }
            )
            + "\n\n"
        )

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/opml/export")
async def export_opml(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    opml_content = await podcast_service.export_opml(db, user_id)
    return Response(
        content=opml_content,
        media_type="application/xml",
        headers={"Content-Disposition": "attachment; filename=podcasts.opml"},
    )


@router.get("/recently-played")
async def get_recently_played(
    limit: Annotated[int, Query(ge=1, le=PODCAST_EPISODE_PAGE_LIMIT)] = 10,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    return await podcast_service.get_recently_played(db, user_id, limit=limit)


@router.post("/progress/cleanup-unsubscribed")
async def cleanup_unsubscribed_progress(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    return await podcast_service.cleanup_unsubscribed_progress(db, user_id)


@router.get("/favorites")
async def get_favorites(
    limit: Annotated[int, Query(ge=1, le=PODCAST_EPISODE_PAGE_LIMIT)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> List[FavoriteEpisodeItem]:
    items = await podcast_service.get_favorite_episodes(
        db,
        user_id,
        limit=limit,
        offset=offset,
    )
    return [FavoriteEpisodeItem(**item) for item in items]


@router.get("/favorites/ids")
async def get_favorite_ids(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> FavoriteEpisodeIdsResponse:
    episode_ids = await podcast_service.get_favorite_episode_ids(db, user_id)
    return FavoriteEpisodeIdsResponse(episode_ids=episode_ids)


@router.post("/episode/{episode_id}/favorite")
async def add_episode_favorite(
    episode_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> FavoriteToggleResponse:
    success = await podcast_service.set_episode_favorite(db, user_id, episode_id)
    if not success:
        raise HTTPException(status_code=404, detail="Episode not found")
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="versioned_user_authored_record",
        domain="podcast",
        entity_type="favorite_episode",
        entity_id=str(episode_id),
        operation="set",
        payload={"episode_id": episode_id, "is_favorite": True},
    )
    return FavoriteToggleResponse(success=True, episode_id=episode_id, is_favorite=True)


@router.delete("/episode/{episode_id}/favorite")
async def remove_episode_favorite(
    episode_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> FavoriteToggleResponse:
    removed = await podcast_service.remove_episode_favorite(db, user_id, episode_id)
    if removed:
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="versioned_user_authored_record",
            domain="podcast",
            entity_type="favorite_episode",
            entity_id=str(episode_id),
            operation="remove",
            payload={"episode_id": episode_id, "is_favorite": False},
        )
    return FavoriteToggleResponse(
        success=True, episode_id=episode_id, is_favorite=False
    )
