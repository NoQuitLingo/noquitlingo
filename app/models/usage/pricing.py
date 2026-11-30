"""Strict file contracts for server-owned tariffs; never include credentials."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

MAX_I64 = 2**63 - 1
FUN_ASR_PUBLISHER_USAGE_CONTRACT = "fun_asr_publisher_duration_v1"
Identifier = Annotated[
    str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$")
]
MeterName = Literal[
    "uncached_input_tokens",
    "cached_input_tokens",
    "cache_write_tokens",
    "output_tokens",
    "text_input_tokens",
    "text_output_tokens",
    "audio_input_tokens",
    "audio_output_tokens",
    "billable_characters",
    "audio_seconds",
    "connection_seconds",
    "generation_requests",
    "images",
    "pages",
]
Feature = Literal[
    "text_ai",
    "image_generation",
    "paid_speech",
    "audio_transcription",
    "realtime_conversation",
    "ocr",
    "realtime_captions",
    "interactive_speech",
]


def decimal_value(value: object) -> Decimal:
    """Only exact, finite nonnegative decimal strings/integers enter accounting."""
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        raise ValueError("use an exact decimal string or integer")
    if len(str(value)) > 100:
        raise ValueError("numeric value is too long")
    try:
        number = Decimal(str(value))
    except InvalidOperation as exc:
        raise ValueError("invalid decimal") from exc
    if not number.is_finite() or number < 0 or abs(number.as_tuple().exponent) > 30:
        raise ValueError("require finite nonnegative decimal with scale <= 30")
    return number


class FileModel(BaseModel):
    model_config = ConfigDict(
        extra="forbid", frozen=True, strict=True, hide_input_in_errors=True
    )


class MeterPrice(FileModel):
    name: MeterName
    unit: Literal["tokens", "characters", "seconds", "requests", "images", "pages"]
    rate: str | None
    per_units: int = Field(ge=1, le=MAX_I64)
    quantity_kind: Literal["integer", "decimal"] = "integer"
    quantity_increment: str | None = None
    minimum_quantity: str | None = None

    @model_validator(mode="after")
    def valid_meter(self):
        if self.rate is not None:
            decimal_value(self.rate)
        if (
            self.quantity_increment is not None
            and decimal_value(self.quantity_increment) <= 0
        ):
            raise ValueError("quantity increment must be positive")
        if self.minimum_quantity is not None:
            decimal_value(self.minimum_quantity)
        expected = (
            "tokens"
            if self.name.endswith("_tokens")
            else "characters"
            if self.name == "billable_characters"
            else "seconds"
            if self.name.endswith("_seconds")
            else "requests"
            if self.name == "generation_requests"
            else self.name
        )
        if self.unit != expected:
            raise ValueError("meter has an incompatible unit")
        if self.unit != "seconds" and self.quantity_kind != "integer":
            raise ValueError("count meters require integer quantities")
        if self.quantity_kind == "integer" and any(
            decimal_value(value) != decimal_value(value).to_integral_value()
            for value in (self.quantity_increment, self.minimum_quantity)
            if value is not None
        ):
            raise ValueError("count increments and minima must be integers")
        return self


class PriceBinding(FileModel):
    account_ref: Identifier
    provider: Identifier
    endpoint: str = Field(min_length=1, max_length=512)
    protocol: Identifier
    region: Identifier
    requested_model: str = Field(min_length=1, max_length=200)
    returned_models: tuple[str, ...] = Field(min_length=1)
    plan: Identifier
    allowed_options: dict[str, tuple[str, ...]] = Field(default_factory=dict)

    @field_validator("endpoint")
    @classmethod
    def no_credentials(cls, value: str) -> str:
        from urllib.parse import urlsplit

        parts = urlsplit(value)
        if parts.scheme not in {"https", "http", "wss", "ws", "local"}:
            raise ValueError("unsupported endpoint scheme")
        if parts.username or parts.password or parts.query or parts.fragment:
            raise ValueError(
                "endpoint must not contain credentials, query, or fragment"
            )
        if not parts.netloc:
            raise ValueError(
                "endpoint requires a host or trusted local deployment identity"
            )
        return value.rstrip("/")


class PriceProfile(FileModel):
    id: Identifier
    revision: Identifier
    feature: Feature
    status: Literal[
        "unresolved",
        "reference",
        "synthetic",
        "approved",
        "local_zero",
        "beta_estimate",
    ]
    binding: PriceBinding
    native_currency: Literal["USD", "CNY"]
    effective_from: datetime | None = None
    effective_until: datetime | None = None
    reviewed_on: str
    sources: tuple[str, ...] = ()
    billing_entity: Literal[
        "request", "response", "utterance", "task", "session", "connection"
    ]
    rules_verified: bool = False
    usage_contract: Identifier
    max_work_verified: bool = False
    minimum_native_amount: str = "0"
    meters: tuple[MeterPrice, ...] = Field(min_length=1)

    @property
    def offerable(self) -> bool:
        return self.status in {"approved", "local_zero", "beta_estimate"}

    @model_validator(mode="after")
    def valid_profile(self):
        decimal_value(self.minimum_native_amount)
        if len({meter.name for meter in self.meters}) != len(self.meters):
            raise ValueError("duplicate meter")
        for instant in (self.effective_from, self.effective_until):
            if instant is not None and instant.utcoffset() is None:
                raise ValueError("tariff timestamps require a timezone")
        if self.status in {"approved", "local_zero"}:
            if (
                not self.rules_verified
                or not self.max_work_verified
                or self.effective_from is None
            ):
                raise ValueError(
                    "approved tariffs require verified rules, work bounds and applicability"
                )
        if self.offerable and any(
            meter.rate is None
            or meter.quantity_increment is None
            or meter.minimum_quantity is None
            for meter in self.meters
        ):
            raise ValueError(
                "offered tariffs require resolved rates and quantity rules"
            )
        if self.status == "beta_estimate":
            binding = self.binding
            if (
                self.feature != "realtime_captions"
                or self.usage_contract != "pcm16_duration_v1"
                or binding.provider != "fun_asr"
                or binding.protocol != "live_session"
                or binding.region != "ap-southeast-1"
                or binding.requested_model != "fun-asr-realtime"
                or self.billing_entity != "task"
                or {(meter.name, meter.quantity_kind) for meter in self.meters}
                != {("audio_seconds", "decimal")}
            ):
                raise ValueError("beta estimate is only for Singapore Fun-ASR captions")
            if (
                self.effective_from is None
                or self.effective_until is None
                or self.rules_verified
                or self.max_work_verified
                or decimal_value(self.meters[0].rate) <= 0
            ):
                raise ValueError(
                    "beta estimate requires a positive rate, expiry and unverified rules and work bound"
                )
        if self.status == "local_zero":
            if not self.binding.endpoint.startswith("local://"):
                raise ValueError("local zero must bind a trusted local deployment")
            if any(decimal_value(meter.rate) != 0 for meter in self.meters):
                raise ValueError("local zero rates must be explicitly zero")
            if decimal_value(self.minimum_native_amount) != 0:
                raise ValueError("local zero cannot have a minimum charge")
        if (
            self.effective_from
            and self.effective_until
            and self.effective_until <= self.effective_from
        ):
            raise ValueError("invalid tariff interval")
        return self


class PriceCatalog(FileModel):
    schema_version: Literal[1] = 1
    version: Identifier
    profiles: tuple[PriceProfile, ...]

    @model_validator(mode="after")
    def unique_profiles(self):
        if len({profile.id for profile in self.profiles}) != len(self.profiles):
            raise ValueError("duplicate price profile")
        offered = [p for p in self.profiles if p.offerable]
        for index, left in enumerate(offered):
            for right in offered[index + 1 :]:
                if left.feature != right.feature or left.binding != right.binding:
                    continue
                left_start, right_start = left.effective_from, right.effective_from
                if (
                    left.effective_until is None or right_start < left.effective_until
                ) and (
                    right.effective_until is None or left_start < right.effective_until
                ):
                    raise ValueError("ambiguous active price bindings")
        return self


class FxRate(FileModel):
    currency: Literal["CNY"]
    usd_per_unit: str
    effective_from: datetime
    effective_until: datetime
    source: str

    @model_validator(mode="after")
    def valid_rate(self):
        if decimal_value(self.usd_per_unit) <= 0:
            raise ValueError("FX must be positive")
        if any(
            instant.utcoffset() is None
            for instant in (self.effective_from, self.effective_until)
        ):
            raise ValueError("FX timestamps require a timezone")
        if self.effective_until <= self.effective_from:
            raise ValueError("invalid FX interval")
        return self


class FxConfig(FileModel):
    schema_version: Literal[1] = 1
    version: Identifier
    rates: tuple[FxRate, ...] = ()

    @model_validator(mode="after")
    def unique_currency(self):
        if len({rate.currency for rate in self.rates}) != len(self.rates):
            raise ValueError("duplicate FX currency")
        return self


class BudgetLimits(FileModel):
    user_daily_usd: str | None = None
    user_monthly_usd: str | None = None
    global_daily_usd: str | None = None
    global_monthly_usd: str | None = None

    @field_validator("*")
    @classmethod
    def validate_amount(cls, value):
        if value is not None:
            decimal_value(value)
        return value


class FeatureLimits(FileModel):
    profile_ids: tuple[Identifier, ...] = ()
    unit: Literal["actions", "characters", "milliseconds", "images", "pages"]
    daily: int | None = Field(default=None, ge=0, le=MAX_I64)
    monthly: int | None = Field(default=None, ge=0, le=MAX_I64)
    starts_per_minute: int | None = Field(default=None, ge=0, le=10000)
    max_input_units: int | None = Field(default=None, ge=0, le=MAX_I64)
    max_output_units: int | None = Field(default=None, ge=0, le=MAX_I64)
    max_duration_seconds: int | None = Field(default=None, ge=0, le=86400)
    max_attempts_per_operation: int | None = Field(default=None, ge=1, le=100)
    workflows: dict[Identifier, "WorkLimits"] = {}


class WorkLimits(FileModel):
    max_input_units: int = Field(gt=0, le=MAX_I64)
    max_output_units: int = Field(gt=0, le=MAX_I64)
    max_attempts: int = Field(ge=1, le=100)


class UsagePolicy(FileModel):
    schema_version: Literal[1] = 1
    id: Identifier = "free_v1"
    version: Identifier
    budgets: BudgetLimits
    features: dict[Feature, FeatureLimits]
