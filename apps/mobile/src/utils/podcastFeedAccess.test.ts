import { beforeEach, describe, expect, it, vi } from "vitest";

const mobileStorageAsync = vi.hoisted(() => ({
  getItem: vi.fn(),
  setItem: vi.fn(),
}));

const persistenceScope = vi.hoisted(() => ({
  migrateLegacyStorageKey: vi.fn(),
  resolveScopedPersistenceKey: vi.fn(),
}));

vi.mock("../lib/mmkvStorage", () => ({
  mobileStorageAsync,
}));

vi.mock("../lib/persistenceScope", () => persistenceScope);

import {
  getPodcastFeedAccessCounts,
  recordPodcastFeedAccess,
  sortPodcastFeedsByAccessCount,
} from "./podcastFeedAccess";

describe("podcastFeedAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    persistenceScope.resolveScopedPersistenceKey.mockResolvedValue(
      "scoped:mobile:podcast:access-count:v1",
    );
    persistenceScope.migrateLegacyStorageKey.mockResolvedValue(undefined);
    mobileStorageAsync.getItem.mockResolvedValue(null);
    mobileStorageAsync.setItem.mockResolvedValue(undefined);
  });

  it("sorts feeds by descending access count and preserves original tie order", () => {
    const feeds = [
      { id: 1, title: "Alpha" },
      { id: 2, title: "Beta" },
      { id: 3, title: "Gamma" },
      { id: 4, title: "Delta" },
    ];

    const sorted = sortPodcastFeedsByAccessCount(feeds, {
      "3": 5,
      "1": 2,
      "4": 2,
    });

    expect(sorted.map((feed) => feed.id)).toEqual([3, 1, 4, 2]);
  });

  it("loads scoped access counts from storage", async () => {
    mobileStorageAsync.getItem.mockResolvedValue('{"2":4,"bad":"oops","3":1}');

    await expect(getPodcastFeedAccessCounts()).resolves.toEqual({
      "2": 4,
      "3": 1,
    });
    expect(persistenceScope.migrateLegacyStorageKey).toHaveBeenCalledWith(
      "scoped:mobile:podcast:access-count:v1",
      "podcast_access_count",
    );
  });

  it("records feed access in scoped storage", async () => {
    mobileStorageAsync.getItem.mockResolvedValue('{"7":2}');

    await recordPodcastFeedAccess(7);

    expect(mobileStorageAsync.setItem).toHaveBeenCalledWith(
      "scoped:mobile:podcast:access-count:v1",
      '{"7":3}',
    );
  });
});
