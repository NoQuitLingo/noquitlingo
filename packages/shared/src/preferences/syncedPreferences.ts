import type { LiveAssistantProviderId } from "@lumoralingo/api";
import {
  CONTEXTUAL_LOOKUP_MAX_TURNS,
  CONTEXTUAL_LOOKUP_MIN_TURNS,
  DEFAULT_CONTEXTUAL_LOOKUP_MAX_TURNS,
} from "../contextualLookup/limits";
import {
  DEFAULT_UI_LOCALE_PREFERENCE,
  isUiLocalePreference,
} from "@lumoralingo/i18n";
import {
  isExplanationLocale,
  type ExplanationLocale,
} from "../language/explanationLanguage";
import { DEFAULT_THEME_PREFERENCE, isThemePreference } from "../theme";
import { DEFAULT_NANO_VOICE, isNanoVoice } from "../speech/nano/catalog";

export function isLiveAssistantProvider(
  value: unknown,
): value is LiveAssistantProviderId {
  return value === "gemini" || value === "openai";
}

export const LOOKUP_PRONUNCIATION_SOURCES = ["client", "server"] as const;
export type LookupPronunciationSource =
  (typeof LOOKUP_PRONUNCIATION_SOURCES)[number];
export const LOOKUP_PRONUNCIATION_SERVER_PROVIDERS = [
  "default",
  "edge",
  "deepgram",
  "kitten",
  "worker",
] as const;
export type LookupPronunciationServerProvider =
  (typeof LOOKUP_PRONUNCIATION_SERVER_PROVIDERS)[number];

export function isLookupPronunciationSource(
  value: unknown,
): value is LookupPronunciationSource {
  return (
    typeof value === "string" &&
    LOOKUP_PRONUNCIATION_SOURCES.some((item) => item === value)
  );
}
export function isLookupPronunciationServerProvider(
  value: unknown,
): value is LookupPronunciationServerProvider {
  return (
    typeof value === "string" &&
    LOOKUP_PRONUNCIATION_SERVER_PROVIDERS.some((item) => item === value)
  );
}

export const PODCAST_CLIP_SHAKE_STRENGTHS = [1, 2, 3, 4, 5] as const;
export type PodcastClipShakeStrength =
  (typeof PODCAST_CLIP_SHAKE_STRENGTHS)[number];
export const DEFAULT_PODCAST_CLIP_SHAKE_STRENGTH = 3;

export function isPodcastClipShakeStrength(
  value: unknown,
): value is PodcastClipShakeStrength {
  return PODCAST_CLIP_SHAKE_STRENGTHS.some((level) => level === value);
}

export type SyncedPreferenceKey =
  | "betaFeaturesEnabled"
  | "liveAssistantProvider"
  | "theme"
  | "uiLocalePreference"
  | "ttsRate"
  | "podcastSpeed"
  | "podcastClipShakeEnabled"
  | "podcastClipShakeStrength"
  | "podcastLiveCaptionLookaheadSeconds"
  | "podcastKeymapMode"
  | "voiceId"
  | "autoPronounce"
  | "lookupPronunciationSource"
  | "lookupPronunciationServerProvider"
  | "lookupPronunciationClientVoice"
  | "markerModePrefetchExplanation"
  | "readingWordWiseEnabled"
  | "readingWordWiseIncludeUnhighlightedCollocations"
  | "collocationDisplayLevel"
  | "focusListeningQuickMarkEnabled"
  | "focusListeningTranscriptRevealOnDemand"
  | "audiobookSubtitleOffsetSeconds"
  | "unclearMarkAutoReplayCount"
  | "unclearMarkRevealContextOnFinalReplay"
  | "enabledDictionarySourceIds"
  | "contextualLookupMaxTurns"
  | "learningLanguage"
  | "explanationLocale";

export type SyncedPreferencePatch = Partial<
  Record<SyncedPreferenceKey, unknown>
>;

export const SYNCED_PREFERENCE_DEFAULTS: Record<SyncedPreferenceKey, unknown> =
  {
    betaFeaturesEnabled: false,
    liveAssistantProvider: null,
    theme: DEFAULT_THEME_PREFERENCE,
    uiLocalePreference: DEFAULT_UI_LOCALE_PREFERENCE,
    ttsRate: 1.0,
    podcastSpeed: 1.0,
    podcastClipShakeEnabled: true,
    podcastClipShakeStrength: DEFAULT_PODCAST_CLIP_SHAKE_STRENGTH,
    podcastLiveCaptionLookaheadSeconds: 4,
    podcastKeymapMode: "vim",
    voiceId: "en-US-AndrewMultilingualNeural",
    autoPronounce: true,
    lookupPronunciationSource: "client",
    lookupPronunciationServerProvider: "default",
    lookupPronunciationClientVoice: DEFAULT_NANO_VOICE,
    markerModePrefetchExplanation: true,
    readingWordWiseEnabled: false,
    readingWordWiseIncludeUnhighlightedCollocations: false,
    collocationDisplayLevel: "core",
    focusListeningQuickMarkEnabled: true,
    focusListeningTranscriptRevealOnDemand: true,
    audiobookSubtitleOffsetSeconds: 0,
    unclearMarkAutoReplayCount: 2,
    unclearMarkRevealContextOnFinalReplay: true,
    enabledDictionarySourceIds: [],
    contextualLookupMaxTurns: DEFAULT_CONTEXTUAL_LOOKUP_MAX_TURNS,
    learningLanguage: "en",
    // Null means the account has not chosen its one-time system-derived
    // support locale yet. Platform bootstraps replace and persist it once.
    explanationLocale: null,
  };

export const SYNCED_PREFERENCE_KEYS = Object.keys(
  SYNCED_PREFERENCE_DEFAULTS,
) as SyncedPreferenceKey[];

export const LOCAL_ONLY_SETTING_KEYS = new Set([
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
  "iosDictationLocale",
  "lastReviewMode",
  "enabledDictionarySourceSelectionExplicit",
]);

const syncedKeySet = new Set<string>(SYNCED_PREFERENCE_KEYS);
const deprecatedSyncedPreferenceKeys = new Set<string>([
  "podcastSubtitleOffsetSeconds",
  "realtimeCaptionProvider",
]);

function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new Error("Expected string list");
  }
  const seen = new Set<string>();
  return value.flatMap((item) => {
    if (typeof item !== "string") {
      throw new Error("Expected string list");
    }
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) {
      return [];
    }
    seen.add(trimmed);
    return [trimmed];
  });
}

function normalizeBackendOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "");
}

function normalizeNumber(key: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Invalid ${key}`);
  }
  return value;
}

export function normalizeSyncedPreferencePatch(input: Record<string, unknown>) {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (deprecatedSyncedPreferenceKeys.has(key)) {
      continue;
    }
    if (!syncedKeySet.has(key)) {
      throw new Error(`Unsupported synced preference key: ${key}`);
    }
    if (key === "liveAssistantProvider") {
      if (value !== null && !isLiveAssistantProvider(value))
        throw new Error("Invalid liveAssistantProvider");
      result[key] = value;
    } else if (key === "lookupPronunciationSource") {
      if (!isLookupPronunciationSource(value))
        throw new Error("Invalid lookupPronunciationSource");
      result[key] = value;
    } else if (key === "lookupPronunciationServerProvider") {
      if (!isLookupPronunciationServerProvider(value))
        throw new Error("Invalid lookupPronunciationServerProvider");
      result[key] = value;
    } else if (key === "lookupPronunciationClientVoice") {
      if (!isNanoVoice(value))
        throw new Error("Invalid lookupPronunciationClientVoice");
      result[key] = value;
    } else if (key === "enabledDictionarySourceIds") {
      result[key] = normalizeStringList(value);
    } else if (key === "podcastClipShakeStrength") {
      if (!isPodcastClipShakeStrength(value))
        throw new Error("Invalid podcastClipShakeStrength");
      result[key] = value;
    } else if (key === "contextualLookupMaxTurns") {
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < CONTEXTUAL_LOOKUP_MIN_TURNS ||
        value > CONTEXTUAL_LOOKUP_MAX_TURNS
      ) {
        throw new Error("Invalid contextualLookupMaxTurns");
      }
      result[key] = value;
    } else if (key === "learningLanguage") {
      if (typeof value !== "string" || value.trim().toLowerCase() !== "en") {
        throw new Error("Invalid learningLanguage");
      }
      result[key] = "en";
    } else if (key === "explanationLocale") {
      if (value === null) {
        result[key] = null;
      } else if (!isExplanationLocale(value)) {
        throw new Error("Invalid explanationLocale");
      } else {
        result[key] = value satisfies ExplanationLocale;
      }
    } else if (key === "collocationDisplayLevel") {
      if (!["basic", "core", "full"].includes(String(value))) {
        throw new Error("Invalid collocationDisplayLevel");
      }
      result[key] = value;
    } else if (key === "podcastKeymapMode") {
      if (!["standard", "vim"].includes(String(value))) {
        throw new Error("Invalid podcastKeymapMode");
      }
      result[key] = value;
    } else if (key === "theme") {
      if (!isThemePreference(value)) {
        throw new Error("Invalid theme");
      }
      result[key] = value;
    } else if (key === "uiLocalePreference") {
      if (!isUiLocalePreference(value)) {
        throw new Error("Invalid uiLocalePreference");
      }
      result[key] = value;
    } else if (
      typeof SYNCED_PREFERENCE_DEFAULTS[key as SyncedPreferenceKey] ===
      "boolean"
    ) {
      if (typeof value !== "boolean") {
        throw new Error(`Invalid ${key}`);
      }
      result[key] = value;
    } else if (
      typeof SYNCED_PREFERENCE_DEFAULTS[key as SyncedPreferenceKey] === "number"
    ) {
      result[key] = normalizeNumber(key, value);
    } else if (
      typeof SYNCED_PREFERENCE_DEFAULTS[key as SyncedPreferenceKey] === "string"
    ) {
      if (typeof value !== "string") {
        throw new Error(`Invalid ${key}`);
      }
      result[key] = value.trim();
    } else {
      result[key] = value;
    }
  }
  return result;
}

export function extractSyncableSettings(settings: Record<string, unknown>) {
  const patch: Record<string, unknown> = {};
  for (const key of SYNCED_PREFERENCE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(settings, key)) {
      patch[key] = settings[key];
    }
  }
  return normalizeSyncedPreferencePatch(patch);
}

export function buildSyncedPreferencesStorageKey({
  backendOrigin,
  userId,
  namespace = "default",
  pending = false,
}: {
  backendOrigin: string;
  userId: string;
  namespace?: string;
  pending?: boolean;
}) {
  const prefix = pending ? "synced_preferences_pending" : "synced_preferences";
  return `${prefix}:${encodeURIComponent(normalizeBackendOrigin(backendOrigin))}:${encodeURIComponent(userId.trim())}:${encodeURIComponent(namespace.trim())}`;
}
