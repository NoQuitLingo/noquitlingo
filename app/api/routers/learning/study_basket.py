from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.learning.study_basket_schemas import (
    StudyBasketPayload,
    StudyBasketResponse,
)
from app.services.learning import study_basket_service

router = APIRouter(prefix="/api/study-basket", tags=["study-basket"])


@router.get("/{source_type}/{content_id}", response_model=StudyBasketResponse)
async def get_study_basket(
    source_type: Literal["podcast", "audiobook"],
    content_id: str,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    return await study_basket_service.get_study_basket(
        source_type, content_id, db=db, user_id=user_id
    )


@router.put("/{source_type}/{content_id}", response_model=StudyBasketResponse)
async def save_study_basket(
    source_type: Literal["podcast", "audiobook"],
    content_id: str,
    payload: StudyBasketPayload,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        return await study_basket_service.save_study_basket(
            source_type, content_id, payload, db=db, user_id=user_id
        )
    except study_basket_service.StudyBasketError as error:
        raise HTTPException(error.status_code, detail=error.detail) from error
