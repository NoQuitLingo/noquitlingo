import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createCacheScope } from "../clientCache/identity";
const accountA = createCacheScope("https://backend.test", "a");
const accountB = createCacheScope("https://backend.test", "b");
import { sourceLibraryStateResource } from "../clientCache/resources/sourceLibrary";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { useSourceLibraryReadModel } from "./useSourceLibraryReadModel";
import { useLibraryEntryWarmup } from "./useLibraryEntryWarmup";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
import { projectedRecord } from "../localData/records";
import {
  libraryDirectoryLocalResource,
  libraryPageLocalResource,
  LIBRARY_SYNC_PAGE_SIZE,
  synchronizeLibraryPage,
} from "../localData/features/library";
let local: Awaited<ReturnType<typeof createHookLocalDataFixture>>;

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const sourceId = "builtin:reading:local";
const visualSourceId = "builtin:visual-reading:local";
let selectedSourceId: string | null = sourceId;
const library = (title = "Book", collection?: string | null) => ({
  sources: [
    {
      source_db_id: 1,
      source_id: sourceId,
      source_type: "reading",
      title: "Reading",
      items_limit: 2,
      items_offset: 0,
      item_count: 1,
      has_more_items: false,
      library_collections: [
        {
          collection_db_id: 1,
          collection_key: "manual:books",
          title: "Manual",
          item_count: 1,
          origin: "manual",
          pinned_home: false,
          match_rules: { item_ids: ["book"] },
        },
      ],
      classification_status: {
        status: "awaiting_manual",
        pending_item_count: 1,
      },
      items: [
        {
          item_db_id: 1,
          item_id: "book",
          title: collection ? `${title} filtered` : title,
          item_type: "epub",
          mode_capabilities: { reading: "native" },
        },
      ],
    },
  ],
});
let cache: ClientReadCache;
let runtime: ReturnType<typeof createClientReadQueryClient>;
let request: ReturnType<
  typeof vi.fn<(path: string, init?: RequestInit) => Promise<Response>>
>;
let renderer: ReactTestRenderer | undefined;
let model: ReturnType<typeof useSourceLibraryReadModel>;
let collectionKey: string | null;
let visiblePageSize: number;
function View() {
  model = useSourceLibraryReadModel({
    cache,
    request,
    locale: "en-US",
    sourceId: selectedSourceId,
    pageSize: visiblePageSize,
    collectionKey,
    queryClient: runtime.client,
  });
  return <>{model.data.sources[0]?.items[0]?.title ?? "empty"}</>;
}
async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
async function mount() {
  await act(async () => {
    renderer = create(<View />);
  });
  await flush();
}
async function warm() {
  await local.runtime.synchronize(
    libraryDirectoryLocalResource(request, "en-US"),
  );
  await cache.read(sourceLibraryStateResource(request));
  await local.runtime.synchronize(
    libraryPageLocalResource(request, {
      sourceId,
      limit: 2,
      locale: "en-US",
    }),
  );
}
beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  collectionKey = null;
  visiblePageSize = 2;
  selectedSourceId = sourceId;
  const log = console.error;
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (!String(args[0]).includes("react-test-renderer is deprecated"))
      log(...args);
  });
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(accountA);
  local = await createHookLocalDataFixture(cache);
  runtime = createClientReadQueryClient(cache);
  request = vi.fn(async (path: string) =>
    Response.json(
      library(
        "Book",
        new URL(path, "https://backend.test").searchParams.get(
          "collection_key",
        ),
      ),
    ),
  );
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  runtime.dispose();
  local.dispose();
  cache.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("source library content and short-lived state model", () => {
  const coveredLibrary = (revision: string) => ({
    sources: library().sources.map((source) => ({
      ...source,
      item_count: 2,
      items: [1, 2].map((id) => ({
        ...source.items[0],
        item_db_id: id,
        item_id: `book-${id}`,
        cover: {
          thumbnail_url: `/api/content/delivery/cover/${id}/cover-thumb?v=${revision}`,
          image_url: null,
          version: revision,
        },
      })),
    })),
  });

  it.each(["changed", "unchanged", "failed"])(
    "shares one cover metadata recovery and stops after a %s refresh",
    async (outcome) => {
      request.mockImplementation(async () =>
        Response.json(coveredLibrary("old")),
      );
      await warm();
      await mount();
      const context = await local.runtime.context();
      const before = await context.checkpoint(
        JSON.stringify(["library", sourceId, null]),
      );
      let finish!: (response: Response) => void;
      request.mockClear().mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      let recovering!: Promise<void>;
      await act(async () => {
        recovering = Promise.all([
          model.actions.recoverCover(1),
          model.actions.recoverCover(2),
        ]).then(() => undefined);
      });
      await flush();
      expect(request).toHaveBeenCalledOnce();
      const params = new URL(request.mock.calls[0][0], "https://backend.test")
        .searchParams;
      expect(params.get("source_id")).toBe(sourceId);
      expect(params.get("items_offset")).toBe("0");
      expect(params.get("include_collections")).toBe("false");
      await act(async () => {
        finish(
          outcome === "failed"
            ? Response.json({}, { status: 503 })
            : Response.json(
                coveredLibrary(outcome === "changed" ? "new" : "old"),
              ),
        );
        await recovering;
      });
      await flush();
      expect(model.data.sources[0].items[0].cover?.version).toBe(
        outcome === "changed" ? "new" : "old",
      );
      expect(
        await context.checkpoint(JSON.stringify(["library", sourceId, null])),
      ).toEqual(before);
      await act(async () => {
        await model.actions.recoverCover(1);
        await model.actions.recoverCover(2);
      });
      await flush();
      expect(request).toHaveBeenCalledOnce();
    },
  );

  it("repairs only the affected later metadata page without rewinding pagination", async () => {
    const total = LIBRARY_SYNC_PAGE_SIZE + 1;
    visiblePageSize = total;
    let revision = "old";
    request.mockImplementation(async (path) => {
      const offset = Number(
        new URL(path, "https://backend.test").searchParams.get(
          "items_offset",
        ) ?? 0,
      );
      const source = coveredLibrary(revision).sources[0];
      return Response.json({
        sources: [
          {
            ...source,
            item_count: total,
            items_offset: offset,
            has_more_items: offset + LIBRARY_SYNC_PAGE_SIZE < total,
            items: Array.from(
              { length: Math.min(LIBRARY_SYNC_PAGE_SIZE, total - offset) },
              (_, i) => {
                const id = offset + i + 1;
                return {
                  ...source.items[0],
                  item_db_id: id,
                  item_id: `book-${id}`,
                  cover: {
                    ...source.items[0].cover,
                    thumbnail_url: `/api/content/delivery/cover/${id}/cover-thumb?v=${revision}`,
                  },
                };
              },
            ),
          },
        ],
      });
    });
    await warm();
    const context = await local.runtime.context();
    await synchronizeLibraryPage(context, request, {
      sourceId,
      locale: "en-US",
    });
    await mount();
    const checkpointId = JSON.stringify(["library", sourceId, null]);
    const before = await context.checkpoint(checkpointId);
    expect(model.data.sources[0].items).toHaveLength(total);
    request.mockClear();
    revision = "new";
    await act(async () => {
      await model.actions.recoverCover(total);
    });
    await flush();
    expect(request).toHaveBeenCalledOnce();
    expect(
      new URL(
        request.mock.calls[0][0],
        "https://backend.test",
      ).searchParams.get("items_offset"),
    ).toBe(String(LIBRARY_SYNC_PAGE_SIZE));
    expect(model.data.sources[0].items[0].cover?.version).toBe("old");
    expect(model.data.sources[0].items.at(-1)?.cover?.version).toBe("new");
    expect(await context.checkpoint(checkpointId)).toEqual(before);
  });

  it("does not let a retained cover recovery acquire a new account admission", async () => {
    request.mockImplementation(async () =>
      Response.json(coveredLibrary("old")),
    );
    await warm();
    await mount();
    const recover = model.actions.recoverCover;
    await act(async () => {
      cache.setScope(accountB);
      cache.setScope(accountA);
    });
    await flush();
    request.mockClear();
    await act(async () => {
      await recover(1);
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("restores the exact entry queries locally and retires warmed data with admission", async () => {
    await warm();
    request.mockClear();
    local.runtime.setAvailable(true);
    const synchronize = vi.spyOn(local.runtime, "synchronize");
    let saved!: ReturnType<typeof useLibraryEntryWarmup>;
    function WarmEntry() {
      saved = useLibraryEntryWarmup({
        cache,
        request,
        locale: "en-US",
        sourceId,
        pageSize: 2,
        queryClient: runtime.client,
      });
      return null;
    }
    await act(async () => {
      renderer = create(<WarmEntry />);
    });
    await flush();
    expect(saved.books?.[0]?.title).toBe("Book");
    expect(saved.feeds).toBeUndefined();
    expect(saved.recentlyPlayed).toBeUndefined();
    expect(synchronize).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();

    local.runtime.setAvailable(false);
    act(() => {
      renderer!.update(
        <>
          <WarmEntry />
          <View />
        </>,
      );
    });
    // The first foreground render already has the saved page, without waiting
    // for another native query or treating a missing Podcast snapshot as empty.
    expect(model.data.hasPage).toBe(true);
    expect(model.data.sources[0]?.items[0]?.title).toBe("Book");
    // Leave only the warm owner: the foreground state query is deliberately
    // still allowed to validate a newly selected account over HTTP.
    act(() => renderer!.update(<WarmEntry />));
    await flush();
    request.mockClear();
    await act(async () => cache.setScope(accountB));
    await flush();
    expect(saved.books).toBeUndefined();
    expect(saved.feeds).toBeUndefined();
    expect(saved.recentlyPlayed).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });

  it("ignores unrelated preparation commits while observing directory publication", async () => {
    await warm();
    local.runtime.setAvailable(false);
    await mount();
    const context = await local.runtime.context();
    const query = vi.spyOn(local.storage, "query");
    const checkpoint = vi.spyOn(local.storage, "checkpoint");
    const snapshot = vi.spyOn(local.storage, "libraryPageSnapshot");

    await act(async () => {
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord("open-targets", "prepared-chapter", {}),
          projectedRecord(
            "library-items",
            "library:comic-shelf:v1:staged:item",
            {},
          ),
          projectedRecord(
            "library-memberships",
            "library:comic-shelf:v1:staged:member:0",
            {},
          ),
        ],
        checkpoint: {
          id: "podcast:prepare-feeds",
          recipe: 1,
          cursor: null,
          coverage: "partial",
          snapshot: null,
          synchronizedAt: Date.now(),
        },
      });
      await context.commit({
        origin: "remote",
        checkpoint: {
          id: "library:thumbnails",
          recipe: 1,
          cursor: null,
          coverage: "partial",
          snapshot: null,
          synchronizedAt: Date.now(),
        },
      });
    });
    await flush();
    expect(query).not.toHaveBeenCalled();
    expect(checkpoint).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveBeenCalled();
    expect(model.data.sources[0].items[0].title).toBe("Book");
    expect(model.data.failure).toBeNull();

    await act(async () => {
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord(
            "library-items",
            "1",
            library("Updated").sources[0].items[0],
          ),
        ],
      });
    });
    await flush();
    expect(model.data.sources[0].items[0].title).toBe("Updated");

    await act(async () => {
      await context.commit({
        origin: "remote",
        checkpoint: {
          id: "library:directory",
          recipe: 1,
          cursor: { ids: [] },
          coverage: "complete",
          snapshot: null,
          synchronizedAt: Date.now(),
        },
      });
    });
    await flush();
    expect(model.data.sources).toEqual([]);
    expect(model.data.isLoading).toBe(false);
    expect(model.data.failure).toBeNull();
  });

  it("publishes the explicit page before directory/state without inventing collections", async () => {
    const waiting: ((response: Response) => void)[] = [];
    request.mockImplementation(async (path) => {
      const params = new URL(path, "https://backend.test").searchParams;
      if (params.get("source_id")) return Response.json(library("Independent"));
      return new Promise<Response>((done) => {
        waiting.push(done);
      });
    });
    await mount();
    expect(model.data.sources[0].items[0].title).toBe("Independent");
    expect(model.data.hasDirectory).toBe(false);
    expect(model.data.sources[0].library_collections).toBeUndefined();
    expect(model.data.isLoading).toBe(false);
    waiting.forEach((done) => done(Response.json(library())));
    await flush();
    expect(model.data.hasDirectory).toBe(true);
    expect(model.data.sources[0].library_collections?.[0].title).toBe("Manual");
    expect(model.data.sources[0].items[0].title).toBe("Independent");
  });

  it("does not fall back to another directory source for an explicit unknown source", async () => {
    selectedSourceId = "unknown";
    request.mockImplementation(async (path) =>
      Response.json(
        new URL(path, "https://backend.test").searchParams.has("source_id")
          ? { sources: [] }
          : library(),
      ),
    );
    await mount();
    expect(model.data.sourceId).toBe("unknown");
    expect(
      model.data.sources.every((source) => source.items.length === 0),
    ).toBe(true);
  });

  it("keeps directory discovery for callers without an explicit source", async () => {
    selectedSourceId = null;
    await mount();
    expect(model.data.sourceId).toBe(sourceId);
    expect(model.data.sources[0].items[0].title).toBe("Book");
  });

  it("withdraws the provisional source when the admitted directory removes it", async () => {
    const waiting: ((response: Response) => void)[] = [];
    request.mockImplementation(async (path) => {
      const params = new URL(path, "https://backend.test").searchParams;
      if (params.has("source_id")) return Response.json(library());
      return new Promise<Response>((done) => {
        waiting.push(done);
      });
    });
    await mount();
    expect(model.data.sources[0].items[0].title).toBe("Book");
    waiting.forEach((done) => done(Response.json({ sources: [] })));
    await flush();
    expect(model.data.sources).toEqual([]);
  });
  it("keeps an admitted empty directory usable during the first upload refresh", async () => {
    request.mockImplementation(async () => Response.json({ sources: [] }));
    await mount();
    expect(model.data.hasDirectory).toBe(true);
    expect(model.data.sources).toEqual([]);
    expect(model.data.isLoading).toBe(false);
    expect(model.data.isLoadingMore).toBe(false);

    const pending: Array<{
      path: string;
      resolve: (response: Response) => void;
    }> = [];
    request.mockImplementation(
      (path) =>
        new Promise<Response>((resolve) => pending.push({ path, resolve })),
    );
    let refresh!: ReturnType<typeof model.actions.refresh>;
    await act(async () => {
      refresh = model.actions.refresh();
    });
    await flush();
    expect(pending).toHaveLength(3);
    expect(
      pending.filter(({ path }) =>
        new URL(path, "https://backend.test").searchParams.has("source_id"),
      ),
    ).toHaveLength(1);
    expect(model.data.hasDirectory).toBe(true);
    expect(model.data.sources).toEqual([]);
    expect(model.data.isLoading).toBe(false);
    expect(model.data.isLoadingMore).toBe(false);

    await act(async () => {
      pending.forEach(({ resolve }) =>
        resolve(Response.json(library("First upload"))),
      );
      await refresh;
    });
    await flush();
    expect(model.data.sources[0].items[0].title).toBe("First upload");
    expect(model.data.hasPage).toBe(true);
    expect(model.data.isLoadingMore).toBe(false);
  });

  it("keeps an admitted empty shelf visible while its page refreshes", async () => {
    const emptyLibrary = {
      sources: [
        {
          ...library().sources[0],
          items: [],
          item_count: 0,
          library_collections: [],
          classification_status: null,
        },
      ],
    };
    request.mockImplementation(async () => Response.json(emptyLibrary));
    await warm();
    await mount();

    let resolvePage!: (response: Response) => void;
    const pendingPage = new Promise<Response>((resolve) => {
      resolvePage = resolve;
    });
    request.mockImplementation(() => pendingPage);
    let refreshing!: Promise<unknown>;
    try {
      await act(async () => {
        refreshing = local.runtime.synchronize(
          libraryPageLocalResource(request, {
            sourceId,
            limit: 2,
            locale: "en-US",
          }),
          true,
        );
      });
      await flush();
      expect(model.data).toMatchObject({
        hasDirectory: true,
        hasPage: true,
        coverage: "complete",
        sources: [{ items: [] }],
        isRefreshing: true,
        isLoading: false,
        isLoadingMore: false,
      });
    } finally {
      await act(async () => {
        resolvePage(Response.json(emptyLibrary));
        await refreshing;
      });
    }
  });

  it("clears fresh directory and books when only state receives a denial", async () => {
    await warm();
    await mount();
    expect(model.data.sources[0].items[0].title).toBe("Book");
    await vi.advanceTimersByTimeAsync(6_000);
    request
      .mockClear()
      .mockImplementation(async () => Response.json({}, { status: 403 }));
    await act(async () => {
      await runtime.client.invalidateQueries({
        queryKey: ["source-library", "state"],
      });
    });
    await flush();
    expect(request).toHaveBeenCalledOnce();
    expect(model.data.sources).toEqual([]);
    expect(model.data.failure).toMatchObject({ code: "forbidden" });
    await flush();
    expect(request).toHaveBeenCalledOnce();
  });

  it("restores the directory, selected books and manual-state hint while all remote validations are pending", async () => {
    await warm();
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1);
    const waiting: ((response: Response) => void)[] = [];
    request.mockImplementation(
      () => new Promise<Response>((done) => waiting.push(done)),
    );
    await mount();
    expect(model.data.sources[0].items[0].title).toBe("Book");
    expect(model.data.sources[0].library_collections?.[0].title).toBe("Manual");
    expect(
      model.data.sources[0].classification_status?.pending_item_count,
    ).toBe(1);
    expect(model.data.isLoading).toBe(false);
    expect(model.data.isRefreshing).toBe(true);
    expect(waiting).toHaveLength(3);
    waiting.forEach((done) => done(Response.json(library("Fresh"))));
    await flush();
    expect(model.data.sources[0].items[0].title).toBe("Fresh");
  });

  it("removes an expired user-state hint without hiding eligible books or collection metadata", async () => {
    await warm();
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 1);
    request.mockRejectedValue(new TypeError("offline"));
    await mount();
    expect(model.data.sources[0].items[0].title).toBe("Book");
    expect(model.data.sources[0].library_collections?.[0].title).toBe("Manual");
    expect(model.data.sources[0].classification_status).toBeNull();
    expect(model.data.stateFailure).toMatchObject({ code: "unavailable" });
    expect(model.data.isLoading).toBe(false);
  });

  it.each(["directory", "shelf"])(
    "waits for the pending %s before reporting a local miss, then permits recovery",
    async (pending) => {
      let release!: (response: Response) => void;
      const response = new Promise<Response>((resolve) => {
        release = resolve;
      });
      request.mockImplementation(async (path) => {
        const params = new URL(path, "https://backend.test").searchParams;
        const kind = params.has("source_id")
          ? "shelf"
          : params.get("items_limit") === "0"
            ? "directory"
            : "state";
        if (kind === pending) return response;
        if (kind !== "state") throw new TypeError("offline");
        return Response.json(library());
      });
      try {
        await mount();
        expect(model.data.hasDirectory).toBe(false);
        expect(model.data.hasPage).toBe(false);
        expect(model.data.isLoading).toBe(true);
        expect(model.data.failure).toBeNull();

        release(new Response(null, { status: 503 }));
        await flush();
        expect(model.data.isLoading).toBe(false);
        expect(model.data.failure).toMatchObject({ code: "unavailable" });

        request.mockImplementation(async () => Response.json(library()));
        await act(async () => {
          await model.actions.retry();
        });
        await flush();
        expect(model.data.sources[0].items[0].title).toBe("Book");
        expect(model.data.failure).toBeNull();
      } finally {
        release(new Response(null, { status: 503 }));
        await flush();
      }
    },
  );

  it("keeps the selected shelf loading when directory metadata restores before its page after failed revalidation", async () => {
    await warm();
    local.runtime.requestRefresh(["library"]);
    let release!: () => void;
    const restoration = new Promise<void>((resolve) => {
      release = resolve;
    });
    const read = local.storage.libraryPageSnapshot!.bind(local.storage);
    vi.spyOn(local.storage, "libraryPageSnapshot").mockImplementation(
      async (scope, options, signal) => {
        await restoration;
        return read(scope, options, signal);
      },
    );
    request.mockRejectedValue(new TypeError("offline"));
    try {
      await mount();
      expect(model.data.hasDirectory).toBe(true);
      expect(model.data.hasPage).toBe(false);
      expect(model.data.failure).toBeNull();
      expect(model.data.isLoading).toBe(true);
      await act(async () => release());
      await flush();
      expect(model.data.sources[0].items[0].title).toBe("Book");
      expect(model.data.isLoading).toBe(false);
    } finally {
      release();
    }
  });

  it("does not project the previous source page while the next source is loading", async () => {
    runtime.client.setDefaultOptions({
      queries: {
        placeholderData: (previous: object | undefined) => previous,
        retry: false,
      },
    });
    const twoSourceLibrary = {
      sources: [
        library("Book").sources[0],
        {
          source_db_id: 2,
          source_id: visualSourceId,
          source_type: "visual-reading",
          title: "Comics",
          items_limit: 2,
          items_offset: 0,
          item_count: 1,
          has_more_items: false,
          items: [
            {
              item_db_id: 2,
              item_id: "comic",
              title: "Comic",
              item_type: "comic_book",
              mode_capabilities: {},
            },
          ],
        },
      ],
    };
    let finishComic!: (response: Response) => void;
    request.mockImplementation(async (path) => {
      const requestedSourceId = new URL(
        path,
        "https://backend.test",
      ).searchParams.get("source_id");
      if (requestedSourceId === visualSourceId) {
        return new Promise<Response>((resolve) => {
          finishComic = resolve;
        });
      }
      return Response.json(twoSourceLibrary);
    });
    await mount();
    expect(model.data.sources[0].items[0].title).toBe("Book");

    selectedSourceId = visualSourceId;
    await act(async () => {
      renderer!.update(<View />);
    });
    await flush();

    expect(model.data.sourceId).toBe(visualSourceId);
    expect(
      model.data.sources.find((source) => source.source_id === visualSourceId)
        ?.items,
    ).toEqual([]);
    expect(model.data.isLoadingMore).toBe(true);

    finishComic(Response.json({ sources: [twoSourceLibrary.sources[1]] }));
    await flush();
    expect(
      model.data.sources.find((source) => source.source_id === visualSourceId)
        ?.items[0]?.title,
    ).toBe("Comic");
  });

  it("replaces the page family on collection selection and asks the backend to resolve collection membership", async () => {
    await mount();
    let done!: (response: Response) => void;
    request.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          done = resolve;
        }),
    );
    collectionKey = "manual:books";
    await act(async () => {
      renderer!.update(<View />);
    });
    await flush();
    expect(model.data.sources[0].items).toEqual([]);
    expect(model.data.isLoadingMore).toBe(true);
    const url = new URL(
      request.mock.calls[request.mock.calls.length - 1][0],
      "https://backend.test",
    );
    expect(url.searchParams.get("collection_key")).toBe("manual:books");
    expect(url.searchParams.get("include_collections")).toBe("true");
    done(Response.json(library("Filtered", collectionKey)));
    await flush();
    expect(model.data.sources[0].items[0].title).toBe("Filtered filtered");
  });

  it("keeps displayed books during manual refresh and clears a denied directory until explicit retry", async () => {
    await mount();
    const waiting: ((response: Response) => void)[] = [];
    request.mockImplementation(
      () => new Promise<Response>((done) => waiting.push(done)),
    );
    let refreshing!: ReturnType<typeof model.actions.refresh>;
    await act(async () => {
      refreshing = model.actions.refresh();
    });
    await flush();
    expect(model.data.sources[0].items[0].title).toBe("Book");
    expect(model.data.isLoading).toBe(false);
    waiting.forEach((done) => done(Response.json({}, { status: 403 })));
    await act(async () => {
      await refreshing;
    });
    await flush();
    expect(model.data.sources).toEqual([]);
    expect(model.data.failure).toMatchObject({ code: "forbidden" });
    const calls = request.mock.calls.length;
    await flush();
    expect(request).toHaveBeenCalledTimes(calls);
    request.mockImplementation(async () =>
      Response.json(library("Allowed again")),
    );
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.data.sources[0]?.items[0]?.title).toBe("Allowed again");
  });

  it("retries failed directory and state validation while keeping a successful book page", async () => {
    await mount();
    request.mockImplementation(async (path) => {
      if (!new URL(path, "https://backend.test").searchParams.has("source_id"))
        throw new TypeError("offline");
      return Response.json(library("Fresh page"));
    });
    await act(async () => {
      await model.actions.refresh();
    });
    await flush();
    expect(model.data.hasDirectory).toBe(true);
    expect(model.data.sources[0].items[0].title).toBe("Fresh page");
    expect(model.data.failure).toMatchObject({ code: "unavailable" });
    request
      .mockClear()
      .mockImplementation(async () => Response.json(library()));
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
    expect(
      request.mock.calls.every(
        ([path]) =>
          !new URL(path, "https://backend.test").searchParams.has("source_id"),
      ),
    ).toBe(true);
    expect(model.data.failure).toBeNull();
    expect(model.data.stateFailure).toBeNull();
    expect(model.data.sources[0].items[0].title).toBe("Fresh page");
  });

  it("hides every part of the old account immediately, including the detached query snapshots", async () => {
    await mount();
    request.mockReturnValue(new Promise<Response>(() => undefined));
    await act(async () => cache.setScope(accountB));
    await flush();
    expect(model.data.sources).toEqual([]);
    expect(model.data.sourceId).toBe(sourceId);
    expect(
      runtime.client
        .getQueryCache()
        .getAll()
        .some(
          (query) =>
            (query.meta?.noQuitLingoClientRead as { scope: string } | undefined)
              ?.scope === accountA,
        ),
    ).toBe(false);
  });

  it("does not let a held previous collection denial restrict the current collection", async () => {
    let rejectOld!: (reason: unknown) => void;
    request.mockImplementation(async (path) => {
      const params = new URL(path, "https://backend.test").searchParams;
      if (params.has("source_id") && !params.has("collection_key"))
        return new Promise<Response>((_resolve, reject) => {
          rejectOld = reject;
        });
      return Response.json(library("Current", params.get("collection_key")));
    });
    await mount();
    collectionKey = "manual:books";
    await act(async () => renderer!.update(<View />));
    await flush();
    expect(model.data.sources[0].items[0].title).toBe("Current filtered");
    await act(async () => {
      rejectOld({ status: 403 });
    });
    await flush();
    expect(model.data.failure).toBeNull();
    expect(model.data.sources[0].items[0].title).toBe("Current filtered");
    const calls = request.mock.calls.length;
    await flush();
    expect(request).toHaveBeenCalledTimes(calls);
  });

  it("deduplicates overlapping offset pages without using visible row count as the next offset", async () => {
    request.mockImplementation(async (path) => {
      const data = library();
      const offset = Number(
        new URL(path, "https://backend.test").searchParams.get(
          "items_offset",
        ) ?? 0,
      );
      // Short transport batches need not match the acquisition page bucket.
      data.sources[0].items = Array.from({ length: 40 }, (_, index) => ({
        ...data.sources[0].items[0],
        item_db_id: index < 39 ? index + 1 : 40 + offset / 40,
        item_id: String(index < 39 ? index + 1 : 40 + offset / 40),
      }));
      data.sources[0].item_count = 120;
      data.sources[0].items_offset = offset;
      data.sources[0].has_more_items = offset < 80;
      return Response.json(data);
    });
    await mount();
    await act(async () => {
      await model.actions.loadMore();
    });
    await flush();
    expect(model.data.sources[0].items).toHaveLength(4);
    // Read the complete committed window without changing the remote cursor.
    while (model.data.sources[0].items.length < 40) {
      await act(async () => {
        await model.actions.loadMore();
      });
      await flush();
    }
    await act(async () => {
      await model.actions.loadMore();
    });
    await flush();
    expect(
      request.mock.calls.some(
        ([path]) =>
          new URL(path, "https://backend.test").searchParams.get(
            "items_offset",
          ) === "40",
      ),
    ).toBe(true);
    await act(async () => {
      await model.actions.loadMore();
    });
    await flush();
    expect(
      request.mock.calls.some(
        ([path]) =>
          new URL(path, "https://backend.test").searchParams.get(
            "items_offset",
          ) === "80",
      ),
    ).toBe(true);
    expect(model.data.sources[0].items).toHaveLength(42);
    expect(model.data.hasNextPage).toBe(false);
  });

  it.each([false, true])(
    "retains admitted books while the local window grows (idle observer: %s)",
    async (withWarmup) => {
      const full = library();
      full.sources[0].item_count = 6;
      full.sources[0].items = Array.from({ length: 6 }, (_, index) => ({
        ...full.sources[0].items[0],
        item_db_id: index + 1,
        item_id: `book-${index + 1}`,
        title: `Book ${index + 1}`,
      }));
      request.mockImplementation(async () => Response.json(full));
      await mount();
      if (withWarmup) {
        function WarmEntry() {
          useLibraryEntryWarmup({
            cache,
            request,
            locale: "en-US",
            sourceId,
            pageSize: 2,
            queryClient: runtime.client,
          });
          return null;
        }
        await act(async () => {
          renderer!.update(
            <>
              <View />
              <WarmEntry />
            </>,
          );
        });
        await flush();
      }
      expect(model.data.sources[0].items).toHaveLength(2);
      const transportCount = request.mock.calls.length;
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const read = local.storage.libraryPageSnapshot!.bind(local.storage);
      const observedWindowSizes: number[] = [];
      vi.spyOn(local.storage, "libraryPageSnapshot").mockImplementation(
        async (scope, query, signal) => {
          observedWindowSizes.push(query.limit);
          await pending;
          return read(scope, query, signal);
        },
      );
      try {
        await act(async () => {
          await model.actions.loadMore();
        });
        await flush();
        expect(model.data.hasPage).toBe(true);
        expect(model.data.sources[0].items).toHaveLength(2);
        expect(renderer!.toJSON()).toBe("Book 1");
        expect(model.data.isLoading).toBe(false);
        expect(model.data.isLoadingMore).toBe(true);
        await act(async () => {
          await Promise.all(
            Array.from({ length: 10 }, () => model.actions.loadMore()),
          );
        });
        await flush();
        expect(observedWindowSizes).toEqual([4]);
        await act(async () => {
          release();
        });
        await flush();
        expect(model.data.sources[0].items).toHaveLength(4);
        expect(model.data.isLoadingMore).toBe(false);
        expect(request).toHaveBeenCalledTimes(transportCount);
      } finally {
        release();
      }
    },
  );
});
