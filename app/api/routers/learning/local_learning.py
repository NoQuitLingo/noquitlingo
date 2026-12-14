from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.learning.local_learning_schemas import (
    LocalLearningCommand,
    LocalLearningReceipt,
    LocalLearningSnapshot,
)
from app.services.learning.lexical_item import LexicalItemValidationError
from app.services.learning.local_learning_service import (
    prepare_learning,
    replay_learning,
)

router = APIRouter(prefix="/api/learning/local", tags=["local-learning"])


@router.get("/prepare/{domain}/{target:path}", response_model=LocalLearningSnapshot)
async def prepare(
    domain: Literal["study", "reading-target", "podcast"],
    target: str,
    response: Response,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store"
    return await prepare_learning(db, user_id=user_id, domain=domain, target=target)


@router.post("/evidence", response_model=LocalLearningReceipt)
async def replay(
    request: LocalLearningCommand,
    response: Response,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store"
    try:
        return await replay_learning(db, user_id=user_id, request=request)
    except LexicalItemValidationError as exc:
        raise HTTPException(status_code=422, detail="learning_item_invalid") from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=409, detail="learning_evidence_conflict"
        ) from exc
