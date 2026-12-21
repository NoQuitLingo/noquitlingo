"""Continue Learning projections and account-scoped EPUB visibility commands."""

from typing import Annotated, Any, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator


OperationId = Annotated[
    str, Field(min_length=1, max_length=200, pattern=r"^[a-zA-Z0-9:_-]+$")
]


class ContinueVisibility(BaseModel):
    revision: int
    hidden: dict[str, str]


class ContinueItemsResponse(BaseModel):
    items: list[dict[str, Any]]
    visibility: ContinueVisibility


class ContinueVisibilityCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operation_id: OperationId
    source_id: str = Field(min_length=1, max_length=512)
    action: Literal["hide", "reopen"]
    hide_id: OperationId | None = None

    @model_validator(mode="after")
    def validate_hide_reference(self) -> Self:
        if (self.action == "reopen") != (self.hide_id is not None):
            raise ValueError("Only reopen requires the observed hide_id")
        return self


class ContinueVisibilityReceipt(BaseModel):
    operation_id: str
    book_id: str
    revision: int
    hidden_by: str | None
    reopened_at: str | None
