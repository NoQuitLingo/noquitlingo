from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models.usage.pricing import Feature

UsageReason = Literal[
    "self_hosted",
    "disabled_by_server",
    "configuration_unavailable",
    "email_verification_required",
    "budget_unavailable",
    "quota_exhausted",
    "concurrency_limited",
    "temporarily_unavailable",
]


class UsageWindowSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")

    limit: int = Field(ge=0)
    used: int = Field(ge=0)
    reserved: int = Field(ge=0)
    remaining: int = Field(ge=0)
    reset_at: datetime


class UsageAllowanceSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")

    unit: Literal["actions", "characters", "milliseconds", "images", "pages"]
    daily: UsageWindowSchema
    monthly: UsageWindowSchema


class UsageFeatureSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: Feature
    enabled: bool
    available: bool
    reason: UsageReason | None = None
    allowance: UsageAllowanceSchema | None = None


class UsageSharedBudgetSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")

    state: Literal["available", "exhausted", "unavailable", "not_applicable"]
    next_reset_at: datetime | None = None
    pending_remote_work: bool = False


class UsageConcurrencySchema(BaseModel):
    model_config = ConfigDict(extra="forbid")

    active_operations: int = Field(ge=0)
    max_active_operations: int = Field(ge=0)
    active_attempts: int = Field(ge=0)
    max_active_attempts: int = Field(ge=0)
    active_voice_sessions: int = Field(ge=0)
    max_active_voice_sessions: int = Field(ge=0)
    queued_jobs: int = Field(ge=0)
    max_queued_jobs: int = Field(ge=0)


class UsageSnapshotSchema(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enforcement: Literal["hosted", "self_hosted"]
    policy_id: str
    policy_version: str
    configuration_version: str
    server_time: datetime
    email_verified: bool
    company_funded_ai_available: bool
    monetization_enabled: bool
    available_actions: list[Literal["wait"]]
    shared_budget: UsageSharedBudgetSchema
    concurrency: UsageConcurrencySchema
    features: list[UsageFeatureSchema]
    limiting_reason: UsageReason | None = None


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
