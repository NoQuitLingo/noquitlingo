import { describe, expect, it } from "vitest";
import { stripDeprecatedPodcastSubtitleOffset } from "@lumoralingo/store";

import {
  extractSyncableSettings,
  normalizeSyncedPreferencePatch,
} from "@lumoralingo/shared";

describe("Podcast subtitle offset persistence guard", () => {
  it("strips the old offset while migrating persisted Settings", () => {
    expect(
      stripDeprecatedPodcastSubtitleOffset({
        theme: "dark",
        podcastSubtitleOffsetSeconds: 1.2,
        setPodcastSubtitleOffsetSeconds: "legacy-action",
        audiobookSubtitleOffsetSeconds: -0.4,
      }),
    ).toEqual({
      theme: "dark",
      audiobookSubtitleOffsetSeconds: -0.4,
    });
  });

  it("does not extract or enqueue the old offset for preference sync", () => {
    expect(
      extractSyncableSettings({
        podcastSubtitleOffsetSeconds: 1.2,
        audiobookSubtitleOffsetSeconds: -0.4,
      }),
    ).toEqual({ audiobookSubtitleOffsetSeconds: -0.4 });
    expect(
      normalizeSyncedPreferencePatch({
        podcastSubtitleOffsetSeconds: 1.2,
      }),
    ).toEqual({});
  });
});
