"""Receipt primitives; only typed domain services define replay semantics.

The caller must claim, apply its effect, store the result and commit in ONE
transaction. No provider/network wait or internal service commit is allowed.
"""

import hashlib
import json
from fastapi import HTTPException
from sqlalchemy import select
from app.core.datetime_utils import utc_now
from app.db.upsert import insert_for_session, on_conflict_do_nothing_for_session
from app.models.core.local_command_orm import LocalCommandReceipt


async def claim_local_command(
    db, *, user_id: str, operation_id: str, domain: str, payload: dict
):
    digest = hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    statement = insert_for_session(db, LocalCommandReceipt).values(
        user_id=user_id,
        operation_id=operation_id,
        domain=domain,
        payload_hash=digest,
        result={},
        created_at=utc_now(),
    )
    statement = on_conflict_do_nothing_for_session(
        statement, db, index_elements=["user_id", "operation_id"]
    ).returning(LocalCommandReceipt.operation_id)
    fresh = (await db.execute(statement)).scalar_one_or_none() is not None
    receipt = await db.scalar(
        select(LocalCommandReceipt).where(
            LocalCommandReceipt.user_id == user_id,
            LocalCommandReceipt.operation_id == operation_id,
        )
    )
    if receipt is None or receipt.domain != domain or receipt.payload_hash != digest:
        raise HTTPException(status_code=409, detail="local_command_identity_conflict")
    return receipt, fresh
