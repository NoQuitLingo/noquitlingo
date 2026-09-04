from app.models.core.preferences_orm import UserPreference
from app.services.core.preferences_service import preferences_service


def test_preferences_read_uses_system_defaults() -> None:
    row = UserPreference(
        user_id="account-default",
        schema_version=1,
        revision=0,
        preferences_json={},
        field_updated_at_json={},
    )

    snapshot = preferences_service.to_read(row)

    assert snapshot.preferences["theme"] == "system"
    assert snapshot.preferences["uiLocalePreference"] == "system"


def test_preferences_read_filters_retired_podcast_offset() -> None:
    row = UserPreference(
        user_id="account-1",
        schema_version=1,
        revision=0,
        preferences_json={
            "theme": "light",
            "podcastSubtitleOffsetSeconds": 1.2,
        },
        field_updated_at_json={
            "theme": "2026-01-01T00:00:00+00:00",
            "podcastSubtitleOffsetSeconds": "2026-01-01T00:00:00+00:00",
        },
    )

    snapshot = preferences_service.to_read(row)

    assert snapshot.preferences["theme"] == "light"
    assert "podcastSubtitleOffsetSeconds" not in snapshot.preferences
    assert "podcastSubtitleOffsetSeconds" not in snapshot.field_updated_at
