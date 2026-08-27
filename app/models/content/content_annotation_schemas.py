from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


ContentAnnotationColor = Literal["yellow", "green", "blue", "pink", "purple"]
ContentAnnotationCoordinateSpace = Literal[
    "page_normalized_top_left_v1", "pdf_user_space_v1"
]
ContentAnnotationPageBox = Literal["cropBox", "mediaBox"]
ContentAnnotationPageRotation = Literal[0, 90, 180, 270]


class ContentAnnotationRect(BaseModel):
    left: float = Field(ge=0, le=1)
    top: float = Field(ge=0, le=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)


class ContentAnnotationQuadPoint(BaseModel):
    x1: float
    y1: float
    x2: float
    y2: float
    x3: float
    y3: float
    x4: float
    y4: float


class ContentAnnotationSelector(BaseModel):
    kind: Literal["pdf-text-range"]
    exact: str = Field(min_length=1)
    prefix: str | None = None
    suffix: str | None = None
    page_text_hash: str | None = None
    start_offset: int | None = Field(default=None, ge=0)
    end_offset: int | None = Field(default=None, ge=0)


class ContentAnnotationCreateRequest(BaseModel):
    source_type: str
    source_id: str
    annotation_type: str
    document_revision: str | None = None
    page_index: int = Field(ge=0)
    text: str = Field(min_length=1)
    rects: list[ContentAnnotationRect] = Field(min_length=1)
    color: ContentAnnotationColor
    coordinate_space: ContentAnnotationCoordinateSpace | None = None
    page_box: ContentAnnotationPageBox | None = None
    page_width: float | None = Field(default=None, gt=0)
    page_height: float | None = Field(default=None, gt=0)
    page_rotation: ContentAnnotationPageRotation | None = None
    pdf_quad_points: list[ContentAnnotationQuadPoint] | None = Field(
        default=None,
        min_length=1,
    )
    selector: ContentAnnotationSelector | None = None

    @model_validator(mode="after")
    def validate_pdf_geometry(self):
        if self.coordinate_space == "pdf_user_space_v1":
            if (
                self.page_box is None
                or self.page_width is None
                or self.page_height is None
                or self.page_rotation is None
                or not self.pdf_quad_points
            ):
                raise ValueError(
                    "PDF user-space highlights require page geometry and quad points"
                )
        elif self.pdf_quad_points is not None:
            raise ValueError(
                "PDF quad points require coordinate_space='pdf_user_space_v1'"
            )
        if (
            self.selector is not None
            and self.selector.start_offset is not None
            and self.selector.end_offset is not None
            and self.selector.end_offset < self.selector.start_offset
        ):
            raise ValueError("PDF selector end_offset must not precede start_offset")
        return self


class ContentAnnotationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: str
    source_type: str
    source_id: str
    annotation_type: str
    document_revision: str | None = None
    page_index: int
    text: str
    rects: list[ContentAnnotationRect]
    color: ContentAnnotationColor
    coordinate_space: ContentAnnotationCoordinateSpace | None = None
    page_box: ContentAnnotationPageBox | None = None
    page_width: float | None = None
    page_height: float | None = None
    page_rotation: ContentAnnotationPageRotation | None = None
    pdf_quad_points: list[ContentAnnotationQuadPoint] | None = None
    selector: ContentAnnotationSelector | None = None
    created_at: datetime
    updated_at: datetime


class ContentAnnotationListResponse(BaseModel):
    items: list[ContentAnnotationResponse]
