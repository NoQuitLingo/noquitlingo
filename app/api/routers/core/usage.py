from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.usage.schemas import (
    UsageOperationCancelSchema,
    UsageOperationSchema,
    UsageSnapshotSchema,
)
from app.services.usage.capabilities import build_usage_snapshot, operation_for_account
from app.services.usage.runtime import get_usage_runtime
from app.services.usage.service import usage_error

router = APIRouter(prefix="/api/usage", tags=["usage"])


def _private(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


@router.get("", response_model=UsageSnapshotSchema, dependencies=[Depends(_private)])
async def get_usage_snapshot(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> UsageSnapshotSchema:
    return await build_usage_snapshot(db, user_id)


@router.get(
    "/operations/{operation_id}",
    response_model=UsageOperationSchema,
    dependencies=[Depends(_private)],
)
async def get_usage_operation(
    operation_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> UsageOperationSchema:
    operation = await operation_for_account(db, user_id, operation_id)
    if operation is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Usage operation was not found",
        )
    return operation


@router.post(
    "/operations/{operation_id}/cancel",
    response_model=UsageOperationCancelSchema,
    dependencies=[Depends(_private)],
)
async def cancel_usage_operation(
    operation_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> UsageOperationCancelSchema:
    runtime = get_usage_runtime()
    if not runtime.hosted:
        raise usage_error("temporarily_unavailable")
    operation = await operation_for_account(db, user_id, operation_id)
    if operation is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Usage operation was not found",
        )
    # End the read transaction before the independent admission/cancel phase.
    await db.rollback()
    cancelled = await runtime.service.cancel_unsubmitted_operation(
        user_id, operation_id
    )
    operation = await operation_for_account(db, user_id, operation_id)
    return UsageOperationCancelSchema(operation=operation, cancelled=cancelled)
