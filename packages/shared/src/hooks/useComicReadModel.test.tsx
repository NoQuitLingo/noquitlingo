// @vitest-environment jsdom
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createCacheScope } from "../clientCache/identity";
const alice = createCacheScope("https://backend.test", "alice");
const bob = createCacheScope("https://backend.test", "bob");
import { projectComicManifest } from "../clientCache/resources/comicManifest";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { useComicReadModel } from "./useComicReadModel";
import { createPageProgressStore } from "../utils/pageProgressStore";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
import { retainedManifestHeaders } from "./testing/retainedManifest";
let local: Awaited<ReturnType<typeof createHookLocalDataFixture>>;
let bookmarks = new Map<string, string>();
const progressStore = createPageProgressStore({
  getItem: (key) => bookmarks.get(key) ?? null,
  setItem: (key, raw) => {
    bookmarks.set(key, raw);
  },
  keys: () => [...bookmarks.keys()],
});

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const sourceId = "comic:book:0";
const revisionA = `sha256:${"a".repeat(64)}`;
const revisionB = `sha256:${"b".repeat(64)}`;
let revision: string;
const bundle = () => ({
  id: sourceId,
  source_type: "comic",
  title: "Saved comic",
  metadata: {
    document_revision: revision,
    page_count: 2,
    reading_direction: "rtl",
    page_refs: [0, 1].map((index) => ({
      index,
      asset_path: `pages/${index}`,
      width: 600,
      height: 800,
      locator: "private/archive/page.jpg",
      signed_url: "https://private.test/?token=secret",
    })),
    filename: "private/book.cbz",
    progress: { anchor: { index: 1 } },
    capabilities: { ocr: { provider: "private", status: "running" } },
  },
  blocks: [{ type: "image" }],
  annotations: ["private"],
});
let storage: ReturnType<typeof createMemoryCacheStorage>;
let cache: ClientReadCache;
let queries: ReturnType<typeof createClientReadQueryClient>;
let view: ReactTestRenderer | undefined;
let request: ReturnType<typeof vi.fn<NavigationRequest>>;
let model: ReturnType<typeof useComicReadModel>;
const response = (path: string) =>
  Response.json(
    path.startsWith("/api/content/local-manifest")
      ? bundle()
      : {
          source_id: sourceId,
          source_type: "comic",
          document_revision: revision,
          anchor: { kind: "page", index: 1 },
          is_completed: true,
          progress_version: "1".repeat(64),
        },
    path.startsWith("/api/content/local-manifest")
      ? { headers: retainedManifestHeaders(sourceId, revision) }
      : undefined,
  );
function Harness() {
  model = useComicReadModel({
    cache,
    request,
    progressStore,
    sourceId,
    locale: "en-US",
    queryClient: queries.client,
  });
  return null;
}
async function flush() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
async function mount() {
  await act(async () => {
    view = create(<Harness />);
  });
  await flush();
}
async function unmount() {
  await act(async () => {
    view?.unmount();
  });
  view = undefined;
}
async function runtime() {
  cache = new ClientReadCache(storage);
  cache.setScope(alice);
  if (local) await local.rebind(cache);
  else local = await createHookLocalDataFixture(cache);
  queries = createClientReadQueryClient(cache);
}
beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-08T12:00:00Z"));
  revision = revisionA;
  bookmarks = new Map();
  storage = createMemoryCacheStorage();
  await runtime();
  request = vi.fn(async (path) => response(path));
});
afterEach(async () => {
  await unmount();
  queries.dispose();
  local.dispose();
  local = undefined!;
  cache.dispose();
  vi.useRealTimers();
});

describe("Comic directory and independently confirmed resume", () => {
  it("projects only exact-version directory fields", () => {
    const projected = projectComicManifest(bundle(), sourceId);
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toMatch(
      /private|signed_url|token|progress|annotations|provider|running/,
    );
    expect(projected.metadata.reading_direction).toBe("rtl");
    expect(projected.metadata.page_refs[1]).toEqual({
      index: 1,
      asset_path: "pages/1",
      width: 600,
      height: 800,
    });
  });
  it.each(["revision", "path", "index", "count", "dimensions", "direction"])(
    "rejects a malformed %s before persistence",
    (field) => {
      const value = bundle();
      if (field === "revision") value.metadata.document_revision = "mtime:123";
      if (field === "path")
        value.metadata.page_refs[0].asset_path = "../private";
      if (field === "index") value.metadata.page_refs[1].index = 0;
      if (field === "count") value.metadata.page_count = 3;
      if (field === "dimensions") value.metadata.page_refs[0].width = -1;
      if (field === "direction") value.metadata.reading_direction = "invalid";
      expect(() => projectComicManifest(value, sourceId)).toThrow();
    },
  );
  it("restores the durable bookmark before held network reads and permits local saves", async () => {
    await mount();
    expect(model.actions.canWrite()).toBe(true);
    expect(model.data.completed).toBe(true);
    expect((await storage.usage(alice)).entries).toBe(1);
    await unmount();
    queries.dispose();
    cache.dispose();
    await vi.advanceTimersByTimeAsync(3_600_001);
    await runtime();
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    request.mockImplementation(async (path) => {
      await barrier;
      return response(path);
    });
    await mount();
    expect(model.data.manifest?.title).toBe("Saved comic");
    expect(model.data.resume).toEqual({ pageIndex: 1 });
    expect(model.actions.canWrite()).toBe(true);
    const requestPaths = request.mock.calls.slice(-2).map(([path]) => path);
    expect(
      requestPaths.some(
        (path) =>
          new URL(path, "https://test").searchParams.get(
            "document_revision",
          ) === revisionA,
      ),
    ).toBe(true);
    await act(async () => {
      release();
    });
    await flush();
    expect(model.data.resume).toEqual({ pageIndex: 1 });
    expect(model.actions.canWrite()).toBe(true);
  });
  it("withdraws denial without automatic retries and rejects an old owner's writes after scope ABA", async () => {
    await mount();
    const oldWrite = model.actions.canWrite;
    await act(async () => {
      await model.actions.denyAccess("forbidden");
    });
    await flush();
    expect(oldWrite()).toBe(false);
    expect(model.data.manifest).toBeUndefined();
    const reads = request.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(request).toHaveBeenCalledTimes(reads);
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.actions.canWrite()).toBe(true);
    const beforeSwitch = model.actions.canWrite;
    await act(async () => {
      cache.setScope(bob);
      cache.setScope(alice);
    });
    await flush();
    expect(beforeSwitch()).toBe(false);
    expect(oldWrite()).toBe(false);
  });
  it("keeps the directory but never invents a zero resume during transport failure", async () => {
    request.mockImplementation(async (path) =>
      path.startsWith("/api/content/progress")
        ? new Response(null, { status: 503 })
        : response(path),
    );
    await mount();
    expect(model.data.manifest?.title).toBe("Saved comic");
    expect(model.data.resume).toBeUndefined();
    expect(model.actions.canWrite()).toBe(true);
    request.mockImplementation(async (path) => response(path));
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.data.resume).toEqual({ pageIndex: 1 });
  });
  it("fences revision conflicts until a new live confirmation and never revives the old writer", async () => {
    await mount();
    const oldWrite = model.actions.canWrite;
    request.mockImplementation(async (path) =>
      path.startsWith("/api/content/progress")
        ? new Response(null, { status: 409 })
        : response(path),
    );
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.data.revisionChanged).toBe(true);
    expect(model.actions.canWrite()).toBe(false);
    expect(oldWrite()).toBe(false);
    revision = revisionB;
    request.mockImplementation(async (path) => response(path));
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.data.manifest?.metadata.document_revision).toBe(revisionB);
    expect(model.actions.canWrite()).toBe(true);
    expect(oldWrite()).toBe(false);
    model.actions.markRevisionChanged();
    expect(model.actions.canWrite()).toBe(false);
  });
  it("does not accept a held confirmation started before an asset revision conflict", async () => {
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    request.mockImplementation(async (path) => {
      if (path.startsWith("/api/content/progress")) await barrier;
      return response(path);
    });
    await mount();
    expect(model.data.manifest?.title).toBe("Saved comic");
    expect(model.actions.canWrite()).toBe(true);
    const oldWrite = model.actions.canWrite;
    await act(async () => {
      model.actions.markRevisionChanged();
      release();
    });
    await flush();
    expect(model.data.resume).toBeUndefined();
    expect(model.actions.canWrite()).toBe(false);
    expect(oldWrite()).toBe(false);
    request.mockImplementation(async (path) => response(path));
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.actions.canWrite()).toBe(true);
    expect(oldWrite()).toBe(false);
  });
});
