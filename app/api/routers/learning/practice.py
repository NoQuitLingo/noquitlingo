from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.core.language_schemas import (
    LearningLanguage,
    resolve_explanation_locale,
    resolve_feedback_mode,
    resolve_learning_language,
)
from app.models.learning.practice_schemas import (
    PracticeAIFeedback,
    PracticeAIOutputRequest,
    PracticeCompleteRequest,
    PracticeContextRead,
    PracticeContextSection,
    PracticeDayRead,
    PracticeDaysResponse,
    PracticeFeedbackRequest,
    PracticeMemoryRead,
    PracticeRecommendation,
    PracticeRecommendRequest,
    PracticeRecommendResponse,
    PracticeSessionRead,
    PracticeSettingsRead,
    PracticeSettingsUpdate,
    PracticeStepCreate,
    PracticeStepRead,
    PracticeTodayResponse,
    PracticeTurnRequest,
    PracticeTurnResponse,
    normalize_suggested_review_points,
)
from app.services.core.preferences_service import preferences_service
from app.services.learning.practice_ai_service import practice_ai_service
from app.services.learning.practice_service import practice_service

router = APIRouter(prefix="/api/practice", tags=["practice"])


def _settings_to_read(settings: Any) -> PracticeSettingsRead:
    return PracticeSettingsRead(
        user_id=settings.user_id,
        feedback_mode=settings.feedback_mode,
        difficulty_preference=settings.difficulty_preference,
        reflection_prompt_enabled=settings.reflection_prompt_enabled,
        skeleton_hints_enabled=settings.skeleton_hints_enabled,
    )


def _step_to_read(step: Any) -> PracticeStepRead:
    return PracticeStepRead(
        id=step.id,
        step_order=step.step_order,
        step_type=step.step_type,
        prompt=step.prompt,
        user_input=step.user_input,
        ai_response=step.ai_response or {},
        feedback_mode=step.feedback_mode,
        metadata=step.metadata_json or {},
        created_at=step.created_at,
    )


def _session_to_read(
    session: Any, steps: list[Any] | None = None
) -> PracticeSessionRead:
    return PracticeSessionRead(
        learning_language=session.learning_language,
        id=session.id,
        day_id=session.day_id,
        origin=session.origin,
        status=session.status,
        source_session_id=getattr(session, "source_session_id", None),
        title=session.title,
        ai_recommended_goal=session.ai_recommended_goal,
        difficulty=session.difficulty,
        context_snapshot=session.context_snapshot or {},
        summary=session.summary,
        suggested_review_points=normalize_suggested_review_points(
            session.suggested_review_points
        ),
        user_feedback=session.user_feedback or {},
        started_at=session.started_at,
        completed_at=session.completed_at,
        steps=[_step_to_read(step) for step in steps or []],
    )


def _session_has_written_sentence(steps: list[Any]) -> bool:
    return any(
        step.step_type in {"user_output", "revision", "user_message"}
        and bool((step.user_input or "").strip())
        for step in steps
    )


def _find_step(steps: list[Any], step_type: str) -> Any | None:
    return next((step for step in steps if step.step_type == step_type), None)


def _feedback_from_step(step: Any) -> PracticeAIFeedback:
    response = step.ai_response if isinstance(step.ai_response, dict) else {}
    candidates = response.get("suggested_memory_candidates")
    return PracticeAIFeedback(
        positive_note=str(response.get("positive_note") or "You made a clear attempt."),
        one_priority_fix=str(response.get("one_priority_fix") or ""),
        natural_version=str(response.get("natural_version") or ""),
        revision_prompt=str(response.get("revision_prompt") or "Rewrite it once."),
        optional_deep_dive=(
            response.get("optional_deep_dive")
            if isinstance(response.get("optional_deep_dive"), str)
            else None
        ),
        suggested_memory_candidates=candidates if isinstance(candidates, list) else [],
    )


def _coerce_str(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _assistant_text_from_step(step: Any) -> str:
    response = step.ai_response if isinstance(step.ai_response, dict) else {}
    if step.step_type == "task":
        why = _coerce_str(response.get("why_this_task"))
        prompt = _coerce_str(response.get("starter_prompt")) or _coerce_str(step.prompt)
        return "\n\n".join(part for part in [why, prompt] if part)
    if step.step_type == "ai_feedback":
        parts = [
            _coerce_str(response.get("positive_note")),
            _coerce_str(response.get("one_priority_fix")),
            _coerce_str(response.get("natural_version")),
            _coerce_str(response.get("revision_prompt")),
        ]
        return "\n".join(part for part in parts if part)
    if step.step_type == "assistant_message":
        return _coerce_str(response.get("assistant_message")) or _coerce_str(
            step.prompt
        )
    if step.step_type == "summary":
        return _coerce_str(response.get("session_summary")) or _coerce_str(step.prompt)
    return _coerce_str(step.prompt)


def _source_session_context_items(source_session: dict[str, Any]) -> list[str]:
    steps = (
        source_session.get("steps")
        if isinstance(source_session.get("steps"), list)
        else []
    )
    items: list[str] = []
    title = _coerce_str(source_session.get("ai_recommended_goal")) or _coerce_str(
        source_session.get("title")
    )
    if title:
        items.append(f"Source goal: {title}")
    for step in steps:
        if not isinstance(step, dict):
            continue
        step_type = _coerce_str(step.get("step_type"))
        user_input = _coerce_str(step.get("user_input"))
        ai_response = (
            step.get("ai_response") if isinstance(step.get("ai_response"), dict) else {}
        )
        if step_type in {"revision", "user_output", "user_message"} and user_input:
            items.append(f"Previous user language: {user_input}")
            break
        feedback = _coerce_str(ai_response.get("one_priority_fix")) or _coerce_str(
            ai_response.get("positive_note")
        )
        if feedback:
            items.append(f"Previous feedback: {feedback}")
    return items[:4]


async def _visible_context_for_session(
    db: AsyncSession,
    *,
    user_id: str,
    session: Any,
    steps: list[Any],
) -> PracticeContextRead:
    context = (
        session.context_snapshot if isinstance(session.context_snapshot, dict) else {}
    )
    sections: list[PracticeContextSection] = []
    task_step = _find_step(steps, "task")
    task_response = (
        task_step.ai_response
        if task_step and isinstance(task_step.ai_response, dict)
        else {}
    )
    recommendation_items = [
        item
        for item in [
            _coerce_str(task_response.get("goal"))
            or _coerce_str(session.ai_recommended_goal),
            _coerce_str(task_response.get("why_this_task")),
            _coerce_str(task_response.get("starter_prompt"))
            or _coerce_str(getattr(task_step, "prompt", None)),
        ]
        if item
    ]
    if recommendation_items:
        sections.append(
            PracticeContextSection(
                title="Current recommendation", items=recommendation_items
            )
        )

    settings = (
        context.get("settings") if isinstance(context.get("settings"), dict) else {}
    )
    settings_items = [
        item
        for item in [
            f"Feedback mode: {settings.get('feedback_mode')}",
            f"Difficulty preference: {settings.get('difficulty_preference')}",
        ]
        if item and not item.endswith("None")
    ]
    if settings_items:
        sections.append(
            PracticeContextSection(title="Practice settings", items=settings_items)
        )

    memories = await practice_service.list_active_memories(
        db, user_id=user_id, learning_language=session.learning_language, limit=8
    )
    memory_items = [memory.content for memory in memories if memory.content]
    if memory_items:
        sections.append(
            PracticeContextSection(title="Active memories", items=memory_items)
        )

    source_session = context.get("source_session")
    if isinstance(source_session, dict):
        source_items = _source_session_context_items(source_session)
        if source_items:
            sections.append(
                PracticeContextSection(title="Source context", items=source_items)
            )

    recent_items: list[str] = []
    for step in steps[-8:]:
        if step.step_type in {"user_message", "user_output", "revision"}:
            text = _coerce_str(step.user_input)
            if text:
                recent_items.append(f"User: {text}")
        elif step.step_type in {"assistant_message", "ai_feedback", "summary"}:
            text = _assistant_text_from_step(step)
            if text:
                recent_items.append(f"Coach: {text}")
    if recent_items:
        sections.append(
            PracticeContextSection(title="Recent conversation", items=recent_items)
        )

    summary = (
        _coerce_str(session.summary)
        or _coerce_str(session.ai_recommended_goal)
        or _coerce_str(session.title)
        or "AI is using your current practice session, settings, active memories, and recent turns."
    )
    return PracticeContextRead(
        session_id=session.id, summary=summary, sections=sections
    )


def _ensure_active_session(session: Any) -> None:
    if session.status != "active":
        raise HTTPException(status_code=409, detail="practice session is not active")


def _recommendation_from_session(
    session: Any, steps: list[Any]
) -> PracticeRecommendation:
    task_step = next((step for step in steps if step.step_type == "task"), None)
    ai_response = (
        task_step.ai_response
        if task_step and isinstance(task_step.ai_response, dict)
        else {}
    )
    return PracticeRecommendation(
        goal=str(
            ai_response.get("goal")
            or session.ai_recommended_goal
            or session.title
            or "Continue from the saved sentence"
        ),
        why_this_task=str(
            ai_response.get("why_this_task") or "It builds on your last sentence."
        ),
        starter_prompt=str(
            ai_response.get("starter_prompt")
            or getattr(task_step, "prompt", None)
            or "Write one sentence from the saved context."
        ),
        expected_user_action=str(
            ai_response.get("expected_user_action")
            or "Write one sentence in the practice language."
        ),
        difficulty=str(ai_response.get("difficulty") or session.difficulty or "core"),
        feedback_style=str(ai_response.get("feedback_style") or "light"),
        next_step_policy=str(
            ai_response.get("next_step_policy") or "minimum_then_optional"
        ),
    )


def _day_to_read(
    day: Any,
    sessions: list[Any] | None = None,
    session_steps: dict[int, list[Any]] | None = None,
) -> PracticeDayRead:
    session_steps = session_steps or {}
    return PracticeDayRead(
        learning_language=day.learning_language,
        id=day.id,
        local_date=day.local_date,
        timezone=day.timezone,
        status=day.status,
        daily_summary=day.daily_summary,
        daily_memory_summary=day.daily_memory_summary,
        session_count=len(sessions) if sessions is not None else day.session_count or 0,
        total_minutes=day.total_minutes or 0,
        sessions=[
            _session_to_read(session, session_steps.get(session.id, []))
            for session in sessions or []
        ],
    )


def _memory_to_read(memory: Any) -> PracticeMemoryRead:
    return PracticeMemoryRead(
        learning_language=memory.learning_language,
        id=memory.id,
        kind=memory.kind,
        content=memory.content,
        evidence_session_ids=memory.evidence_session_ids or [],
        confidence=memory.confidence,
        status=memory.status,
        updated_at=memory.updated_at,
    )


def _request_to_context(payload: PracticeRecommendRequest) -> dict[str, Any]:
    context: dict[str, Any] = {}
    for key, value in payload.model_dump(mode="json").items():
        if isinstance(value, str):
            value = value.strip()
            if value:
                context[key] = value
        elif value is not None:
            context[key] = value
    return context


def _compact_source_session_payload(session: Any, steps: list[Any]) -> dict[str, Any]:
    payload = _session_to_read(session, steps).model_dump(mode="json")
    context_snapshot = payload.get("context_snapshot")
    request = (
        context_snapshot.get("request")
        if isinstance(context_snapshot, dict)
        and isinstance(context_snapshot.get("request"), dict)
        else {}
    )
    payload["context_snapshot"] = {"request": request} if request else {}
    return payload


async def _practice_language(
    db: AsyncSession, user_id: str, requested: LearningLanguage | None
) -> LearningLanguage:
    if requested is not None:
        return requested
    preferences = await preferences_service.read(db, user_id)
    return resolve_learning_language(preferences.preferences.get("learningLanguage"))


async def _build_context(
    db: AsyncSession,
    *,
    user_id: str,
    request: PracticeRecommendRequest,
    source_session: Any | None,
):
    if source_session is not None:
        policy = _session_language_policy(source_session)
        language = source_session.learning_language
        if (
            request.learning_language is not None
            and request.learning_language != language
        ):
            raise HTTPException(409, "practice_language_conflict")
    else:
        preferences = await preferences_service.read(db, user_id)
        language = request.learning_language or resolve_learning_language(
            preferences.preferences.get("learningLanguage")
        )
    day = await practice_service.get_or_create_day(
        db, user_id, request.timezone, learning_language=language
    )
    settings = await practice_service.get_or_create_settings(db, user_id)
    settings_snapshot = _settings_to_read(settings).model_dump(mode="json")
    if source_session is None:
        policy = {
            "learning_language": language,
            "explanation_locale": resolve_explanation_locale(
                preferences.preferences.get("explanationLocale")
            ),
            "feedback_mode": resolve_feedback_mode(settings.feedback_mode),
        }
    else:
        settings_snapshot["feedback_mode"] = policy["feedback_mode"]
    memories = await practice_service.list_active_memories(
        db, user_id=user_id, learning_language=language
    )
    context: dict[str, Any] = {
        "request": _request_to_context(request),
        "language_policy": policy,
        "settings": settings_snapshot,
        "day": _day_to_read(day).model_dump(mode="json"),
        "memories": [
            {
                "kind": memory.kind,
                "content": memory.content,
                "confidence": memory.confidence,
            }
            for memory in memories
        ],
    }
    if source_session is not None:
        source_steps = await practice_service.list_steps_for_session(
            db, user_id=user_id, session_id=source_session.id
        )
        context["source_session"] = _compact_source_session_payload(
            source_session, source_steps
        )
    return day, context


def _session_language_policy(session: Any) -> dict[str, str]:
    snapshot = (
        session.context_snapshot if isinstance(session.context_snapshot, dict) else {}
    )
    policy = (
        snapshot.get("language_policy")
        if isinstance(snapshot.get("language_policy"), dict)
        else {}
    )
    settings = (
        snapshot.get("settings") if isinstance(snapshot.get("settings"), dict) else {}
    )
    language = session.learning_language
    if policy.get("learning_language", language) != language:
        raise HTTPException(409, "practice_language_conflict")
    try:
        resolved = resolve_learning_language(language)
    except ValueError:
        raise HTTPException(422, "learning_language_unsupported") from None
    return {
        "learning_language": resolved,
        "explanation_locale": resolve_explanation_locale(
            policy.get("explanation_locale")
        ),
        "feedback_mode": resolve_feedback_mode(
            policy.get("feedback_mode") or settings.get("feedback_mode")
        ),
    }


async def _session_or_404(
    db: AsyncSession,
    *,
    user_id: str,
    session_id: int,
):
    session = await practice_service.get_session(
        db, user_id=user_id, session_id=session_id
    )
    if not session:
        raise HTTPException(status_code=404, detail="practice session not found")
    _session_language_policy(session)
    return session


async def _existing_continuation_response(
    db: AsyncSession,
    *,
    user_id: str,
    existing: Any,
    learning_language: LearningLanguage,
) -> PracticeRecommendResponse:
    if existing.learning_language != learning_language:
        raise HTTPException(409, "practice_language_conflict")
    _session_language_policy(existing)
    day = await practice_service.get_day(db, user_id=user_id, day_id=existing.day_id)
    if not day:
        raise HTTPException(status_code=404, detail="practice day not found")
    steps = await practice_service.list_steps_for_session(
        db, user_id=user_id, session_id=existing.id
    )
    return PracticeRecommendResponse(
        day=_day_to_read(day),
        session=_session_to_read(existing, steps),
        recommendation=_recommendation_from_session(existing, steps),
    )


@router.get("/today", response_model=PracticeTodayResponse)
async def get_today(
    learning_language: LearningLanguage | None = None,
    timezone: str = Query(default="UTC"),
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> PracticeTodayResponse:
    language = await _practice_language(db, current_user_id, learning_language)
    day = await practice_service.get_or_create_day(
        db, current_user_id, timezone, learning_language=language
    )
    settings = await practice_service.get_or_create_settings(db, current_user_id)
    sessions = await practice_service.list_sessions_for_day(
        db, user_id=current_user_id, day_id=day.id
    )
    active = next((session for session in sessions if session.status == "active"), None)
    active_steps = []
    if active:
        active_steps = await practice_service.list_steps_for_session(
            db, user_id=current_user_id, session_id=active.id
        )
    return PracticeTodayResponse(
        day=_day_to_read(day),
        settings=_settings_to_read(settings),
        active_session=_session_to_read(active, active_steps) if active else None,
    )


@router.post("/sessions/recommend", response_model=PracticeRecommendResponse)
async def recommend_session(
    payload: PracticeRecommendRequest,
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> PracticeRecommendResponse:
    source = None
    if payload.source_session_id is not None:
        source = await _session_or_404(
            db, user_id=current_user_id, session_id=payload.source_session_id
        )
    day, context = await _build_context(
        db, user_id=current_user_id, request=payload, source_session=source
    )
    recommendation = await practice_ai_service.recommend_task(
        request=payload,
        context=context,
    )
    session = await practice_service.create_session(
        db,
        user_id=current_user_id,
        day=day,
        origin="today_card" if payload.quick_action else "practice_page",
        source_session_id=payload.source_session_id,
        title=recommendation.goal,
        recommendation=recommendation.model_dump(mode="json"),
        context_snapshot=context,
    )
    steps = await practice_service.list_steps_for_session(
        db, user_id=current_user_id, session_id=session.id
    )
    return PracticeRecommendResponse(
        day=_day_to_read(day),
        session=_session_to_read(session, steps),
        recommendation=recommendation,
    )


@router.get("/days", response_model=PracticeDaysResponse)
async def list_days(
    learning_language: LearningLanguage | None = None,
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    q: str | None = Query(default=None),
    filter: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> PracticeDaysResponse:
    del q, filter
    language = await _practice_language(db, current_user_id, learning_language)
    days = await practice_service.list_days(
        db,
        user_id=current_user_id,
        learning_language=language,
        limit=limit,
        offset=offset,
    )
    total = await practice_service.count_days(
        db, user_id=current_user_id, learning_language=language
    )
    items = []
    for day in days:
        sessions = await practice_service.list_sessions_for_day(
            db, user_id=current_user_id, day_id=day.id
        )
        session_steps = {}
        visible_sessions = []
        for session in sessions:
            steps = await practice_service.list_steps_for_session(
                db, user_id=current_user_id, session_id=session.id
            )
            if not _session_has_written_sentence(steps):
                continue
            visible_sessions.append(session)
            session_steps[session.id] = steps
        if not visible_sessions:
            continue
        items.append(_day_to_read(day, visible_sessions, session_steps))
    return PracticeDaysResponse(items=items, total=total, limit=limit, offset=offset)


@router.get("/days/{day_id}", response_model=PracticeDayRead)
async def get_day(
    day_id: int,
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> PracticeDayRead:
    day = await practice_service.get_day(db, user_id=current_user_id, day_id=day_id)
    if not day:
        raise HTTPException(status_code=404, detail="practice day not found")
    sessions = await practice_service.list_sessions_for_day(
        db, user_id=current_user_id, day_id=day.id
    )
    session_steps = {}
    visible_sessions = []
    for session in sessions:
        steps = await practice_service.list_steps_for_session(
            db, user_id=current_user_id, session_id=session.id
        )
        if not _session_has_written_sentence(steps):
            continue
        visible_sessions.append(session)
        session_steps[session.id] = steps
    return _day_to_read(day, visible_sessions, session_steps)


@router.get("/sessions/{session_id}", response_model=PracticeSessionRead)
async def get_session(
    session_id: int,
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> PracticeSessionRead:
    session = await _session_or_404(db, user_id=current_user_id, session_id=session_id)
    steps = await practice_service.list_steps_for_session(
        db, user_id=current_user_id, session_id=session_id
    )
    return _session_to_read(session, steps)


@router.get("/sessions/{session_id}/context", response_model=PracticeContextRead)
async def get_session_context(
    session_id: int,
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> PracticeContextRead:
    session = await _session_or_404(db, user_id=current_user_id, session_id=session_id)
    steps = await practice_service.list_steps_for_session(
        db, user_id=current_user_id, session_id=session_id
    )
    return await _visible_context_for_session(
        db, user_id=current_user_id, session=session, steps=steps
    )


@router.post("/sessions/{session_id}/turns", response_model=PracticeTurnResponse)
async def create_conversation_turn(
    session_id: int,
    payload: PracticeTurnRequest,
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> PracticeTurnResponse:
    session = await _session_or_404(db, user_id=current_user_id, session_id=session_id)
    if session.status == "abandoned":
        raise HTTPException(status_code=409, detail="practice session is abandoned")
    message = payload.message.strip()
    if not message:
        raise HTTPException(status_code=400, detail="message is required")

    await practice_service.append_step(
        db,
        user_id=current_user_id,
        session_id=session_id,
        payload=PracticeStepCreate(
            step_type="user_message",
            user_input=message,
            metadata={"client_intent": payload.client_intent}
            if payload.client_intent
            else {},
        ),
    )
    steps = await practice_service.list_steps_for_session(
        db, user_id=current_user_id, session_id=session_id
    )
    context = await _visible_context_for_session(
        db, user_id=current_user_id, session=session, steps=steps
    )
    session_payload = _session_to_read(session, steps).model_dump(mode="json")
    turn = await practice_ai_service.generate_conversation_turn(
        user_message=message,
        client_intent=payload.client_intent,
        session_context={
            "language_policy": _session_language_policy(session),
            "session": session_payload,
            "visible_context": context.model_dump(mode="json"),
        },
    )
    if turn.session_summary:
        session.summary = turn.session_summary
    assistant_step = await practice_service.append_step(
        db,
        user_id=current_user_id,
        session_id=session_id,
        payload=PracticeStepCreate(
            step_type="assistant_message",
            prompt=turn.assistant_message,
            ai_response=turn.model_dump(mode="json"),
            feedback_mode="conversation",
            metadata={
                "next_action": turn.next_action,
                "context_used": turn.context_used,
                "loop_state": turn.loop_state,
            },
        ),
    )
    if turn.suggested_memory_candidates:
        await practice_service.save_memory_candidates(
            db,
            user_id=current_user_id,
            session_id=session_id,
            learning_language=session.learning_language,
            candidates=turn.suggested_memory_candidates,
        )
    steps = await practice_service.list_steps_for_session(
        db, user_id=current_user_id, session_id=session_id
    )
    context = await _visible_context_for_session(
        db, user_id=current_user_id, session=session, steps=steps
    )
    return PracticeTurnResponse(
        session=_session_to_read(session, steps),
        assistant_step=_step_to_read(assistant_step),
        context=context,
        turn=turn,
    )


@router.post("/sessions/{session_id}/steps", response_model=PracticeStepRead)
async def append_step(
    session_id: int,
    payload: PracticeStepCreate,
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> PracticeStepRead:
    session = await _session_or_404(db, user_id=current_user_id, session_id=session_id)
    steps = await practice_service.list_steps_for_session(
        db, user_id=current_user_id, session_id=session_id
    )
    existing = _find_step(steps, payload.step_type)
    if existing and payload.step_type in {"user_output", "revision"}:
        existing_input = (existing.user_input or "").strip()
        requested_input = (payload.user_input or "").strip()
        if requested_input and requested_input != existing_input:
            raise HTTPException(
                status_code=409,
                detail=f"{payload.step_type} already exists",
            )
        return _step_to_read(existing)
    _ensure_active_session(session)
    step = await practice_service.append_step(
        db,
        user_id=current_user_id,
        session_id=session_id,
        payload=payload,
    )
    return _step_to_read(step)


@router.post("/sessions/{session_id}/ai-feedback", response_model=PracticeAIFeedback)
async def create_ai_feedback(
    session_id: int,
    payload: PracticeAIOutputRequest,
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> PracticeAIFeedback:
    session = await _session_or_404(db, user_id=current_user_id, session_id=session_id)
    if not payload.user_input.strip():
        raise HTTPException(status_code=400, detail="user_input is required")
    steps = await practice_service.list_steps_for_session(
        db, user_id=current_user_id, session_id=session_id
    )
    existing_feedback = _find_step(steps, "ai_feedback")
    if existing_feedback:
        return _feedback_from_step(existing_feedback)
    _ensure_active_session(session)
    existing_output = _find_step(steps, "user_output")
    user_input = payload.user_input.strip()
    if existing_output:
        saved_input = (existing_output.user_input or "").strip()
        if saved_input and saved_input != user_input:
            raise HTTPException(status_code=409, detail="user_output already exists")
        user_input = saved_input or user_input
    else:
        await practice_service.append_step(
            db,
            user_id=current_user_id,
            session_id=session_id,
            payload=PracticeStepCreate(
                step_type="user_output",
                prompt=payload.prompt,
                user_input=user_input,
            ),
        )
        steps = await practice_service.list_steps_for_session(
            db, user_id=current_user_id, session_id=session_id
        )
    context = {
        "language_policy": _session_language_policy(session),
        "session": _session_to_read(session, steps).model_dump(mode="json"),
    }
    feedback = await practice_ai_service.generate_feedback(
        user_input=user_input,
        prompt=payload.prompt,
        context=context,
    )
    await practice_service.append_step(
        db,
        user_id=current_user_id,
        session_id=session_id,
        payload=PracticeStepCreate(
            step_type="ai_feedback",
            ai_response=feedback.model_dump(mode="json"),
            feedback_mode="light",
        ),
    )
    return feedback


@router.post("/sessions/{session_id}/complete", response_model=PracticeSessionRead)
async def complete_session(
    session_id: int,
    payload: PracticeCompleteRequest,
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> PracticeSessionRead:
    session = await _session_or_404(db, user_id=current_user_id, session_id=session_id)
    steps = await practice_service.list_steps_for_session(
        db, user_id=current_user_id, session_id=session_id
    )
    if session.status == "completed":
        return _session_to_read(session, steps)
    _ensure_active_session(session)
    if not _find_step(steps, "revision"):
        raise HTTPException(status_code=400, detail="revision is required")
    context = {
        "language_policy": _session_language_policy(session),
        "session": _session_to_read(session, steps).model_dump(mode="json"),
    }
    summary = await practice_ai_service.complete_session_summary(context)
    session = await practice_service.complete_session(
        db,
        user_id=current_user_id,
        session=session,
        summary_payload=summary,
        user_feedback=payload.user_feedback.model_dump(mode="json"),
    )
    steps = await practice_service.list_steps_for_session(
        db, user_id=current_user_id, session_id=session.id
    )
    return _session_to_read(session, steps)


@router.post("/sessions/{session_id}/user-feedback", response_model=PracticeSessionRead)
async def save_user_feedback(
    session_id: int,
    payload: PracticeFeedbackRequest,
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> PracticeSessionRead:
    session = await practice_service.save_user_feedback(
        db,
        user_id=current_user_id,
        session_id=session_id,
        feedback=payload.model_dump(mode="json"),
    )
    if not session:
        raise HTTPException(status_code=404, detail="practice session not found")
    steps = await practice_service.list_steps_for_session(
        db, user_id=current_user_id, session_id=session.id
    )
    return _session_to_read(session, steps)


@router.post(
    "/sessions/{session_id}/continue", response_model=PracticeRecommendResponse
)
async def continue_session(
    session_id: int,
    payload: PracticeRecommendRequest | None = None,
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> PracticeRecommendResponse:
    source = await _session_or_404(db, user_id=current_user_id, session_id=session_id)
    language = source.learning_language
    if payload and (
        payload.source_session_id not in (None, session_id)
        or payload.learning_language not in (None, language)
    ):
        raise HTTPException(409, "practice_source_conflict")
    request = (payload or PracticeRecommendRequest()).model_copy(
        update={"source_session_id": session_id}
    )
    existing = await practice_service.find_active_continuation_for_source(
        db,
        user_id=current_user_id,
        source_session_id=session_id,
    )
    if existing:
        return await _existing_continuation_response(
            db, user_id=current_user_id, existing=existing, learning_language=language
        )
    day, context = await _build_context(
        db, user_id=current_user_id, request=request, source_session=source
    )
    recommendation = await practice_ai_service.recommend_task(
        request=request,
        context=context,
    )
    try:
        session = await practice_service.create_session(
            db,
            user_id=current_user_id,
            day=day,
            origin="continuation",
            source_session_id=session_id,
            title=recommendation.goal,
            recommendation=recommendation.model_dump(mode="json"),
            context_snapshot=context,
        )
    except IntegrityError:
        if hasattr(db, "rollback"):
            await db.rollback()
        existing = await practice_service.find_active_continuation_for_source(
            db,
            user_id=current_user_id,
            source_session_id=session_id,
        )
        if not existing:
            raise
        return await _existing_continuation_response(
            db, user_id=current_user_id, existing=existing, learning_language=language
        )
    steps = await practice_service.list_steps_for_session(
        db, user_id=current_user_id, session_id=session.id
    )
    return PracticeRecommendResponse(
        day=_day_to_read(day),
        session=_session_to_read(session, steps),
        recommendation=recommendation,
    )


@router.get("/memories", response_model=list[PracticeMemoryRead])
async def list_memories(
    learning_language: LearningLanguage | None = None,
    limit: int = Query(default=20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> list[PracticeMemoryRead]:
    language = await _practice_language(db, current_user_id, learning_language)
    memories = await practice_service.list_active_memories(
        db, user_id=current_user_id, learning_language=language, limit=limit
    )
    return [_memory_to_read(memory) for memory in memories]


@router.get("/settings", response_model=PracticeSettingsRead)
async def get_settings(
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> PracticeSettingsRead:
    settings = await practice_service.get_or_create_settings(db, current_user_id)
    return _settings_to_read(settings)


@router.put("/settings", response_model=PracticeSettingsRead)
async def update_settings(
    payload: PracticeSettingsUpdate,
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> PracticeSettingsRead:
    settings = await practice_service.update_settings(db, current_user_id, payload)
    return _settings_to_read(settings)
