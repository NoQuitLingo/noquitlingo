import { describe, expect, it, vi } from "vitest";

import { loadPodcastCurrentListWithRetry } from "./podcastCurrentListLoader";

const currentList = {
  current_episode: { episode: { id: 1 }, feed: { id: 1 } },
  current_episode_id: 1,
  is_complete: false,
  order_mode: "ordered",
  source_type: "single",
  upcoming: [],
} as any;

describe("loadPodcastCurrentListWithRetry", () => {
  it("retries a transient current-list 503 before surfacing an error", async () => {
    const loadCurrentList = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("HTTP 503"), { status: 503 }))
      .mockResolvedValue(currentList);
    const sleep = vi.fn(() => Promise.resolve());

    const result = await loadPodcastCurrentListWithRetry(loadCurrentList, 25, {
      retryDelaysMs: [0],
      sleep,
    });

    expect(result).toBe(currentList);
    expect(loadCurrentList).toHaveBeenCalledTimes(2);
    expect(loadCurrentList).toHaveBeenNthCalledWith(1, 25);
    expect(loadCurrentList).toHaveBeenNthCalledWith(2, 25);
    expect(sleep).toHaveBeenCalledWith(0);
  });

  it("does not retry non-transient current-list failures", async () => {
    const error = Object.assign(new Error("HTTP 401"), { status: 401 });
    const loadCurrentList = vi.fn().mockRejectedValue(error);

    await expect(
      loadPodcastCurrentListWithRetry(loadCurrentList, 25, {
        retryDelaysMs: [0],
        sleep: vi.fn(() => Promise.resolve()),
      }),
    ).rejects.toBe(error);
    expect(loadCurrentList).toHaveBeenCalledOnce();
  });
});
