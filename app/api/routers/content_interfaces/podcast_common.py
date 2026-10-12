import logging
from typing import Any, Optional

from fastapi import HTTPException

from app.config import settings
from app.models.content.podcast_schemas import (
    Category,
    EpisodeResponse,
    FeedDetailResponse,
    FeedResponse,
    PodcastArtworkResource,
)
from app.services.content.podcast.discovery.categories import (
    PRODUCT_PODCAST_CATEGORIES,
)
from app.services.content.podcast.podcast_artwork_cache_service import (
    download_artwork_bytes,
)
from app.services.content.podcast.podcast_upstream import BROWSER_USER_AGENT
from app.services.content.podcast.url_policy import UnsafePodcastUrlError
from app.services.content.core.resource_paths import content_paths

logger = logging.getLogger(__name__)

__all__ = [
    "BROWSER_USER_AGENT",
    "PODCAST_CATEGORIES",
    "build_episode_artwork",
    "build_episode_response",
    "build_feed_artwork",
    "build_feed_detail_response",
    "build_feed_response",
    "proxy_image",
    "sign_discovery_artwork_thumb_url",
    "sign_url",
    "verify_discovery_artwork_thumb_token",
    "verify_signed_url",
]

_DISCOVERY_ARTWORK_THUMB_PREFIX = "podcast-discovery-artwork-thumb-v1:"

PODCAST_CATEGORIES = [
    Category(slug=category.slug, id=category.slug, name=category.name)
    for category in PRODUCT_PODCAST_CATEGORIES
]


def build_feed_response(feed: Any, episode_count: int) -> FeedResponse:
    return FeedResponse(
        id=feed.id,
        title=feed.title,
        description=feed.description,
        author=feed.author,
        image_url=feed.image_url,
        rss_url=feed.rss_url,
        episode_count=episode_count,
        category=feed.category,
        artwork=build_feed_artwork(feed),
    )


def build_feed_artwork(feed: Any) -> PodcastArtworkResource | None:
    image_url = getattr(feed, "image_url", None)
    feed_id = getattr(feed, "id", None)
    if (
        not isinstance(feed_id, int)
        or not isinstance(image_url, str)
        or not image_url.strip()
    ):
        return None
    return PodcastArtworkResource(
        thumbnail_url=f"/api/podcast/feed/{feed_id}/artwork?variant=thumb",
        image_url=image_url,
    )


def build_episode_artwork(ep: dict) -> PodcastArtworkResource | None:
    image_url = ep.get("image_url")
    episode_id = ep.get("id")
    if (
        not isinstance(episode_id, int)
        or not isinstance(image_url, str)
        or not image_url.strip()
    ):
        return None
    return PodcastArtworkResource(
        thumbnail_url=f"/api/podcast/episode/{episode_id}/artwork?variant=thumb",
        image_url=image_url,
    )


def build_episode_response(ep: dict) -> EpisodeResponse:
    return EpisodeResponse(
        id=ep["id"],
        guid=ep["guid"],
        title=ep["title"],
        description=ep["description"],
        audio_url=ep["audio_url"],
        file_size=ep.get("file_size"),
        duration_seconds=ep["duration_seconds"],
        chapters=ep.get("chapters"),
        image_url=ep.get("image_url"),
        artwork=build_episode_artwork(ep),
        published_at=ep["published_at"],
        transcript_status=ep["transcript_status"],
        position_seconds=ep.get("position_seconds", 0.0),
        progress_percent=ep.get("progress_percent"),
        is_finished=ep["is_finished"],
    )


def build_feed_detail_response(data: dict) -> FeedDetailResponse:
    feed = data["feed"]
    episodes = data["episodes"]
    total_episodes = data.get("total_episodes", len(episodes))
    return FeedDetailResponse(
        # Search/progress totals belong to this window, not the shared feed entity.
        feed=build_feed_response(feed, feed.episode_count),
        episodes=[build_episode_response(ep) for ep in episodes],
        is_subscribed=data.get("is_subscribed", False),
        total_episodes=total_episodes,
    )


async def proxy_image(url: str, filename: str = "image.jpg"):
    """Serve a bounded image fetched through the shared podcast URL policy."""
    import hashlib
    import mimetypes

    import httpx
    from fastapi.concurrency import run_in_threadpool
    from fastapi.responses import FileResponse

    if not url:
        raise HTTPException(status_code=404, detail="No image URL")

    cache_dir = content_paths.downloaded_podcasts
    url_hash = hashlib.md5(url.encode("utf-8")).hexdigest()

    try:
        candidate = next(cache_dir.glob(f"{url_hash}.*"), None)
        if candidate and candidate.exists():
            return FileResponse(
                path=candidate,
                filename=filename,
                headers={"Cache-Control": "public, max-age=604800, immutable"},
            )
    except Exception as exc:
        logger.warning(
            "Podcast image cache lookup failed: key=%s error_type=%s",
            url_hash,
            type(exc).__name__,
        )

    try:
        content, content_type = await download_artwork_bytes(url)
        ext = mimetypes.guess_extension(content_type) or ".jpg"
        if ext == ".jpe":
            ext = ".jpg"
        save_path = cache_dir / f"{url_hash}{ext}"

        def write_file() -> None:
            with open(save_path, "wb") as file_obj:
                file_obj.write(content)

        await run_in_threadpool(write_file)
        return FileResponse(
            path=save_path,
            media_type=content_type,
            filename=filename,
            headers={"Cache-Control": "public, max-age=604800, immutable"},
        )
    except UnsafePodcastUrlError as exc:
        raise HTTPException(status_code=400, detail="Invalid image URL") from exc
    except httpx.HTTPStatusError as exc:
        logger.warning(
            "Podcast image upstream rejected request: status=%s",
            exc.response.status_code,
        )
        raise HTTPException(status_code=404, detail="Image not found upstream") from exc
    except httpx.TransportError as exc:
        logger.warning(
            "Podcast image upstream transport failed: error_type=%s",
            type(exc).__name__,
        )
        raise HTTPException(
            status_code=502, detail="Failed to fetch upstream image"
        ) from exc
    except ValueError as exc:
        logger.warning(
            "Podcast image upstream response rejected: error_type=%s",
            type(exc).__name__,
        )
        raise HTTPException(status_code=404, detail="Invalid upstream image") from exc
    except Exception as exc:
        logger.error(
            "Podcast image proxy failed: error_type=%s",
            type(exc).__name__,
        )
        raise HTTPException(status_code=500, detail="Internal proxy error") from exc


def sign_url(url: str) -> str:
    """Sign a URL with HMAC-SHA256 for secure proxying."""
    import base64
    import hashlib
    import hmac

    if not url:
        return ""

    secret = settings.SECRET_KEY.encode("utf-8")
    message = url.encode("utf-8")
    signature = hmac.new(secret, message, hashlib.sha256).hexdigest()
    encoded_url = base64.urlsafe_b64encode(message).decode("utf-8")
    return f"{encoded_url}.{signature}"


def verify_signed_url(signed_token: str) -> Optional[str]:
    """Verify and decode a signed URL token."""
    import base64
    import hashlib
    import hmac

    try:
        parts = signed_token.split(".")
        if len(parts) != 2:
            return None

        encoded_url, signature = parts
        url_bytes = base64.urlsafe_b64decode(encoded_url)
        url = url_bytes.decode("utf-8")

        secret = settings.SECRET_KEY.encode("utf-8")
        expected_signature = hmac.new(secret, url_bytes, hashlib.sha256).hexdigest()

        if not hmac.compare_digest(signature, expected_signature):
            return None

        return url
    except Exception:
        return None


def sign_discovery_artwork_thumb_url(source_url: str) -> str:
    """Sign one source URL for the fixed Discovery thumbnail capability."""
    normalized = source_url.strip()
    if not normalized:
        return ""
    return sign_url(f"{_DISCOVERY_ARTWORK_THUMB_PREFIX}{normalized}")


def verify_discovery_artwork_thumb_token(signed_token: str) -> Optional[str]:
    """Return the source URL only for a Discovery thumbnail capability."""
    payload = verify_signed_url(signed_token)
    if not payload or not payload.startswith(_DISCOVERY_ARTWORK_THUMB_PREFIX):
        return None
    source_url = payload.removeprefix(_DISCOVERY_ARTWORK_THUMB_PREFIX).strip()
    return source_url or None
