from __future__ import annotations

from datetime import datetime
from typing import Any, Literal, get_args

from pydantic import BaseModel, Field

from app.assistant_config import AssistantModelId
from app.models.core.language_schemas import (
    DEFAULT_LEARNING_LANGUAGE,
    LearningLanguage,
    SUPPORTED_LOCALE_SET,
)


SUPPORTED_LEARNING_LANGUAGES = frozenset(get_args(LearningLanguage))
DEFAULT_UI_LOCALE_PREFERENCE = "system"
SUPPORTED_UI_LOCALE_PREFERENCES = frozenset(
    {DEFAULT_UI_LOCALE_PREFERENCE, *SUPPORTED_LOCALE_SET}
)
SUPPORTED_EXPLANATION_LOCALES = SUPPORTED_LOCALE_SET
CONTEXTUAL_LOOKUP_MIN_TURNS = 1
CONTEXTUAL_LOOKUP_MAX_TURNS = 10
DEFAULT_CONTEXTUAL_LOOKUP_MAX_TURNS = 10
DEFAULT_LOOKUP_PRONUNCIATION_CLIENT_VOICE = "eleanor"
LOOKUP_PRONUNCIATION_CLIENT_VOICES = frozenset(
    {
        "eleanor",
        "martha",
        "serena",
        "iris",
        "grace",
        "edith",
        "otis",
        "vincent",
        "max",
        "danny",
    }
)


def normalize_learning_language(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError("Invalid value for learningLanguage")
    normalized = value.strip().lower()
    if normalized not in SUPPORTED_LEARNING_LANGUAGES:
        raise ValueError("Invalid value for learningLanguage")
    return normalized


def normalize_ui_locale_preference(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError("Invalid value for uiLocalePreference")
    normalized = value.strip()
    if normalized not in SUPPORTED_UI_LOCALE_PREFERENCES:
        raise ValueError("Invalid value for uiLocalePreference")
    return normalized


def normalize_explanation_locale(value: Any) -> str | None:
    # None is the persisted-protocol sentinel for an account whose independent
    # support locale has not yet been initialized by a client system locale.
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("Invalid value for explanationLocale")
    normalized = value.strip()
    if normalized not in SUPPORTED_EXPLANATION_LOCALES:
        raise ValueError("Invalid value for explanationLocale")
    return normalized


PreferenceKey = Literal[
    "betaFeaturesEnabled",
    "liveAssistantModel",
    "theme",
    "uiLocalePreference",
    "ttsRate",
    "podcastSpeed",
    "podcastClipShakeEnabled",
    "podcastClipShakeStrength",
    "podcastLiveCaptionLookaheadSeconds",
    "podcastKeymapMode",
    "voiceId",
    "autoPronounce",
    "lookupPronunciationSource",
    "lookupPronunciationServerProvider",
    "lookupPronunciationClientVoice",
    "markerModePrefetchExplanation",
    "readingWordWiseEnabled",
    "readingWordWiseIncludeUnhighlightedCollocations",
    "collocationDisplayLevel",
    "focusListeningQuickMarkEnabled",
    "focusListeningTranscriptRevealOnDemand",
    "audiobookSubtitleOffsetSeconds",
    "unclearMarkAutoReplayCount",
    "unclearMarkRevealContextOnFinalReplay",
    "enabledDictionarySourceIds",
    "contextualLookupMaxTurns",
    "learningLanguage",
    "explanationLocale",
]

SYNCABLE_PREFERENCE_DEFAULTS: dict[str, Any] = {
    "betaFeaturesEnabled": False,
    "liveAssistantModel": None,
    "theme": "system",
    "uiLocalePreference": DEFAULT_UI_LOCALE_PREFERENCE,
    "ttsRate": 1.0,
    "podcastSpeed": 1.0,
    "podcastClipShakeEnabled": True,
    "podcastClipShakeStrength": 3,
    "podcastLiveCaptionLookaheadSeconds": 4,
    "podcastKeymapMode": "vim",
    "voiceId": "en-US-AndrewMultilingualNeural",
    "autoPronounce": True,
    "lookupPronunciationSource": "client",
    "lookupPronunciationServerProvider": "default",
    "lookupPronunciationClientVoice": DEFAULT_LOOKUP_PRONUNCIATION_CLIENT_VOICE,
    "markerModePrefetchExplanation": True,
    "readingWordWiseEnabled": False,
    "readingWordWiseIncludeUnhighlightedCollocations": False,
    "collocationDisplayLevel": "core",
    "focusListeningQuickMarkEnabled": True,
    "focusListeningTranscriptRevealOnDemand": True,
    "audiobookSubtitleOffsetSeconds": 0,
    "unclearMarkAutoReplayCount": 2,
    "unclearMarkRevealContextOnFinalReplay": True,
    "enabledDictionarySourceIds": [],
    "contextualLookupMaxTurns": DEFAULT_CONTEXTUAL_LOOKUP_MAX_TURNS,
    "learningLanguage": DEFAULT_LEARNING_LANGUAGE,
    "explanationLocale": None,
}

DEPRECATED_SYNCED_PREFERENCE_KEYS = {
    "podcastSubtitleOffsetSeconds",
    "realtimeCaptionProvider",
}


LOCAL_ONLY_PREFERENCE_KEYS = {
    "backendOverrideEnabled",
    "backendBaseUrl",
    "desktopRuntimeMode",
    "cloudSyncEnabled",
    "localMergeRequired",
    "desktopContentDownloadDir",
    "dictionaryArtifactDir",
    "providerSettings",
    "showLiveAssistantShortcut",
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
    operation_id: str | None = Field(
        default=None, min_length=1, max_length=200, pattern=r"^[a-zA-Z0-9:_-]+$"
    )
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
        if key in {"lookupPronunciationSource", "lookupPronunciationServerProvider"}:
            allowed = (
                {"client", "server"}
                if key == "lookupPronunciationSource"
                else {"default", "edge", "deepgram", "kitten", "worker"}
            )
            if not isinstance(value, str) or value not in allowed:
                raise ValueError(f"Invalid value for {key}")
            normalized[key] = value
        elif key == "liveAssistantModel":
            if value is not None and value not in get_args(AssistantModelId):
                raise ValueError(f"Invalid value for {key}")
            normalized[key] = value
        elif key == "lookupPronunciationClientVoice":
            if (
                not isinstance(value, str)
                or value not in LOOKUP_PRONUNCIATION_CLIENT_VOICES
            ):
                raise ValueError(f"Invalid value for {key}")
            normalized[key] = value
        elif key == "theme":
            if value not in {"system", "light", "dark"}:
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
        elif key == "uiLocalePreference":
            normalized[key] = normalize_ui_locale_preference(value)
        elif key == "explanationLocale":
            normalized[key] = normalize_explanation_locale(value)
        elif key == "voiceId":
            if not isinstance(value, str):
                raise ValueError(f"Invalid value for {key}")
            normalized[key] = value.strip()
        elif key == "enabledDictionarySourceIds":
            normalized[key] = _normalize_string_list(value)
        elif key == "contextualLookupMaxTurns":
            normalized[key] = _normalize_contextual_lookup_max_turns(value)
        elif key == "podcastClipShakeStrength":
            if (
                isinstance(value, bool)
                or not isinstance(value, (int, float))
                or value not in (1, 2, 3, 4, 5)
            ):
                raise ValueError(
                    "podcastClipShakeStrength must be an integer from 1 to 5"
                )
            normalized[key] = int(value)
        elif isinstance(SYNCABLE_PREFERENCE_DEFAULTS[key], bool):
            if not isinstance(value, bool):
                raise ValueError(f"Invalid value for {key}")
            normalized[key] = value
        elif isinstance(SYNCABLE_PREFERENCE_DEFAULTS[key], (int, float)):
            normalized[key] = _normalize_number(key, value)
        else:
            normalized[key] = value
    return normalized
