from pydantic import SecretStr
import pytest

from app.config import Settings
from app.services.core import operations_health


def configured(**values):
    return Settings(
        _env_file=None,
        **{
            "DATABASE_URL": "postgresql+asyncpg://test-only.invalid/operations",
            "OPERATIONS_READ_KEY": SecretStr("k" * 48),
            "OPERATIONS_EXPECTED_PRODUCERS": 1,
            "LUMORALINGO_LOCAL_DATABASE_PATH": "",
            "LUMORALINGO_LOCAL_PROFILE_ID": "",
            "LUMORALINGO_EMBEDDED_BACKEND": False,
            **values,
        },
    )


@pytest.mark.parametrize("environment", ["", "prd"])
def test_release_environment_is_not_inferred_from_sentry(environment):
    collector = operations_health.OperationsCounters(
        None,
        configured(
            SENTRY_ENVIRONMENT="production",
            OPERATIONS_ENVIRONMENT=environment,
        ),
    )
    assert collector.environment == "unknown"


def test_configuration_is_explicit_and_invalid_numbers_disable_safely():
    assert operations_health.enabled(configured())
    for value in ("", "mistyped", -1, 65):
        config = configured(OPERATIONS_EXPECTED_PRODUCERS=value)
        assert config.OPERATIONS_EXPECTED_PRODUCERS == 0
        assert not operations_health.enabled(config)
    for key in ("", " " * 48, "short"):
        assert not operations_health.enabled(configured(OPERATIONS_READ_KEY=key))


@pytest.mark.parametrize(
    "marker,value",
    [
        ("LUMORALINGO_LOCAL_DATABASE_PATH", "private-local.sqlite"),
        ("LUMORALINGO_LOCAL_PROFILE_ID", "local-profile"),
        ("LUMORALINGO_EMBEDDED_BACKEND", True),
        ("DATABASE_URL", "sqlite+aiosqlite:///owned-test.db"),
        ("DATABASE_URL", "sqlite:///owned-test.db"),
    ],
)
def test_local_only_never_exposes_inherited_fleet_health(marker, value):
    assert not operations_health.enabled(configured(**{marker: value}))


def test_frozen_backend_is_off_even_with_valid_hosted_configuration(monkeypatch):
    monkeypatch.setattr(operations_health.sys, "frozen", True, raising=False)
    assert not operations_health.enabled(configured())
