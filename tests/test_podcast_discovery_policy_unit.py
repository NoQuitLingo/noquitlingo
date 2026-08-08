import pytest

from app.config import Settings
from app.services.content.podcast.discovery import policy


def test_runtime_defaults_to_apple_only(monkeypatch):
    monkeypatch.setattr(policy, "settings", Settings(_env_file=None))

    runtime = policy.get_podcast_discovery_runtime_config()

    assert runtime.enabled_providers == ("apple",)
    assert runtime.timeout_seconds == policy.DEFAULT_DISCOVERY_TIMEOUT_SECONDS
    assert runtime.max_results == policy.DEFAULT_DISCOVERY_MAX_RESULTS


@pytest.mark.asyncio
async def test_policy_uses_every_explicitly_enabled_provider(monkeypatch):
    monkeypatch.setattr(
        policy,
        "settings",
        Settings(
            _env_file=None,
            PODCAST_DISCOVERY_ENABLED_PROVIDERS=["podcast_index", "apple"],
            PODCAST_DISCOVERY_ALLOW_EXPLICIT=True,
        ),
    )

    resolved = await policy.PodcastDiscoveryPolicyResolver().resolve()

    assert resolved.providers == ("podcast_index", "apple")
    assert resolved.allowed_languages == ("en",)
    assert resolved.allow_explicit is True


@pytest.mark.asyncio
async def test_legacy_primary_and_fallback_settings_are_ignored(monkeypatch):
    monkeypatch.setattr(
        policy,
        "settings",
        Settings(
            _env_file=None,
            PODCAST_DISCOVERY_ENABLED_PROVIDERS=["apple"],
            PODCAST_DISCOVERY_DEFAULT_PROVIDER="podcast_index",
            PODCAST_DISCOVERY_FALLBACK_PROVIDER="podcast_index",
        ),
    )

    resolved = await policy.PodcastDiscoveryPolicyResolver().resolve(object(), "user-1")

    assert resolved.providers == ("apple",)
    assert resolved.allow_explicit is False
