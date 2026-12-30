"""Exact arithmetic shared by reservations, settlement, and offline preview."""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal, localcontext
from fractions import Fraction
from hashlib import sha256
from typing import Mapping

from app.models.usage.pricing import MAX_I64, FxConfig, PriceProfile, decimal_value

CALCULATION_VERSION = "exact-v1"


class PricingError(ValueError):
    """An unresolved tariff or invalid quantity must never become a zero cost."""


def exact(value: object) -> Fraction:
    try:
        return Fraction(decimal_value(value))
    except ValueError as exc:
        raise PricingError(str(exc)) from exc


def ceil_exact(value: Fraction) -> int:
    return -(-value.numerator // value.denominator)


def decimal_display(value: Fraction) -> str:
    with localcontext() as context:
        context.prec = 60
        return format(Decimal(value.numerator) / Decimal(value.denominator), "f")


def canonical_json(value: object) -> str:
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False
    )


def content_hash(value: object) -> str:
    return sha256(canonical_json(value).encode()).hexdigest()


@dataclass(frozen=True)
class PriceSnapshot:
    """Serialized values make an attempt independent of later mutable config."""

    profile_json: str
    fx_json: str
    catalog_version: str
    bundle_hash: str
    calculation_version: str = CALCULATION_VERSION
    off_peak: bool = False

    def to_dict(self) -> dict:
        return {
            "profile": json.loads(self.profile_json),
            "fx": json.loads(self.fx_json),
            "catalog_version": self.catalog_version,
            "bundle_hash": self.bundle_hash,
            "calculation_version": self.calculation_version,
            **({"off_peak": True} if self.off_peak else {}),
        }

    @classmethod
    def from_dict(cls, value: dict) -> PriceSnapshot:
        if value.get("calculation_version") != CALCULATION_VERSION:
            raise PricingError("unsupported calculation snapshot")
        return cls(
            canonical_json(value["profile"]),
            canonical_json(value["fx"]),
            value["catalog_version"],
            value["bundle_hash"],
            off_peak=value.get("off_peak") is True,
        )


@dataclass(frozen=True)
class Cost:
    native_currency: str
    native_amount: Fraction
    usd_amount: Fraction
    micro_usd: int
    billed_quantities: Mapping[str, str]

    def to_dict(self) -> dict:
        return {
            "native_currency": self.native_currency,
            "native_amount": decimal_display(self.native_amount),
            "native_amount_fraction": str(self.native_amount),
            "usd_amount_fraction": str(self.usd_amount),
            "micro_usd": self.micro_usd,
            "billed_quantities": dict(self.billed_quantities),
        }


def snapshot_price(
    profile: PriceProfile,
    fx: FxConfig,
    *,
    now: datetime,
    catalog_version: str,
    bundle_hash: str,
    production: bool = True,
) -> PriceSnapshot:
    if now.utcoffset() is None:
        raise PricingError("pricing time must include a timezone")
    if production:
        if not profile.offerable:
            raise PricingError("profile is not approved for paid admission")
        if profile.effective_from is None or now < profile.effective_from:
            raise PricingError("tariff is not yet applicable")
        if profile.effective_until is not None and now >= profile.effective_until:
            raise PricingError("tariff has expired")
    conversion: dict = {"version": fx.version, "currency": "USD", "usd_per_unit": "1"}
    if profile.native_currency != "USD":
        rate = next(
            (r for r in fx.rates if r.currency == profile.native_currency), None
        )
        if rate is None or not rate.effective_from <= now < rate.effective_until:
            raise PricingError("missing or expired FX")
        conversion = {"version": fx.version, **rate.model_dump(mode="json")}
    utc = now.astimezone(timezone.utc)
    serialized = profile.model_dump(mode="json")
    # Older strict readers can still settle ordinary tariffs during an App
    # rollout. A discount schedule, when present, requires a capable reader.
    if profile.off_peak is None:
        serialized.pop("off_peak")
    return PriceSnapshot(
        canonical_json(serialized),
        canonical_json(conversion),
        catalog_version,
        bundle_hash,
        off_peak=profile.off_peak is not None
        and profile.off_peak.includes(utc.hour * 60 + utc.minute),
    )


def calculate_cost(
    snapshot: PriceSnapshot,
    quantities: Mapping[str, object],
    *,
    reservation: bool = False,
) -> Cost:
    """Price one complete billing entity, or its cumulative settlement target.

    Adapters supply disjoint quantities. Do not round per event or sum cumulative
    totals. Calling with an updated total replaces the previous target.
    """
    if snapshot.calculation_version != CALCULATION_VERSION:
        raise PricingError("unsupported calculation version")
    profile = PriceProfile.model_validate_json(snapshot.profile_json)
    conversion = json.loads(snapshot.fx_json)
    if set(quantities) != {meter.name for meter in profile.meters}:
        raise PricingError(
            "supply all declared meters, including zeros, with no extras"
        )
    fx = exact(conversion["usd_per_unit"])
    if fx <= 0 or (profile.native_currency == "USD" and fx != 1):
        raise PricingError("invalid snapshot FX")
    if conversion["currency"] != profile.native_currency:
        raise PricingError("snapshot FX currency mismatch")
    # The submission snapshot fixes the billing window. Holds always use peak
    # rates, even when the submission or a preflight falls in a discount window.
    discounts = (
        profile.off_peak.rates
        if not reservation and snapshot.off_peak and profile.off_peak is not None
        else {}
    )
    native = Fraction(0)
    billed: dict[str, str] = {}
    has_usage = False
    for meter in profile.meters:
        if meter.rate is None:
            raise PricingError(f"{profile.id}/{meter.name}: unresolved rate")
        quantity = exact(quantities[meter.name])
        if quantity > MAX_I64:
            raise PricingError("quantity overflow")
        if meter.quantity_kind == "integer" and quantity.denominator != 1:
            raise PricingError(f"{meter.name}: fractional count")
        if quantity:
            has_usage = True
            if meter.quantity_increment is not None:
                step = exact(meter.quantity_increment)
                quantity = ceil_exact(quantity / step) * step
            if meter.minimum_quantity is not None:
                quantity = max(quantity, exact(meter.minimum_quantity))
        billed[meter.name] = decimal_display(quantity)
        native += (
            quantity * exact(discounts.get(meter.name, meter.rate)) / meter.per_units
        )
    if has_usage:
        native = max(native, exact(profile.minimum_native_amount))
    usd = native * fx
    micro_usd = ceil_exact(usd * 1_000_000)
    if micro_usd > MAX_I64:
        raise PricingError("cost overflow")
    return Cost(profile.native_currency, native, usd, micro_usd, billed)


def budget_micro_usd(value: str | None) -> int:
    """Whole micro-USD ceilings never exceed the operator's configured amount."""
    if value is None:
        return 0
    amount = exact(value) * 1_000_000
    result = amount.numerator // amount.denominator
    if result > MAX_I64:
        raise PricingError("budget overflow")
    return result
