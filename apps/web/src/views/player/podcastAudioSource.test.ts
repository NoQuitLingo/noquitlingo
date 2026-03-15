import { beforeEach, describe, expect, it, vi } from "vitest";

import { resolvePodcastAudioSource } from "./podcastAudioSource";
import { getCachedAudioUrl } from "../../utils/offline";

vi.mock("../../utils/offline", () => ({
  getCachedAudioUrl: vi.fn(),
}));

describe("resolvePodcastAudioUrl", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getCachedAudioUrl).mockReset();
  });

  it("uses episode-proxy cache key before signed remote URL", async () => {
    vi.mocked(getCachedAudioUrl)
      .mockResolvedValueOnce("blob:cached-proxy")
      .mockResolvedValueOnce("blob:cached-remote");

    const resolved = await resolvePodcastAudioSource(
      101,
      "https://cdn/ep1.mp3",
    );

    expect(resolved.audioUrl).toBe("blob:cached-proxy");
    expect(resolved.source).toBe("cache");
    expect(getCachedAudioUrl).toHaveBeenCalledTimes(1);
    expect(getCachedAudioUrl).toHaveBeenCalledWith(
      "/api/podcast/episode/101/download",
    );
  });

  it("falls back to remote URL when no cache is found", async () => {
    vi.mocked(getCachedAudioUrl).mockResolvedValue(null);

    const resolved = await resolvePodcastAudioSource(
      101,
      "https://cdn/ep1.mp3",
    );

    expect(resolved.audioUrl).toBe("/api/podcast/episode/101/download");
    expect(resolved.source).toBe("remote");
    expect(getCachedAudioUrl).toHaveBeenNthCalledWith(
      1,
      "/api/podcast/episode/101/download",
    );
    expect(getCachedAudioUrl).toHaveBeenNthCalledWith(2, "https://cdn/ep1.mp3");
  });
});
