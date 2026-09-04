"""Safe HTTP capability model for realtime captions."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class RealtimeCaptionCapabilitySchema(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool
    mode: Literal["streaming"] = "streaming"
    max_seconds: int = Field(ge=1)
