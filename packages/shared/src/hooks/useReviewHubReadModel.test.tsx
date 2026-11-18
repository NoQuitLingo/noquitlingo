// @vitest-environment jsdom
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { focusManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publishApiMutation } from "@lumoralingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { bindClientCacheMutations } from "../clientCache/mutationInvalidation";
import { CLIENT_CACHE_LIMITS } from "../clientCache/policies";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  sentenceReviewPreviewResource,
  readingReviewPreviewResource,
  podcastReviewPreviewResource,
} from "../clientCache/resources/reviewPreview";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { useReviewHubReadModel } from "./useReviewHubReadModel";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
import {
  sentenceReviewHubResource,
  readingReviewHubResource,
  podcastReviewHubResource,
} from "../localData/features/reviewHub";

import { createCacheScope } from "../clientCache/identity";
const scopeA = createCacheScope("https://hub.test", "a"),
  scopeB = createCacheScope("https://hub.test", "b");
let local: Awaited<ReturnType<typeof createHookLocalDataFixture>>;

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let storage: ReturnType<typeof createMemoryCacheStorage>;
let cache: ClientReadCache;
let queries: ReturnType<typeof createClientReadQueryClient>;
let renderer: ReactTestRenderer | undefined;
let stopMutations: () => void;
let model: ReturnType<typeof useReviewHubReadModel>;
let request: ReturnType<typeof vi.fn<NavigationRequest>>;
let enabled: boolean;
let active: boolean;
let readingId: number;
let pending: number;
const seed = (path: string) => {
  if (path.startsWith("/api/review/queue"))
    return {
      count: 1,
      items: [
        {
          id: 1,
          sentence_text: "Saved sentence",
          source_id: "epub:book:0",
          due_at: "private-schedule",
          highlighted_items: ["private-target"],
          cover_url: "https://image.test/a?token=private",
        },
      ],
    };
  if (path.startsWith("/api/reading-review/queue"))
    return {
      due_count: 1,
      total_count: 2,
      items: [
        {
          id: readingId,
          unit_source_id: "epub:book:0",
          title: "Saved reading",
          due_at: "private-schedule",
          progress: "private-progress",
          metadata: {
            source_title: "Book",
            cover: {
              thumbnail_url: "/api/cover/thumb",
              image_url: "/api/cover/large",
            },
            provider_error: "private-provider",
          },
        },
      ],
    };
  if (path === "/api/podcast-review/inventory")
    return {
      due_count: 1,
      new_count: 0,
      pending_sync_count: pending,
      upload_failed_count: 0,
      first_due_clip: {
        id: "clip-1",
        episode_id: 7,
        title: "Saved clip",
        source_title: "Channel",
        asset_url: "https://private.test/clip?token=secret",
        progress_state: { answer: "private" },
      },
      first_new_clip: null,
    };
  throw new Error("Unexpected review request");
};
function Harness() {
  model = useReviewHubReadModel({
    cache,
    request,
    locale: "en-US",
    queryClient: queries.client,
    enabled,
    active,
  });
  return <span>{model.data.reading?.items[0]?.title}</span>;
}
async function flush() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
async function mount() {
  await act(async () => {
    renderer = create(<Harness />);
  });
  await flush();
}
async function unmount() {
  await act(async () => renderer?.unmount());
  renderer = undefined;
}
beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-08T12:00:00Z"));
  const log = console.error;
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (String(args[0]).includes("react-test-renderer is deprecated")) return;
    log(...args);
  });
  storage = createMemoryCacheStorage();
  cache = new ClientReadCache(storage);
  cache.setScope(scopeA);
  queries = createClientReadQueryClient(cache);
  local = await createHookLocalDataFixture(cache);
  stopMutations = bindClientCacheMutations(cache);
  enabled = true;
  active = true;
  readingId = 11;
  pending = 0;
  request = vi.fn(async (path) => Response.json(seed(path)));
});
afterEach(async () => {
  await unmount();
  stopMutations();
  local.dispose();
  queries.dispose();
  cache.dispose();
  focusManager.setFocused(undefined);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("review landing-page cache", () => {
  it("keeps retained previews while inactive without polling live inventory", async () => {
    pending = 1;
    await mount();
    const reading = model.data.reading;
    expect(reading?.items[0]?.title).toBe("Saved reading");

    await act(async () => {
      active = false;
      renderer?.update(<Harness />);
    });
    await flush();
    request.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000);
    });
    await flush();
    expect(model.data.reading).toEqual(reading);
    expect(model.data.loading).toBe(false);
    expect(request).not.toHaveBeenCalled();

    await act(async () => {
      active = true;
      renderer?.update(<Harness />);
    });
    await flush();
    expect(model.data.reading).toEqual(reading);
    expect(request).toHaveBeenCalledWith(
      "/api/podcast-review/inventory",
      expect.any(Object),
    );
  });

  it("stores only three canonical previews, never schedules, assets, targets or sync status", async () => {
    await mount();
    expect(request).toHaveBeenCalledTimes(4);
    expect((await storage.usage(scopeA)).entries).toBe(0);
    const snapshots = await local.storage.query(scopeA, {
      collection: "resource-snapshots",
      limit: 20,
    });
    expect(snapshots.records).toHaveLength(3);
    for (const resource of [
      sentenceReviewPreviewResource(request, "en-US"),
      readingReviewPreviewResource(request, "en-US"),
      podcastReviewPreviewResource(request, "en-US"),
    ]) {
      const owner =
        resource.id === "sentence"
          ? sentenceReviewHubResource(request, "en-US")
          : resource.id === "reading"
            ? readingReviewHubResource(request, "en-US")
            : podcastReviewHubResource(request, "en-US");
      const result = await owner.read(await local.runtime.context());
      expect(resource.validate(result.data)).toBe(true);
      expect(
        resource.validate({ ...(result.data as object), pendingSyncCount: 5 }),
      ).toBe(false);
      expect(JSON.stringify(result.data)).not.toMatch(
        /private|pending|upload|due_at|highlighted|asset_url|progress/,
      );
    }
    expect(request).toHaveBeenCalledTimes(4);
    expect(model.data.complete).toBe(true);
    expect(model.data.sync?.pendingSyncCount).toBe(0);
  });

  it("restores all previews before four held reads after restart, without restoring sync status", async () => {
    pending = 3;
    await mount();
    await unmount();
    stopMutations();
    queries.dispose();
    cache.dispose();
    cache = new ClientReadCache(storage);
    cache.setScope(scopeA);
    queries = createClientReadQueryClient(cache);
    await local.rebind(cache);
    stopMutations = bindClientCacheMutations(cache);
    vi.advanceTimersByTime(6_000);
    const releases: Array<() => void> = [];
    request.mockImplementation(
      (path) =>
        new Promise<Response>((resolve) =>
          releases.push(() => resolve(Response.json(seed(path)))),
        ),
    );
    await mount();
    expect(releases).toHaveLength(4);
    expect(model.data.sentence?.items[0]?.sentence_text).toBe("Saved sentence");
    expect(model.data.reading?.items[0]?.title).toBe("Saved reading");
    expect(model.data.podcast?.items[0]?.title).toBe("Saved clip");
    expect(model.data.loading).toBe(false);
    expect(model.data.savedPreview).toBe(true);
    expect(model.data.sync).toBeUndefined();
    expect(model.data.complete).toBe(false);
    const retries: Promise<unknown>[] = [];
    await act(async () => {
      retries.push(model.actions.retry(), model.actions.retry());
    });
    await flush();
    expect(releases).toHaveLength(4);
    await act(async () => {
      releases.forEach((release) => release());
      await Promise.all(retries);
    });
    await flush();
    expect(model.data.sync?.pendingSyncCount).toBe(3);
  });

  it("defers a live failure until the saved Podcast preview restores, even when another mode is ready", async () => {
    await mount();
    await unmount();
    queries.client.clear();
    local.runtime.setAvailable(false);
    request.mockRejectedValue(new TypeError("offline"));
    const podcastId = podcastReviewHubResource(request, "en-US").id;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const query = local.storage.query.bind(local.storage);
    vi.spyOn(local.storage, "query").mockImplementation(
      async (scope, options) => {
        if (options.ids?.includes(podcastId)) await held;
        return query(scope, options);
      },
    );
    try {
      await mount();
      expect(model.data.sentence).toBeDefined();
      expect(model.data.podcast).toBeUndefined();
      expect(model.data.loading).toBe(false);
      const live = queries.client
        .getQueryCache()
        .getAll()
        .find((entry) => entry.queryKey[0] === "review-hub-live-sync");
      expect(live?.state.status).toBe("error");
      expect(model.data.errors.podcast).toBeNull();
      await act(async () => release());
      await flush();
      expect(model.data.podcast?.items[0]?.title).toBe("Saved clip");
      expect(model.data.savedPreview).toBe(true);
      // A settled live failure remains available as partial-sync feedback;
      // hiding the premature error does not turn failed sync into success.
      expect(model.data.errors.podcast).toBeTruthy();
      expect(model.data.complete).toBe(false);
    } finally {
      release();
    }
  });

  it("uses a live pending-to-complete transition to refresh the preview, then stops polling", async () => {
    pending = 2;
    await mount();
    pending = 0;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_100);
    });
    await flush();
    expect(model.data.sync?.pendingSyncCount).toBe(0);
    expect(request).toHaveBeenCalledTimes(6);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000);
    });
    expect(request).toHaveBeenCalledTimes(6);
    expect(
      (
        await local.storage.query(scopeA, {
          collection: "resource-snapshots",
          limit: 20,
        })
      ).records,
    ).toHaveLength(3);
  });

  it("refreshes unmounted durable previews after review completion", async () => {
    await mount();
    await unmount();
    publishApiMutation(scopeA, "POST", "/api/review/complete");
    await flush();
    expect((await storage.usage(scopeA)).entries).toBe(0);
    readingId = 22;
    await mount();
    expect(model.data.reading?.items[0]?.id).toBe(22);
    expect(request).toHaveBeenCalledTimes(8);
  });

  it("withdraws the denied mode independently, does not readmit on focus/enable, and permits explicit retry", async () => {
    await mount();
    await unmount();
    request.mockImplementation(async (path) =>
      path === "/api/podcast-review/inventory"
        ? new Response(null, { status: 403 })
        : Response.json(seed(path)),
    );
    await mount();
    expect(model.data.hasData).toBe(true);
    expect(model.data.sentence).toBeDefined();
    expect(model.data.reading).toBeDefined();
    expect(model.data.podcast).toBeUndefined();
    expect(model.data.errors.podcast).toBeTruthy();
    expect(model.data.errors.sentence).toBeNull();
    expect(model.data.errors.reading).toBeNull();
    expect(model.data.sync).toBeUndefined();
    expect((await storage.usage(scopeA)).entries).toBe(0);
    const deniedCalls = request.mock.calls.filter(
      ([path]) => path === "/api/podcast-review/inventory",
    ).length;
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      enabled = false;
      renderer?.update(<Harness />);
    });
    await flush();
    await act(async () => {
      enabled = true;
      renderer?.update(<Harness />);
    });
    await flush();
    expect(
      request.mock.calls.filter(
        ([path]) => path === "/api/podcast-review/inventory",
      ),
    ).toHaveLength(deniedCalls);
    request.mockImplementation(async (path) => Response.json(seed(path)));
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.data.complete).toBe(true);
    expect(model.data.errors).toEqual({
      sentence: null,
      reading: null,
      podcast: null,
    });
  });

  it("keeps admitted preview counts past cache age instead of clearing them or claiming zero due", async () => {
    await mount();
    const sentence = model.data.sentence;
    request.mockRejectedValue(new Error("private transport"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        CLIENT_CACHE_LIMITS.domains["review-preview"].displayMs + 1,
      );
    });
    await flush();
    expect(model.data.hasData).toBe(true);
    expect(model.data.complete).toBe(true);
    expect(model.data.sentence).toEqual(sentence);
    expect(model.data.error).toBeNull();
  });

  it("rechecks the business queue when launching and never falls back to cached selection", async () => {
    await mount();
    readingId = 99;
    await expect(model.actions.resolveLaunch("reading")).resolves.toEqual({
      kind: "reading",
      itemId: 99,
      unitSourceId: "epub:book:0",
    });
    expect(model.data.reading?.items[0]?.id).toBe(11);
    request.mockResolvedValue(new Response(null, { status: 503 }));
    await expect(model.actions.resolveLaunch("reading")).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(request.mock.calls.every(([, init]) => !("method" in init))).toBe(
      true,
    );
  });

  it("fences a launch through an account ABA and a later denial clears its own cached preview", async () => {
    await mount();
    let release!: () => void;
    request.mockImplementation(
      (path) =>
        new Promise<Response>((resolve) => {
          release = () => resolve(Response.json(seed(path)));
        }),
    );
    const launch = model.actions.resolveLaunch("reading");
    const rejected = expect(launch).rejects.toMatchObject({ code: "obsolete" });
    await unmount();
    cache.setScope(scopeB);
    cache.setScope(scopeA);
    release();
    await rejected;
    request.mockResolvedValue(new Response(null, { status: 403 }));
    await expect(model.actions.resolveLaunch("reading")).rejects.toMatchObject({
      code: "forbidden",
    });
    // Launch denial does not delete durable as-of display history.
    expect(
      (
        await local.storage.query(scopeA, {
          collection: "resource-snapshots",
          limit: 20,
        })
      ).records,
    ).toHaveLength(3);
  });
});
