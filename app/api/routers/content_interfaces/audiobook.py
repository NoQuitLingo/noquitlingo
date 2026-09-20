"""
Audiobook API Router.
Endpoints for browsing and streaming audiobooks with subtitle sync.
"""

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    HTTPException,
    Query,
    Request,
    Response,
)
from fastapi.responses import FileResponse
from fastapi.concurrency import run_in_threadpool
from datetime import datetime
import hashlib
from typing import Literal, Optional
from urllib.parse import quote
from pydantic import BaseModel, Field
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
import logging
import secrets

from app.api.deps.auth import get_current_user_id, get_optional_current_user_id
from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.core.db import (
    AsyncSessionFactory,
    get_async_session_factory,
    get_db,
    open_async_session,
)
from app.db.pragmas import begin_sqlite_write
from app.models.content.audiobook_schemas import (
    AudiobookBookResponse,
    AudiobookChapter,
    AudiobookFeedPreviewRequest,
    AudiobookFeedPreviewResponse,
    AudiobookFeedRefreshResponse,
    AudiobookLibraryItem,
    AudiobookLibraryResponse,
    AudiobookMediaAccessResponse,
    AudiobookPrepareRequest,
    AudiobookSubscribeRequest,
    AudiobookSubscriptionResponse,
    AudiobookTranscriptionStartResponse,
    AudiobookTrackMediaAccessResponse,
    AudiobookTrackTranscriptResponse,
    AudiobookTranscriptionStatusResponse,
    AudiobookUnsubscribeResponse,
)
from app.models.content.content_upload_orm import ContentUploadAsset
from app.models.orm import AudiobookProgressMutation, ContentProgressCursor
from app.services.content.audiobook.audiobook_identity import (
    AudiobookContentOrigin,
    build_audiobook_progress_content_id,
    build_audiobook_progress_locator,
    build_local_audiobook_track_id,
    is_rss_audiobook_book_id,
)
from app.services.content.audiobook.audio_asset_service import (
    AudiobookAudioAssetError,
    AudiobookAudioAssetService,
    PreparedAudiobookAudio,
)
from app.services.content.audiobook.prepared_transcript_service import (
    AudiobookPreparedTranscriptService,
)
from app.services.content.audiobook.feed_module import (
    AudiobookFeedModule,
    AudiobookFeedModuleError,
    AudiobookFeedPreviewChangedError,
)
from app.services.content.audiobook.feed_preview_token import (
    verify_feed_preview_cover_token,
)
from app.services.content.audiobook.remote_media import (
    remote_audio_passthrough_response,
)
from app.services.content.audiobook.rss_transcription import (
    prepare_rss_transcription_target,
    rss_transcription_resource_key,
)
from app.services.content.audiobook.audiobook_subtitles import parse_srt_segments
from app.services.content.audiobook.audiobook_playback_token_service import (
    AudiobookMediaPurpose,
    create_audiobook_playback_token,
    create_rss_audiobook_playback_token,
    verify_audiobook_playback_token,
    verify_rss_audiobook_playback_token,
)
from app.services.content.audiobook.audiobook_transcription_service import (
    AudiobookTranscriptionBusy,
    AudiobookTranscriptionService,
)
from app.services.content.podcast.podcast_artwork_cache_service import (
    PodcastArtworkBusyError,
    get_or_create_podcast_artwork_thumbnail,
)
from app.config import settings
from app.services.core.observability import ApplicationError
from app.services.learning.progress_activity import progress_activity_at
from app.services.content.core.content_service import content_service
from app.services.content_providers.audiobook_provider import AudiobookProvider
from app.models.content.content_schemas import SourceType
from app.services.transcription import (
    BaseTranscriptionEngine,
    get_default_engine,
)
from app.services.transcription.job_limiter import transcription_job_limiter

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/content/audiobook", tags=["audiobook"])


class TranscribeRequest(BaseModel):
    force: bool = False
    remote_url: Optional[str] = None
    api_key: Optional[str] = None


class AudiobookTranscriptionRuntimeUnavailable(RuntimeError):
    """Raised when no configured transcription engine can accept the job."""


class AudiobookProgressUpsertRequest(BaseModel):
    track_index: int = Field(default=0, ge=0)
    track_id: str | None = Field(default=None, min_length=1, max_length=80)
    media_revision: str | None = Field(default=None, min_length=64, max_length=64)
    position_seconds: float = Field(default=0.0, ge=0)
    duration_seconds: float = Field(default=0.0, ge=0)
    is_finished: bool = False
    last_mode: Literal["listen", "intensive", "casual", "timeline"] | None = None
    progress_event_id: str | None = Field(default=None, min_length=1, max_length=80)
    if_updated_at: datetime | None = None


def get_audiobook_provider() -> AudiobookProvider:
    """Get the AudiobookProvider instance from content_service."""
    provider = content_service._providers.get(SourceType.AUDIOBOOK)
    if not isinstance(provider, AudiobookProvider):
        raise HTTPException(500, "AudiobookProvider not registered")
    return provider


def _provider_is_managed(provider: AudiobookProvider, book_id: str) -> bool:
    checker = getattr(provider, "is_managed_book_id", None)
    return bool(checker(book_id)) if callable(checker) else False


def _managed_asset_id(provider: AudiobookProvider, book_id: str) -> str | None:
    if not _provider_is_managed(provider, book_id):
        return None
    return str(book_id).removeprefix("managed-")


def _resolved_user_id(value: object) -> str | None:
    return value if isinstance(value, str) and value else None


async def _ready_managed_asset_ids(
    session_factory: AsyncSessionFactory,
) -> set[str]:
    async with open_async_session(session_factory) as db:
        return {
            str(asset_id)
            for asset_id in (
                await db.scalars(
                    select(ContentUploadAsset.id)
                    .where(ContentUploadAsset.content_kind == "audiobook")
                    .where(ContentUploadAsset.status == "ready")
                )
            ).all()
        }


async def _managed_book_is_ready(
    provider: AudiobookProvider,
    session_factory: AsyncSessionFactory,
    book_id: str,
) -> bool:
    asset_id = _managed_asset_id(provider, book_id)
    if asset_id is None:
        return False
    async with open_async_session(session_factory) as db:
        return bool(
            await db.scalar(
                select(ContentUploadAsset.id)
                .where(ContentUploadAsset.id == asset_id)
                .where(ContentUploadAsset.content_kind == "audiobook")
                .where(ContentUploadAsset.status == "ready")
            )
        )


async def _require_managed_book_access(
    *,
    provider: AudiobookProvider,
    session_factory: AsyncSessionFactory,
    book_id: str,
    user_id: str | None,
) -> None:
    if not _provider_is_managed(provider, book_id):
        return
    if _resolved_user_id(user_id) is None or not await _managed_book_is_ready(
        provider, session_factory, book_id
    ):
        raise HTTPException(404, "Audiobook not found")


async def _require_managed_media_access(
    *,
    provider: AudiobookProvider,
    session_factory: AsyncSessionFactory,
    book_id: str,
    user_id: str | None,
    media_token: str | None,
    purpose: AudiobookMediaPurpose,
    track: int | None = None,
) -> None:
    if not _provider_is_managed(provider, book_id):
        return
    ready = await _managed_book_is_ready(provider, session_factory, book_id)
    token_valid = bool(
        media_token
        and verify_audiobook_playback_token(
            media_token,
            book_id=book_id,
            purpose=purpose,
            track_index=track,
        )
    )
    if not ready or (_resolved_user_id(user_id) is None and not token_valid):
        raise HTTPException(404, "Audiobook not found")


def _catalog_public_projection(item: dict) -> dict:
    return {key: value for key, value in item.items() if not str(key).startswith("_")}


def _feed_module(session_factory: AsyncSessionFactory) -> AudiobookFeedModule:
    return AudiobookFeedModule(session_factory)


def _audio_asset_service(
    session_factory: AsyncSessionFactory,
) -> AudiobookAudioAssetService:
    return AudiobookAudioAssetService(session_factory)


def _raise_audio_asset_error(error: AudiobookAudioAssetError) -> None:
    raise HTTPException(
        status_code=503 if error.retryable else 422,
        detail={
            "code": error.code,
            "message": str(error),
            "retryable": error.retryable,
        },
    ) from error


def _raise_feed_error(error: AudiobookFeedModuleError) -> None:
    detail: dict[str, object] = {
        "code": error.code,
        "message": str(error),
        "retryable": error.retryable,
    }
    if isinstance(error, AudiobookFeedPreviewChangedError):
        detail["preview"] = error.preview.model_dump(mode="json")
    raise HTTPException(status_code=error.status_code, detail=detail) from error


def _local_library_item(item: dict) -> AudiobookLibraryItem:
    book_id = str(item.get("id") or "")
    managed = bool(item.get("managed"))
    return AudiobookLibraryItem(
        id=book_id,
        title=str(item.get("title") or "Untitled audiobook")[:300],
        author=(str(item.get("author"))[:300] if item.get("author") else None),
        publisher=(str(item.get("publisher"))[:300] if item.get("publisher") else None),
        description=(
            str(item.get("description"))[:4000] if item.get("description") else None
        ),
        language=(str(item.get("language"))[:35] if item.get("language") else None),
        cover_image_url=item.get("cover_image_url") or item.get("cover_url"),
        track_count=max(int(item.get("track_count") or 0), 0),
        has_subtitles=bool(item.get("has_subtitles")),
        transcript_status=str(item.get("transcript_status") or "none"),
        canonical_id=str(item.get("canonical_id") or book_id),
        managed=managed,
        subscribed=False,
        provenance_label="Managed library" if managed else "Built-in audiobook",
        feed_id=None,
        source_kind="managed" if managed else "operator",
    )


@router.post(
    "/feeds/preview",
    response_model=AudiobookFeedPreviewResponse,
)
async def preview_audiobook_feed(
    payload: AudiobookFeedPreviewRequest,
    _user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    try:
        return await _feed_module(session_factory).preview(payload.feed_url)
    except AudiobookFeedModuleError as error:
        _raise_feed_error(error)


@router.get("/feeds/preview-cover", include_in_schema=False)
async def get_audiobook_feed_preview_cover(token: str = Query(..., min_length=1)):
    source_url = verify_feed_preview_cover_token(token)
    if source_url is None:
        raise HTTPException(404, "Preview cover not found")
    try:
        asset = await get_or_create_podcast_artwork_thumbnail(source_url)
    except PodcastArtworkBusyError:
        raise HTTPException(503, "Preview cover is temporarily unavailable") from None
    if asset is None:
        raise HTTPException(404, "Preview cover not found")
    data, mime_type = asset
    return Response(
        content=data,
        media_type=mime_type,
        headers={"Cache-Control": "private, no-store"},
    )


@router.post(
    "/subscriptions",
    response_model=AudiobookSubscriptionResponse,
)
async def subscribe_audiobook_feed(
    payload: AudiobookSubscribeRequest,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    try:
        return await _feed_module(session_factory).subscribe(
            user_id=user_id,
            feed_url=payload.feed_url,
            preview_revision=payload.preview_revision,
            preview_token=payload.preview_token,
        )
    except AudiobookFeedModuleError as error:
        _raise_feed_error(error)


@router.delete(
    "/subscriptions/{feed_id}",
    response_model=AudiobookUnsubscribeResponse,
)
async def unsubscribe_audiobook_feed(
    feed_id: int,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    return await _feed_module(session_factory).unsubscribe(
        user_id=user_id, feed_id=feed_id
    )


@router.post(
    "/feeds/{feed_id}/refresh",
    response_model=AudiobookFeedRefreshResponse,
)
async def refresh_audiobook_feed(
    feed_id: int,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    try:
        return await _feed_module(session_factory).refresh(
            user_id=user_id, feed_id=feed_id
        )
    except AudiobookFeedModuleError as error:
        _raise_feed_error(error)


@router.get("/library", response_model=AudiobookLibraryResponse)
async def get_audiobook_library(
    response: Response,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    provider = get_audiobook_provider()
    list_kwargs = (
        {"include_managed": True}
        if callable(getattr(provider, "is_managed_book_id", None))
        else {}
    )
    local_catalog = await run_in_threadpool(provider.list_audiobooks, **list_kwargs)
    ready_asset_ids = await _ready_managed_asset_ids(session_factory)
    local_items = [
        _local_library_item(item)
        for item in local_catalog
        if not item.get("managed")
        or _managed_asset_id(provider, str(item.get("id") or "")) in ready_asset_ids
    ]
    rss_items, rss_total = await _feed_module(session_factory).list_subscribed(
        user_id=user_id,
        limit=200,
        offset=0,
    )
    combined = [*local_items, *rss_items]
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["Vary"] = "Authorization, X-Lumora-Local-Profile-ID"
    return AudiobookLibraryResponse(
        items=combined[offset : offset + limit],
        total=len(local_items) + rss_total,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/books/{book_id}/chapters/{track_id}/transcription",
    response_model=AudiobookTrackTranscriptResponse,
)
async def get_rss_audiobook_transcription(
    book_id: str,
    track_id: str,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    module = _feed_module(session_factory)
    try:
        (
            source,
            status,
            transcript_revision,
            artifact_path,
        ) = await module.get_transcript_artifact_for_user(
            user_id=user_id,
            book_id=book_id,
            track_id=track_id,
        )
    except AudiobookFeedModuleError as error:
        _raise_feed_error(error)
    service = AudiobookTranscriptionService(session_factory, transcription_job_limiter)
    job = None
    publication = None
    if source.media_revision:
        job = await service.latest(
            rss_transcription_resource_key(track_id, source.media_revision),
            user_id=user_id,
        )
        publication = await AudiobookPreparedTranscriptService(
            session_factory
        ).latest_for_source(
            book_id=book_id,
            track_id=track_id,
            source_revision=source.media_revision,
        )
    if publication is not None:
        artifact_path = publication.path
        transcript_revision = publication.transcript_revision
        status = "ready"
    if artifact_path is not None and status == "ready":
        try:
            segments = await run_in_threadpool(parse_srt_segments, artifact_path)
        except OSError:
            segments = []
            status = "missing"
            transcript_revision = None
            publication = None
    else:
        segments = []
    if status != "ready" and job is not None:
        status = {
            "queued": "queued",
            "running": "generating",
            "completed": "missing",
            "failed": "failed",
        }[job.status]
    return AudiobookTrackTranscriptResponse(
        track_id=track_id,
        media_revision=(
            publication.media_revision
            if publication is not None
            else source.media_revision
        ),
        transcript_revision=transcript_revision,
        status=status,
        segments=segments,
        job=job,
    )


@router.post(
    "/books/{book_id}/chapters/{track_id}/transcribe",
    response_model=AudiobookTranscriptionStartResponse,
)
async def transcribe_rss_audiobook_chapter(
    book_id: str,
    track_id: str,
    background_tasks: BackgroundTasks,
    req: Optional[TranscribeRequest] = None,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    module = _feed_module(session_factory)
    try:
        source = await module.acquire_track_media(
            user_id=user_id,
            book_id=book_id,
            track_id=track_id,
        )
        (
            _current_source,
            current_status,
            _revision,
            _artifact,
        ) = await module.get_transcript_artifact_for_user(
            user_id=user_id,
            book_id=book_id,
            track_id=track_id,
        )
    except AudiobookFeedModuleError as error:
        _raise_feed_error(error)
    if source.media_revision is None:
        raise HTTPException(503, "Audiobook chapter is temporarily unavailable")
    transcript_service = AudiobookPreparedTranscriptService(session_factory)
    publication = await transcript_service.latest_for_source(
        book_id=book_id,
        track_id=track_id,
        source_revision=source.media_revision,
    )
    if publication is not None:
        await module.set_transcript_status(
            book_id=book_id,
            track_id=track_id,
            source_revision=source.media_revision,
            media_revision=publication.media_revision,
            status="ready",
            subtitle_path=publication.path,
        )
        # Shared exact-audio publications are immutable for ordinary subscribers.
        # A maintenance-only regeneration contract can be added separately.
        return AudiobookTranscriptionStartResponse(job=None)
    if current_status == "ready":
        # Retain compatibility with an existing trusted publication while its
        # exact-asset row is being repaired by maintenance.
        return AudiobookTranscriptionStartResponse(job=None)
    remote_url = req.remote_url if req else None
    api_key = req.api_key if req else None
    try:
        engine = await run_in_threadpool(
            lambda: _resolve_audiobook_transcription_engine(remote_url, api_key)
        )
    except AudiobookTranscriptionRuntimeUnavailable:
        raise ApplicationError(
            code="audiobook.transcription_runtime_unavailable",
            status_code=503,
            safe_message="Audiobook transcription is not configured.",
        ) from None

    service = AudiobookTranscriptionService(session_factory, transcription_job_limiter)
    resource_key = rss_transcription_resource_key(track_id, source.media_revision)
    try:
        accepted = await service.accept_identity(
            resource_key=resource_key,
            user_id=user_id,
            book_id=book_id,
            track_index=source.track_index,
            track_id=track_id,
            media_revision=source.media_revision,
            source_kind="rss",
        )
    except AudiobookTranscriptionBusy:
        raise ApplicationError(
            code="audiobook.transcription_busy",
            status_code=429,
            safe_message="Transcription queue is full. Try again later.",
        ) from None

    await module.set_transcript_status(
        book_id=book_id,
        track_id=track_id,
        media_revision=source.media_revision,
        status=(
            "generating"
            if accepted.job is not None and accepted.job.status == "running"
            else "queued"
        ),
    )

    if accepted.reservation is not None:

        async def run_job() -> None:
            prepared_asset: PreparedAudiobookAudio | None = None

            async def prepare():
                nonlocal prepared_asset
                prepared_asset = await _audio_asset_service(session_factory).prepare(
                    source
                )
                existing = await transcript_service.for_exact_revision(
                    book_id=book_id,
                    track_id=track_id,
                    media_revision=prepared_asset.media_revision,
                )
                if existing is not None:
                    await module.set_transcript_status(
                        book_id=book_id,
                        track_id=track_id,
                        source_revision=source.media_revision,
                        media_revision=existing.media_revision,
                        status="ready",
                        subtitle_path=existing.path,
                    )
                    return None
                return await prepare_rss_transcription_target(source, prepared_asset)

            async def publish(target):
                if prepared_asset is None:
                    raise RuntimeError("Prepared audiobook audio is missing")
                publication = await AudiobookPreparedTranscriptService(
                    session_factory
                ).publish(
                    asset=prepared_asset,
                    subtitle_path=target.subtitle_path,
                    language=source.language,
                )
                if publication.path != target.subtitle_path:
                    await run_in_threadpool(
                        target.subtitle_path.unlink, missing_ok=True
                    )
                await module.set_transcript_status(
                    book_id=book_id,
                    track_id=track_id,
                    source_revision=source.media_revision,
                    media_revision=publication.media_revision,
                    status="ready",
                    subtitle_path=publication.path,
                )

            completed = await service.run_after_prepare(
                accepted,
                prepare,
                engine,
                on_completed=publish,
            )
            if not completed:
                await module.set_transcript_status(
                    book_id=book_id,
                    track_id=track_id,
                    source_revision=source.media_revision,
                    media_revision=source.media_revision or "",
                    status="failed",
                )

        background_tasks.add_task(run_job)
    return AudiobookTranscriptionStartResponse(job=accepted.job)


@router.post(
    "/books/{book_id}/chapters/{track_id}/prepare-download",
    response_model=AudiobookTrackMediaAccessResponse,
)
async def prepare_rss_audiobook_download(
    book_id: str,
    track_id: str,
    payload: AudiobookPrepareRequest,
    response: Response,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    if not is_rss_audiobook_book_id(book_id):
        raise HTTPException(404, "Audiobook chapter not found")
    try:
        source = await _feed_module(session_factory).acquire_track_media(
            user_id=user_id,
            book_id=book_id,
            track_id=track_id,
        )
        asset = await _audio_asset_service(session_factory).prepare(
            source, force=payload.force
        )
    except AudiobookFeedModuleError as error:
        _raise_feed_error(error)
    except AudiobookAudioAssetError as error:
        _raise_audio_asset_error(error)
    media_token, _expires_at = create_rss_audiobook_playback_token(
        user_id=user_id,
        book_id=book_id,
        track_id=track_id,
        media_revision=asset.media_revision,
    )
    encoded_book_id = quote(book_id, safe="")
    encoded_track_id = quote(track_id, safe="")
    encoded_token = quote(media_token, safe="")
    audio_url = (
        f"/api/content/audiobook/books/{encoded_book_id}/chapters/"
        f"{encoded_track_id}/audio?media_token={encoded_token}"
    )
    response.headers["Cache-Control"] = "no-store"
    return AudiobookTrackMediaAccessResponse(
        book_id=book_id,
        track_id=track_id,
        track_index=source.track_index,
        media_revision=asset.media_revision,
        audio_url=audio_url,
        download_url=f"{audio_url}&download=true",
        content_length=asset.byte_size,
        content_type=asset.content_type,
        expires_in=settings.AUDIOBOOK_PLAYBACK_TOKEN_EXPIRE_MINUTES * 60,
    )


@router.get(
    "/books/{book_id}/chapters/{track_id}/media-access",
    response_model=AudiobookTrackMediaAccessResponse,
)
async def get_rss_audiobook_media_access(
    book_id: str,
    track_id: str,
    response: Response,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    if not is_rss_audiobook_book_id(book_id):
        raise HTTPException(404, "Audiobook chapter not found")
    try:
        source = await _feed_module(session_factory).acquire_track_media(
            user_id=user_id,
            book_id=book_id,
            track_id=track_id,
        )
    except AudiobookFeedModuleError as error:
        _raise_feed_error(error)
    if source.media_revision is None:
        raise HTTPException(503, "Audiobook chapter is temporarily unavailable")
    prepared = await _audio_asset_service(session_factory).ready_for_source(
        book_id=book_id,
        track_id=track_id,
        source_revision=source.media_revision,
    )
    media_revision = (
        prepared.media_revision if prepared is not None else source.media_revision
    )
    media_token, _expires_at = create_rss_audiobook_playback_token(
        user_id=user_id,
        book_id=book_id,
        track_id=track_id,
        media_revision=media_revision,
    )
    encoded_book_id = quote(book_id, safe="")
    encoded_track_id = quote(track_id, safe="")
    encoded_token = quote(media_token, safe="")
    audio_url = (
        f"/api/content/audiobook/books/{encoded_book_id}/chapters/"
        f"{encoded_track_id}/audio?media_token={encoded_token}"
    )
    response.headers["Cache-Control"] = "no-store"
    return AudiobookTrackMediaAccessResponse(
        book_id=book_id,
        track_id=track_id,
        track_index=source.track_index,
        media_revision=media_revision,
        audio_url=audio_url,
        download_url=f"{audio_url}&download=true",
        content_length=(
            prepared.byte_size if prepared is not None else source.content_length
        ),
        content_type=(
            prepared.content_type if prepared is not None else source.content_type
        ),
        expires_in=settings.AUDIOBOOK_PLAYBACK_TOKEN_EXPIRE_MINUTES * 60,
    )


@router.api_route(
    "/books/{book_id}/chapters/{track_id}/audio",
    methods=["GET", "HEAD"],
    include_in_schema=False,
)
async def stream_rss_audiobook_chapter(
    book_id: str,
    track_id: str,
    request: Request,
    media_token: str = Query(..., min_length=1),
    download: bool = Query(False),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    claims = verify_rss_audiobook_playback_token(
        media_token, book_id=book_id, track_id=track_id
    )
    if claims is None:
        raise HTTPException(404, "Audiobook chapter not found")
    try:
        source = await _feed_module(session_factory).resolve_track_for_user(
            user_id=claims.user_id,
            book_id=book_id,
            track_id=track_id,
        )
    except AudiobookFeedModuleError:
        raise HTTPException(404, "Audiobook chapter not found") from None
    if source.availability != "available" or source.media_revision is None:
        raise HTTPException(
            409, "Audiobook chapter changed. Open it again to continue."
        )
    asset_service = _audio_asset_service(session_factory)
    prepared = None
    if not secrets.compare_digest(source.media_revision, claims.media_revision):
        prepared = await asset_service.ready_for_source(
            book_id=book_id,
            track_id=track_id,
            source_revision=source.media_revision,
        )
        if prepared is None or prepared.media_revision != claims.media_revision:
            raise HTTPException(
                409, "Audiobook chapter changed. Open it again to continue."
            )
    selected_revision = (
        prepared.media_revision if prepared is not None else source.media_revision
    )
    selected_type = (
        prepared.content_type
        if prepared is not None
        else source.content_type or "audio/mpeg"
    )
    common_headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store",
        "Content-Type": selected_type,
        "X-Media-Revision": selected_revision,
        "Access-Control-Expose-Headers": (
            "Content-Length, Content-Range, Accept-Ranges, X-Media-Revision"
        ),
    }
    suffix = ".m4b" if selected_type == "audio/mp4" else ".mp3"
    filename = f"chapter_{source.track_index + 1}{suffix}"
    if prepared is not None:
        await asset_service.touch(prepared.asset_id)
        return FileResponse(
            prepared.path,
            headers=common_headers,
            media_type=selected_type,
            filename=filename,
            content_disposition_type="attachment" if download else "inline",
        )
    if request.method.upper() == "HEAD":
        if source.content_length is not None:
            common_headers["Content-Length"] = str(source.content_length)
        return Response(content=b"", status_code=200, headers=common_headers)
    return await remote_audio_passthrough_response(
        upstream_url=source.enclosure_url,
        resource_id=track_id,
        client_range_header=request.headers.get("range"),
        filename=filename,
        media_revision=source.media_revision,
        as_attachment=download,
    )


@router.get("/books/{book_id}", response_model=AudiobookBookResponse)
async def get_audiobook_book(
    book_id: str,
    user_id: str | None = Depends(get_optional_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    # Operator metadata follows the existing public local bundle/catalog plane.
    # Managed uploads and RSS memberships retain their separate auth checks.
    user_id = _resolved_user_id(user_id)
    if is_rss_audiobook_book_id(book_id):
        if user_id is None:
            raise HTTPException(401, "Sign-in is required.")
        try:
            return await _feed_module(session_factory).get_book_for_user(
                user_id=user_id, book_id=book_id
            )
        except AudiobookFeedModuleError as error:
            _raise_feed_error(error)

    provider = get_audiobook_provider()
    await _require_managed_book_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
    )
    catalog = await run_in_threadpool(
        provider.list_audiobooks,
        **(
            {"include_managed": True}
            if callable(getattr(provider, "is_managed_book_id", None))
            else {}
        ),
    )
    item = next(
        (candidate for candidate in catalog if candidate.get("id") == book_id), None
    )
    if item is None:
        raise HTTPException(404, "Audiobook not found")
    try:
        tracks = await run_in_threadpool(provider.get_tracks, book_id)
    except FileNotFoundError:
        raise HTTPException(404, "Audiobook not found") from None
    library_item = _local_library_item(item)
    return AudiobookBookResponse(
        **library_item.model_dump(),
        chapters=[
            AudiobookChapter(
                track_id=str(
                    track.get("track_id")
                    or build_local_audiobook_track_id(book_id, int(track["index"]))
                ),
                track_index=int(track["index"]),
                display_order=int(track.get("display_order", track["index"])),
                title=str(track.get("title") or f"Chapter {int(track['index']) + 1}"),
                duration_seconds=(
                    max(
                        int(
                            float(track["end_time"])
                            - float(track.get("start_time") or 0)
                        ),
                        0,
                    )
                    if track.get("end_time") is not None
                    else (
                        max(int(float(track["duration"])), 0)
                        if track.get("duration") is not None
                        else None
                    )
                ),
                start_time_seconds=max(0.0, float(track.get("start_time") or 0)),
                end_time_seconds=(
                    float(track["end_time"])
                    if track.get("end_time") is not None
                    else None
                ),
                availability="available",
                transcript_status="ready" if track.get("has_subtitles") else "missing",
            )
            for track in tracks
        ],
    )


@router.get("/books/{book_id}/cover", include_in_schema=False)
async def get_rss_audiobook_cover(
    book_id: str,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    if not is_rss_audiobook_book_id(book_id):
        raise HTTPException(404, "Audiobook cover not found")
    try:
        source_url = await _feed_module(session_factory).get_cover_source_for_user(
            user_id=user_id, book_id=book_id
        )
    except AudiobookFeedModuleError as error:
        _raise_feed_error(error)
    if source_url is None:
        raise HTTPException(404, "Audiobook cover not found")
    try:
        asset = await get_or_create_podcast_artwork_thumbnail(source_url)
    except PodcastArtworkBusyError:
        raise HTTPException(503, "Audiobook cover is temporarily unavailable") from None
    if asset is None:
        raise HTTPException(404, "Audiobook cover not found")
    data, mime_type = asset
    return Response(
        content=data,
        media_type=mime_type,
        headers={
            "Cache-Control": "private, max-age=3600",
            "Vary": "Authorization, X-Lumora-Local-Profile-ID",
        },
    )


@router.get("/")
async def list_audiobooks(
    response: Response = None,
    user_id: str | None = Depends(get_optional_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """List operator books publicly and ready managed books to signed-in users."""
    provider = get_audiobook_provider()
    resolved_user_id = _resolved_user_id(user_id)
    list_kwargs = (
        {"include_managed": resolved_user_id is not None}
        if callable(getattr(provider, "is_managed_book_id", None))
        else {}
    )
    catalog = await run_in_threadpool(provider.list_audiobooks, **list_kwargs)
    if resolved_user_id is not None:
        ready_asset_ids = await _ready_managed_asset_ids(session_factory)
        catalog = [
            item
            for item in catalog
            if not item.get("managed")
            or _managed_asset_id(provider, str(item.get("id") or "")) in ready_asset_ids
        ]
    if response is not None:
        response.headers["Cache-Control"] = "private, no-store"
        response.headers["Vary"] = "Authorization, X-Lumora-Local-Profile-ID"
    return [_catalog_public_projection(item) for item in catalog]


@router.get("/{book_id}")
async def get_audiobook(
    book_id: str,
    track: int = Query(0, ge=0),
    user_id: str | None = Depends(get_optional_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """Get audiobook content with subtitle segments for a specific track."""
    provider = get_audiobook_provider()
    await _require_managed_book_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
    )
    try:
        bundle = await content_service.get_content(
            SourceType.AUDIOBOOK,
            book_id=book_id,
            track_index=track,
        )
        return bundle.model_dump()
    except FileNotFoundError:
        raise HTTPException(404, "Audiobook not found") from None


def _audiobook_progress_payload(
    *,
    book_id: str,
    origin: AudiobookContentOrigin,
    cursor: ContentProgressCursor | None,
    success: bool | None = None,
    idempotent: bool = False,
) -> dict[str, object]:
    locator = cursor.locator if cursor and isinstance(cursor.locator, dict) else {}
    activity_at = progress_activity_at(cursor) if cursor else None
    payload: dict[str, object] = {
        "book_id": book_id,
        "content_origin": origin,
        "track_index": cursor.track_index if cursor else 0,
        "track_id": locator.get("track_id"),
        "media_revision": locator.get("media_revision"),
        "position_seconds": cursor.position_seconds if cursor else 0.0,
        "duration_seconds": cursor.duration_seconds if cursor else 0.0,
        "is_finished": cursor.is_finished if cursor else False,
        "last_mode": cursor.last_mode if cursor else None,
        "updated_at": activity_at.isoformat() if activity_at else None,
    }
    if success is not None:
        payload["success"] = success
        payload["idempotent"] = idempotent
    return payload


@router.get("/{book_id}/progress")
async def get_audiobook_progress(
    book_id: str,
    origin: AudiobookContentOrigin = Query("remote"),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    progress_content_id = build_audiobook_progress_content_id(book_id, origin)
    result = await db.execute(
        select(ContentProgressCursor).where(
            ContentProgressCursor.user_id == user_id,
            ContentProgressCursor.source_type == "audiobook",
            ContentProgressCursor.content_id == progress_content_id,
        )
    )
    cursor = result.scalar_one_or_none()
    return _audiobook_progress_payload(
        book_id=book_id,
        origin=origin,
        cursor=cursor,
    )


@router.put("/{book_id}/progress")
async def upsert_audiobook_progress(
    book_id: str,
    req: AudiobookProgressUpsertRequest,
    origin: AudiobookContentOrigin = Query("remote"),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    safe_track = max(0, int(req.track_index))
    track_id = req.track_id
    media_revision = req.media_revision
    if origin == "remote" and is_rss_audiobook_book_id(book_id):
        if track_id is None or media_revision is None:
            raise HTTPException(
                422,
                detail={
                    "code": "audiobook_progress_identity_required",
                    "message": "Chapter and media revision are required for RSS progress.",
                },
            )
        try:
            source = await _feed_module(session_factory).resolve_track_for_user(
                user_id=user_id,
                book_id=book_id,
                track_id=track_id,
            )
        except AudiobookFeedModuleError as error:
            _raise_feed_error(error)
        revision_matches_source = bool(
            source.media_revision
            and secrets.compare_digest(source.media_revision, media_revision)
        )
        revision_matches_asset = False
        if not revision_matches_source and source.media_revision:
            prepared = await _audio_asset_service(session_factory).ready_for_revision(
                book_id=book_id,
                track_id=track_id,
                media_revision=media_revision,
            )
            # A retained exact download may outlive a feed revision or chapter
            # tombstone. Its immutable asset identity remains a valid historical
            # progress locator even though live streaming follows the new source.
            revision_matches_asset = prepared is not None
        if not (
            (source.availability == "available" and revision_matches_source)
            or revision_matches_asset
        ):
            raise HTTPException(
                409,
                detail={
                    "code": "audiobook_progress_revision_changed",
                    "message": "This chapter changed. Open it again before saving progress.",
                },
            )
        safe_track = source.track_index
    elif track_id is None:
        track_id = build_local_audiobook_track_id(book_id, safe_track)

    safe_position = max(0.0, float(req.position_seconds or 0.0))
    safe_duration = max(0.0, float(req.duration_seconds or 0.0))
    progress_content_id = build_audiobook_progress_content_id(book_id, origin)
    progress_locator = build_audiobook_progress_locator(
        book_id,
        origin,
        track_id=track_id,
        media_revision=media_revision,
    )

    dialect = db.bind.dialect.name if db.bind is not None else ""
    progress_lock_identity = f"{user_id}\u0000audiobook\u0000{progress_content_id}"
    if dialect == "postgresql":
        progress_lock_key = int.from_bytes(
            hashlib.sha256(progress_lock_identity.encode("utf-8")).digest()[:8],
            byteorder="big",
            signed=True,
        )
        await db.execute(
            text("SELECT pg_advisory_xact_lock(:lock_key)"),
            {"lock_key": progress_lock_key},
        )
    elif dialect == "sqlite" and not db.in_transaction():
        await begin_sqlite_write(db)

    if req.progress_event_id:
        receipt = await db.scalar(
            select(AudiobookProgressMutation.id).where(
                AudiobookProgressMutation.user_id == user_id,
                AudiobookProgressMutation.content_id == progress_content_id,
                AudiobookProgressMutation.event_id == req.progress_event_id,
            )
        )
        if receipt is not None:
            cursor = await db.scalar(
                select(ContentProgressCursor).where(
                    ContentProgressCursor.user_id == user_id,
                    ContentProgressCursor.source_type == "audiobook",
                    ContentProgressCursor.content_id == progress_content_id,
                )
            )
            return _audiobook_progress_payload(
                book_id=book_id,
                origin=origin,
                cursor=cursor,
                success=True,
                idempotent=True,
            )

    cursor = await db.scalar(
        select(ContentProgressCursor)
        .where(
            ContentProgressCursor.user_id == user_id,
            ContentProgressCursor.source_type == "audiobook",
            ContentProgressCursor.content_id == progress_content_id,
        )
        .with_for_update()
    )
    current_version = progress_activity_at(cursor) if cursor else None
    expected_version = ensure_utc_datetime(req.if_updated_at)
    if expected_version is not None and (
        current_version is None
        or ensure_utc_datetime(current_version) != expected_version
    ):
        raise HTTPException(
            409,
            detail={
                "code": "audiobook_progress_conflict",
                "message": "Progress changed on another client.",
                "current": _audiobook_progress_payload(
                    book_id=book_id,
                    origin=origin,
                    cursor=cursor,
                ),
            },
        )

    # Keep the persisted vocabulary consumed by Continue and existing clients.
    normalized_mode = {
        "listen": "casual",
        "intensive": "timeline",
    }.get(req.last_mode, req.last_mode)
    now = utc_now()
    if cursor is None:
        cursor = ContentProgressCursor(
            user_id=user_id,
            source_type="audiobook",
            content_id=progress_content_id,
            track_index=safe_track,
            position_seconds=safe_position,
            duration_seconds=safe_duration,
            is_finished=bool(req.is_finished),
            last_mode=normalized_mode,
            locator=progress_locator,
            last_activity_at=now,
            updated_at=now,
        )
        db.add(cursor)
    else:
        cursor.track_index = safe_track
        cursor.position_seconds = safe_position
        cursor.duration_seconds = safe_duration
        cursor.is_finished = bool(req.is_finished)
        cursor.locator = progress_locator
        cursor.last_activity_at = now
        cursor.updated_at = now
        if normalized_mode is not None:
            cursor.last_mode = normalized_mode

    if req.progress_event_id:
        db.add(
            AudiobookProgressMutation(
                user_id=user_id,
                content_id=progress_content_id,
                event_id=req.progress_event_id,
            )
        )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        if not req.progress_event_id:
            raise
        receipt = await db.scalar(
            select(AudiobookProgressMutation.id).where(
                AudiobookProgressMutation.user_id == user_id,
                AudiobookProgressMutation.content_id == progress_content_id,
                AudiobookProgressMutation.event_id == req.progress_event_id,
            )
        )
        if receipt is None:
            raise
        cursor = await db.scalar(
            select(ContentProgressCursor).where(
                ContentProgressCursor.user_id == user_id,
                ContentProgressCursor.source_type == "audiobook",
                ContentProgressCursor.content_id == progress_content_id,
            )
        )
        return _audiobook_progress_payload(
            book_id=book_id,
            origin=origin,
            cursor=cursor,
            success=True,
            idempotent=True,
        )
    await db.refresh(cursor)
    return _audiobook_progress_payload(
        book_id=book_id,
        origin=origin,
        cursor=cursor,
        success=True,
    )


@router.get(
    "/{book_id}/media-access",
    response_model=AudiobookMediaAccessResponse,
)
async def get_audiobook_media_access(
    book_id: str,
    response: Response,
    track: int = Query(0, ge=0),
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    provider = get_audiobook_provider()
    await _require_managed_book_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
    )
    audio = await run_in_threadpool(provider.get_audio_file, book_id, track)
    if audio is None:
        raise HTTPException(404, "Audiobook not found")
    encoded_book_id = quote(book_id, safe="")
    if _provider_is_managed(provider, book_id):
        audio_token, _expires_at = create_audiobook_playback_token(
            book_id=book_id,
            purpose="audio",
            track_index=track,
        )
        audio_url = (
            f"/api/content/audiobook/{encoded_book_id}/audio?track={track}"
            f"&media_token={quote(audio_token, safe='')}"
        )
        cover = await run_in_threadpool(provider.get_cover_file, book_id)
        cover_url = None
        if cover is not None:
            cover_token, _cover_expires_at = create_audiobook_playback_token(
                book_id=book_id,
                purpose="cover",
            )
            cover_url = (
                f"/api/content/audiobook/{encoded_book_id}/cover"
                f"?media_token={quote(cover_token, safe='')}"
            )
    else:
        audio_url = f"/api/content/audiobook/{encoded_book_id}/audio?track={track}"
        cover_url = (
            f"/api/content/audiobook/{encoded_book_id}/cover"
            if await run_in_threadpool(provider.get_cover_file, book_id)
            else None
        )
    response.headers["Cache-Control"] = "no-store"
    return AudiobookMediaAccessResponse(
        audio_url=audio_url,
        cover_url=cover_url,
        expires_in=settings.AUDIOBOOK_PLAYBACK_TOKEN_EXPIRE_MINUTES * 60,
    )


@router.get("/{book_id}/tracks")
async def get_tracks(
    book_id: str,
    user_id: str | None = Depends(get_optional_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """Get list of tracks for an audiobook."""
    provider = get_audiobook_provider()
    await _require_managed_book_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
    )
    tracks = await run_in_threadpool(provider.get_tracks, book_id)
    if not tracks:
        raise HTTPException(404, "Audiobook not found")
    return tracks


@router.get("/{book_id}/audio")
async def get_audio(
    book_id: str,
    track: int = Query(0, ge=0),
    media_token: str | None = Query(None),
    user_id: str | None = Depends(get_optional_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """Stream the audio file for a specific track."""
    provider = get_audiobook_provider()
    await _require_managed_media_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
        media_token=media_token,
        purpose="audio",
        track=track,
    )
    result = await run_in_threadpool(provider.get_audio_file, book_id, track)

    if not result:
        raise HTTPException(404, "Audiobook not found")

    audio_path, mime_type = result
    return FileResponse(
        audio_path,
        media_type=mime_type,
        filename=audio_path.name,
        headers={"X-Accel-Buffering": "no"},
    )


@router.head("/{book_id}/cover", include_in_schema=False)
@router.get("/{book_id}/cover")
async def get_cover(
    book_id: str,
    media_token: str | None = Query(None),
    user_id: str | None = Depends(get_optional_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """Serve local audiobook cover image if available."""
    provider = get_audiobook_provider()
    await _require_managed_media_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
        media_token=media_token,
        purpose="cover",
    )
    result = await run_in_threadpool(provider.get_cover_file, book_id)

    if not result:
        raise HTTPException(404, "Audiobook not found")

    cover_path, mime_type = result
    return FileResponse(
        cover_path,
        media_type=mime_type,
        filename=cover_path.name,
    )


@router.head("/{book_id}/audio")
async def head_audio(
    book_id: str,
    track: int = Query(0, ge=0),
    media_token: str | None = Query(None),
    user_id: str | None = Depends(get_optional_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """HEAD request for audio file (for range request support)."""
    provider = get_audiobook_provider()
    await _require_managed_media_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
        media_token=media_token,
        purpose="audio",
        track=track,
    )
    result = await run_in_threadpool(provider.get_audio_file, book_id, track)

    if not result:
        raise HTTPException(404, "Audiobook not found")

    audio_path, mime_type = result
    file_stat = await run_in_threadpool(audio_path.stat)
    file_size = file_stat.st_size

    return FileResponse(
        audio_path,
        media_type=mime_type,
        headers={
            "Content-Length": str(file_size),
            "Accept-Ranges": "bytes",
            "X-Accel-Buffering": "no",
        },
    )


# --- Transcription Helper Functions ---


def _resolve_audiobook_transcription_engine(
    remote_url: Optional[str],
    api_key: Optional[str],
) -> BaseTranscriptionEngine:
    """Resolve and validate the engine before accepting a background job."""
    try:
        engine = get_default_engine(remote_url=remote_url, api_key=api_key)
        if not engine.is_available():
            raise RuntimeError("Transcription engine is unavailable")
        return engine
    except Exception as exc:
        raise AudiobookTranscriptionRuntimeUnavailable from exc


def get_audiobook_transcription_service(
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> AudiobookTranscriptionService:
    return AudiobookTranscriptionService(session_factory, transcription_job_limiter)


@router.get(
    "/{book_id}/transcription", response_model=AudiobookTranscriptionStatusResponse
)
async def get_audiobook_transcription(
    book_id: str,
    track: int = Query(0, ge=0),
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    service: AudiobookTranscriptionService = Depends(
        get_audiobook_transcription_service
    ),
):
    provider = get_audiobook_provider()
    await _require_managed_book_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
    )
    try:
        target = await run_in_threadpool(
            provider.get_transcription_target, book_id, track
        )
        job = await service.latest(target.resource_key, user_id=user_id)
        # Read after the job: observing completion must also observe its rename.
        current = await run_in_threadpool(
            provider.get_transcription_target, book_id, track
        )
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "Audiobook track not found") from None
    return AudiobookTranscriptionStatusResponse(
        subtitle_revision=current.subtitle_revision, job=job
    )


@router.post(
    "/{book_id}/transcribe", response_model=AudiobookTranscriptionStartResponse
)
async def transcribe_audiobook(
    book_id: str,
    background_tasks: BackgroundTasks,
    track: int = Query(0, ge=0),
    req: Optional[TranscribeRequest] = None,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    service: AudiobookTranscriptionService = Depends(
        get_audiobook_transcription_service
    ),
):
    """
    Trigger AI transcription for an audiobook track.
    Generates an SRT subtitle file in the book's directory.
    """
    provider = get_audiobook_provider()
    await _require_managed_book_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
    )

    try:
        target = await run_in_threadpool(
            provider.get_transcription_target, book_id, track
        )
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "Audiobook track not found") from None

    # Check if subtitle already exists
    should_force = req.force if req else False

    if target.subtitle_revision != "missing" and not should_force:
        raise HTTPException(
            status_code=409,
            detail="Subtitle file already exists. Use force=true to overwrite.",
        )

    # Parse options
    remote_url = req.remote_url if req else None
    api_key = req.api_key if req else None

    try:
        engine = await run_in_threadpool(
            lambda: _resolve_audiobook_transcription_engine(remote_url, api_key)
        )
    except AudiobookTranscriptionRuntimeUnavailable:
        raise ApplicationError(
            code="audiobook.transcription_runtime_unavailable",
            status_code=503,
            safe_message="Audiobook transcription is not configured.",
        ) from None

    try:
        accepted = await service.accept(target, user_id)
    except AudiobookTranscriptionBusy:
        raise ApplicationError(
            code="audiobook.transcription_busy",
            status_code=429,
            safe_message="Transcription queue is full. Try again later.",
        ) from None
    if accepted.reservation is not None:
        background_tasks.add_task(service.run, accepted, target, engine)
    return AudiobookTranscriptionStartResponse(job=accepted.job)
