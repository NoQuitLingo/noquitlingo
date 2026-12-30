"""Account-scoped inspection of existing hosted operations."""

from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.usage.orm import UsageAccount, UsageAttempt, UsageOperation
from app.models.usage.schemas import UsageOperationAttemptSchema, UsageOperationSchema


async def operation_for_account(
    db: AsyncSession, account_key: str, operation_id: str
) -> UsageOperationSchema | None:
    if not str(account_key).isdecimal():
        return None
    mapping = await db.get(UsageAccount, str(int(account_key)))
    if mapping is None:
        return None
    operation = await db.scalar(
        sa.select(UsageOperation).where(
            UsageOperation.id == operation_id,
            UsageOperation.subject_id == mapping.subject_id,
        )
    )
    if operation is None:
        return None
    attempts = list(
        await db.scalars(
            sa.select(UsageAttempt)
            .where(
                UsageAttempt.operation_id == operation.id,
            )
            .order_by(UsageAttempt.created_at.asc())
        )
    )
    return UsageOperationSchema(
        id=operation.id,
        # Publisher episodes have a separate counter, not a new client feature.
        feature=(
            "audio_transcription"
            if operation.feature == "publisher_transcription"
            else operation.feature
        ),
        state=operation.state,
        capacity_state=operation.capacity_state,
        cancelable=operation.capacity_state != "released"
        and all(
            attempt.state in {"reserved", "settled", "cancelled"}
            for attempt in attempts
        ),
        attempts=[
            UsageOperationAttemptSchema(
                id=attempt.id,
                state=attempt.state,
                provider_outcome=(
                    "not_submitted"
                    if attempt.state in {"reserved", "cancelled"}
                    else "unknown"
                    if attempt.state in {"submission_started", "uncertain"}
                    else "complete"
                ),
                cancelable=attempt.state == "reserved",
            )
            for attempt in attempts
        ],
    )
