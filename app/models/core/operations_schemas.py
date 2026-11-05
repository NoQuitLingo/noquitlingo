"""Private, bounded service health. No identities or learning activity."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class LoginHealth(BaseModel):
    attempts: int = Field(ge=0)
    unexpected_failures: int = Field(ge=0)


class VerificationHealth(BaseModel):
    send_attempts: int = Field(ge=0)
    send_failures: int = Field(ge=0)
    redemption_attempts: int = Field(ge=0)
    unexpected_redemption_failures: int = Field(ge=0)
    delivery_observed: Literal[False] = False
    queue_present: Literal[False] = False


class OperationsHealth(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = 1
    generated_at: int = Field(ge=0, description="UTC Unix milliseconds")
    window_start: int = Field(ge=0, description="UTC Unix milliseconds, inclusive")
    window_end: int = Field(ge=0, description="UTC Unix milliseconds, exclusive")
    complete: bool
    coverage: Literal["complete", "warming_up", "producer_gap", "disabled"]
    expected_producers: int = Field(ge=0, le=64)
    active_producers: int = Field(ge=0)
    release: str = Field(max_length=128)
    login: LoginHealth
    verification: VerificationHealth
