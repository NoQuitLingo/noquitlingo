from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.models.usage.pricing import Feature


class UsageOperationAttemptSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    state: Literal[
        "reserved",
        "submission_started",
        "uncertain",
        "settled",
        "cancelled",
    ]
    provider_outcome: Literal["not_submitted", "unknown", "complete"]
    cancelable: bool


class UsageOperationSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    feature: Feature
    state: Literal["active", "queued", "complete", "uncertain", "cancelled"]
    capacity_state: Literal["active", "queued", "released"]
    cancelable: bool
    attempts: list[UsageOperationAttemptSchema]


class UsageOperationCancelSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operation: UsageOperationSchema
    cancelled: bool
