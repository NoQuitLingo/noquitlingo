import hashlib

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.learning.lexical_mastery_schemas import (
    LexicalMasteryRequest,
    LexicalMasteryResponse,
)
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)
from app.services.learning.lexical_item import LexicalItemValidationError
from app.services.learning.lexical_mastery_service import set_lexical_mastery
from app.services.core.cache_invalidation import invalidate_vocab_review_content
from app.services.core.local_command_receipts import claim_local_command

router = APIRouter(prefix="/api/vocabulary", tags=["vocabulary"])


@router.put("/mastery", response_model=LexicalMasteryResponse)
async def update_lexical_mastery(
    payload: LexicalMasteryRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> LexicalMasteryResponse:
    try:
        receipt = None
        if payload.operation_id:
            receipt, fresh = await claim_local_command(
                db,
                user_id=user_id,
                operation_id=payload.operation_id,
                domain="lexical-mastery",
                payload=payload.model_dump(mode="json"),
            )
            if not fresh:
                return LexicalMasteryResponse.model_validate(receipt.result)
        identity = await set_lexical_mastery(
            db=db,
            user_id=user_id,
            learning_language=payload.learning_language,
            item_type=payload.item_type,
            text=payload.text,
            mastered=payload.mastered,
            reading_target=payload.reading_target,
            commit=False,
            invalidate=False,
        )
        response = LexicalMasteryResponse(
            operation_id=payload.operation_id,
            learning_language=identity.learning_language,
            canonical_text=identity.canonical_text,
            item_type=identity.item_type,
            mastered=payload.mastered,
        )
        # The outbox entity ID has a 256-character limit; never truncate a key.
        entity_id = f"{identity.learning_language}:{identity.item_type}:{identity.canonical_text}"
        if len(entity_id) > 256:
            entity_id = f"sha256:{hashlib.sha256(entity_id.encode()).hexdigest()}"
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="versioned_user_authored_record",
            domain="learning",
            entity_type="lexical_mastery",
            entity_id=entity_id,
            operation="set" if payload.mastered else "delete",
            payload=response.model_dump(mode="json"),
            commit=False,
        )
        if receipt is not None:
            receipt.result = response.model_dump(mode="json")
        await db.commit()
    except LexicalItemValidationError as exc:
        await db.rollback()
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception:
        await db.rollback()
        raise
    await invalidate_vocab_review_content(user_id)
    return response
