"""Authenticated recent-audio alignment. Bodies and provider text stay ephemeral."""

import asyncio
from contextlib import suppress

from fastapi import APIRouter, Depends, HTTPException, Path, Request, Response
from pydantic import ValidationError

from app.api.deps.auth import get_current_user_id
from app.core.db import AsyncSessionFactory, get_async_session_factory
from app.models.content.podcast_alignment_schemas import (
    PodcastAlignmentCapability,
    PodcastAlignmentRequest,
    PodcastAlignmentResponse,
    PodcastRecentTranscriptionCapability,
    PodcastRecentTranscriptionRequest,
    PodcastRecentTranscriptionResponse,
)
from app.services.content.podcast.alignment_service import (
    AlignmentBusy,
    EpisodeNotFound,
    podcast_alignment_service,
)
from app.services.voice.shared.errors import VoiceError

router = APIRouter()
MAX_BODY_BYTES = 2_570_000


@router.get("/alignment/capability", response_model=PodcastAlignmentCapability)
async def alignment_capability(
    response: Response,
    user_id: str = Depends(get_current_user_id),
):
    response.headers["Cache-Control"] = "private, no-store"
    return PodcastAlignmentCapability(available=podcast_alignment_service.available())


@router.post(
    "/episode/{episode_id}/align-transcript",
    response_model=PodcastAlignmentResponse,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/json": {
                    "schema": PodcastAlignmentRequest.model_json_schema()
                }
            },
        }
    },
)
async def align_transcript(
    request: Request,
    response: Response,
    episode_id: int = Path(gt=0),
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    response.headers["Cache-Control"] = "private, no-store"
    try:
        with podcast_alignment_service.admission(user_id) as operation:
            return await _read_and_align(
                request, episode_id, session_factory, operation
            )
    except EpisodeNotFound as exc:
        raise HTTPException(404, "Episode not found") from exc
    except AlignmentBusy as exc:
        raise HTTPException(
            429, "Alignment is busy", headers={"Retry-After": "5"}
        ) from exc
    except VoiceError as exc:
        from app.services.usage.live import UsageVoiceError

        if isinstance(exc, UsageVoiceError):
            raise exc.error from exc
        raise HTTPException(503, exc.code) from exc


@router.get(
    "/recent-transcription/capability",
    response_model=PodcastRecentTranscriptionCapability,
)
async def recent_transcription_capability(
    response: Response,
    user_id: str = Depends(get_current_user_id),
):
    response.headers["Cache-Control"] = "private, no-store"
    return PodcastRecentTranscriptionCapability(
        available=podcast_alignment_service.available()
    )


@router.post(
    "/episode/{episode_id}/transcribe-recent",
    response_model=PodcastRecentTranscriptionResponse,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/json": {
                    "schema": PodcastRecentTranscriptionRequest.model_json_schema()
                }
            },
        }
    },
)
async def transcribe_recent_audio(
    request: Request,
    response: Response,
    episode_id: int = Path(gt=0),
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    response.headers["Cache-Control"] = "private, no-store"
    try:
        # Share the bounded per-account/provider admission with alignment.
        with podcast_alignment_service.admission(
            user_id, operation=podcast_alignment_service.transcribe_recent
        ) as operation:
            return await _read_and_align(
                request,
                episode_id,
                session_factory,
                operation,
                request_model=PodcastRecentTranscriptionRequest,
            )
    except EpisodeNotFound as exc:
        raise HTTPException(404, "Episode not found") from exc
    except AlignmentBusy as exc:
        raise HTTPException(
            429, "Transcription is busy", headers={"Retry-After": "5"}
        ) from exc
    except VoiceError as exc:
        from app.services.usage.live import UsageVoiceError

        if isinstance(exc, UsageVoiceError):
            raise exc.error from exc
        raise HTTPException(503, exc.code) from exc


async def _read_and_align(
    request,
    episode_id,
    session_factory,
    operation,
    *,
    request_model=PodcastAlignmentRequest,
):
    # Bound the stream before JSON parsing (including chunked requests). Never
    # echo Pydantic's input field, which could contain the entire private clip.
    body = bytearray()
    try:
        async with asyncio.timeout(15):
            async for chunk in request.stream():
                if len(body) + len(chunk) > MAX_BODY_BYTES:
                    raise HTTPException(413, "Audio window is too large")
                body.extend(chunk)
    except TimeoutError as exc:
        raise HTTPException(408, "Audio upload timed out") from exc
    try:
        payload = request_model.model_validate_json(body)
    except ValidationError as exc:
        raise HTTPException(400, "Invalid audio window") from exc
    finally:
        body.clear()

    async def disconnected():
        while True:
            event = await request.receive()
            if event["type"] == "http.disconnect":
                return

    task = asyncio.create_task(
        operation(
            episode_id=episode_id,
            request=payload,
            session_factory=session_factory,
        )
    )
    disconnect = asyncio.create_task(disconnected())
    try:
        finished, _ = await asyncio.wait(
            [task, disconnect], return_when=asyncio.FIRST_COMPLETED
        )
        if task not in finished:
            raise HTTPException(499, "Request cancelled")
        return await task
    finally:
        for pending in (task, disconnect):
            pending.cancel()
        for pending in (task, disconnect):
            with suppress(asyncio.CancelledError, Exception):
                await pending
