import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth", () => ({
  apiDelete: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  authFetch: vi.fn(),
}));

import { apiGet } from "./auth";
import {
  getRecentlyPlayed,
  getSubscriptions,
  resetPodcastApiRequestCacheForTest,
} from "./podcast";

const mockedApiGet = vi.mocked(apiGet);

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, reject, resolve };
}

describe("podcast API request dedupe", () => {
  beforeEach(() => {
    mockedApiGet.mockReset();
    resetPodcastApiRequestCacheForTest();
  });

  it("deduplicates concurrent subscription fetches", async () => {
    const feeds = [{ id: 1, title: "Feed" }];
    const deferred = createDeferred<typeof feeds>();
    mockedApiGet.mockReturnValueOnce(deferred.promise);

    const first = getSubscriptions();
    const second = getSubscriptions();

    expect(mockedApiGet).toHaveBeenCalledTimes(1);
    expect(mockedApiGet).toHaveBeenCalledWith("/api/podcast/feeds");

    deferred.resolve(feeds);
    await expect(Promise.all([first, second])).resolves.toEqual([feeds, feeds]);
  });

  it("deduplicates concurrent recently played fetches per limit", async () => {
    const items = [{ episode: { id: 1 }, feed: { id: 2 } }];
    const deferred = createDeferred<typeof items>();
    mockedApiGet.mockReturnValueOnce(deferred.promise);

    const first = getRecentlyPlayed(5);
    const second = getRecentlyPlayed(5);

    expect(mockedApiGet).toHaveBeenCalledTimes(1);
    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/podcast/recently-played?limit=5",
    );

    deferred.resolve(items);
    await expect(Promise.all([first, second])).resolves.toEqual([items, items]);
  });

  it("retries subscription fetches after an in-flight failure", async () => {
    const error = new Error("network");
    mockedApiGet.mockRejectedValueOnce(error).mockResolvedValueOnce([]);

    await expect(getSubscriptions()).rejects.toThrow("network");
    await expect(getSubscriptions()).resolves.toEqual([]);

    expect(mockedApiGet).toHaveBeenCalledTimes(2);
  });
});
