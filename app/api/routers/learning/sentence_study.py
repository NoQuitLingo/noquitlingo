"""
Sentence Study API Router for Adaptive Sentence Learning (ASL) mode.
Endpoints for tracking study progress, recording learning results, and generating simplifications.

Refactored: Business logic delegated to sentence_study_service.
Schemas extracted to: app/models/sentence_study_schemas.py
"""

import asyncio
import logging
from fastapi import APIRouter, HTTPException, Depends
from fastapi.responses import StreamingResponse
from typing import Any, Dict, Optional, List
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, case
from app.config import settings
from app.core.db import (
    AsyncSessionFactory,
    get_async_session_factory,
    get_db,
    open_async_session,
)
from app.models.orm import SentenceLearningRecord, UserComprehensionProfile
from app.services.learning.sentence_study_service import (
    ExplanationCacheIdentity,
    sentence_study_service,
)
from app.services.learning import sentence_study_recording_service
from app.models.learning.sentence_study_schemas import (
    StudyProgressResponse,
    RecordRequest,
    SentenceReviewEvidenceRequest,
    SentenceReviewEvidenceResponse,
    SimplifyRequest,
    ExplainWordRequest,
    LastSessionResponse,
    UnclearSentenceInfo,
    StudyHighlightsResponse,
    DetectCollocationsRequest,
    DetectCollocationsResponse,
    DetectCollocationsBatchRequest,
    DetectCollocationsBatchResponse,
    CollocationBatchFailure,
    PrefetchCollocationsRequest,
    ProfileResponse,
    CollocationItem,
)
from app.api.deps.auth import get_current_user_id
from app.services.core.observability import (
    ApplicationError,
    fingerprint_text,
    report_exception,
)
from app.services.learning.collocation_detection_service import (
    CollocationOverloadedError,
    collocation_detection_coordinator,
)
from app.services.learning.sentence_study_service import CollocationGenerationError

router = APIRouter(prefix="/api/sentence-study", tags=["sentence-study"])
logger = logging.getLogger(__name__)

_collocation_prefetch_running: List[asyncio.Task[Any]] = []


def _collocation_cache_key(sentence: str) -> str:
    return sentence_study_service.get_collocation_cache_key(sentence)


def _task_exception(task: asyncio.Task[Any]) -> BaseException | None:
    try:
        cancelled = getattr(task, "cancelled", lambda: False)
        if cancelled():
            return None
        exception = getattr(task, "exception", None)
        if exception is None:
            return None
        return exception()
    except BaseException as exc:
        return exc


def _resolve_session_factory(
    session_factory: AsyncSessionFactory | object | None,
) -> AsyncSessionFactory:
    if callable(session_factory):
        return session_factory
    return get_async_session_factory()


async def _get_or_detect_collocations_bounded(
    sentence: str,
    session_factory: AsyncSessionFactory | object | None = None,
) -> List[Dict[str, Any]]:
    return await collocation_detection_coordinator.get_or_detect(
        sentence,
        _resolve_session_factory(session_factory),
    )


async def _prefetch_collocation_batch(
    sentences: List[str],
    session_factory: AsyncSessionFactory,
) -> None:
    for sentence in sentences:
        try:
            await collocation_detection_coordinator.prefetch(
                sentence,
                session_factory,
            )
        except Exception as exc:
            report_exception(
                logger,
                "collocation.prefetch.failed",
                exc,
                level=logging.WARNING,
                fields={"sentence_hash": fingerprint_text(sentence)},
            )


def _start_prefetch_batch(
    sentences: List[str],
    session_factory: AsyncSessionFactory,
) -> bool:
    max_prefetch = max(0, settings.COLLOCATION_PREFETCH_MAX_CONCURRENT)
    if max_prefetch <= 0 or len(_collocation_prefetch_running) >= max_prefetch:
        return False

    task = asyncio.create_task(_prefetch_collocation_batch(sentences, session_factory))
    _collocation_prefetch_running.append(task)

    def _finish(done_task: asyncio.Task[Any]) -> None:
        if task in _collocation_prefetch_running:
            _collocation_prefetch_running.remove(task)
        exception = _task_exception(done_task)
        if exception is not None:
            report_exception(
                logger,
                "collocation.prefetch_batch.failed",
                exception,
                level=logging.WARNING,
            )

    task.add_done_callback(_finish)
    return True


def _collocation_application_error(
    exc: CollocationOverloadedError | CollocationGenerationError,
    *,
    batch_size: int,
) -> ApplicationError:
    if isinstance(exc, CollocationOverloadedError):
        retry_after = exc.retry_after_seconds
        return ApplicationError(
            code="COLLOCATION_BUSY",
            status_code=429,
            safe_message="Collocation detection is busy; retry later.",
            retryable=True,
            diagnostic_fields={
                "failure_reason": exc.reason,
                "batch_size": batch_size,
            },
            headers={"Retry-After": str(retry_after)},
        )
    return ApplicationError(
        code=(
            "COLLOCATION_PROVIDER_OUTPUT_INVALID"
            if exc.reason.is_output_invalid
            else "COLLOCATION_PROVIDER_UNAVAILABLE"
        ),
        status_code=503,
        safe_message="Collocation detection is temporarily unavailable.",
        retryable=True,
        diagnostic_fields={
            **exc.diagnostic_fields,
            "batch_size": batch_size,
        },
        headers={"Retry-After": str(settings.COLLOCATION_RETRY_AFTER_SECONDS)},
    )


def _collocation_batch_failure(
    exc: CollocationGenerationError,
) -> CollocationBatchFailure:
    application_error = _collocation_application_error(exc, batch_size=1)
    return CollocationBatchFailure(
        code=application_error.code,
        retryable=application_error.retryable,
        retry_after_seconds=settings.COLLOCATION_RETRY_AFTER_SECONDS,
    )


# ============================================================
# Endpoints
# ============================================================


@router.get("/last-session", response_model=Optional[LastSessionResponse])
async def get_last_session(
    user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)
):
    """Get the user's last studied article/session."""
    # Find the most recent learning record
    result = await db.execute(
        select(SentenceLearningRecord)
        .where(SentenceLearningRecord.user_id == user_id)
        .order_by(SentenceLearningRecord.created_at.desc())
        .limit(1)
    )
    record = result.scalar_one_or_none()

    if not record:
        return None

    return LastSessionResponse(
        source_id=record.source_id,
        source_type=record.source_type,
        last_studied_at=record.created_at.isoformat(),
    )


@router.post(
    "/review-evidence",
    response_model=SentenceReviewEvidenceResponse,
)
async def record_sentence_review_evidence(
    req: SentenceReviewEvidenceRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    return await sentence_study_recording_service.record_review_evidence_command(
        db=db,
        user_id=user_id,
        req=req,
    )


@router.get("/{source_id:path}/progress", response_model=StudyProgressResponse)
async def get_study_progress(
    source_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Get study progress for an article."""
    # Count studied sentences and clear count
    result = await db.execute(
        select(
            func.count(func.distinct(SentenceLearningRecord.sentence_index)).label(
                "total"
            ),
            func.sum(
                case((SentenceLearningRecord.initial_response == "clear", 1), else_=0)
            ).label("clear_count"),
        )
        .where(SentenceLearningRecord.source_id == source_id)
        .where(SentenceLearningRecord.user_id == user_id)
    )
    row = result.first()

    studied = row.total if row and row.total else 0
    clear = int(row.clear_count) if row and row.clear_count else 0

    # Get last studied index to determine current position
    last_result = await db.execute(
        select(SentenceLearningRecord.sentence_index)
        .where(SentenceLearningRecord.source_id == source_id)
        .where(SentenceLearningRecord.user_id == user_id)
        .order_by(SentenceLearningRecord.sentence_index.desc())
        .limit(1)
    )
    last_row = last_result.first()
    current_index = (last_row.sentence_index + 1) if last_row else 0

    return StudyProgressResponse(
        source_id=source_id,
        studied_count=studied,
        clear_count=clear,
        unclear_count=studied - clear,
        current_index=current_index,
    )


@router.get(
    "/{source_id:path}/study-highlights", response_model=StudyHighlightsResponse
)
async def get_study_highlights(
    source_id: str,
    total_sentences: int = 0,  # Total sentences in the article (from frontend)
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Get all words/phrases looked up during study of an article.

    Used for the 'COMPLETED' view to highlight all looked-up items in the full article.
    """
    # Fetch all learning records for this article
    result = await db.execute(
        select(SentenceLearningRecord)
        .where(SentenceLearningRecord.source_id == source_id)
        .where(SentenceLearningRecord.user_id == user_id)
        .order_by(SentenceLearningRecord.sentence_index)
    )
    records = result.scalars().all()

    # Aggregate all word/phrase clicks and collect unclear sentences
    all_word_clicks = set()
    all_phrase_clicks = set()
    unclear_sentences = []
    clear_count = 0

    for record in records:
        if record.word_clicks:
            all_word_clicks.update(record.word_clicks)
        if record.phrase_clicks:
            all_phrase_clicks.update(record.phrase_clicks)
        if record.initial_response == "clear":
            clear_count += 1
        else:
            # Record is unclear - collect info for highlighting
            # Determine max_simplify_stage from interaction_log if available
            max_stage = 0
            if record.interaction_log:
                for event in record.interaction_log:
                    if event.get("action") == "simplify_stage":
                        stage = event.get("stage", 0)
                        if stage > max_stage:
                            max_stage = stage
            unclear_sentences.append(
                UnclearSentenceInfo(
                    sentence_index=record.sentence_index,
                    unclear_choice=record.unclear_choice,
                    max_simplify_stage=max_stage,
                )
            )

    studied_count = len(records)
    # Determine if complete: all sentences studied (based on total_sentences from frontend)
    is_complete = studied_count >= total_sentences > 0

    return StudyHighlightsResponse(
        source_id=source_id,
        word_clicks=list(all_word_clicks),
        phrase_clicks=list(all_phrase_clicks),
        unclear_sentences=unclear_sentences,
        studied_count=studied_count,
        clear_count=clear_count,
        is_complete=is_complete,
    )


@router.post("/record")
async def record_learning(
    req: RecordRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Record a sentence learning result."""
    result = await sentence_study_recording_service.record_learning_command(
        db=db,
        user_id=user_id,
        req=req,
        diagnosis_service=sentence_study_service,
    )
    return result


@router.post("/simplify")
async def simplify_sentence(
    req: SimplifyRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Generate simplified version of a sentence using streaming LLM."""
    _ = user_id

    async def generate():
        async for chunk_json in sentence_study_service.stream_simplification(
            sentence=req.sentence,
            simplify_type=req.simplify_type,
            workflow=req.workflow,
            stage=req.stage,
            learning_language=req.learning_language,
            explanation_locale=req.explanation_locale,
            prev_sentence=req.prev_sentence,
            next_sentence=req.next_sentence,
        ):
            yield f"data: {chunk_json}\n\n"

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/explain-word")
async def explain_word_in_context(
    req: ExplainWordRequest,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """Stream LLM explanation of a word in its sentence context."""
    _ = user_id
    text_to_explain = req.text or req.word
    if not text_to_explain:
        raise ApplicationError(
            code="WORD_EXPLANATION_TARGET_REQUIRED",
            status_code=400,
            safe_message="A word or phrase is required for explanation.",
        )

    identity = sentence_study_service.build_explanation_cache_identity(
        text=text_to_explain,
        sentence=req.sentence,
        style=req.style,
        learning_language=req.learning_language,
        explanation_locale=req.explanation_locale,
        prev_sentence=req.prev_sentence,
        next_sentence=req.next_sentence,
        lookup_origin=req.lookup_origin,
    )
    cached = sentence_study_service.get_explanation_from_memory(identity.cache_key)
    if cached is None:
        async with open_async_session(session_factory) as db:
            cached = await sentence_study_service.load_explanation_from_db(
                db, identity.cache_key
            )

    async def persist_complete(
        completed_identity: ExplanationCacheIdentity,
        explanation: str,
    ) -> str:
        async with open_async_session(session_factory) as db:
            return await sentence_study_service.persist_explanation_to_db(
                db=db,
                cache_key=completed_identity.cache_key,
                text=text_to_explain,
                sentence=req.sentence,
                style=completed_identity.style,
                model_signature=completed_identity.model_signature,
                prompt_version=completed_identity.prompt_version,
                explanation=explanation,
            )

    async def generate():
        async for chunk in sentence_study_service.stream_word_explanation(
            text=text_to_explain,
            sentence=req.sentence,
            style=req.style,
            learning_language=req.learning_language,
            explanation_locale=req.explanation_locale,
            prev_sentence=req.prev_sentence,
            next_sentence=req.next_sentence,
            lookup_origin=req.lookup_origin,
            identity=identity,
            cached_explanation=cached,
            persist_complete=persist_complete,
        ):
            yield f"data: {chunk}\n\n"

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/explain-word-sync")
async def explain_word_sync(
    req: ExplainWordRequest,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """
    Non-streaming version for React Native mobile app.
    Returns complete JSON response with explanation.
    """
    _ = user_id

    text_to_explain = req.text or req.word
    if not text_to_explain:
        raise ApplicationError(
            code="WORD_EXPLANATION_TARGET_REQUIRED",
            status_code=400,
            safe_message="A word or phrase is required for explanation.",
        )

    identity = sentence_study_service.build_explanation_cache_identity(
        text=text_to_explain,
        sentence=req.sentence,
        style=req.style,
        learning_language=req.learning_language,
        explanation_locale=req.explanation_locale,
        prev_sentence=req.prev_sentence,
        next_sentence=req.next_sentence,
        lookup_origin=req.lookup_origin,
    )
    cached = sentence_study_service.get_explanation_from_memory(identity.cache_key)
    if cached is None:
        async with open_async_session(session_factory) as db:
            cached = await sentence_study_service.load_explanation_from_db(
                db, identity.cache_key
            )

    async def persist_complete(
        completed_identity: ExplanationCacheIdentity,
        explanation: str,
    ) -> str:
        async with open_async_session(session_factory) as db:
            return await sentence_study_service.persist_explanation_to_db(
                db=db,
                cache_key=completed_identity.cache_key,
                text=text_to_explain,
                sentence=req.sentence,
                style=completed_identity.style,
                model_signature=completed_identity.model_signature,
                prompt_version=completed_identity.prompt_version,
                explanation=explanation,
            )

    try:
        explanation = await sentence_study_service.explain_word_sync(
            text=text_to_explain,
            sentence=req.sentence,
            style=req.style,
            learning_language=req.learning_language,
            explanation_locale=req.explanation_locale,
            prev_sentence=req.prev_sentence,
            next_sentence=req.next_sentence,
            lookup_origin=req.lookup_origin,
            identity=identity,
            cached_explanation=cached,
            persist_complete=persist_complete,
        )

        logger.info(
            f"[explain-word-sync] success, explanation length={len(explanation)}"
        )

        return {
            "type": "complete",
            "content": explanation,
        }
    except Exception as exc:
        logger.error(
            "[explain-word-sync] error_type=%s",
            type(exc).__name__,
        )
        raise ApplicationError(
            code="WORD_EXPLANATION_GENERATION_FAILED",
            status_code=500,
            safe_message="The explanation could not be generated. Try again later.",
            retryable=True,
        ) from exc


# ============================================================
# Collocation Detection
# ============================================================


@router.post("/detect-collocations", response_model=DetectCollocationsResponse)
async def detect_collocations(
    req: DetectCollocationsRequest,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """Detect common collocations/phrases in a sentence using LLM."""
    _ = user_id
    try:
        collocations = await _get_or_detect_collocations_bounded(
            req.sentence,
            session_factory,
        )
    except (CollocationOverloadedError, CollocationGenerationError) as exc:
        raise _collocation_application_error(exc, batch_size=1) from exc
    # Convert dict to CollocationItem for type safety
    return DetectCollocationsResponse(
        collocations=[CollocationItem(**c) for c in collocations]
    )


@router.post("/prefetch-collocations")
async def prefetch_collocations(
    req: PrefetchCollocationsRequest,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """Background prefetch collocations for upcoming sentences (lookahead)."""
    _ = user_id
    capped_sentences = req.sentences[:5]
    dropped = max(0, len(req.sentences) - len(capped_sentences))
    seen_keys = set()
    sentences_to_prefetch: List[str] = []

    for sentence in capped_sentences:
        if not sentence or not sentence.strip():
            dropped += 1
            continue

        cache_key = _collocation_cache_key(sentence)
        if (
            cache_key in seen_keys
            or cache_key in collocation_detection_coordinator.in_flight_keys
        ):
            dropped += 1
            continue

        seen_keys.add(cache_key)
        sentences_to_prefetch.append(sentence)

    started = False
    if sentences_to_prefetch:
        started = _start_prefetch_batch(
            sentences_to_prefetch,
            _resolve_session_factory(session_factory),
        )
        if not started:
            dropped += len(sentences_to_prefetch)

    return {
        "status": "prefetching",
        "count": len(sentences_to_prefetch) if started else 0,
        "dropped": dropped,
    }


@router.post(
    "/detect-collocations-batch", response_model=DetectCollocationsBatchResponse
)
async def detect_collocations_batch(
    req: DetectCollocationsBatchRequest,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """
    Detect collocations for multiple sentences at once (max 10).
    Useful for batch loading when scrolling through content.
    Backend has 3-layer cache (Memory -> DB -> LLM), so cached sentences return instantly.
    """
    _ = user_id

    if len(req.sentences) > 10:
        raise HTTPException(
            status_code=400,
            detail="detect-collocations-batch accepts max 10 sentences",
        )

    sentences = req.sentences

    resolved_session_factory = _resolve_session_factory(session_factory)

    async def detect_one(sentence: str):
        try:
            collocations = await _get_or_detect_collocations_bounded(
                sentence,
                resolved_session_factory,
            )
            return sentence, [CollocationItem(**c) for c in collocations], None
        except CollocationGenerationError as exc:
            failure = _collocation_batch_failure(exc)
            report_exception(
                logger,
                "collocation.batch_sentence.failed",
                exc,
                fields={
                    **exc.diagnostic_fields,
                    "sentence_hash": fingerprint_text(sentence),
                    "batch_size": len(sentences),
                    "error_code": failure.code,
                },
            )
            if not req.allow_partial_results:
                raise
            return sentence, None, failure

    # Run foreground detections in parallel; actual detection work is bounded and
    # duplicate sentences share the same in-flight task.
    tasks = [asyncio.create_task(detect_one(sentence)) for sentence in sentences]
    try:
        outcomes = await asyncio.gather(*tasks)
    except (CollocationOverloadedError, CollocationGenerationError) as exc:
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise _collocation_application_error(
            exc,
            batch_size=len(sentences),
        ) from exc
    except BaseException:
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise

    results: Dict[str, List[CollocationItem]] = {}
    failures: Dict[str, CollocationBatchFailure] = {}
    for sentence, collocations, failure in outcomes:
        if failure is not None:
            failures[sentence] = failure
        elif collocations is not None:
            results[sentence] = collocations

    return DetectCollocationsBatchResponse(results=results, failures=failures)


@router.get("/profile", response_model=ProfileResponse)
async def get_user_profile(
    user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)
):
    # 1. Get study stats from SentenceLearningRecord
    stats_result = await db.execute(
        select(
            func.count(SentenceLearningRecord.id).label("total"),
            func.sum(
                case((SentenceLearningRecord.initial_response == "clear", 1), else_=0)
            ).label("clear"),
            func.sum(
                case(
                    (SentenceLearningRecord.diagnosed_gap_type == "vocabulary", 1),
                    else_=0,
                )
            ).label("vocab"),
            func.sum(
                case(
                    (SentenceLearningRecord.diagnosed_gap_type == "structure", 1),
                    else_=0,
                )
            ).label("grammar"),
            func.sum(
                case(
                    (SentenceLearningRecord.diagnosed_gap_type == "meaning", 1), else_=0
                )
            ).label("meaning"),
            func.sum(
                case(
                    (SentenceLearningRecord.diagnosed_gap_type == "collocation", 1),
                    else_=0,
                )
            ).label("collocation"),
        ).where(SentenceLearningRecord.user_id == user_id)
    )
    stats = stats_result.one()
    total = stats.total or 0
    clear = stats.clear or 0
    unclear = total - clear

    # 2. Generate insights from factual diagnosis patterns
    profile_result = await db.execute(
        select(UserComprehensionProfile).where(
            UserComprehensionProfile.user_id == user_id
        )
    )
    profile = profile_result.scalar_one_or_none()

    insights = []
    if profile and profile.common_grammar_gaps:
        pattern_translations = {
            "slow_reading": "阅读速度较慢，建议多练习限时阅读",
            "phrase_lookup": "固定搭配是弱项，建议专项练习 collocations",
            "multi_word_query": "多词表达查询频繁，注意积累短语",
            "deep_dive_needed": "需要深入解释才能理解，语境理解能力待提升",
            "long_sentence_struggle": "长句理解困难，建议练习句子结构拆解",
        }
        from collections import Counter

        counts = Counter(profile.common_grammar_gaps)
        for pattern, count in counts.most_common(3):
            if pattern in pattern_translations and count >= 2:
                insights.append(pattern_translations[pattern])

    # 3. Generate a recommendation from sentence-level facts only
    recommendation = None
    if total == 0:
        recommendation = "开始你的第一次句子学习之旅"
    elif unclear > clear:
        recommendation = "多练习! 试试选择较简单的文章开始"
    elif stats.collocation and stats.collocation > stats.vocab:
        recommendation = "固定搭配是主要弱点，多关注短语积累"
    else:
        recommendation = "继续保持! 挑战更难的文章吧"

    return ProfileResponse(
        user_id=user_id,
        total_sentences_studied=total,
        clear_count=clear,
        unclear_count=unclear,
        clear_rate=round(clear / max(total, 1), 2),
        vocab_gap_count=stats.vocab or 0,
        grammar_gap_count=stats.grammar or 0,
        meaning_gap_count=stats.meaning or 0,
        collocation_gap_count=stats.collocation or 0,
        insights=insights,
        recommendation=recommendation,
    )
