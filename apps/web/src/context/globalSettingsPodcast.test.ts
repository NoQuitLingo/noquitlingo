import { describe, expect, it } from "vitest";

import { DEFAULT_SETTINGS } from "./GlobalContext";

describe("DEFAULT_SETTINGS podcast focus listening", () => {
  it("includes focus listening replay defaults", () => {
    expect(DEFAULT_SETTINGS.focusListeningQuickMarkEnabled).toBe(true);
    expect(DEFAULT_SETTINGS.unclearMarkAutoReplayCount).toBe(2);
    expect(DEFAULT_SETTINGS.focusListeningTranscriptRevealOnDemand).toBe(true);
  });

  it("defaults backend override to disabled and empty url", () => {
    expect(DEFAULT_SETTINGS.backendOverrideEnabled).toBe(false);
    expect(DEFAULT_SETTINGS.backendBaseUrl).toBe("");
  });

  it("defaults AI service endpoint overrides to empty urls", () => {
    expect(DEFAULT_SETTINGS.realtimeCaptionProvider).toBe("");
    expect(DEFAULT_SETTINGS.realtimeCaptionWsUrl).toBe("");
    expect(DEFAULT_SETTINGS.transcriptionRemoteUrl).toBe("");
  });

  it("defaults podcast proxy playback to disabled", () => {
    expect(DEFAULT_SETTINGS.podcastProxyPlaybackEnabled).toBe(false);
  });
});
