import { describe, expect, it, vi } from "vitest";

import {
  preloadPodcastRoute,
  resetPodcastRoutePreloadForTest,
} from "./podcastRoutePreload";

describe("preloadPodcastRoute", () => {
  it("deduplicates repeated preload attempts", async () => {
    resetPodcastRoutePreloadForTest();
    const loader = vi.fn().mockResolvedValue({ default: {} });

    const first = preloadPodcastRoute(loader);
    const second = preloadPodcastRoute(loader);

    expect(first).toBe(second);
    await first;
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("allows retry after a failed preload", async () => {
    resetPodcastRoutePreloadForTest();
    const loader = vi
      .fn()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ default: {} });

    await expect(preloadPodcastRoute(loader)).rejects.toThrow("network");
    await expect(preloadPodcastRoute(loader)).resolves.toEqual({ default: {} });
    expect(loader).toHaveBeenCalledTimes(2);
  });
});
