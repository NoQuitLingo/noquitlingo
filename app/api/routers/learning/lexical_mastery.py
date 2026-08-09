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

router = APIRouter(prefix="/api/vocabulary", tags=["vocabulary"])


@router.put("/mastery", response_model=LexicalMasteryResponse)
async def update_lexical_mastery(
    payload: LexicalMasteryRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> LexicalMasteryResponse:
    try:
        identity = await set_lexical_mastery(
            db=db,
            user_id=user_id,
            text=payload.text,
            mastered=payload.mastered,
        )
    except LexicalItemValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    response = LexicalMasteryResponse(
        canonical_text=identity.canonical_text,
        item_type=identity.item_type,
        mastered=payload.mastered,
    )
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="versioned_user_authored_record",
        domain="learning",
        entity_type="lexical_mastery",
        entity_id=f"{identity.item_type}:{identity.canonical_text}",
        operation="set" if payload.mastered else "delete",
        payload=response.model_dump(mode="json"),
    )
    return response
