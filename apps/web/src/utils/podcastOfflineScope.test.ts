import { describe, expect, it } from "vitest";

import { buildScopedCacheKey } from "./podcastOfflineScope";

describe("buildScopedCacheKey", () => {
  it("keeps absolute URL keys cache-compatible", () => {
    const key = buildScopedCacheKey("https://cdn.example.com/audio/1.mp3");
    expect(key).toBe("https://cdn.example.com/audio/1.mp3");
  });

  it("keeps relative API keys cache-compatible", () => {
    const key = buildScopedCacheKey("/api/podcast/episode/20599/download");
    expect(key).toBe("/api/podcast/episode/20599/download");
  });
});
