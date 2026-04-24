import { describe, expect, it } from "vitest";

import {
  loadDashboardBootstrap,
  normalizePodcastFeeds,
} from "./loadDashboardBootstrap";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("loadDashboardBootstrap", () => {
  it("resolves critical dashboard data without waiting for cover catalog or podcast feeds", async () => {
    const slowCatalog = deferred<{ items: { id: string }[] }>();
    const slowPodcast = deferred<{ items: { id: number }[] }>();
    const bootstrap = loadDashboardBootstrap({
      getSubscriptions: async () => ({ items: [{ id: 1 }] }),
      getDownloads: async () => ({ items: [{ id: 2 }] }),
      getEpubCatalog: () => slowCatalog.promise,
      getContinueItems: async () => ({ items: [{ id: "continue" }] }),
      getPodcastFeeds: () => slowPodcast.promise,
    });

    await expect(
      Promise.race([
        bootstrap.critical.then((value) => ({ status: "critical", value })),
        new Promise((resolve) => {
          setTimeout(() => resolve({ status: "blocked" }), 0);
        }),
      ]),
    ).resolves.toEqual({
      status: "critical",
      value: {
        subscriptions: [{ id: 1 }],
        downloads: [{ id: 2 }],
        continueItems: [{ id: "continue" }],
      },
    });

    slowCatalog.resolve({ items: [{ id: "book" }] });
    slowPodcast.resolve({ items: [{ id: 9 }] });
    await expect(bootstrap.epubCatalog).resolves.toEqual([{ id: "book" }]);
    await expect(bootstrap.podcastFeeds).resolves.toEqual([{ id: 9 }]);
  });
});

describe("normalizePodcastFeeds", () => {
  it("accepts both array and items payload shapes", () => {
    expect(normalizePodcastFeeds([{ id: 1 }])).toEqual([{ id: 1 }]);
    expect(normalizePodcastFeeds({ items: [{ id: 2 }] })).toEqual([{ id: 2 }]);
  });
});
