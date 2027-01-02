"""Strict file contracts for server-owned tariffs; never include credentials."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.asr_config import (
    ALIYUN_FILE_HOSTS,
    ALIYUN_WORKSPACE,
    FUN_ASR_FLASH,
    FUN_ASR_REALTIME_MODELS,
)

MAX_I64 = 2**63 - 1
FUN_ASR_PUBLISHER_USAGE_CONTRACT = "fun_asr_publisher_duration_v1"
CHAT_USAGE_CONTRACTS = frozenset(
    {"deepseek_chat_v1", "openai_chat_v1", "dashscope_chat_v1", "minimax_chat_v1"}
)
CHAT_TOKEN_METERS = frozenset(
    {"uncached_input_tokens", "cached_input_tokens", "output_tokens"}
)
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
    "pages",
]
Feature = Literal[
    "text_ai",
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
    unit: Literal["tokens", "characters", "seconds", "pages"]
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

    @property
    def matches_asr_region(self) -> bool:
        if self.provider not in {"aliyun", "aliyun_official", "fun_asr"}:
            return True
        host = urlsplit(self.endpoint).hostname or ""
        workspace = ALIYUN_WORKSPACE.fullmatch(host)
        if workspace:
            return self.region == workspace[1]
        if host in ALIYUN_FILE_HOSTS.values():
            return ALIYUN_FILE_HOSTS.get(self.region) == host
        return True


class OffPeakRates(FileModel):
    """Legacy data for existing bundle hashes and previously priced receipts."""

    start_minute_utc: int = Field(ge=0, lt=1440)
    end_minute_utc: int = Field(ge=0, lt=1440)
    rates: dict[MeterName, str] = Field(min_length=1)

    @model_validator(mode="after")
    def nonempty_window(self):
        if self.start_minute_utc == self.end_minute_utc:
            raise ValueError("empty off-peak window")
        return self


class PriceProfile(FileModel):
    id: Identifier
    revision: Identifier
    feature: Feature | Literal["podcast_clip"]
    status: Literal[
        "unresolved",
        "reference",
        "synthetic",
        "approved",
        "local_zero",
        "fixed_estimate",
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
    off_peak: OffPeakRates | None = None

    @property
    def offerable(self) -> bool:
        return self.status in {
            "approved",
            "local_zero",
            "fixed_estimate",
            "beta_estimate",
        }

    @property
    def is_publisher_tariff(self) -> bool:
        return (
            self.feature == "audio_transcription"
            and self.binding.protocol == "publisher_url_transcription"
            and self.usage_contract == FUN_ASR_PUBLISHER_USAGE_CONTRACT
            and self.billing_entity == "task"
            and {meter.name for meter in self.meters} == {"audio_seconds"}
        )

    @property
    def is_fun_asr_pcm_tariff(self) -> bool:
        binding = self.binding
        models = FUN_ASR_REALTIME_MODELS.get(binding.region, ())
        if self.feature == "podcast_clip":
            route = (
                binding.provider == "aliyun"
                and binding.protocol == "short_audio"
                and binding.region in FUN_ASR_REALTIME_MODELS
                and binding.requested_model == FUN_ASR_FLASH
            )
        else:
            route = (
                self.feature == "realtime_captions"
                and binding.provider == "fun_asr"
                and binding.protocol == "live_session"
                and binding.requested_model in models
            )
        return (
            route
            and self.usage_contract == "pcm16_duration_v1"
            and self.billing_entity == "task"
            and len(self.meters) == 1
            and self.meters[0].name == "audio_seconds"
            and self.meters[0].quantity_kind == "decimal"
            and self.meters[0].quantity_increment is not None
            and self.meters[0].minimum_quantity is not None
        )

    @model_validator(mode="after")
    def valid_profile(self):
        decimal_value(self.minimum_native_amount)
        if len({meter.name for meter in self.meters}) != len(self.meters):
            raise ValueError("duplicate meter")
        if self.off_peak is not None:
            if self.feature != "text_ai" or self.billing_entity not in {
                "request",
                "response",
            }:
                raise ValueError("off-peak pricing requires a text request")
            peak = {m.name: m.rate for m in self.meters}
            for name, rate in self.off_peak.rates.items():
                if peak.get(name) is None or decimal_value(rate) > decimal_value(
                    peak[name]
                ):
                    raise ValueError("off-peak rate must not exceed its meter's rate")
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
        if self.status == "fixed_estimate":
            # Internal prices apply to the adapter's normalized units, not a
            # claim about the vendor's minima, rounding or final invoice.
            chat = (
                self.feature == "text_ai"
                and self.binding.protocol == "chat_completions"
                and self.usage_contract in CHAT_USAGE_CONTRACTS
                and self.billing_entity in {"request", "response"}
                and {meter.name for meter in self.meters} == CHAT_TOKEN_METERS
            )
            if not (chat or self.is_publisher_tariff or self.is_fun_asr_pcm_tariff):
                raise ValueError("unsupported fixed estimate contract")
            if (
                self.binding.account_ref.lower() == "unbound"
                or not self.binding.requested_model.strip()
                or not all(model.strip() for model in self.binding.returned_models)
                or self.effective_from is None
                or self.rules_verified
                or self.max_work_verified
                or self.off_peak is not None
                or any(
                    m.rate is None or decimal_value(m.rate) <= 0 for m in self.meters
                )
            ):
                raise ValueError("invalid fixed estimate binding, rate or verification")
        elif self.offerable and any(
            meter.rate is None
            or meter.quantity_increment is None
            or meter.minimum_quantity is None
            for meter in self.meters
        ):
            raise ValueError(
                "offered tariffs require resolved rates and quantity rules"
            )
        if self.status == "beta_estimate":
            if (
                self.feature != "realtime_captions"
                or self.binding.region != "ap-southeast-1"
                or not self.is_fun_asr_pcm_tariff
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
            # Validate new catalogs, not historical profiles read for settlement.
            if not left.binding.matches_asr_region:
                raise ValueError("ASR endpoint and pricing region disagree")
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
    effective_until: datetime | None = None
    source: str

    @model_validator(mode="after")
    def valid_rate(self):
        if decimal_value(self.usd_per_unit) <= 0:
            raise ValueError("FX must be positive")
        if any(
            instant is not None and instant.utcoffset() is None
            for instant in (self.effective_from, self.effective_until)
        ):
            raise ValueError("FX timestamps require a timezone")
        if (
            self.effective_until is not None
            and self.effective_until <= self.effective_from
        ):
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
    unit: Literal["actions", "characters", "milliseconds", "pages"]
    daily: int | None = Field(default=None, ge=0, le=MAX_I64)
    monthly: int | None = Field(default=None, ge=0, le=MAX_I64)
    weekly: int | None = Field(default=None, gt=0, le=MAX_I64)
    weekly_grace: int = Field(default=0, ge=0, le=MAX_I64)
    reserve_user_estimate: bool = False
    max_active_per_user: int | None = Field(default=None, ge=1, le=100)
    max_active_global: int | None = Field(default=None, ge=1, le=1000)
    queue_wait_seconds: int = Field(default=0, ge=0, le=60)
    dictation_max_seconds: int | None = Field(default=None, ge=1, le=86400)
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


class CapacityPolicy(FileModel):
    user_operations: int = Field(ge=1, le=100)
    global_operations: int = Field(ge=1, le=1000)
    user_attempts: int = Field(ge=1, le=100)
    global_attempts: int = Field(ge=1, le=1000)
    user_voice: int = Field(ge=1, le=10)
    user_queued: int = Field(ge=1, le=100)
    # Omitted controls must not change the content hash of existing bundles.
    user_collocation_waiting_sentences: int | None = Field(
        default=None, ge=0, le=100, exclude_if=lambda value: value is None
    )
    user_collocation_prefetch_batches: int | None = Field(
        default=None, ge=0, le=100, exclude_if=lambda value: value is None
    )


class UsagePolicy(FileModel):
    schema_version: Literal[1] = 1
    id: Identifier = "free_v1"
    version: Identifier
    budgets: BudgetLimits
    features: dict[
        Feature | Literal["publisher_transcription", "podcast_clip"], FeatureLimits
    ]
    capacity: CapacityPolicy | None = None
    text_routes: tuple[Literal["primary", "fallback"], ...] | None = Field(
        default=None, min_length=1, max_length=2
    )

    @model_validator(mode="after")
    def valid_overrides(self):
        if self.text_routes and len(set(self.text_routes)) != len(self.text_routes):
            raise ValueError("duplicate text routes")
        for name, limits in self.features.items():
            if limits.weekly is not None:
                if (
                    name != "publisher_transcription"
                    or limits.unit != "milliseconds"
                    or limits.daily is not None
                    or limits.monthly is not None
                    or limits.weekly + limits.weekly_grace > MAX_I64
                ):
                    raise ValueError(
                        "weekly allowance requires a separate publisher duration window"
                    )
            elif limits.weekly_grace:
                raise ValueError("weekly grace requires a weekly allowance")
            if limits.reserve_user_estimate and name != "publisher_transcription":
                raise ValueError(
                    "estimated user reservations require publisher receipts"
                )
            if limits.queue_wait_seconds and name != "paid_speech":
                raise ValueError("capacity waiting is for speech synthesis only")
            if limits.dictation_max_seconds is not None and name != "realtime_captions":
                raise ValueError("dictation duration requires captions")
        return self
