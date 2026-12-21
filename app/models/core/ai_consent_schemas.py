from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool


AiConsentFeature = Literal["phrase", "library", "clip", "dictation", "live_cc"]


class AiConsentChoice(BaseModel):
    feature: AiConsentFeature
    enabled: bool
    disclosure_version: str
    recipients: list[str]
    alignment_recipients: list[str] | None = None
    alignment_enabled: bool | None = None
    # Absent for a first decision or an unchanged approval. Never infer
    # withdrawal from enabled=False alone.
    attention: (
        Literal["withdrawn", "review", "alignment_added", "alignment_changed"] | None
    ) = None
    previous_recipients: list[str] | None = None


class AiConsentRead(BaseModel):
    choices: list[AiConsentChoice]


class AiConsentUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    feature: AiConsentFeature
    enabled: StrictBool
    disclosure_version: str | None = Field(default=None, max_length=64)
