"""Independent arithmetic and file-boundary contracts; no app/settings imports."""

import json
from datetime import datetime, timezone
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.models.usage.pricing import (
    CapacityPolicy,
    FxConfig,
    PriceCatalog,
    PriceProfile,
)
from app.services.usage.configuration import (
    ConfigurationError,
    load_configuration,
    read_json,
)
from app.services.usage.pricing import (
    PriceSnapshot,
    PricingError,
    budget_micro_usd,
    calculate_cost,
    snapshot_price,
)
from tests.helpers.usage import fixed_estimate

NOW = datetime(2026, 10, 30, tzinfo=timezone.utc)
ROOT = Path(__file__).resolve().parents[1]


def profile_data():
    return {
        "id": "test_text",
        "revision": "test-v1",
        "feature": "text_ai",
        "status": "approved",
        "binding": {
            "account_ref": "test",
            "provider": "fake",
            "endpoint": "http://127.0.0.1:9191/v1",
            "protocol": "chat_completions",
            "region": "test",
            "requested_model": "fake-text",
            "returned_models": ["fake-text"],
            "plan": "test",
        },
        "native_currency": "USD",
        "effective_from": "2026-01-01T00:00:00Z",
        "reviewed_on": "2026-10-30",
        "billing_entity": "request",
        "usage_contract": "deepseek_chat_v1",
        "rules_verified": True,
        "max_work_verified": True,
        "meters": [
            {
                "name": "uncached_input_tokens",
                "unit": "tokens",
                "rate": "0.30",
                "per_units": 1000000,
                "quantity_increment": "1",
                "minimum_quantity": "0",
            },
            {
                "name": "cached_input_tokens",
                "unit": "tokens",
                "rate": "0.006",
                "per_units": 1000000,
                "quantity_increment": "1",
                "minimum_quantity": "0",
            },
            {
                "name": "output_tokens",
                "unit": "tokens",
                "rate": "1.20",
                "per_units": 1000000,
                "quantity_increment": "1",
                "minimum_quantity": "0",
            },
        ],
    }


def make_snapshot(data=None, fx=None, *, now=NOW):
    profile = PriceProfile.model_validate_json(json.dumps(data or profile_data()))
    return snapshot_price(
        profile,
        fx or FxConfig(version="test-v1"),
        now=now,
        catalog_version="test-v1",
        bundle_hash="test-hash",
    )


def test_disjoint_cache_output_and_snapshot_survive_price_edit():
    data = profile_data()
    snapshot = make_snapshot(data)
    # Ordinary receipts must remain readable by older strict profile schemas.
    assert "off_peak" not in snapshot.to_dict()["profile"]
    data["meters"][2]["rate"] = "999"
    cost = calculate_cost(
        PriceSnapshot.from_dict(snapshot.to_dict()),
        {
            "uncached_input_tokens": 200,
            "cached_input_tokens": 800,
            "output_tokens": 300,
        },
    )
    assert str(cost.native_amount) == "531/1250000"  # USD 0.0004248
    assert cost.micro_usd == 425


def test_new_work_uses_fixed_rates_but_preserves_legacy_receipts():
    data = profile_data()
    data["off_peak"] = {
        "start_minute_utc": 1320,
        "end_minute_utc": 240,
        "rates": {"uncached_input_tokens": "0.12", "output_tokens": "0.80"},
    }
    profile = PriceProfile.model_validate_json(json.dumps(data))
    quantities = {
        "uncached_input_tokens": 1000,
        "cached_input_tokens": 1000,
        "output_tokens": 1000,
    }
    for instant in (NOW, NOW.replace(day=31, hour=12)):
        snapshot = snapshot_price(
            profile,
            FxConfig(version="test"),
            now=instant,
            catalog_version="test",
            bundle_hash="sample",
        )
        assert calculate_cost(snapshot, quantities, reservation=True).micro_usd == 1506
        receipt = PriceSnapshot.from_dict(snapshot.to_dict())
        assert calculate_cost(receipt, quantities).micro_usd == 1506

    # A pre-existing receipt already chose a rate; never reprice it.
    saved = snapshot.to_dict()
    saved.update(profile=data, off_peak=True)
    assert calculate_cost(PriceSnapshot.from_dict(saved), quantities).micro_usd == 926

    data["off_peak"]["rates"]["output_tokens"] = "1.21"
    with pytest.raises(ValidationError, match="off-peak"):
        PriceProfile.model_validate_json(json.dumps(data))


def test_round_once_per_entity_including_positive_submicro_charge():
    snapshot = make_snapshot()
    assert (
        calculate_cost(
            snapshot,
            {"uncached_input_tokens": 0, "cached_input_tokens": 1, "output_tokens": 0},
        ).micro_usd
        == 1
    )
    assert (
        calculate_cost(
            snapshot,
            {
                "uncached_input_tokens": 0,
                "cached_input_tokens": 1000,
                "output_tokens": 0,
            },
        ).micro_usd
        == 6
    )


def test_duration_quantity_rounding_minimum_and_exact_fraction():
    data = profile_data()
    data["meters"] = [
        {
            "name": "audio_seconds",
            "unit": "seconds",
            "rate": "0.0077",
            "per_units": 60,
            "quantity_kind": "decimal",
            "quantity_increment": "1",
            "minimum_quantity": "3",
        }
    ]
    snapshot = make_snapshot(data)
    assert calculate_cost(snapshot, {"audio_seconds": "14"}).micro_usd == 1797
    assert calculate_cost(snapshot, {"audio_seconds": "0.1"}).micro_usd == 385
    assert calculate_cost(snapshot, {"audio_seconds": "0"}).micro_usd == 0


@pytest.mark.parametrize("estimated", [False, True])
def test_fx_is_explicit_and_captured(estimated):
    data = profile_data()
    if estimated:
        data = fixed_estimate(data)
        data.update(usage_contract="dashscope_chat_v1", billing_entity="response")
    data["native_currency"] = "CNY"
    with pytest.raises(PricingError, match="FX"):
        make_snapshot(data)
    fx = FxConfig.model_validate_json(
        json.dumps(
            {
                "version": "synthetic-test-only",
                "rates": [
                    {
                        "currency": "CNY",
                        "usd_per_unit": "0.14",
                        "effective_from": "2026-01-01T00:00:00Z",
                        "effective_until": "2027-01-01T00:00:00Z",
                        "source": "synthetic test input",
                    }
                ],
            }
        )
    )
    snapshot = make_snapshot(data, fx)
    with pytest.raises(PricingError, match="expired FX"):
        make_snapshot(data, fx, now=fx.rates[0].effective_until)
    cost = calculate_cost(
        snapshot,
        {
            "uncached_input_tokens": 200,
            "cached_input_tokens": 800,
            "output_tokens": 300,
        },
    )
    assert cost.micro_usd == 60
    assert str(cost.native_amount) == "531/1250000"


@pytest.mark.parametrize("value", [True, 0.3, "-1", "NaN", "Infinity", "1e-100"])
def test_invalid_usage_never_becomes_free(value):
    with pytest.raises(PricingError):
        calculate_cost(
            make_snapshot(),
            {
                "uncached_input_tokens": value,
                "cached_input_tokens": 0,
                "output_tokens": 0,
            },
        )


def test_extra_missing_fractional_meters_and_overflow_reject():
    snapshot = make_snapshot()
    for usage in (
        {},
        {"extra": 1},
        {"uncached_input_tokens": "0.5", "cached_input_tokens": 0, "output_tokens": 0},
        {"uncached_input_tokens": 2**63, "cached_input_tokens": 0, "output_tokens": 0},
    ):
        with pytest.raises(PricingError):
            calculate_cost(snapshot, usage)
    data = profile_data()
    data["meters"][0]["rate"] = "1e30"
    with pytest.raises(PricingError, match="overflow"):
        calculate_cost(
            make_snapshot(data),
            {"uncached_input_tokens": 1, "cached_input_tokens": 0, "output_tokens": 0},
        )


def test_unapproved_expired_and_unknown_rule_cannot_admit():
    for changes in (
        {"status": "reference"},
        {"status": "synthetic"},
        {"status": "unresolved"},
        {"effective_until": "2026-10-29T00:00:00Z"},
    ):
        data = {**profile_data(), **changes}
        with pytest.raises(PricingError):
            make_snapshot(data)
    data = profile_data()
    data["meters"][0]["quantity_increment"] = None
    with pytest.raises(ValidationError):
        make_snapshot(data)


def test_fixed_estimate_requires_an_explicit_binding_contract_and_positive_rates():
    data = fixed_estimate(profile_data())
    for change in (
        {"status": "approved"},
        {"rules_verified": True},
        {"max_work_verified": True},
        {"effective_from": None},
        {"binding": {**data["binding"], "account_ref": "unbound"}},
        {"binding": {**data["binding"], "protocol": "live_session"}},
        {"usage_contract": "unknown"},
        {"meters": data["meters"][:-1]},
    ):
        with pytest.raises(ValidationError):
            make_snapshot({**data, **change})
    for value in (None, "0"):
        data["meters"][1]["rate"] = value
        with pytest.raises(ValidationError):
            make_snapshot(data)
    # Captions still require explicit PCM rounding and minimum quantities.
    with pytest.raises(ValidationError):
        make_snapshot(fixed_estimate(beta_caption_data()))


def beta_caption_data():
    data = profile_data()
    data.update(
        feature="realtime_captions",
        status="beta_estimate",
        billing_entity="task",
        usage_contract="pcm16_duration_v1",
        effective_until="2026-10-31T00:00:00Z",
        rules_verified=False,
        max_work_verified=False,
    )
    data["binding"].update(
        provider="fun_asr",
        endpoint="wss://asr.example.invalid/api-ws/v1/inference",
        protocol="live_session",
        region="ap-southeast-1",
        requested_model="fun-asr-realtime",
        returned_models=["fun-asr-realtime"],
    )
    data["meters"] = [
        {
            "name": "audio_seconds",
            "unit": "seconds",
            "rate": "0.0001",
            "per_units": 1,
            "quantity_kind": "decimal",
            "quantity_increment": "1",
            "minimum_quantity": "1",
        }
    ]
    return data


def test_beijing_caption_tariff_is_not_a_singapore_alias_or_beta():
    data = beta_caption_data()
    data["binding"].update(
        region="cn-beijing",
        requested_model="fun-asr-realtime-2026-02-28",
        returned_models=["fun-asr-realtime-2026-02-28"],
    )
    with pytest.raises(ValidationError):
        make_snapshot(data)
    data["status"] = "fixed_estimate"
    assert (
        calculate_cost(make_snapshot(data), {"audio_seconds": "1.1"}).micro_usd == 200
    )
    data["binding"]["region"] = "ap-southeast-1"
    with pytest.raises(ValidationError):
        make_snapshot(data)


def test_shared_asr_model_cannot_use_another_regions_tariff():
    data = beta_caption_data()
    data["status"] = "fixed_estimate"
    data["binding"]["endpoint"] = (
        "wss://fixture.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference"
    )
    with pytest.raises(ValidationError, match="pricing region"):
        PriceCatalog.model_validate_json(
            json.dumps({"version": "test", "profiles": [data]})
        )
    with pytest.raises(PricingError, match="pricing region"):
        make_snapshot(data)

    data["binding"]["region"] = "cn-beijing"
    historical = make_snapshot(data).to_dict()
    historical["profile"]["binding"]["region"] = "ap-southeast-1"
    assert (
        calculate_cost(
            PriceSnapshot.from_dict(historical), {"audio_seconds": "2"}
        ).micro_usd
        == 200
    )


def test_fixed_caption_and_fx_need_no_end_date():
    data = beta_caption_data()
    data.update(status="fixed_estimate", native_currency="CNY")
    del data["effective_until"]
    fx = FxConfig.model_validate_json(
        json.dumps(
            {
                "version": "manual",
                "rates": [
                    {
                        "currency": "CNY",
                        "usd_per_unit": "0.14",
                        "effective_from": "2026-12-30T00:00:00Z",
                        "source": "synthetic test input",
                    }
                ],
            }
        )
    )
    with pytest.raises(PricingError, match="FX"):
        make_snapshot(data, fx, now=NOW)
    snapshot = make_snapshot(data, fx, now=datetime(2030, 1, 1, tzinfo=timezone.utc))
    # Four rounded seconds at 0.0001 CNY, converted at the captured rate.
    assert calculate_cost(snapshot, {"audio_seconds": "3.25"}).micro_usd == 56


def test_beta_caption_price_can_be_allowlisted_but_expires(tmp_path):
    data = beta_caption_data()
    bundle = {
        "provider-prices.json": {"version": "beta-test", "profiles": [data]},
        "usage-fx.json": {"version": "beta-test"},
        "usage-free-v1.json": {
            "version": "beta-test",
            "budgets": {
                "user_daily_usd": "1",
                "user_monthly_usd": "30",
                "global_daily_usd": "10",
                "global_monthly_usd": "300",
            },
            "features": {
                "realtime_captions": {
                    "profile_ids": [data["id"]],
                    "unit": "milliseconds",
                    "daily": 1800000,
                    "monthly": 18000000,
                    "starts_per_minute": 6,
                    "max_input_units": 1800000,
                    "max_output_units": 1,
                    "max_duration_seconds": 1800,
                    "max_attempts_per_operation": 1,
                }
            },
        },
    }
    for name, value in bundle.items():
        (tmp_path / name).write_text(json.dumps(value), encoding="utf-8")
    config = load_configuration(tmp_path)
    profile = config.profile(data["id"])
    snapshot = make_snapshot(profile.model_dump(mode="json"), config.fx)
    assert calculate_cost(snapshot, {"audio_seconds": "3.25"}).micro_usd == 400
    with pytest.raises(PricingError, match="expired"):
        snapshot_price(
            profile,
            config.fx,
            now=profile.effective_until,
            catalog_version=config.catalog.version,
            bundle_hash=config.content_hash,
        )


@pytest.mark.parametrize(
    "change",
    ["file_model", "no_expiry", "claims_verified"],
)
def test_beta_estimate_is_not_a_general_approval(change):
    data = beta_caption_data()
    if change == "file_model":
        data["binding"]["requested_model"] = "fun-asr"
    elif change == "no_expiry":
        data["effective_until"] = None
    else:
        data["rules_verified"] = True
    with pytest.raises(ValidationError, match="beta estimate"):
        make_snapshot(data)


def test_unit_mismatch_ambiguous_binding_and_secret_endpoint_reject():
    data = profile_data()
    duplicate = {**data, "id": "duplicate"}
    with pytest.raises(ValidationError, match="ambiguous"):
        PriceCatalog.model_validate_json(
            json.dumps({"version": "test", "profiles": [data, duplicate]})
        )
    data["binding"]["endpoint"] = "https://name:placeholder@example.invalid"
    with pytest.raises(ValidationError):
        make_snapshot(data)
    data = profile_data()
    data["meters"][0]["unit"] = "seconds"
    with pytest.raises(ValidationError):
        make_snapshot(data)


def test_optional_reading_limits_preserve_existing_bundle_revisions():
    previous = dict(
        user_operations=2,
        global_operations=9,
        user_attempts=4,
        global_attempts=9,
        user_voice=1,
        user_queued=1,
    )
    # The revision hashes the serialized policy, including its capacity object.
    assert CapacityPolicy(**previous).model_dump(mode="json") == previous
    for field in (
        "user_collocation_waiting_sentences",
        "user_collocation_prefetch_batches",
    ):
        disabled = {**previous, field: 0}
        assert CapacityPolicy(**disabled).model_dump(mode="json") == disabled
        for invalid in (-1, True, "2"):
            with pytest.raises(ValidationError):
                CapacityPolicy(**previous, **{field: invalid})


def test_repository_defaults_are_unoffered_and_missing_budgets_are_zero():
    config = load_configuration(ROOT / "config/usage")
    assert all(not feature.profile_ids for feature in config.policy.features.values())
    assert all(
        budget_micro_usd(value) == 0
        for value in config.policy.budgets.model_dump().values()
    )
    assert budget_micro_usd("0.0000019") == 1
    assert all(profile.status == "reference" for profile in config.catalog.profiles)


def test_duplicate_json_and_error_values_are_not_echoed(tmp_path):
    path = tmp_path / "test.json"
    path.write_text('{"version":"one","version":"two","profiles":[]}', encoding="utf-8")
    with pytest.raises(ConfigurationError, match="duplicate"):
        read_json(path, PriceCatalog)
    path.write_text(
        '{"version":"DO NOT ECHO THIS VALUE","profiles":[]}', encoding="utf-8"
    )
    with pytest.raises(ConfigurationError) as result:
        read_json(path, PriceCatalog)
    assert "DO NOT ECHO" not in str(result.value)
