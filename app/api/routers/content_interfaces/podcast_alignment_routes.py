"""Authenticated recent-audio alignment. Bodies and provider text stay ephemeral."""

import asyncio
import json
from contextlib import suppress

from fastapi import APIRouter, Depends, HTTPException, Path, Request, Response
from pydantic import ValidationError
from fastapi.responses import StreamingResponse
from sqlalchemy import select

from app.api.deps.ai_consent import ai_consent_scope
from app.api.deps.auth import get_current_user_id
from app.services.core.ai_consent import read_ai_consent
from app.services.usage.live import UsageVoiceError
from app.core.db import (
    AsyncSessionFactory,
    get_async_session_factory,
    open_async_session,
)
from app.models.content.podcast_orm import PodcastEpisode
from app.models.content.podcast_recent_schemas import PodcastRecentQuestionRequest
from app.services.content.podcast.recent_questions import stream_segment_question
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
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    response.headers["Cache-Control"] = "private, no-store"
    consent = await read_ai_consent(session_factory, user_id)
    return PodcastAlignmentCapability(
        available=any(
            choice.feature == "live_cc"
            and choice.enabled
            and choice.alignment_recipients
            for choice in consent.choices
        ),
    )


@router.post(
    "/episode/{episode_id}/align-transcript",
    response_model=PodcastAlignmentResponse,
    dependencies=[ai_consent_scope("podcast_alignment")],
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
    except UsageVoiceError as exc:
        raise exc.error from exc
    except VoiceError as exc:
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
        available=podcast_alignment_service.available(),
        tempo_restoration=bool(podcast_alignment_service.tempo_tool()),
    )


@router.post(
    "/episode/{episode_id}/transcribe-recent",
    response_model=PodcastRecentTranscriptionResponse,
    response_model_exclude_none=True,
    dependencies=[ai_consent_scope("clip")],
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
        # Share the bounded per-account and process admission with alignment.
        with podcast_alignment_service.admission(user_id, clip=True) as operation:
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
        raise HTTPException(503, exc.code) from exc


@router.post(
    "/episode/{episode_id}/recent-follow-up", dependencies=[ai_consent_scope("phrase")]
)
async def recent_segment_follow_up(
    payload: PodcastRecentQuestionRequest,
    episode_id: int = Path(gt=0),
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    async with open_async_session(session_factory) as db:
        title = await db.scalar(
            select(PodcastEpisode.title).where(PodcastEpisode.id == episode_id)
        )
    if title is None:
        raise HTTPException(404, "Episode not found")

    async def generate():
        async for event in stream_segment_question(payload, title=title):
            yield f"data: {json.dumps(event, ensure_ascii=False, separators=(',', ':'))}\n\n"

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "private, no-store", "X-Accel-Buffering": "no"},
    )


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
