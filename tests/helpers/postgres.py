"""Canonical opt-in selection only; each owner retains its target and cleanup guards."""

import os

import pytest


def postgres_test_url(*, required: bool = False) -> str:
    value = os.environ.get("NOQUITLINGO_TEST_POSTGRES_URL", "").strip()
    if value:
        return value
    message = "NOQUITLINGO_TEST_POSTGRES_URL is not configured"
    if required:
        pytest.fail(message)
    pytest.skip(message)
