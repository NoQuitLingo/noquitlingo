// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createCacheScope } from "../clientCache/identity";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import type {
  LocalBatch,
  LocalResource,
  LocalValue,
} from "../localData/contracts";
import {
  localBatchChanges,
  localChangeAffectsResource,
} from "../localData/changes";
import { projectedRecord } from "../localData/records";
import {
  podcastSubscriptionsLocalResource,
  podcastFeedLocalResource,
  podcastEpisodeLocalResource,
} from "../localData/features/podcast";
import {
  highlightsLocalResource,
  wordbooksLocalResource,
} from "../localData/features/vocabulary";
import { voiceHistoryResource } from "../localData/features/voice";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
import { useLocalDataResource } from "./useLocalDataResource";

const scope = createCacheScope("https://dependencies.test", "saved");
const disposers: Array<() => void> = [];
afterEach(() => {
  cleanup();
  disposers
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose());
  vi.restoreAllMocks();
});
const offline = async (): Promise<Response> => {
  throw new Error("offline");
};
const checkpoint = (
  id: string,
  cursor: LocalValue = null,
  snapshot: string | null = null,
  recipe = 1,
): LocalBatch => ({
  origin: "remote",
  checkpoint: {
    id,
    recipe,
    cursor,
    coverage: "complete",
    snapshot,
    synchronizedAt: 1,
  },
});
function observes(resource: LocalResource<unknown>, batch: LocalBatch) {
  const change = {
    scope,
    generation: 1,
    kind: "commit" as const,
    collections: [
      ...new Set(
        [...(batch.upserts ?? []), ...(batch.removals ?? [])].map(
          (row) => row.collection,
        ),
      ),
    ],
    ...localBatchChanges(batch),
  };
  return (
    localChangeAffectsResource(resource, change) &&
    resource.shouldReread?.(change) !== false
  );
}
async function fixture() {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(scope);
  const local = await createHookLocalDataFixture(cache);
  local.runtime.setAvailable(false);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  disposers.push(() => {
    client.clear();
    local.dispose();
    cache.dispose();
  });
  return {
    ...local,
    context: await local.runtime.context(),
    client,
    mount<T>(resource: LocalResource<T>) {
      return renderHook(() =>
        useLocalDataResource({
          runtime: local.runtime,
          resource,
          queryClient: client,
          synchronize: false,
        }),
      );
    },
  };
}

it.each([
  ["subscriptions", () => podcastSubscriptionsLocalResource(offline)],
  [
    "feed",
    () =>
      podcastFeedLocalResource(offline, {
        feedId: 1,
        query: "",
        filter: "all",
        limit: 50,
      }),
  ],
  ["episode", () => podcastEpisodeLocalResource(1)],
  ["wordbooks", wordbooksLocalResource],
  ["highlights", highlightsLocalResource],
  ["voice", () => voiceHistoryResource("conversation")],
] satisfies Array<[string, () => LocalResource<unknown>]>)(
  "%s ignores unrelated preparation checkpoints but retains unknown notifications",
  async (_name, createResource) => {
    const f = await fixture();
    const resource: LocalResource<unknown> = createResource();
    const read = vi.spyOn(resource, "read");
    f.mount(resource);
    await waitFor(() => {
      expect(read).toHaveBeenCalledTimes(1);
      expect(f.client.isFetching()).toBe(0);
    });
    await act(async () => {
      for (const id of [
        "library:thumbnails",
        "podcast:prepare-feeds",
        "wordbooks:entries:cursor",
      ])
        await f.context.commit(checkpoint(id));
    });
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => f.runtime.changed([...resource.collections]));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(f.client.isFetching()).toBe(0));
  },
);

it("observes subscribed feed metadata and membership publication, not other episodes or feeds", async () => {
  const f = await fixture();
  const resource = podcastSubscriptionsLocalResource(offline);
  await f.context.commit({
    ...checkpoint("podcast:subscriptions", { ids: ["1"] }),
    upserts: [
      projectedRecord("podcast-feeds", "1", { id: 1, title: "Saved feed" }),
    ],
  });
  expect((await resource.read(f.context)).data?.[0]?.title).toBe("Saved feed");
  expect(
    observes(resource, {
      origin: "remote",
      upserts: [projectedRecord("podcast-feeds", "2", {})],
    }),
  ).toBe(false);
  expect(
    observes(resource, {
      origin: "remote",
      upserts: [projectedRecord("podcast-episodes", "1", {})],
    }),
  ).toBe(false);
  for (const batch of [
    {
      origin: "remote" as const,
      upserts: [projectedRecord("podcast-feeds", "1", {})],
    },
    {
      origin: "remote" as const,
      removals: [{ collection: "podcast-feeds" as const, id: "1" }],
    },
    checkpoint("podcast:subscriptions", { ids: [] }),
  ])
    expect(observes(resource, batch)).toBe(true);
  const view = f.mount(resource);
  await waitFor(() => expect(view.result.current.data).toHaveLength(1));
  await act(async () => {
    await f.context.commit(checkpoint("podcast:subscriptions", { ids: [] }));
  });
  await waitFor(() => expect(view.result.current.data).toEqual([]));
});

it("keeps selected feed publication and new episode rows observable without unrelated feed metadata", () => {
  const feed = podcastFeedLocalResource(offline, {
    feedId: 1,
    query: "saved",
    filter: "finished",
    limit: 50,
  });
  expect(
    observes(feed, {
      origin: "remote",
      upserts: [projectedRecord("podcast-feeds", "2", {})],
    }),
  ).toBe(false);
  expect(
    observes(feed, {
      origin: "remote",
      upserts: [
        projectedRecord(
          "podcast-memberships",
          '["feed",2,"saved","finished"]:9',
          {},
        ),
      ],
    }),
  ).toBe(false);
  for (const batch of [
    checkpoint('["podcast:feed",1,"saved","finished"]'),
    checkpoint('["podcast:feed",1,"","all"]'),
    {
      origin: "remote" as const,
      upserts: [projectedRecord("podcast-feeds", "1", {})],
    },
    {
      origin: "remote" as const,
      upserts: [
        projectedRecord(
          "podcast-memberships",
          '["feed",1,"saved","finished"]:9',
          {},
        ),
      ],
    },
    // Row IDs alone cannot tell us which feed owns a newly arriving episode.
    {
      origin: "remote" as const,
      upserts: [projectedRecord("podcast-episodes", "99", {})],
    },
    {
      origin: "remote" as const,
      removals: [{ collection: "podcast-episodes" as const, id: "99" }],
    },
  ])
    expect(observes(feed, batch)).toBe(true);
});

it("scopes episode details and voice history to their actual records", () => {
  const episode = podcastEpisodeLocalResource(7);
  const voice = voiceHistoryResource("conversation");
  for (const [resource, collection, own, other] of [
    [episode, "podcast-episodes", "7", "8"],
    [voice, "voice-history", "conversation:one", "practice:one"],
  ] as const) {
    expect(
      observes(resource, {
        origin: "remote",
        upserts: [projectedRecord(collection, other, {})],
      }),
    ).toBe(false);
    expect(
      observes(resource, {
        origin: "local",
        upserts: [projectedRecord(collection, own, {})],
      }),
    ).toBe(true);
    expect(
      observes(resource, {
        origin: "remote",
        removals: [{ collection, id: own }],
      }),
    ).toBe(true);
  }
});

it("ignores staged wordbook/highlight pages but observes active entry publication, including empty results", async () => {
  const f = await fixture();
  const highlights = highlightsLocalResource();
  const books = wordbooksLocalResource();
  const lifetime = "11111111-1111-4111-8111-111111111111";
  const activeId = `wordbook:active:en:1:${lifetime}`;
  const entries = `wordbook:en:1:${lifetime}`;
  await f.context.commit({
    ...checkpoint(
      "vocabulary:highlights:v3:en",
      { pages: 1 },
      "highlights:en:saved",
      3,
    ),
    upserts: [
      projectedRecord(
        "vocabulary",
        "highlights:en:saved:wordbook",
        { group: "wordbook", entries: { words: ["fallback"], phrases: [] } },
        { parent: "highlights:en:saved" },
      ),
    ],
  });
  await f.context.commit({
    ...checkpoint("vocabulary:wordbooks:en"),
    upserts: [
      projectedRecord(
        "wordbooks",
        "book:en:1",
        {
          item: {
            id: 1,
            learning_language: "en",
            name: "Fixture",
            lifetime_id: lifetime,
            is_active: true,
            entry_count: 1,
            word_count: 1,
            phrase_count: 0,
            updated_at: "2026-10-04T00:00:00Z",
          },
          deleted: false,
        },
        { parent: "books:en" },
      ),
    ],
  });
  const read = vi.spyOn(highlights, "read");
  const view = f.mount(highlights);
  await waitFor(() =>
    expect(view.result.current.data?.wordbook.words).toEqual(["fallback"]),
  );
  const reads = read.mock.calls.length;
  const staged: LocalBatch = {
    ...checkpoint(`wordbook:pending:en:1:${lifetime}`),
    upserts: [
      projectedRecord(
        "wordbooks",
        `${entries}:new:0`,
        { words: ["prepared"], phrases: [] },
        { parent: `${entries}:new`, revision: "r1" },
      ),
    ],
  };
  expect(observes(books, staged)).toBe(false);
  expect(observes(books, checkpoint("vocabulary:wordbooks:en"))).toBe(true);
  expect(
    observes(books, {
      origin: "remote",
      removals: [{ collection: "wordbooks", id: "book:en:1" }],
    }),
  ).toBe(true);
  await act(async () => {
    await f.context.commit(staged);
    await f.context.commit({
      origin: "remote",
      upserts: [
        projectedRecord(
          "vocabulary",
          "highlights:new:unfamiliar",
          {},
          { parent: "highlights:new" },
        ),
      ],
    });
    await f.context.commit(checkpoint("wordbook:active:en:2:other"));
  });
  expect(read).toHaveBeenCalledTimes(reads);
  expect(view.result.current.data?.wordbook.words).toEqual(["fallback"]);
  await act(async () => {
    await f.context.commit(
      checkpoint(activeId, { revision: "r1", pages: 1 }, `${entries}:new`),
    );
  });
  await waitFor(() =>
    expect(view.result.current.data?.wordbook.words).toEqual(["prepared"]),
  );
  await act(async () => {
    await f.context.commit(
      checkpoint(activeId, { revision: "r2", pages: 0 }, `${entries}:empty`),
    );
  });
  await waitFor(() =>
    expect(view.result.current.data?.wordbook.words).toEqual([]),
  );
  expect(
    observes(highlights, {
      origin: "local",
      upserts: [projectedRecord("vocabulary", "mastery:en:word", {})],
    }),
  ).toBe(true);
  expect(
    observes(highlights, {
      origin: "remote",
      removals: [{ collection: "wordbooks", id: `${entries}:old:0` }],
    }),
  ).toBe(false);
});
