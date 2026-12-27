"""Continue Learning projections and account-scoped visibility commands."""

from typing import Annotated, Any, Literal, Self

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator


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
    # EPUB uses the admitted chapter. Other sources use the Continue card ID
    # (not a podcast feed or audio track) and the activity the user dismissed.
    source_id: str = Field(min_length=1, max_length=512)
    activity_at: AwareDatetime | None = None
    action: Literal["hide", "reopen"]
    hide_id: OperationId | None = None

    @model_validator(mode="after")
    def validate_hide_reference(self) -> Self:
        if (self.action == "reopen") != (self.hide_id is not None):
            raise ValueError("Only reopen requires the observed hide_id")
        if self.source_id.startswith("epub:"):
            if self.activity_at is not None:
                raise ValueError("EPUB visibility is independent of activity")
        elif self.action != "hide":
            raise ValueError("Only EPUB supports explicit reopen")
        return self


class ContinueVisibilityReceipt(BaseModel):
    operation_id: str
    book_id: str
    revision: int
    hidden_by: str | None
    reopened_at: str | None
