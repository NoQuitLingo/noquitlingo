import { describe, expect, it } from "vitest";

import {
  loadDashboardBootstrap,
  loadDashboardHomeBootstrap,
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
  it("loads home summary without touching full source-card requests", async () => {
    const heavyFetch = () => new Promise<never>(() => undefined);
    const bootstrap = loadDashboardHomeBootstrap({
      getContinueItems: async () => ({ items: [{ id: "continue" }] }),
      getPracticeToday: async () => ({ day: { session_count: 1 } }),
      getSourceSummary: async () => ({
        collections: {
          reading: { count: 1, previews: [] },
          podcast: { count: 2, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      }),
      getSubscriptions: heavyFetch,
      getDownloads: heavyFetch,
      getEpubCatalog: heavyFetch,
      getPodcastFeeds: heavyFetch,
    });

    await expect(bootstrap.critical).resolves.toEqual({
      continueItems: [{ id: "continue" }],
    });
    await expect(bootstrap.sourceSummary).resolves.toMatchObject({
      collections: {
        reading: { count: 1 },
        podcast: { count: 2 },
      },
    });
    await expect(bootstrap.practiceToday).resolves.toMatchObject({
      day: { session_count: 1 },
    });
  });

  it("resolves continue items without waiting for source subscriptions or downloads", async () => {
    const slowSubscriptions = deferred<{ items: { id: number }[] }>();
    const slowDownloads = deferred<{ items: { id: number }[] }>();
    const bootstrap = loadDashboardBootstrap({
      getSubscriptions: () => slowSubscriptions.promise,
      getDownloads: () => slowDownloads.promise,
      getEpubCatalog: async () => ({ items: [] }),
      getContinueItems: async () => ({ items: [{ id: "continue" }] }),
      getPodcastFeeds: async () => [],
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
        continueItems: [{ id: "continue" }],
      },
    });

    slowSubscriptions.resolve({ items: [{ id: 1 }] });
    slowDownloads.resolve({ items: [{ id: 2 }] });
  });

  it("resolves source data without waiting for cover catalog or podcast feeds", async () => {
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
        bootstrap.sources.then((value) => ({ status: "sources", value })),
        new Promise((resolve) => {
          setTimeout(() => resolve({ status: "blocked" }), 0);
        }),
      ]),
    ).resolves.toEqual({
      status: "sources",
      value: {
        subscriptions: [{ id: 1 }],
        downloads: [{ id: 2 }],
      },
    });

    await expect(bootstrap.critical).resolves.toEqual({
      continueItems: [{ id: "continue" }],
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
