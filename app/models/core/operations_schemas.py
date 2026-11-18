"""Private, bounded service health. No identities or learning activity."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

MAX_OPERATION_RELEASES = 16
# Disjoint buckets, followed by one overflow bucket. Counts can be merged
# across producers/windows; already-computed percentiles cannot.
LLM_LATENCY_BOUNDS_MS = (250, 1000, 3000, 10000, 30000, 60000, 120000)
LLMBuckets = Annotated[
    list[Annotated[int, Field(ge=0)]], Field(min_length=8, max_length=8)
]


class LLMProviderHealth(BaseModel):
    attempts: int = Field(ge=0)
    failures: int = Field(ge=0)


class LLMHealth(BaseModel):
    version: Literal[1] = 1
    complete: bool
    requests: int = Field(ge=0)
    successes: int = Field(ge=0)
    failures: int = Field(ge=0)
    blocked: int = Field(ge=0)
    cancelled: int = Field(ge=0)
    fallback_requests: int = Field(ge=0)
    fallback_successes: int = Field(ge=0)
    primary: LLMProviderHealth
    fallback: LLMProviderHealth
    # Successful final-call latency; first-token samples are successful streams.
    latency_buckets: LLMBuckets
    first_token_buckets: LLMBuckets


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


class OperationsReleaseHealth(BaseModel):
    model_config = ConfigDict(extra="forbid")

    release: str = Field(max_length=128)
    login: LoginHealth
    verification: VerificationHealth


class OperationsReleaseEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = 1
    complete: bool
    producer_releases: list[Annotated[str, Field(max_length=128)]] = Field(
        max_length=MAX_OPERATION_RELEASES
    )
    by_release: list[OperationsReleaseHealth] = Field(max_length=MAX_OPERATION_RELEASES)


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
    environment: Literal["development", "staging", "production", "unknown"]
    release_evidence: OperationsReleaseEvidence
    login: LoginHealth
    verification: VerificationHealth
    llm: LLMHealth
