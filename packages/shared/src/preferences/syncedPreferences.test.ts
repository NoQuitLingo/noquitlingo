import { describe, expect, it } from "vitest";

import {
  buildSyncedPreferencesStorageKey,
  extractSyncableSettings,
  normalizeSyncedPreferencePatch,
} from "./syncedPreferences";

describe("synced preference primitives", () => {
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
      autoPronounce: false,
      backendBaseUrl: "http://localhost:8000",
      podcastProxyPlaybackEnabled: true,
      podcastSubtitleOffsetSeconds: 1.2,
      enabledDictionarySourceIds: ["b", "a", "b"],
    });

    expect(extracted).toEqual({
      autoPronounce: false,
      enabledDictionarySourceIds: ["b", "a"],
    });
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
    expect(() => normalizeSyncedPreferencePatch({ backendBaseUrl: "x" })).toThrow();
    expect(() =>
      normalizeSyncedPreferencePatch({ collocationDisplayLevel: "expert" }),
    ).toThrow();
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
