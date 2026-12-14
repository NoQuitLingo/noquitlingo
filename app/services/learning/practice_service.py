from __future__ import annotations

from datetime import date, datetime
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import desc, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.db.upsert import with_for_update_if_supported
from app.models.core.language_schemas import LearningLanguage
from app.models.learning.learning_orm import (
    PracticeDay,
    PracticeMemory,
    PracticeSession,
    PracticeSettings,
    PracticeStep,
)
from app.models.learning.practice_schemas import (
    PracticeSettingsUpdate,
    PracticeStepCreate,
)


class PracticeService:
    def _written_day_ids_query(self, user_id: str, learning_language: LearningLanguage):
        return (
            select(PracticeSession.day_id)
            .join(PracticeStep, PracticeStep.session_id == PracticeSession.id)
            .where(
                PracticeSession.user_id == user_id,
                PracticeStep.user_id == user_id,
                PracticeSession.learning_language == learning_language,
                PracticeStep.step_type.in_(("user_output", "revision", "user_message")),
                PracticeStep.user_input.is_not(None),
                func.length(func.trim(PracticeStep.user_input)) > 0,
            )
            .distinct()
        )

    def resolve_local_day(
        self,
        timezone: str | None,
        now: datetime | None = None,
    ) -> tuple[date, str]:
        current = ensure_utc_datetime(now or utc_now()) or utc_now()
        requested = (timezone or "UTC").strip() or "UTC"
        try:
            zone = ZoneInfo(requested)
        except ZoneInfoNotFoundError:
            zone = ZoneInfo("UTC")
            requested = "UTC"
        return current.astimezone(zone).date(), requested

    def build_session_card_summary(self, session: Any) -> dict[str, Any]:
        original_output = None
        revised_output = None
        feedback_preview = None
        for step in getattr(session, "steps", []) or []:
            if step.step_type == "user_output" and not original_output:
                original_output = step.user_input
            elif step.step_type == "revision" and not revised_output:
                revised_output = step.user_input
            elif step.step_type == "ai_feedback" and not feedback_preview:
                response = step.ai_response or {}
                feedback_preview = response.get("one_priority_fix") or response.get(
                    "positive_note"
                )
        return {
            "original_output": original_output,
            "revised_output": revised_output,
            "feedback_preview": feedback_preview,
        }

    async def get_or_create_settings(
        self,
        db: AsyncSession,
        user_id: str,
    ) -> PracticeSettings:
        result = await db.execute(
            select(PracticeSettings).where(PracticeSettings.user_id == user_id)
        )
        settings = result.scalar_one_or_none()
        if settings:
            return settings
        settings = PracticeSettings(user_id=user_id)
        db.add(settings)
        try:
            await db.commit()
        except IntegrityError:
            await db.rollback()
            result = await db.execute(
                select(PracticeSettings).where(PracticeSettings.user_id == user_id)
            )
            settings = result.scalar_one_or_none()
            if settings:
                return settings
            raise
        await db.refresh(settings)
        return settings

    async def update_settings(
        self,
        db: AsyncSession,
        user_id: str,
        payload: PracticeSettingsUpdate,
    ) -> PracticeSettings:
        settings = await self.get_or_create_settings(db, user_id)
        updates = payload.model_dump(exclude_unset=True)
        for key, value in updates.items():
            setattr(settings, key, value)
        await db.commit()
        await db.refresh(settings)
        return settings

    async def get_or_create_day(
        self,
        db: AsyncSession,
        user_id: str,
        timezone: str | None,
        *,
        learning_language: LearningLanguage,
    ) -> PracticeDay:
        local_date, resolved_tz = self.resolve_local_day(timezone)
        result = await db.execute(
            select(PracticeDay).where(
                PracticeDay.user_id == user_id,
                PracticeDay.learning_language == learning_language,
                PracticeDay.local_date == local_date,
                PracticeDay.timezone == resolved_tz,
            )
        )
        day = result.scalar_one_or_none()
        if day:
            return day
        day = PracticeDay(
            user_id=user_id,
            learning_language=learning_language,
            local_date=local_date,
            timezone=resolved_tz,
        )
        db.add(day)
        try:
            await db.commit()
        except IntegrityError:
            await db.rollback()
            result = await db.execute(
                select(PracticeDay).where(
                    PracticeDay.user_id == user_id,
                    PracticeDay.learning_language == learning_language,
                    PracticeDay.local_date == local_date,
                    PracticeDay.timezone == resolved_tz,
                )
            )
            day = result.scalar_one_or_none()
            if day:
                return day
            raise
        await db.refresh(day)
        return day

    async def create_session(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        day: PracticeDay,
        origin: str,
        title: str | None,
        recommendation: dict[str, Any],
        context_snapshot: dict[str, Any],
        source_session_id: int | None = None,
    ) -> PracticeSession:
        session = PracticeSession(
            user_id=user_id,
            learning_language=day.learning_language,
            day_id=day.id,
            origin=origin,
            source_session_id=source_session_id,
            title=title,
            ai_recommended_goal=recommendation.get("goal"),
            difficulty=recommendation.get("difficulty"),
            context_snapshot=context_snapshot,
        )
        db.add(session)
        await db.flush()
        await self.append_step(
            db,
            user_id=user_id,
            session_id=session.id,
            payload=PracticeStepCreate(
                step_type="task",
                prompt=recommendation.get("starter_prompt"),
                ai_response=recommendation,
            ),
            commit=False,
        )
        day.session_count = (day.session_count or 0) + 1
        await db.commit()
        await db.refresh(session)
        return session

    async def append_step(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        session_id: int,
        payload: PracticeStepCreate,
        commit: bool = True,
    ) -> PracticeStep:
        session_lock_stmt = select(PracticeSession.id).where(
            PracticeSession.user_id == user_id,
            PracticeSession.id == session_id,
        )
        await db.execute(with_for_update_if_supported(session_lock_stmt, db))
        next_order_result = await db.execute(
            select(func.coalesce(func.max(PracticeStep.step_order), 0) + 1).where(
                PracticeStep.session_id == session_id,
                PracticeStep.user_id == user_id,
            )
        )
        next_order = int(next_order_result.scalar() or 1)
        step = PracticeStep(
            user_id=user_id,
            session_id=session_id,
            step_order=next_order,
            step_type=payload.step_type,
            prompt=payload.prompt,
            user_input=payload.user_input,
            ai_response=payload.ai_response,
            feedback_mode=payload.feedback_mode,
            metadata_json=payload.metadata,
        )
        db.add(step)
        if commit:
            await db.commit()
            await db.refresh(step)
        return step

    async def list_days(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        learning_language: LearningLanguage,
        limit: int,
        offset: int,
    ) -> list[PracticeDay]:
        written_day_ids = self._written_day_ids_query(user_id, learning_language)
        result = await db.execute(
            select(PracticeDay)
            .where(
                PracticeDay.user_id == user_id,
                PracticeDay.learning_language == learning_language,
                PracticeDay.id.in_(written_day_ids),
            )
            .order_by(desc(PracticeDay.local_date))
            .offset(offset)
            .limit(limit)
        )
        return list(result.scalars().all())

    async def count_days(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        learning_language: LearningLanguage,
    ) -> int:
        written_day_ids = self._written_day_ids_query(user_id, learning_language)
        result = await db.execute(
            select(func.count(PracticeDay.id)).where(
                PracticeDay.user_id == user_id,
                PracticeDay.learning_language == learning_language,
                PracticeDay.id.in_(written_day_ids),
            )
        )
        return int(result.scalar() or 0)

    async def get_day(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        day_id: int,
    ) -> PracticeDay | None:
        result = await db.execute(
            select(PracticeDay).where(
                PracticeDay.user_id == user_id,
                PracticeDay.id == day_id,
            )
        )
        return result.scalar_one_or_none()

    async def list_sessions_for_day(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        day_id: int,
    ) -> list[PracticeSession]:
        result = await db.execute(
            select(PracticeSession)
            .where(
                PracticeSession.user_id == user_id,
                PracticeSession.day_id == day_id,
            )
            .order_by(desc(PracticeSession.started_at))
        )
        return list(result.scalars().all())

    async def get_session(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        session_id: int,
    ) -> PracticeSession | None:
        result = await db.execute(
            select(PracticeSession).where(
                PracticeSession.user_id == user_id,
                PracticeSession.id == session_id,
            )
        )
        return result.scalar_one_or_none()

    async def find_active_continuation_for_source(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        source_session_id: int,
    ) -> PracticeSession | None:
        result = await db.execute(
            select(PracticeSession)
            .where(
                PracticeSession.user_id == user_id,
                PracticeSession.origin == "continuation",
                PracticeSession.status == "active",
                PracticeSession.source_session_id == source_session_id,
            )
            .order_by(desc(PracticeSession.started_at))
        )
        session = result.scalars().first()
        if session:
            return session

        result = await db.execute(
            select(PracticeSession)
            .where(
                PracticeSession.user_id == user_id,
                PracticeSession.origin == "continuation",
                PracticeSession.status == "active",
                PracticeSession.source_session_id.is_(None),
            )
            .order_by(desc(PracticeSession.started_at))
        )
        for session in result.scalars().all():
            context = (
                session.context_snapshot
                if isinstance(session.context_snapshot, dict)
                else {}
            )
            request = (
                context.get("request")
                if isinstance(context.get("request"), dict)
                else {}
            )
            if str(request.get("source_session_id")) == str(source_session_id):
                return session
        return None

    async def list_steps_for_session(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        session_id: int,
    ) -> list[PracticeStep]:
        result = await db.execute(
            select(PracticeStep)
            .where(
                PracticeStep.user_id == user_id,
                PracticeStep.session_id == session_id,
            )
            .order_by(PracticeStep.step_order)
        )
        return list(result.scalars().all())

    async def list_active_memories(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        learning_language: LearningLanguage,
        limit: int = 20,
    ) -> list[PracticeMemory]:
        result = await db.execute(
            select(PracticeMemory)
            .where(
                PracticeMemory.user_id == user_id,
                PracticeMemory.learning_language == learning_language,
                PracticeMemory.status == "active",
            )
            .order_by(desc(PracticeMemory.updated_at))
            .limit(limit)
        )
        return list(result.scalars().all())

    async def save_user_feedback(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        session_id: int,
        feedback: dict[str, Any],
    ) -> PracticeSession | None:
        session = await self.get_session(db, user_id=user_id, session_id=session_id)
        if not session:
            return None
        session.user_feedback = feedback
        await db.commit()
        await db.refresh(session)
        return session

    async def save_memory_candidates(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        learning_language: LearningLanguage,
        session_id: int,
        candidates: list[Any],
        commit: bool = True,
    ) -> list[PracticeMemory]:
        memories: list[PracticeMemory] = []
        for candidate in candidates:
            if isinstance(candidate, str):
                content = candidate.strip()
                kind = "observation"
                confidence_raw = 0.5
            elif isinstance(candidate, dict):
                content = str(candidate.get("content") or "").strip()
                kind = str(candidate.get("kind") or "observation")
                confidence_raw = candidate.get("confidence", 0.5)
            else:
                continue
            if not content:
                continue
            try:
                confidence = float(confidence_raw)
            except (TypeError, ValueError):
                confidence = 0.5
            memory = PracticeMemory(
                user_id=user_id,
                learning_language=learning_language,
                kind=kind,
                content=content,
                evidence_session_ids=[session_id],
                confidence=max(0.0, min(confidence, 1.0)),
            )
            db.add(memory)
            memories.append(memory)
        if commit:
            await db.commit()
            for memory in memories:
                await db.refresh(memory)
        return memories

    async def complete_session(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        session: PracticeSession,
        summary_payload: dict[str, Any],
        user_feedback: dict[str, Any],
    ) -> PracticeSession:
        session.status = "completed"
        session.completed_at = session.completed_at or utc_now()
        session.summary = summary_payload.get("session_summary")
        session.suggested_review_points = summary_payload.get(
            "suggested_review_points", []
        )
        session.user_feedback = user_feedback
        await self.append_step(
            db,
            user_id=user_id,
            session_id=session.id,
            payload=PracticeStepCreate(
                step_type="summary",
                ai_response=summary_payload,
                metadata={"source": "practice_completion"},
            ),
            commit=False,
        )
        await self.save_memory_candidates(
            db,
            user_id=user_id,
            session_id=session.id,
            learning_language=session.learning_language,
            candidates=summary_payload.get("memory_candidates", []),
            commit=False,
        )
        await db.commit()
        await db.refresh(session)
        return session


practice_service = PracticeService()
