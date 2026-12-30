"""Explicit local fake-provider policy. Never load operator settings or prices."""

import json
from datetime import datetime, timezone

from app.models.usage.pricing import FxConfig, PriceCatalog, UsagePolicy
from app.services.usage.configuration import UsageConfiguration
from app.services.usage.pricing import content_hash

TEST_NOW = datetime(2026, 10, 30, tzinfo=timezone.utc)


def text_profile():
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


def fixed_estimate(profile):
    return {
        **profile,
        "status": "fixed_estimate",
        "rules_verified": False,
        "max_work_verified": False,
        "meters": [
            {**meter, "quantity_increment": None, "minimum_quantity": None}
            for meter in profile["meters"]
        ],
    }


def usage_config(
    *, budget="0.0012", user_budget=None, rate=None, version="test-v1", estimated=False
):
    profile = text_profile()
    if estimated:
        profile = fixed_estimate(profile)
    if rate:
        profile["meters"][0]["rate"] = rate
        profile["revision"] = version
    catalog = PriceCatalog.model_validate_json(
        json.dumps({"version": version, "profiles": [profile]})
    )
    policy = UsagePolicy.model_validate_json(
        json.dumps(
            {
                "version": version,
                "budgets": {
                    "user_daily_usd": user_budget or budget,
                    "user_monthly_usd": user_budget or budget,
                    "global_daily_usd": budget,
                    "global_monthly_usd": budget,
                },
                "features": {
                    "text_ai": {
                        "profile_ids": ["test_text"],
                        "unit": "actions",
                        "daily": 30,
                        "monthly": 500,
                        "starts_per_minute": 10,
                        "max_input_units": 10000,
                        "max_output_units": 2000,
                        "max_attempts_per_operation": 8,
                    }
                },
            }
        )
    )
    fx = FxConfig(version=version)
    return UsageConfiguration(
        catalog, fx, policy, content_hash({"version": version, "profile": profile})
    )
