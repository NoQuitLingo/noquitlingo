"""Podcast media authorization and streaming routes.

Production playback is split into a control plane (the internal authorization
route) and a bounded data plane (the internal single-slice route). Nginx owns
the shared Range cache; the public FastAPI download route remains a direct
development fallback and does not maintain a second media cache.
"""

import asyncio
import ipaddress
import logging
import secrets
from collections.abc import AsyncIterator
from typing import Optional
from urllib.parse import parse_qs, urlsplit

from fastapi import APIRouter, Cookie, Depends, Header, HTTPException, Query, Request
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.security.auth_deps import (
    LOCAL_PROFILE_ID_HEADER,
    get_current_user_id_with_access_or_refresh,
    oauth2_scheme,
)
from app.config import settings
from app.core.db import (
    AsyncSessionFactory,
    get_async_session_factory,
    get_db,
    open_async_session,
)
from app.services.content.podcast_playback_token_service import (
    create_podcast_playback_token,
    verify_podcast_playback_token,
)
from app.services.content.podcast.podcast_service import podcast_service
from app.services.content.podcast.podcast_audio_policy import (
    InsecurePodcastAudioError,
    assert_secure_podcast_audio_url,
    require_podcast_audio_relay_allowed,
)
from app.services.content.podcast.podcast_slice_proxy import (
    PODCAST_DEVICE_CACHE_TAG_HEADER,
    PODCAST_SLICE_CACHE_CONTROL,
    PodcastSliceRangeError,
    PodcastSliceUpstreamError,
    open_podcast_slice,
    parse_podcast_slice_range,
    podcast_device_cache_tag,
    resolve_podcast_media_identity,
)
from app.services.content.podcast.podcast_upstream import (
    BROWSER_USER_AGENT,
    CONTENT_RANGE_TOTAL_RE,
    PODCAST_EXPOSED_HEADERS,
    content_type_for_audio_url,
    get_header,
    is_identity_content_encoding,
    normalize_podcast_audio_url,
    send_upstream_request_with_retry,
    upstream_host,
)
from app.services.core.auth import get_user_by_id

logger = logging.getLogger(__name__)

_STREAM_CHUNK_BYTES = 65536
_TRUSTED_INTERNAL_PROXY_NETWORKS = tuple(
    ipaddress.ip_network(cidr)
    for cidr in (
        "10.0.0.0/8",
        "127.0.0.0/8",
        "169.254.0.0/16",
        "172.16.0.0/12",
        "192.168.0.0/16",
        "::1/128",
        "fc00::/7",
        "fe80::/10",
    )
)


def require_trusted_podcast_proxy(request: Request) -> None:
    """Restrict internal control/data routes to loopback or private ingress."""

    client_host = request.client.host if request.client is not None else None
    try:
        address = ipaddress.ip_address((client_host or "").split("%", 1)[0])
    except ValueError as exc:
        raise HTTPException(
            status_code=403, detail="Internal route unavailable"
        ) from exc

    comparable = address.ipv4_mapped if address.version == 6 else address
    if comparable is None or not any(
        comparable in network
        for network in _TRUSTED_INTERNAL_PROXY_NETWORKS
        if comparable.version == network.version
    ):
        raise HTTPException(status_code=403, detail="Internal route unavailable")


router = APIRouter()
internal_router = APIRouter(
    prefix="/_internal/podcast",
    include_in_schema=False,
    dependencies=[Depends(require_trusted_podcast_proxy)],
)


class PodcastPlaybackTokenBatchRequest(BaseModel):
    episode_ids: list[int] = Field(default_factory=list, max_length=32)


class PodcastPlaybackTokenItem(BaseModel):
    episode_id: int
    media_token: str
    expires_in: int


class PodcastPlaybackTokenBatchResponse(BaseModel):
    tokens: list[PodcastPlaybackTokenItem]


@internal_router.api_route(
    "/episode/{episode_id}/media",
    methods=["GET", "HEAD"],
)
async def stream_episode_media_internal(
    episode_id: int,
    request: Request,
    media_revision: str = Header(..., alias="X-Media-Revision"),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Serve one authenticated, bounded slice to the trusted Nginx data plane."""

    require_podcast_audio_relay_allowed()
    identity = await resolve_podcast_media_identity(db, episode_id)
    if identity is None:
        raise HTTPException(status_code=404, detail="Episode not found")
    if not secrets.compare_digest(media_revision, identity.revision):
        raise HTTPException(status_code=403, detail="Invalid media revision")

    try:
        requested_range = parse_podcast_slice_range(request.headers.get("range"))
    except PodcastSliceRangeError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    try:
        slice_stream = await open_podcast_slice(
            identity=identity,
            requested=requested_range,
        )
    except PodcastSliceUpstreamError as exc:
        raise HTTPException(
            status_code=502,
            detail="Upstream podcast audio returned an invalid range response",
        ) from exc

    common_headers = {
        "Accept-Ranges": "bytes",
        "Content-Type": slice_stream.content_type,
        "X-Media-Revision": identity.revision,
        "Access-Control-Expose-Headers": PODCAST_EXPOSED_HEADERS,
    }

    if request.method.upper() == "HEAD":
        await slice_stream.close()
        return Response(
            content=b"",
            status_code=200,
            headers={
                **common_headers,
                "Content-Length": str(slice_stream.validated.total),
                "Cache-Control": "no-store",
            },
        )

    response_headers = {
        **common_headers,
        "Content-Length": str(slice_stream.validated.length),
        "Content-Range": slice_stream.validated.content_range,
        "Cache-Control": PODCAST_SLICE_CACHE_CONTROL,
    }
    if device_tag := podcast_device_cache_tag(slice_stream.upstream_response):
        response_headers[PODCAST_DEVICE_CACHE_TAG_HEADER] = device_tag

    return StreamingResponse(
        slice_stream.iter_bytes(),
        status_code=206,
        headers=response_headers,
        media_type=slice_stream.content_type,
    )


async def get_podcast_download_user_id(
    episode_id: int,
    authorization_token: Optional[str] = Depends(oauth2_scheme),
    token_query: Optional[str] = Query(None, alias="token"),
    access_token_query: Optional[str] = Query(None, alias="access_token"),
    local_profile_id_query: Optional[str] = Query(None, alias="local_profile_id"),
    local_profile_id: Optional[str] = Header(None, alias=LOCAL_PROFILE_ID_HEADER),
    media_token: Optional[str] = Query(None, alias="media_token"),
    refresh_token_cookie: Optional[str] = Cookie(None, alias="refresh_token"),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> str:
    if media_token:
        token_user_id = verify_podcast_playback_token(
            media_token,
            episode_id=episode_id,
        )
        if token_user_id is not None:
            if token_user_id.startswith("local:"):
                return token_user_id
            try:
                db_user_id = int(token_user_id)
            except ValueError:
                db_user_id = None
            if db_user_id is not None:
                async with open_async_session(session_factory) as db:
                    user = await get_user_by_id(db, db_user_id)
                    if user and user.is_active:
                        return str(user.id)

    return await get_current_user_id_with_access_or_refresh(
        token=authorization_token,
        token_query=token_query,
        access_token_query=access_token_query,
        local_profile_id_query=local_profile_id_query,
        local_profile_id=local_profile_id,
        refresh_token_cookie=refresh_token_cookie,
        session_factory=session_factory,
    )


async def get_podcast_internal_authorization_user_id(
    episode_id: int,
    original_uri: Optional[str] = Header(None, alias="X-Original-URI"),
    authorization_token: Optional[str] = Depends(oauth2_scheme),
    local_profile_id: Optional[str] = Header(None, alias=LOCAL_PROFILE_ID_HEADER),
    refresh_token_cookie: Optional[str] = Cookie(None, alias="refresh_token"),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> str:
    """Adapt Nginx auth_request headers back to the public auth contract."""

    query = parse_qs(
        urlsplit(original_uri or "").query,
        keep_blank_values=True,
    )

    def first_query_value(name: str) -> str | None:
        values = query.get(name)
        return values[0] if values else None

    return await get_podcast_download_user_id(
        episode_id=episode_id,
        authorization_token=authorization_token,
        token_query=first_query_value("token"),
        access_token_query=first_query_value("access_token"),
        local_profile_id_query=first_query_value("local_profile_id"),
        local_profile_id=local_profile_id,
        media_token=first_query_value("media_token"),
        refresh_token_cookie=refresh_token_cookie,
        session_factory=session_factory,
    )


@internal_router.get("/episode/{episode_id}/authorize")
async def authorize_episode_media(
    episode_id: int,
    user_id: str = Depends(get_podcast_internal_authorization_user_id),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Authorize every public cache lookup without fetching media bytes."""

    _ = user_id
    require_podcast_audio_relay_allowed()
    try:
        identity = await resolve_podcast_media_identity(db, episode_id)
    except InsecurePodcastAudioError:
        # auth_request accepts only 2xx, 401 and 403; other errors become 500.
        raise InsecurePodcastAudioError(status_code=403) from None
    if identity is None:
        raise HTTPException(status_code=403, detail="Podcast episode unavailable")

    return Response(
        status_code=204,
        headers={"X-Media-Revision": identity.revision},
    )


# ------------------------------------------------------------------ HEAD


@router.head("/episode/{episode_id}/download")
async def download_episode_head(
    episode_id: int,
    user_id: str = Depends(get_podcast_download_user_id),
    db: AsyncSession = Depends(get_db),
):
    _ = user_id
    require_podcast_audio_relay_allowed()

    audio_url = await podcast_service.get_episode_audio_url(db, episode_id)
    if not audio_url:
        raise HTTPException(status_code=404, detail="Episode not found")
    assert_secure_podcast_audio_url(audio_url)
    upstream_audio_url = normalize_podcast_audio_url(audio_url)
    assert_secure_podcast_audio_url(upstream_audio_url)

    client, head_response = await send_upstream_request_with_retry(
        method="GET",
        audio_url=upstream_audio_url,
        headers={
            "Accept-Encoding": "identity",
            "User-Agent": BROWSER_USER_AGENT,
            "Range": "bytes=0-0",
        },
        episode_id=episode_id,
        require_secure_audio=True,
    )
    try:
        if head_response.status_code >= 400:
            raise HTTPException(
                status_code=502,
                detail="Upstream podcast audio temporarily unavailable",
            )
        if not is_identity_content_encoding(
            get_header(head_response.headers, "Content-Encoding")
        ):
            raise HTTPException(
                status_code=502,
                detail="Upstream podcast audio returned an encoded byte range",
            )

        if head_response.status_code == 206:
            content_range = get_header(head_response.headers, "Content-Range")
            if not content_range:
                raise HTTPException(
                    status_code=502,
                    detail="Upstream podcast audio metadata unavailable",
                )
            match = CONTENT_RANGE_TOTAL_RE.match(content_range.strip())
            if not match or match.group(1) == "*":
                raise HTTPException(
                    status_code=502,
                    detail="Upstream podcast audio metadata unavailable",
                )
            content_length = match.group(1)
        else:
            content_length = get_header(head_response.headers, "Content-Length")
        if not content_length:
            raise HTTPException(
                status_code=502,
                detail="Upstream podcast audio metadata unavailable",
            )

        content_type = get_header(head_response.headers, "Content-Type") or (
            content_type_for_audio_url(upstream_audio_url)
        )

        response_headers = {
            "Content-Length": content_length,
            "Content-Type": content_type,
            "Accept-Ranges": get_header(head_response.headers, "Accept-Ranges")
            or "bytes",
            "Access-Control-Expose-Headers": PODCAST_EXPOSED_HEADERS,
            "Cache-Control": "private, no-store",
        }
        content_range = get_header(head_response.headers, "Content-Range")
        if content_range:
            response_headers["Content-Range"] = content_range
    finally:
        await head_response.aclose()
        await client.aclose()

    return Response(
        content=b"",
        status_code=200,
        headers=response_headers,
    )


@router.get("/episode/{episode_id}/playback-token")
async def get_podcast_playback_token(
    episode_id: int,
    user_id: str = Depends(get_current_user_id_with_access_or_refresh),
    db: AsyncSession = Depends(get_db),
):
    require_podcast_audio_relay_allowed()
    audio_url = await podcast_service.get_episode_audio_url(db, episode_id)
    if not audio_url:
        raise HTTPException(status_code=404, detail="Episode not found")

    assert_secure_podcast_audio_url(audio_url)
    assert_secure_podcast_audio_url(normalize_podcast_audio_url(audio_url))
    media_token, _expires_at = create_podcast_playback_token(
        user_id=user_id,
        episode_id=episode_id,
    )
    return {
        "media_token": media_token,
        "expires_in": settings.PODCAST_PLAYBACK_TOKEN_EXPIRE_MINUTES * 60,
    }


@router.post(
    "/episodes/playback-tokens",
    response_model=PodcastPlaybackTokenBatchResponse,
)
async def get_podcast_playback_tokens(
    payload: PodcastPlaybackTokenBatchRequest,
    user_id: str = Depends(get_current_user_id_with_access_or_refresh),
    db: AsyncSession = Depends(get_db),
):
    require_podcast_audio_relay_allowed()
    seen: set[int] = set()
    tokens: list[PodcastPlaybackTokenItem] = []
    expires_in = settings.PODCAST_PLAYBACK_TOKEN_EXPIRE_MINUTES * 60

    for raw_episode_id in payload.episode_ids:
        episode_id = int(raw_episode_id)
        if episode_id <= 0 or episode_id in seen:
            continue
        seen.add(episode_id)

        audio_url = await podcast_service.get_episode_audio_url(db, episode_id)
        if not audio_url:
            continue
        try:
            assert_secure_podcast_audio_url(audio_url)
            assert_secure_podcast_audio_url(normalize_podcast_audio_url(audio_url))
        except InsecurePodcastAudioError:
            continue

        media_token, _expires_at = create_podcast_playback_token(
            user_id=user_id,
            episode_id=episode_id,
        )
        tokens.append(
            PodcastPlaybackTokenItem(
                episode_id=episode_id,
                media_token=media_token,
                expires_in=expires_in,
            )
        )

    return PodcastPlaybackTokenBatchResponse(tokens=tokens)


# --------------------------------------------------------------- PASSTHROUGH


async def _passthrough_response(
    *,
    episode_id: int,
    upstream_audio_url: str,
    client_range_header: str | None,
) -> StreamingResponse:
    """Direct-development fallback when Nginx is not in front of FastAPI.

    Retries are limited to the pre-header phase. Once response bytes start,
    Media3 owns retry and issues a fresh Range request instead of hiding a
    reconnect loop inside one partially-sent HTTP response.
    """
    host = upstream_host(upstream_audio_url)

    # Open first connection to resolve headers for the response.
    first_client, first_upstream = await send_upstream_request_with_retry(
        method="GET",
        audio_url=upstream_audio_url,
        headers={
            "Accept-Encoding": "identity",
            "User-Agent": BROWSER_USER_AGENT,
            "Range": client_range_header or "bytes=0-",
        },
        episode_id=episode_id,
        require_secure_audio=True,
    )
    upstream_content_type = get_header(first_upstream.headers, "Content-Type")
    upstream_content_range = get_header(first_upstream.headers, "Content-Range")
    upstream_content_length = get_header(first_upstream.headers, "Content-Length")
    if not is_identity_content_encoding(
        get_header(first_upstream.headers, "Content-Encoding")
    ):
        await first_upstream.aclose()
        await first_client.aclose()
        raise HTTPException(
            status_code=502,
            detail="Upstream podcast audio returned an encoded byte range",
        )

    response_status = first_upstream.status_code
    response_headers: dict[str, str] = {
        "Content-Disposition": f'attachment; filename="episode_{episode_id}.mp3"',
        "Accept-Ranges": "bytes",
        "Access-Control-Expose-Headers": PODCAST_EXPOSED_HEADERS,
        "Cache-Control": "private, no-store",
        "Content-Type": upstream_content_type
        or content_type_for_audio_url(upstream_audio_url),
        "X-Accel-Buffering": "no",
    }

    if first_upstream.status_code == 206:
        if client_range_header:
            if upstream_content_range:
                response_headers["Content-Range"] = upstream_content_range
            if upstream_content_length:
                response_headers["Content-Length"] = upstream_content_length
            if device_tag := podcast_device_cache_tag(first_upstream):
                response_headers[PODCAST_DEVICE_CACHE_TAG_HEADER] = device_tag
        else:
            response_status = 200
            if upstream_content_range:
                match = CONTENT_RANGE_TOTAL_RE.match(upstream_content_range.strip())
                if match and match.group(1) != "*":
                    response_headers["Content-Length"] = match.group(1)
    elif upstream_content_length:
        response_headers["Content-Length"] = upstream_content_length

    async def iter_response() -> AsyncIterator[bytes]:
        try:
            async for chunk in first_upstream.aiter_raw(chunk_size=_STREAM_CHUNK_BYTES):
                yield chunk
        except asyncio.CancelledError:
            logger.info(
                "Podcast downstream disconnected: episode_id=%s host=%s",
                episode_id,
                host,
            )
            raise
        finally:
            await first_upstream.aclose()
            await first_client.aclose()

    return StreamingResponse(
        iter_response(),
        status_code=response_status,
        headers=response_headers,
        media_type=response_headers["Content-Type"],
    )


# ----------------------------------------------------------------- GET


@router.get("/episode/{episode_id}/download")
async def download_episode(
    episode_id: int,
    request: Request,
    user_id: str = Depends(get_podcast_download_user_id),
    db: AsyncSession = Depends(get_db),
):
    _ = user_id
    require_podcast_audio_relay_allowed()

    audio_url = await podcast_service.get_episode_audio_url(db, episode_id)
    if not audio_url:
        raise HTTPException(status_code=404, detail="Episode not found")
    assert_secure_podcast_audio_url(audio_url)
    upstream_audio_url = normalize_podcast_audio_url(audio_url)
    assert_secure_podcast_audio_url(upstream_audio_url)

    client_range_header = request.headers.get("range")

    logger.info("Podcast direct passthrough: episode_id=%s", episode_id)
    return await _passthrough_response(
        episode_id=episode_id,
        upstream_audio_url=upstream_audio_url,
        client_range_header=client_range_header,
    )
