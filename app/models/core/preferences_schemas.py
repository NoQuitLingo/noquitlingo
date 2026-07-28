from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field


DEFAULT_LEARNING_LANGUAGE = "en"
SUPPORTED_LEARNING_LANGUAGES = frozenset({DEFAULT_LEARNING_LANGUAGE})
CONTEXTUAL_LOOKUP_MIN_TURNS = 1
CONTEXTUAL_LOOKUP_MAX_TURNS = 10
DEFAULT_CONTEXTUAL_LOOKUP_MAX_TURNS = 10


def normalize_learning_language(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError("Invalid value for learningLanguage")
    normalized = value.strip().lower()
    if normalized not in SUPPORTED_LEARNING_LANGUAGES:
        raise ValueError("Invalid value for learningLanguage")
    return normalized


PreferenceKey = Literal[
    "theme",
    "ttsRate",
    "podcastSpeed",
    "podcastLiveCaptionLookaheadSeconds",
    "podcastKeymapMode",
    "voiceId",
    "autoPronounce",
    "autoAddLookupToReview",
    "markerModePrefetchExplanation",
    "collocationDisplayLevel",
    "focusListeningQuickMarkEnabled",
    "focusListeningTranscriptRevealOnDemand",
    "audiobookSubtitleOffsetSeconds",
    "unclearMarkAutoReplayCount",
    "realtimeCaptionProvider",
    "enabledDictionarySourceIds",
    "contextualLookupMaxTurns",
    "learningLanguage",
]

SYNCABLE_PREFERENCE_DEFAULTS: dict[str, Any] = {
    "theme": "dark",
    "ttsRate": 1.0,
    "podcastSpeed": 1.0,
    "podcastLiveCaptionLookaheadSeconds": 4,
    "podcastKeymapMode": "vim",
    "voiceId": "en-US-AndrewMultilingualNeural",
    "autoPronounce": True,
    "autoAddLookupToReview": True,
    "markerModePrefetchExplanation": True,
    "collocationDisplayLevel": "core",
    "focusListeningQuickMarkEnabled": True,
    "focusListeningTranscriptRevealOnDemand": True,
    "audiobookSubtitleOffsetSeconds": 0,
    "unclearMarkAutoReplayCount": 2,
    "realtimeCaptionProvider": "",
    "enabledDictionarySourceIds": [],
    "contextualLookupMaxTurns": DEFAULT_CONTEXTUAL_LOOKUP_MAX_TURNS,
    "learningLanguage": DEFAULT_LEARNING_LANGUAGE,
}

DEPRECATED_SYNCED_PREFERENCE_KEYS = {"podcastSubtitleOffsetSeconds"}


LOCAL_ONLY_PREFERENCE_KEYS = {
    "backendOverrideEnabled",
    "backendBaseUrl",
    "desktopRuntimeMode",
    "cloudSyncEnabled",
    "localMergeRequired",
    "desktopContentDownloadDir",
    "dictionaryArtifactDir",
    "providerSettings",
    "realtimeCaptionWsUrl",
    "transcriptionRemoteUrl",
    "notificationsEnabled",
    "reminderTime",
    "podcastProxyPlaybackEnabled",
    "lastReviewMode",
}


class UserPreferencesRead(BaseModel):
    schema_version: int = 1
    revision: int = 0
    preferences: dict[str, Any] = Field(default_factory=dict)
    field_updated_at: dict[str, str] = Field(default_factory=dict)
    updated_at: datetime | None = None


class UserPreferencesUpdate(BaseModel):
    base_revision: int | None = None
    changes: dict[str, Any] = Field(default_factory=dict)


def _normalize_string_list(value: Any) -> list[str]:
    if not isinstance(value, list):
        raise ValueError("enabledDictionarySourceIds must be a list")
    seen: set[str] = set()
    result: list[str] = []
    for item in value:
        if not isinstance(item, str):
            raise ValueError("enabledDictionarySourceIds items must be strings")
        source_id = item.strip()
        if source_id and source_id not in seen:
            seen.add(source_id)
            result.append(source_id)
    return result


def _normalize_number(key: str, value: Any) -> int | float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"Invalid value for {key}")
    return value


def _normalize_contextual_lookup_max_turns(value: Any) -> int:
    if (
        isinstance(value, bool)
        or not isinstance(value, (int, float))
        or not float(value).is_integer()
    ):
        raise ValueError("Invalid value for contextualLookupMaxTurns")
    normalized = int(value)
    if not CONTEXTUAL_LOOKUP_MIN_TURNS <= normalized <= CONTEXTUAL_LOOKUP_MAX_TURNS:
        raise ValueError("contextualLookupMaxTurns must be between 1 and 10")
    return normalized


def normalize_preferences_patch(changes: dict[str, Any]) -> dict[str, Any]:
    normalized: dict[str, Any] = {}
    for key, value in changes.items():
        if key in DEPRECATED_SYNCED_PREFERENCE_KEYS:
            continue
        if key in LOCAL_ONLY_PREFERENCE_KEYS or key not in SYNCABLE_PREFERENCE_DEFAULTS:
            raise ValueError(f"Unsupported synced preference key: {key}")
        if key == "theme":
            if value not in {"dark", "light"}:
                raise ValueError(f"Invalid value for {key}")
            normalized[key] = value
        elif key == "podcastKeymapMode":
            if value not in {"standard", "vim"}:
                raise ValueError(f"Invalid value for {key}")
            normalized[key] = value
        elif key == "collocationDisplayLevel":
            if value not in {"basic", "core", "full"}:
                raise ValueError(f"Invalid value for {key}")
            normalized[key] = value
        elif key == "learningLanguage":
            normalized[key] = normalize_learning_language(value)
        elif key in {"voiceId", "realtimeCaptionProvider"}:
            if not isinstance(value, str):
                raise ValueError(f"Invalid value for {key}")
            normalized[key] = value.strip()
        elif key == "enabledDictionarySourceIds":
            normalized[key] = _normalize_string_list(value)
        elif key == "contextualLookupMaxTurns":
            normalized[key] = _normalize_contextual_lookup_max_turns(value)
        elif isinstance(SYNCABLE_PREFERENCE_DEFAULTS[key], bool):
            if not isinstance(value, bool):
                raise ValueError(f"Invalid value for {key}")
            normalized[key] = value
        elif isinstance(SYNCABLE_PREFERENCE_DEFAULTS[key], (int, float)):
            normalized[key] = _normalize_number(key, value)
        else:
            normalized[key] = value
    return normalized
