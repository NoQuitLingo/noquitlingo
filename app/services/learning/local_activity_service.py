import hashlib
import json
from datetime import date
from typing import Protocol, Any
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.datetime_utils import utc_now
from app.db.upsert import insert_for_session, on_conflict_do_nothing_for_session
from app.models.learning.local_activity_orm import ContentActivityReceipt


class ActivityReceiptInput(Protocol):
    event_id: str | None
    local_date: date

    def model_dump(self, **kwargs: Any) -> dict[str, Any]: ...


def activity_payload_hash(request: ActivityReceiptInput) -> str:
    body = request.model_dump(mode="json", exclude={"event_id"})
    return hashlib.sha256(
        json.dumps(body, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


async def has_activity_receipt(
    db: AsyncSession, user_id: str, request: ActivityReceiptInput
) -> bool:
    if request.event_id is None:
        return False
    existing = await db.scalar(
        select(ContentActivityReceipt).where(
            ContentActivityReceipt.user_id == user_id,
            ContentActivityReceipt.event_id == request.event_id,
        )
    )
    if existing is None:
        return False
    if existing.payload_hash != activity_payload_hash(request):
        raise HTTPException(status_code=409, detail="activity_event_identity_conflict")
    return True


async def claim_activity_receipt(
    db: AsyncSession, user_id: str, request: ActivityReceiptInput
) -> bool:
    """Caller commits this receipt and the accepted aggregate increment together."""
    if request.event_id is None:
        return True
    statement = insert_for_session(db, ContentActivityReceipt).values(
        user_id=user_id,
        event_id=request.event_id,
        payload_hash=activity_payload_hash(request),
        local_date=request.local_date,
        created_at=utc_now(),
    )
    statement = on_conflict_do_nothing_for_session(
        statement,
        db,
        index_elements=["user_id", "event_id"],
    ).returning(ContentActivityReceipt.event_id)
    if (await db.execute(statement)).scalar_one_or_none() is not None:
        return True
    await has_activity_receipt(db, user_id, request)
    return False
