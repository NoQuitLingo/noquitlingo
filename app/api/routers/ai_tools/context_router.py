"""
Context Router - API endpoints for context resources and learning progress.
"""

from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_db
from app.models.ai_tools.context_schemas import (
    ContextType,
    ContextResource,
    WordContextProgress,
    UpdateLearningStatusRequest,
)
from app.services.ai_tools.context_service import context_service
from app.api.deps.auth import get_current_user_id


router = APIRouter(prefix="/api/context", tags=["Context Resources"])


@router.get(
    "/{word}",
    response_model=List[ContextResource],
    summary="Get all context resources for a word",
)
async def get_word_contexts(
    word: str,
    context_type: Optional[ContextType] = None,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """
    Get all saved context resources for a word.
    Optionally filter by context type.
    """
    _ = user_id
    return await context_service.get_contexts_for_word(word, db, context_type)


@router.post(
    "/{word}/extract",
    response_model=List[ContextResource],
    summary="Extract contexts from dictionary and save",
)
async def extract_and_save_contexts(
    word: str,
    save: bool = True,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """
    Extract example sentences from loaded dictionaries.
    Optionally save to database (default: True).
    """
    _ = user_id
    contexts = await context_service.extract_from_dictionary(word)

    if not contexts:
        return []

    if save:
        saved = await context_service.save_contexts(contexts, db)
        return saved

    return contexts


@router.post(
    "/{context_id}/learn",
    summary="Update learning status for a context",
)
async def update_learning_status(
    context_id: int,
    request: UpdateLearningStatusRequest,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """
    Update the learning status (unseen/learning/mastered) for a context.
    """
    # Verify context exists
    context = await context_service.get_context_by_id(context_id, db)
    if not context:
        raise HTTPException(status_code=404, detail="Context not found")

    record = await context_service.update_learning_status(
        context_id=context_id,
        user_id=user_id,
        status=request.status,
        db=db,
    )

    return {
        "success": True,
        "record": record,
    }


@router.get(
    "/{word}/progress",
    response_model=WordContextProgress,
    summary="Get learning progress for a word",
)
async def get_word_progress(
    word: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """
    Get learning progress statistics for a word.
    Returns total contexts and counts by status.
    """
    progress = await context_service.get_learning_progress(word, user_id, db)
    return progress


@router.get(
    "/id/{context_id}",
    response_model=ContextResource,
    summary="Get a single context by ID",
)
async def get_context_by_id(
    context_id: int,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """
    Get a single context resource by its ID.
    """
    _ = user_id
    context = await context_service.get_context_by_id(context_id, db)

    if not context:
        raise HTTPException(status_code=404, detail="Context not found")

    return context
