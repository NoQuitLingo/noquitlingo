import asyncio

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
            "NOQUITLINGO_LOCAL_DATABASE_PATH": "",
            "NOQUITLINGO_LOCAL_PROFILE_ID": "",
            "NOQUITLINGO_EMBEDDED_BACKEND": False,
            **values,
        },
    )


@pytest.mark.parametrize("environment", ["", "unknown"])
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
        ("NOQUITLINGO_LOCAL_DATABASE_PATH", "private-local.sqlite"),
        ("NOQUITLINGO_LOCAL_PROFILE_ID", "local-profile"),
        ("NOQUITLINGO_EMBEDDED_BACKEND", True),
        ("DATABASE_URL", "sqlite+aiosqlite:///owned-test.db"),
        ("DATABASE_URL", "sqlite:///owned-test.db"),
    ],
)
def test_local_only_never_exposes_inherited_fleet_health(marker, value):
    assert not operations_health.enabled(configured(**{marker: value}))


@pytest.mark.asyncio
async def test_managed_drain_includes_isolated_sql_cancellation_cleanup(
    tmp_path, monkeypatch
):
    from app.services.core.deployment_runtime import DeploymentRuntime

    async def no_sql(self):
        return True

    monkeypatch.setattr(operations_health, "get_async_session_factory", lambda: None)
    monkeypatch.setattr(operations_health.OperationsCounters, "_heartbeat", no_sql)
    monkeypatch.setattr(operations_health.OperationsCounters, "_retire", no_sql)
    runtime = DeploymentRuntime(tmp_path, "app", "v1")
    await runtime.start()
    runtime.serving()
    finish = asyncio.Event()

    async def blocked_driver_cleanup():
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            await finish.wait()

    try:
        async with operations_health.operations_lifespan(configured()):
            collector = operations_health._current
            await collector._bounded(blocked_driver_cleanup, 0.01)
            await runtime.drain()
            runtime.seal()
            assert runtime.snapshot()["background_jobs"] == 1
            assert not runtime.snapshot()["can_stop"]
            finish.set()
            await asyncio.gather(*collector.jobs)
            assert runtime.snapshot()["background_jobs"] == 0
    finally:
        finish.set()
        await runtime.close()


def test_frozen_backend_is_off_even_with_valid_hosted_configuration(monkeypatch):
    monkeypatch.setattr(operations_health.sys, "frozen", True, raising=False)
    assert not operations_health.enabled(configured())
