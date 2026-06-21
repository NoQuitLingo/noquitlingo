from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


ContentAnnotationColor = Literal["yellow", "green", "blue", "pink", "purple"]


class ContentAnnotationRect(BaseModel):
    left: float = Field(ge=0, le=1)
    top: float = Field(ge=0, le=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)


class ContentAnnotationCreateRequest(BaseModel):
    source_type: str
    source_id: str
    annotation_type: str
    page_index: int = Field(ge=0)
    text: str = Field(min_length=1)
    rects: list[ContentAnnotationRect] = Field(min_length=1)
    color: ContentAnnotationColor


class ContentAnnotationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: str
    source_type: str
    source_id: str
    annotation_type: str
    page_index: int
    text: str
    rects: list[ContentAnnotationRect]
    color: ContentAnnotationColor
    created_at: datetime
    updated_at: datetime


class ContentAnnotationListResponse(BaseModel):
    items: list[ContentAnnotationResponse]
