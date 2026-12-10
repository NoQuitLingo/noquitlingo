from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool


AiConsentFeature = Literal["phrase", "library", "clip", "dictation", "live_cc"]


class AiConsentChoice(BaseModel):
    feature: AiConsentFeature
    enabled: bool
    disclosure_version: str
    recipients: list[str]
    alignment_recipients: list[str] | None = None


class AiConsentRead(BaseModel):
    choices: list[AiConsentChoice]


class AiConsentUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    feature: AiConsentFeature
    enabled: StrictBool
    disclosure_version: str | None = Field(default=None, max_length=64)
