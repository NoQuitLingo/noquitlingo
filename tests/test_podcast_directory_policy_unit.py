import pytest

from app.config import Settings
from app.services.content.podcast.directory import policy


def test_runtime_defaults_to_apple_only(monkeypatch):
    monkeypatch.setattr(policy, "settings", Settings(_env_file=None))

    runtime = policy.get_podcast_directory_runtime_config()

    assert runtime.enabled_providers == ("apple",)
    assert runtime.default_provider == "apple"
    assert runtime.fallback_provider is None


@pytest.mark.asyncio
async def test_policy_uses_backend_default_and_fallback_only(monkeypatch):
    monkeypatch.setattr(
        policy,
        "settings",
        Settings(
            _env_file=None,
            PODCAST_DIRECTORY_ENABLED_PROVIDERS=["podcast_index", "apple"],
            PODCAST_DIRECTORY_DEFAULT_PROVIDER="podcast_index",
            PODCAST_DIRECTORY_FALLBACK_PROVIDER="apple",
            PODCAST_DIRECTORY_ALLOW_EXPLICIT=True,
        ),
    )

    resolved = await policy.PodcastDirectoryPolicyResolver().resolve()

    assert resolved.primary_provider == "podcast_index"
    assert resolved.fallback_provider == "apple"
    assert resolved.allowed_languages == ("en",)
    assert resolved.allow_explicit is True


@pytest.mark.asyncio
async def test_policy_falls_back_to_first_enabled_provider_for_invalid_default(
    monkeypatch,
):
    monkeypatch.setattr(
        policy,
        "settings",
        Settings(
            _env_file=None,
            PODCAST_DIRECTORY_ENABLED_PROVIDERS=["apple"],
            PODCAST_DIRECTORY_DEFAULT_PROVIDER="podcast_index",
            PODCAST_DIRECTORY_FALLBACK_PROVIDER="",
        ),
    )

    resolved = await policy.PodcastDirectoryPolicyResolver().resolve(object(), "user-1")

    assert resolved.primary_provider == "apple"
    assert resolved.fallback_provider is None
    assert resolved.allow_explicit is False
