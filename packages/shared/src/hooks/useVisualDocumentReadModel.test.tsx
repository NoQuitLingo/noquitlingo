// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache, createMemoryCacheStorage } from "../clientCache";
import { createCacheKey } from "../clientCache/identity";
import type { CacheResource } from "../clientCache/types";
import {
  pageProgressKey,
  parsePageBookmark,
  type PageBookmark,
  type PageProgressIdentity,
  type PageProgressTransport,
} from "../utils/pageProgress";
import { createPageProgressStore } from "../utils/pageProgressStore";
import { bindPageProgressSync } from "../utils/pageProgressSync";
import { useVisualDocumentReadModel } from "./useVisualDocumentReadModel";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const identity: PageProgressIdentity = {
  scope: "alice",
  sourceType: "comic",
  sourceId: "comic:book:0",
  revision: `sha256:${"a".repeat(64)}`,
  pageCount: 10,
};
const stops: (() => void)[] = [];
afterEach(() => {
  cleanup();
  stops
    .splice(0)
    .reverse()
    .forEach((stop) => stop());
  vi.restoreAllMocks();
});

async function fixture() {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(identity.scope);
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  stops.push(
    () => cache.dispose(),
    () => queries.clear(),
  );
  const data = {
    id: identity.sourceId,
    source_type: "comic" as const,
    title: "Saved comic",
    metadata: {
      document_revision: identity.revision,
      page_count: identity.pageCount,
      reading_direction: "ltr" as const,
      page_refs: Array.from({ length: identity.pageCount }, (_, index) => ({
        index,
        asset_path: `pages/${index}`,
      })),
    },
  };
  const resource: CacheResource<typeof data> = {
    domain: "visual-content",
    representation: "handoff-test-v1",
    id: identity.sourceId,
    validate: (value): value is typeof data => value === data,
    fetch: vi.fn(async () => ({ status: "modified" as const, data })),
  };
  // An already-admitted manifest, not a second reader/transport for this identity.
  queries.setQueryData(
    [
      "comic-manifest",
      identity.scope,
      cache.getAdmission().epoch,
      createCacheKey(resource),
    ],
    {
      result: {
        data,
        source: "network",
        updatedAt: Date.now(),
        stale: false,
        refreshFailed: false,
      },
    },
  );
  const disk = new Map<string, string>();
  const initial = deferred();
  const synced = deferred();
  const store = createPageProgressStore({
    getItem: (key) => disk.get(key) ?? null,
    setItem: (key, value) => {
      disk.set(key, value);
      const row = parsePageBookmark(key, value)!;
      if (!row.pending) {
        if (row.pageIndex === 0) initial.resolve();
        if (row.pageIndex === 5) synced.resolve();
      }
    },
    keys: () => [...disk.keys()],
  });
  const scans = vi.spyOn(store, "keys");
  let page = 0;
  let version = 1;
  const request = vi.fn<PageProgressTransport>(async (_path, init) => {
    if (init.method === "POST") {
      const body = JSON.parse(init.body as string);
      expect(body.document_revision).toBe(identity.revision);
      expect(body.progress_version).toBe(String(version).padStart(64, "0"));
      page = body.anchor.index;
      version++;
    }
    return Response.json({
      source_type: identity.sourceType,
      source_id: identity.sourceId,
      document_revision: identity.revision,
      progress_version: String(version).padStart(64, "0"),
      anchor: { kind: "page", index: page },
      is_completed: false,
    });
  });
  const stop = bindPageProgressSync(cache, store, request);
  stops.push(stop);
  // The initial empty admission scan has no reader-owned work to join.
  await scans.mock.results[0].value;
  const view = renderHook(() =>
    useVisualDocumentReadModel({
      cache,
      request,
      progressStore: store,
      sourceType: identity.sourceType,
      sourceId: identity.sourceId,
      resource,
      queryClient: queries,
    }),
  );
  await act(async () => {
    await initial.promise;
  });
  expect(view.result.current.data.localReady).toBe(true);
  const bookmark = () =>
    parsePageBookmark(
      pageProgressKey(identity),
      disk.get(pageProgressKey(identity)) ?? null,
    )!;
  return {
    cache,
    store,
    scans,
    request,
    view,
    bookmark,
    synced,
    stop,
    resource,
  };
}

describe("visual reader bookmark retirement handoff", () => {
  it("syncs a durable page after unmount aborts the reader GET, without reopening or lifecycle events", async () => {
    const { request, view, bookmark, synced, scans } = await fixture();
    const entered = deferred<AbortSignal>();
    const release = deferred();
    const respond = request.getMockImplementation()!;
    request.mockImplementationOnce(async (path, init) => {
      entered.resolve(init.signal);
      await release.promise;
      return respond(path, init);
    });
    let signal!: AbortSignal;
    await act(async () => {
      await view.result.current.actions.saveProgress(5);
      signal = await entered.promise;
    });
    expect(bookmark()).toMatchObject({ pageIndex: 5, pending: true });
    await act(async () => {
      view.unmount();
    });
    expect(signal.aborted).toBe(true);
    expect(scans).toHaveBeenCalledTimes(2);
    await act(async () => {
      release.resolve();
      await synced.promise;
    });
    expect(bookmark()).toMatchObject({ pageIndex: 5, pending: false });
    expect(
      request.mock.calls.filter(([, init]) => init.method === "POST"),
    ).toHaveLength(1);
    expect(scans).toHaveBeenCalledTimes(2);
  });

  it("waits for a reader's held sent-ancestor CAS before waking the runtime", async () => {
    const { store, request, view, bookmark, synced, scans } = await fixture();
    const entered = deferred();
    const release = deferred();
    const commit = store.compareAndSet;
    vi.spyOn(store, "compareAndSet").mockImplementation(
      async (key, expected, next) => {
        if ((JSON.parse(next) as PageBookmark).sent) {
          entered.resolve();
          await release.promise;
        }
        return commit(key, expected, next);
      },
    );
    await act(async () => {
      await view.result.current.actions.saveProgress(5);
      await entered.promise;
    });
    expect(bookmark()).toMatchObject({ pageIndex: 5, pending: true });
    await act(async () => {
      view.unmount();
    });
    expect(scans).toHaveBeenCalledTimes(1);
    expect(
      request.mock.calls.filter(([, init]) => init.method === "POST"),
    ).toHaveLength(0);
    await act(async () => {
      release.resolve();
      await synced.promise;
    });
    expect(bookmark()).toMatchObject({ pageIndex: 5, pending: false });
    expect(bookmark().sent).toBeUndefined();
    expect(scans).toHaveBeenCalledTimes(2);
    expect(
      request.mock.calls.filter(([, init]) => init.method === "POST"),
    ).toHaveLength(1);
  });

  it.each(["unmount", "scope-switch", "disposed-binder"] as const)(
    "hands off a late local save with current runtime admission: %s",
    async (retirement) => {
      const { cache, store, request, view, bookmark, synced, scans, stop } =
        await fixture();
      const entered = deferred();
      const release = deferred();
      const commit = store.compareAndSet;
      vi.spyOn(store, "compareAndSet").mockImplementationOnce(
        async (...args) => {
          entered.resolve();
          await release.promise;
          return commit(...args);
        },
      );
      let saving!: Promise<unknown>;
      await act(async () => {
        saving = view.result.current.actions.saveProgress(5);
        await entered.promise;
      });
      await act(async () => {
        if (retirement === "scope-switch") cache.setScope("bob");
        if (retirement === "disposed-binder") stop();
        view.unmount();
      });
      expect(bookmark()).toMatchObject({ pageIndex: 0, pending: false });
      expect(scans).toHaveBeenCalledTimes(
        retirement === "scope-switch" ? 2 : 1,
      );
      await act(async () => {
        release.resolve();
        await saving;
        if (retirement === "unmount") await synced.promise;
      });
      if (retirement === "unmount") {
        expect(bookmark()).toMatchObject({ pageIndex: 5, pending: false });
        expect(scans).toHaveBeenCalledTimes(2);
      } else {
        expect(bookmark()).toMatchObject({
          scope: "alice",
          pageIndex: 5,
          pending: true,
        });
        expect(request).toHaveBeenCalledTimes(1);
        expect(scans).toHaveBeenCalledTimes(
          retirement === "scope-switch" ? 3 : 1,
        );
      }
      if (retirement === "scope-switch") {
        await act(async () => {
          cache.setScope("alice");
          await synced.promise;
        });
        expect(bookmark().pending).toBe(false);
      }
    },
  );

  it("hands off once after hard retirement and cleanup, retaining a denied late bookmark", async () => {
    const { store, request, view, bookmark, scans } = await fixture();
    const entered = deferred();
    const release = deferred();
    const denied = deferred();
    const commit = store.compareAndSet;
    vi.spyOn(store, "compareAndSet").mockImplementationOnce(async (...args) => {
      entered.resolve();
      await release.promise;
      return commit(...args);
    });
    request.mockImplementationOnce(async () => {
      denied.resolve();
      return new Response(null, { status: 403 });
    });
    let saving!: Promise<unknown>;
    await act(async () => {
      saving = view.result.current.actions.saveProgress(5);
      await entered.promise;
    });
    await act(async () => {
      await view.result.current.actions.denyAccess("forbidden");
    });
    expect(view.result.current.actions.canWrite()).toBe(false);
    await act(async () => {
      view.unmount();
    });
    expect(scans).toHaveBeenCalledTimes(1);
    await act(async () => {
      release.resolve();
      await saving;
      await denied.promise;
    });
    expect(bookmark()).toMatchObject({ pageIndex: 5, pending: true });
    expect(scans).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.every(([, init]) => init.method === "GET")).toBe(
      true,
    );
  });
});
