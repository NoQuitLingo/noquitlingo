from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator


ContentAnnotationColor = Literal["yellow", "green", "blue", "pink", "purple"]
ContentAnnotationCoordinateSpace = Literal[
    "page_normalized_top_left_v1", "pdf_user_space_v1"
]
ContentAnnotationPageBox = Literal["cropBox", "mediaBox"]
ContentAnnotationPageRotation = Literal[0, 90, 180, 270]


class ContentAnnotationRect(BaseModel):
    left: float = Field(ge=0, le=1, allow_inf_nan=False)
    top: float = Field(ge=0, le=1, allow_inf_nan=False)
    width: float = Field(gt=0, le=1, allow_inf_nan=False)
    height: float = Field(gt=0, le=1, allow_inf_nan=False)

    @model_validator(mode="after")
    def validate_bounds(self):
        if self.left + self.width > 1 or self.top + self.height > 1:
            raise ValueError("Annotation rectangle must stay within the page")
        return self


class ContentAnnotationQuadPoint(BaseModel):
    x1: float = Field(allow_inf_nan=False)
    y1: float = Field(allow_inf_nan=False)
    x2: float = Field(allow_inf_nan=False)
    y2: float = Field(allow_inf_nan=False)
    x3: float = Field(allow_inf_nan=False)
    y3: float = Field(allow_inf_nan=False)
    x4: float = Field(allow_inf_nan=False)
    y4: float = Field(allow_inf_nan=False)

    @model_validator(mode="after")
    def validate_area(self):
        points = [
            (self.x1, self.y1),
            (self.x2, self.y2),
            (self.x4, self.y4),
            (self.x3, self.y3),
        ]
        signed_double_area = sum(
            x1 * y2 - x2 * y1
            for (x1, y1), (x2, y2) in zip(points, points[1:] + points[:1])
        )
        if abs(signed_double_area) <= 1e-9:
            raise ValueError("PDF quad point area must be positive")
        return self


class ContentAnnotationSelector(BaseModel):
    kind: Literal["pdf-text-range"]
    exact: str = Field(min_length=1, max_length=4096)
    prefix: str | None = Field(default=None, max_length=256)
    suffix: str | None = Field(default=None, max_length=256)
    page_text_hash: str | None = Field(default=None, min_length=1, max_length=128)
    start_offset: int | None = Field(default=None, ge=0)
    end_offset: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def validate_offsets(self):
        if not self.exact.strip():
            raise ValueError("PDF selector exact text cannot be blank")
        if (self.start_offset is None) != (self.end_offset is None):
            raise ValueError("PDF selector offsets must be provided together")
        if (
            self.start_offset is not None
            and self.end_offset is not None
            and self.end_offset <= self.start_offset
        ):
            raise ValueError("PDF selector end_offset must follow start_offset")
        return self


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
    page_x: float | None = Field(default=None, allow_inf_nan=False)
    page_y: float | None = Field(default=None, allow_inf_nan=False)
    page_width: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    page_height: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    page_user_unit: float | None = Field(
        default=None,
        gt=0,
        le=75000,
        allow_inf_nan=False,
    )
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
                or self.page_x is None
                or self.page_y is None
                or self.page_width is None
                or self.page_height is None
                or self.page_user_unit is None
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
        if self.coordinate_space == "pdf_user_space_v1":
            tolerance = max(self.page_width or 0, self.page_height or 0) * 0.01 + 1
            min_x = (self.page_x or 0) - tolerance
            max_x = (self.page_x or 0) + (self.page_width or 0) + tolerance
            min_y = (self.page_y or 0) - tolerance
            max_y = (self.page_y or 0) + (self.page_height or 0) + tolerance
            for quad in self.pdf_quad_points or []:
                for x, y in (
                    (quad.x1, quad.y1),
                    (quad.x2, quad.y2),
                    (quad.x3, quad.y3),
                    (quad.x4, quad.y4),
                ):
                    if not (min_x <= x <= max_x and min_y <= y <= max_y):
                        raise ValueError("PDF quad point falls outside the page box")
        if self.selector is not None:
            normalized_text = " ".join(self.text.split())
            normalized_exact = " ".join(self.selector.exact.split())
            if normalized_text != normalized_exact:
                raise ValueError("PDF selector exact text must match annotation text")
        return self


class ContentAnnotationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    client_id: UUID | None = None
    deleted_at: datetime | None = None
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
    page_x: float | None = None
    page_y: float | None = None
    page_width: float | None = None
    page_height: float | None = None
    page_user_unit: float | None = None
    page_rotation: ContentAnnotationPageRotation | None = None
    pdf_quad_points: list[ContentAnnotationQuadPoint] | None = None
    selector: ContentAnnotationSelector | None = None
    created_at: datetime
    updated_at: datetime


class ContentAnnotationListResponse(BaseModel):
    items: list[ContentAnnotationResponse]


class ContentAnnotationLocalCreate(ContentAnnotationCreateRequest):
    model_config = ConfigDict(extra="forbid")

    source_type: Literal["pdf"]
    source_id: str = Field(min_length=1, max_length=1024)
    annotation_type: Literal["highlight"]
    document_revision: str = Field(pattern=r"^sha256:[a-f0-9]{64}$")
    text: str = Field(min_length=1, max_length=4096)
    rects: list[ContentAnnotationRect] = Field(min_length=1, max_length=256)
    pdf_quad_points: list[ContentAnnotationQuadPoint] | None = Field(
        default=None, min_length=1, max_length=256
    )


class LocalAnnotationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["create"]
    client_id: UUID
    value: ContentAnnotationLocalCreate


class LocalAnnotationDelete(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["delete"]
    source_id: str = Field(min_length=1, max_length=1024)
    document_revision: str = Field(pattern=r"^sha256:[a-f0-9]{64}$")
    annotation_id: int | None = Field(default=None, gt=0)
    client_id: UUID | None = None

    @model_validator(mode="after")
    def validate_identity(self):
        if (self.annotation_id is None) == (self.client_id is None):
            raise ValueError("Exactly one annotation identity is required")
        return self


class LocalAnnotationReplayRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: Literal[1]
    operation_id: UUID
    command: Annotated[
        LocalAnnotationCreate | LocalAnnotationDelete, Field(discriminator="action")
    ]


class LocalAnnotationReplayResponse(BaseModel):
    version: Literal[1] = 1
    operation_id: str
    annotation: ContentAnnotationResponse


class LocalAnnotationSyncResponse(BaseModel):
    items: list[ContentAnnotationResponse]
    next_id: int | None
