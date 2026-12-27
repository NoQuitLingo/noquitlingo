// @vitest-environment jsdom
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  authService,
  notifyContentUploadBatchCompleted,
} from "@noquitlingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createCacheScope } from "../clientCache/identity";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { bindLocalDataRuntime } from "../localData/runtime";
import { createLocalSqliteFixture } from "../localData/testing/sqliteFixture";
import {
  AUDIOBOOK_SHELF_ID,
  COMIC_SHELF_ID,
} from "../localData/features/libraryCatalog";
import {
  useAudiobookLibraryReadModel,
  useComicLibraryReadModel,
} from "./useLibraryCatalogReadModels";

const origin = "https://shelf-hooks.test",
  scope = createCacheScope(origin, "alice")!;
const cleanupOwners: Array<() => Promise<void>> = [];
afterEach(async () => {
  cleanup();
  for (const dispose of cleanupOwners.splice(0).reverse()) await dispose();
  authService.setSessionScope(null);
  vi.restoreAllMocks();
});
async function fixture() {
  const folder = await mkdtemp(join(tmpdir(), "noquitlingo-shelf-hooks-"));
  const file = join(folder, "business.sqlite");
  let sql = await createLocalSqliteFixture(file);
  let cache: ClientReadCache,
    runtime: ReturnType<typeof bindLocalDataRuntime>,
    client: QueryClient;
  async function open(available: boolean) {
    cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(scope);
    authService.setBaseUrl(origin);
    authService.setSessionScope(scope);
    runtime = bindLocalDataRuntime(cache, async () => sql.storage);
    vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
    await runtime.context();
    runtime.setAvailable(available);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  }
  await open(true);
  const owner = {
    get cache() {
      return cache;
    },
    get runtime() {
      return runtime;
    },
    get storage() {
      return sql.storage;
    },
    options(request: (path: string, init: RequestInit) => Promise<Response>) {
      return { cache, queryClient: client, request, locale: "en-US" };
    },
    wrapper: ({ children }: { children: React.ReactNode }) =>
      createElement(QueryClientProvider, { client }, children),
    async reopen() {
      client.clear();
      runtime.dispose();
      cache.dispose();
      sql.close();
      sql = await createLocalSqliteFixture(file);
      await open(false);
    },
  };
  cleanupOwners.push(async () => {
    client.clear();
    runtime.dispose();
    cache.dispose();
    sql.close();
    await rm(folder, { recursive: true, force: true });
  });
  return owner;
}
const book = (title = "Managed audiobook") => ({
  id: "managed-book",
  title,
  author: "Author",
  publisher: null,
  description: null,
  language: "en",
  cover_image_url: "/api/content/audiobook/managed-book/cover?v=revision",
  track_count: 2,
  has_subtitles: true,
  transcript_status: "ready",
  canonical_id: "managed-edition",
  managed: true,
  subscribed: false,
  provenance_label: "Managed library",
  feed_id: null,
  source_kind: "managed",
});
const audio = (title?: string) =>
  Response.json({ items: [book(title)], total: 1, limit: 50, offset: 0 });
const comic = {
  id: "comic",
  source_id: "comic:comic:0",
  title: "Comic",
  format: "cbz",
  page_count: 4,
  metadata: {},
  progress: {
    source_id: "comic:comic:0",
    source_type: "comic",
    anchor: { kind: "page", index: 2 },
    is_completed: false,
    updated_at: null,
    completed_at: null,
  },
};

describe("committed dedicated shelf hooks", () => {
  it.each(["audiobook", "comic"])(
    "keeps the %s shelf pending after synchronization finishes but before local publication",
    async (kind) => {
      const owner = await fixture();
      const id = kind === "audiobook" ? AUDIOBOOK_SHELF_ID : COMIC_SHELF_ID;
      const request = vi.fn(async () =>
        kind === "audiobook" ? audio() : Response.json({ items: [comic] }),
      );
      let release!: () => void;
      const publication = new Promise<void>((resolve) => {
        release = resolve;
      });
      let holdRead = false;
      let heldReads = 0;
      const query = owner.storage.query.bind(owner.storage);
      const apply = owner.storage.apply.bind(owner.storage);
      vi.spyOn(owner.storage, "apply").mockImplementation(
        async (scope, generation, batch) => {
          if (batch.checkpoint?.id === id) holdRead = true;
          return apply(scope, generation, batch);
        },
      );
      vi.spyOn(owner.storage, "query").mockImplementation(
        async (scope, options) => {
          if (
            holdRead &&
            options.collection === "library-items" &&
            options.ids?.length
          ) {
            heldReads++;
            await publication;
          }
          return query(scope, options);
        },
      );
      try {
        const useShelf =
          kind === "audiobook"
            ? useAudiobookLibraryReadModel
            : useComicLibraryReadModel;
        const view = renderHook(() => useShelf(owner.options(request)), {
          wrapper: owner.wrapper,
        });
        await waitFor(() => {
          expect(heldReads).toBeGreaterThan(0);
          expect(owner.runtime.refreshState(id)).toBe("idle");
        });
        expect(view.result.current.data.hasContent).toBe(false);
        expect(view.result.current.data.isLoading).toBe(true);
        expect(view.result.current.data.failure).toBeNull();
        act(() => release());
        await waitFor(() =>
          expect(view.result.current.data.hasContent).toBe(true),
        );
        expect(view.result.current.data.isLoading).toBe(false);
      } finally {
        release();
      }
    },
  );

  it("ordinary audiobook UI reads durable metadata without downloaded bytes after file close/reopen with NEW cache", async () => {
    const owner = await fixture();
    const request = vi.fn(async () => audio());
    const first = renderHook(
      () => useAudiobookLibraryReadModel(owner.options(request)),
      { wrapper: owner.wrapper },
    );
    await waitFor(() =>
      expect(first.result.current.data.books).toEqual([book()]),
    );
    const previousCache = owner.cache;
    first.unmount();
    await owner.reopen();
    expect(owner.cache).not.toBe(previousCache);
    request.mockRejectedValue(new TypeError("offline"));
    const reopened = renderHook(
      () => useAudiobookLibraryReadModel(owner.options(request)),
      { wrapper: owner.wrapper },
    );
    await waitFor(() =>
      expect(reopened.result.current.data.books).toEqual([book()]),
    );
    expect(request).toHaveBeenCalledTimes(1);
    expect(reopened.result.current.data.hasContent).toBe(true);
    expect(reopened.result.current.data.isLoading).toBe(false);
    expect(reopened.result.current.data.coverage).toBe("complete");
    await act(async () => {
      owner.cache.setScope(createCacheScope(origin, "bob"));
      await owner.runtime.context();
    });
    await waitFor(() => expect(reopened.result.current.data.books).toEqual([]));
  });

  it("does not publish network-only metadata or report refresh success while the authoritative SQL pointer commit is held", async () => {
    const owner = await fixture();
    const request = vi.fn(async () => audio());
    const view = renderHook(
      () => useAudiobookLibraryReadModel(owner.options(request)),
      { wrapper: owner.wrapper },
    );
    await waitFor(() =>
      expect(view.result.current.data.books).toEqual([book()]),
    );
    const before = (await (
      await owner.runtime.context()
    ).checkpoint(AUDIOBOOK_SHELF_ID))!.snapshot;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = vi.fn();
    const apply = owner.storage.apply.bind(owner.storage);
    vi.spyOn(owner.storage, "apply").mockImplementation(
      async (scope, generation, batch) => {
        if (batch.checkpoint?.id === AUDIOBOOK_SHELF_ID) {
          entered();
          await held;
        }
        return apply(scope, generation, batch);
      },
    );
    request.mockImplementation(async () => audio("Replacement metadata"));
    let success = false;
    let refresh!: ReturnType<typeof view.result.current.actions.refresh>;
    act(() => {
      refresh = view.result.current.actions.refresh().then((result) => {
        success = result.isSuccess;
        return result;
      });
    });
    await waitFor(() => expect(entered).toHaveBeenCalledTimes(1));
    expect(success).toBe(false);
    expect(view.result.current.data.books).toEqual([book()]);
    expect(
      (await (await owner.runtime.context()).checkpoint(AUDIOBOOK_SHELF_ID))!
        .snapshot,
    ).toBe(before);
    await act(async () => {
      release();
      await refresh;
    });
    await waitFor(() =>
      expect(view.result.current.data.books).toEqual([
        book("Replacement metadata"),
      ]),
    );
    expect(success).toBe(true);
  });

  it("explicit refresh surfaces safe errors while retaining committed metadata, and own-account upload completion uses the same owner", async () => {
    const owner = await fixture();
    const request = vi.fn(async () => audio());
    const view = renderHook(
      () => useAudiobookLibraryReadModel(owner.options(request)),
      { wrapper: owner.wrapper },
    );
    await waitFor(() => expect(view.result.current.data.books).toHaveLength(1));
    request.mockRejectedValueOnce(new TypeError("offline /private/token"));
    let result!: Awaited<
      ReturnType<typeof view.result.current.actions.refresh>
    >;
    await act(async () => {
      result = await view.result.current.actions.refresh();
    });
    expect(result).toMatchObject({
      isError: true,
      isSuccess: false,
      error: { code: "unavailable" },
    });
    expect(view.result.current.data.books).toEqual([book()]);
    expect(view.result.current.data.failure?.message).not.toContain("private");
    request.mockImplementation(async () => audio("Imported metadata"));
    act(() =>
      notifyContentUploadBatchCompleted(createCacheScope(origin, "bob")!),
    );
    expect(request).toHaveBeenCalledTimes(2);
    act(() => notifyContentUploadBatchCompleted(scope));
    await waitFor(() =>
      expect(view.result.current.data.books).toEqual([
        book("Imported metadata"),
      ]),
    );
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("restores Comic display hints separately, withdraws only denied hints, and does not reenter acquisition before explicit retry", async () => {
    const owner = await fixture();
    const request = vi.fn(async () => Response.json({ items: [comic] }));
    const first = renderHook(
      () => useComicLibraryReadModel(owner.options(request)),
      { wrapper: owner.wrapper },
    );
    await waitFor(() =>
      expect(first.result.current.data.items[0]).toMatchObject({
        title: "Comic",
        progressKnown: true,
        progress: { anchor: { index: 2 } },
      }),
    );
    first.unmount();
    await owner.reopen();
    const restored = renderHook(
      () => useComicLibraryReadModel(owner.options(request)),
      { wrapper: owner.wrapper },
    );
    await waitFor(() =>
      expect(restored.result.current.data.items[0]?.progressKnown).toBe(true),
    );
    const calls = request.mock.calls.length;
    expect(calls).toBe(2);
    owner.runtime.setAvailable(true);
    request
      .mockResolvedValueOnce(Response.json({ items: [comic] }))
      .mockResolvedValueOnce(new Response(null, { status: 410 }));
    await act(async () => {
      await restored.result.current.actions.refresh();
    });
    await waitFor(() =>
      expect(restored.result.current.data.items[0]).toMatchObject({
        title: "Comic",
        progressKnown: false,
        progress: null,
      }),
    );
    expect(restored.result.current.data.hasContent).toBe(true);
    expect(restored.result.current.data.hasState).toBe(false);
    const deniedCalls = request.mock.calls.length;
    restored.rerender();
    await act(async () => {
      await Promise.resolve();
    });
    expect(request).toHaveBeenCalledTimes(deniedCalls);
    await act(async () => {
      await restored.result.current.actions.refresh();
    });
    await waitFor(() =>
      expect(restored.result.current.data.items[0]?.progressKnown).toBe(true),
    );
    expect(
      (
        await (
          await owner.runtime.context()
        ).query({ collection: "open-targets", limit: 10 })
      ).records,
    ).toEqual([]);
  });
});
