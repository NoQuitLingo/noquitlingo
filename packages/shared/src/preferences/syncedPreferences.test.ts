import { describe, expect, it } from "vitest";

import { SUPPORTED_UI_LOCALES } from "@noquitlingo/i18n";
import {
  SYNCED_PREFERENCE_DEFAULTS,
  buildSyncedPreferencesStorageKey,
  extractSyncableSettings,
  normalizeSyncedPreferencePatch,
} from "./syncedPreferences";

describe("synced preference primitives", () => {
  it("defaults Beta off and uses system theme and UI locale", () => {
    expect(SYNCED_PREFERENCE_DEFAULTS.betaFeaturesEnabled).toBe(false);
    expect(SYNCED_PREFERENCE_DEFAULTS.theme).toBe("system");
    expect(SYNCED_PREFERENCE_DEFAULTS.uiLocalePreference).toBe("system");
  });

  it("syncs only approved live model IDs or an explicit reset", () => {
    expect(SYNCED_PREFERENCE_DEFAULTS.liveAssistantModel).toBeNull();
    expect(extractSyncableSettings({ liveAssistantModel: undefined })).toEqual(
      {},
    );
    for (const liveAssistantModel of [
      null,
      "gemini-4-live",
      "gemini-live-duplex-1",
      "gpt-realtime-2.1-mini",
      "gpt-realtime-2.1",
      "gpt-live-1.1",
      "gpt-live-1.2",
    ]) {
      expect(extractSyncableSettings({ liveAssistantModel })).toEqual({
        liveAssistantModel,
      });
    }
    expect(() =>
      normalizeSyncedPreferencePatch({ liveAssistantModel: "openai" }),
    ).toThrow();
  });

  it("syncs only explicit lookup pronunciation source and safe provider enums", () => {
    expect(SYNCED_PREFERENCE_DEFAULTS.lookupPronunciationSource).toBe("client");
    expect(SYNCED_PREFERENCE_DEFAULTS.lookupPronunciationServerProvider).toBe(
      "default",
    );
    expect(
      extractSyncableSettings({
        lookupPronunciationSource: "server",
        lookupPronunciationServerProvider: "deepgram",
      }),
    ).toEqual({
      lookupPronunciationSource: "server",
      lookupPronunciationServerProvider: "deepgram",
    });
    for (const value of ["default", "edge", "deepgram", "kitten", "worker"]) {
      expect(
        normalizeSyncedPreferencePatch({
          lookupPronunciationServerProvider: value,
        }),
      ).toEqual({ lookupPronunciationServerProvider: value });
    }
    for (const [key, values] of [
      ["lookupPronunciationSource", ["auto", ["client"], null]],
      [
        "lookupPronunciationServerProvider",
        ["https://untrusted.example", ["edge"], null],
      ],
    ] as const) {
      for (const value of values)
        expect(() =>
          normalizeSyncedPreferencePatch({ [key]: value }),
        ).toThrow();
    }
  });

  it("builds account and backend scoped keys", () => {
    expect(
      buildSyncedPreferencesStorageKey({
        backendOrigin: "https://api.example.com",
        userId: "42",
      }),
    ).toBe("synced_preferences:https%3A%2F%2Fapi.example.com:42:default");
  });

  it("builds pending queue keys", () => {
    expect(
      buildSyncedPreferencesStorageKey({
        backendOrigin: "https://api.example.com/",
        userId: "user@example.com",
        namespace: "mobile",
        pending: true,
      }),
    ).toBe(
      "synced_preferences_pending:https%3A%2F%2Fapi.example.com:user%40example.com:mobile",
    );
  });

  it("extracts syncable settings and excludes local-only or retired keys", () => {
    const extracted = extractSyncableSettings({
      betaFeaturesEnabled: true,
      autoPronounce: false,
      backendBaseUrl: "http://localhost:8000",
      podcastProxyPlaybackEnabled: true,
      podcastSubtitleOffsetSeconds: 1.2,
      enabledDictionarySourceIds: ["b", "a", "b"],
      contextualLookupMaxTurns: 8,
      unclearMarkRevealContextOnFinalReplay: false,
    });

    expect(extracted).toEqual({
      betaFeaturesEnabled: true,
      autoPronounce: false,
      enabledDictionarySourceIds: ["b", "a"],
      contextualLookupMaxTurns: 8,
      unclearMarkRevealContextOnFinalReplay: false,
    });
  });

  it("defaults WordWise to highlighted targets and syncs the optional collocation scope", () => {
    const key = "readingWordWiseIncludeUnhighlightedCollocations";
    expect(SYNCED_PREFERENCE_DEFAULTS[key]).toBe(false);
    for (const value of [true, false]) {
      expect(extractSyncableSettings({ [key]: value })).toEqual({
        [key]: value,
      });
    }
    for (const invalid of ["true", "false", 1, null]) {
      expect(() => normalizeSyncedPreferencePatch({ [key]: invalid })).toThrow(
        `Invalid ${key}`,
      );
    }
  });

  it("validates the final replay context preference as a boolean", () => {
    expect(
      normalizeSyncedPreferencePatch({
        unclearMarkRevealContextOnFinalReplay: true,
      }),
    ).toEqual({ unclearMarkRevealContextOnFinalReplay: true });
    expect(() =>
      normalizeSyncedPreferencePatch({
        unclearMarkRevealContextOnFinalReplay: "yes",
      }),
    ).toThrow("Invalid unclearMarkRevealContextOnFinalReplay");
  });

  it("ignores the retired Podcast offset in an older pending patch", () => {
    expect(
      normalizeSyncedPreferencePatch({
        podcastSubtitleOffsetSeconds: 1.2,
        audiobookSubtitleOffsetSeconds: -0.5,
      }),
    ).toEqual({ audiobookSubtitleOffsetSeconds: -0.5 });
  });

  it("rejects invalid or local-only patch keys", () => {
    expect(() =>
      normalizeSyncedPreferencePatch({ betaFeaturesEnabled: "true" }),
    ).toThrow("Invalid betaFeaturesEnabled");
    expect(() =>
      normalizeSyncedPreferencePatch({ backendBaseUrl: "x" }),
    ).toThrow();
    expect(() =>
      normalizeSyncedPreferencePatch({ collocationDisplayLevel: "expert" }),
    ).toThrow();
    expect(normalizeSyncedPreferencePatch({ theme: "system" })).toEqual({
      theme: "system",
    });
    expect(() => normalizeSyncedPreferencePatch({ theme: "auto" })).toThrow(
      "Invalid theme",
    );
    for (const locale of SUPPORTED_UI_LOCALES) {
      expect(
        normalizeSyncedPreferencePatch({ uiLocalePreference: locale }),
      ).toEqual({ uiLocalePreference: locale });
    }
    expect(() =>
      normalizeSyncedPreferencePatch({ uiLocalePreference: "en-GB" }),
    ).toThrow("Invalid uiLocalePreference");
  });

  it("accepts only integer contextual lookup limits from 1 through 10", () => {
    expect(
      normalizeSyncedPreferencePatch({ contextualLookupMaxTurns: 10 }),
    ).toEqual({ contextualLookupMaxTurns: 10 });
    for (const invalid of [0, 11, 2.5, Number.NaN]) {
      expect(() =>
        normalizeSyncedPreferencePatch({
          contextualLookupMaxTurns: invalid,
        }),
      ).toThrow("Invalid contextualLookupMaxTurns");
    }
  });

  it("normalizes the single current learning language", () => {
    expect(
      normalizeSyncedPreferencePatch({ learningLanguage: " EN " }),
    ).toEqual({ learningLanguage: "en" });
    expect(() =>
      normalizeSyncedPreferencePatch({ learningLanguage: "pt-br" }),
    ).toThrow("Invalid learningLanguage");
  });
});
