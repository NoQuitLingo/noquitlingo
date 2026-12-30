"""Load one versioned, credential-free configuration bundle from JSON files."""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from app.models.usage.pricing import (
    FxConfig,
    PriceCatalog,
    PriceProfile,
    UsagePolicy,
)
from app.services.usage.pricing import (
    PricingError,
    budget_micro_usd,
    content_hash,
    snapshot_price,
)


class ConfigurationError(ValueError):
    pass


def _unique_object(pairs: list[tuple[str, object]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ConfigurationError("duplicate JSON field")
        result[key] = value
    return result


def read_json(path: Path, model):
    try:
        text = path.read_text(encoding="utf-8")
        # Reject duplicate fields before Pydantic's JSON parser accepts the last.
        json.loads(text, object_pairs_hook=_unique_object)
        return model.model_validate_json(text)
    except (OSError, ValueError, RecursionError) as exc:
        # Model errors hide inputs, but unexpected file content must never be logged.
        if hasattr(exc, "errors"):
            details = "; ".join(
                f"{'.'.join(map(str, item['loc']))}: {item['type']}"
                for item in exc.errors(include_input=False, include_context=False)
            )
        elif isinstance(exc, ConfigurationError):
            details = str(exc)
        else:
            details = type(exc).__name__
        raise ConfigurationError(f"{path.name}: {details}") from None


@dataclass(frozen=True)
class UsageConfiguration:
    catalog: PriceCatalog
    fx: FxConfig
    policy: UsagePolicy
    content_hash: str

    def profile(self, profile_id: str) -> PriceProfile:
        profile = next((p for p in self.catalog.profiles if p.id == profile_id), None)
        if profile is None:
            raise ConfigurationError("unknown profile reference")
        return profile


def load_configuration(directory: Path) -> UsageConfiguration:
    return load_configuration_files(
        directory / "provider-prices.json",
        directory / "usage-fx.json",
        directory / "usage-free-v1.json",
    )


def load_configuration_files(
    catalog_path: Path, fx_path: Path, policy_path: Path
) -> UsageConfiguration:
    catalog = read_json(catalog_path, PriceCatalog)
    fx = read_json(fx_path, FxConfig)
    policy = read_json(policy_path, UsagePolicy)
    profiles = {profile.id: profile for profile in catalog.profiles}
    for feature, limits in policy.features.items():
        if len(set(limits.profile_ids)) != len(limits.profile_ids):
            raise ConfigurationError(f"{feature}: duplicate profile reference")
        # One upstream tariff can serve different product counters. A publisher
        # allowance must never authorize a clip, upload, or alignment operation.
        publisher = feature == "publisher_transcription"
        catalog_feature = "audio_transcription" if publisher else feature
        for profile_id in limits.profile_ids:
            profile = profiles.get(profile_id)
            if profile is None or profile.feature != catalog_feature:
                raise ConfigurationError(f"{feature}: invalid profile reference")
            if feature == "audio_transcription" and profile.status == "fixed_estimate":
                raise ConfigurationError(
                    "fixed audio estimates require publisher_transcription"
                )
            if publisher and (
                limits.unit != "milliseconds" or not profile.is_publisher_tariff
            ):
                raise ConfigurationError(
                    "publisher transcription requires a task duration receipt"
                )
            if feature == "podcast_clip" and (
                not profile.is_fun_asr_pcm_tariff
                or limits.unit != "actions"
                or limits.max_attempts_per_operation != 1
            ):
                raise ConfigurationError(
                    "Clip requires one short audio task per action"
                )
            if not profile.offerable:
                raise ConfigurationError(
                    f"{feature}: reference/unresolved/test profile cannot be offered"
                )
        if limits.profile_ids:
            periods = (
                (limits.weekly,)
                if limits.weekly is not None
                else (limits.daily, limits.monthly)
            )
            required = (
                *periods,
                limits.starts_per_minute,
                limits.max_input_units,
                limits.max_output_units,
                limits.max_attempts_per_operation,
            )
            if any(value is None or value <= 0 for value in required):
                raise ConfigurationError(
                    f"{feature}: offered profile needs explicit positive limits"
                )
            if feature in {
                "realtime_conversation",
                "realtime_captions",
                "publisher_transcription",
                "podcast_clip",
                "interactive_speech",
            }:
                if not limits.max_duration_seconds:
                    raise ConfigurationError(f"{feature}: session duration is required")
    try:
        for amount in policy.budgets.model_dump().values():
            budget_micro_usd(amount)
    except PricingError as exc:
        raise ConfigurationError(str(exc)) from None
    payload = {
        "catalog": catalog.model_dump(mode="json"),
        "fx": fx.model_dump(mode="json"),
        "policy": policy.model_dump(mode="json"),
    }
    return UsageConfiguration(catalog, fx, policy, content_hash(payload))


def validate_activation(
    config: UsageConfiguration, *, account_ref: str, now: datetime
) -> None:
    """Reject unsafe candidates before swapping a working hosted configuration."""
    paid = False
    for feature, limits in config.policy.features.items():
        expected_unit = {
            "text_ai": "actions",
            "podcast_clip": "actions",
            "paid_speech": "characters",
            "interactive_speech": "characters",
            "ocr": "pages",
        }.get(feature, "milliseconds")
        if limits.unit != expected_unit:
            raise ConfigurationError("incorrect allowance unit")
        for profile_id in limits.profile_ids:
            profile = config.profile(profile_id)
            if profile.binding.account_ref != account_ref:
                raise ConfigurationError("provider account mismatch")
            paid |= profile.status != "local_zero"
            try:
                snapshot_price(
                    profile,
                    config.fx,
                    now=now,
                    catalog_version=config.catalog.version,
                    bundle_hash=config.content_hash,
                )
            except PricingError as exc:
                raise ConfigurationError("inapplicable tariff or FX") from exc
    if paid and not all(
        budget_micro_usd(amount) > 0
        for amount in config.policy.budgets.model_dump().values()
    ):
        raise ConfigurationError("paid profiles require all spending ceilings")
