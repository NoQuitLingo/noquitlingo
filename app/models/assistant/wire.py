"""Common primitives of the Assistant v2 wire contract."""

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field

Id = Annotated[str, Field(min_length=1, max_length=256)]
Quote = Annotated[str, Field(min_length=1, max_length=768)]
Rate = Annotated[float, Field(ge=0.5, le=2.0)]
Seconds = Annotated[float, Field(ge=0, le=604800)]
Counter = Annotated[int, Field(ge=0, le=9_007_199_254_740_991)]
Day = Annotated[str, Field(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")]


class Wire(BaseModel):
    model_config = ConfigDict(
        extra="forbid", strict=True, allow_inf_nan=False, hide_input_in_errors=True
    )
