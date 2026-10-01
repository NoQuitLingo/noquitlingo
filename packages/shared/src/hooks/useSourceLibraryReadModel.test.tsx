import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import {
  sourceLibraryDirectoryResource,
  sourceLibraryPageResource,
  sourceLibraryStateResource,
} from "../clientCache/resources/sourceLibrary";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { useSourceLibraryReadModel } from "./useSourceLibraryReadModel";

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
function View() {
  model = useSourceLibraryReadModel({
    cache,
    request,
    locale: "en-US",
    sourceId: selectedSourceId,
    pageSize: 2,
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
  await cache.read(sourceLibraryDirectoryResource(request, "en-US"));
  await cache.read(sourceLibraryStateResource(request));
  await cache.read(
    sourceLibraryPageResource(request, {
      sourceId,
      pageSize: 2,
      offset: 0,
      index: 0,
      locale: "en-US",
    }),
  );
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  collectionKey = null;
  selectedSourceId = sourceId;
  const log = console.error;
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (!String(args[0]).includes("react-test-renderer is deprecated"))
      log(...args);
  });
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("a");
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
  cache.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("source library content and short-lived state model", () => {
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
    await vi.advanceTimersByTimeAsync(61_000);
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
    await act(async () => cache.setScope("b"));
    await flush();
    expect(model.data.sources).toEqual([]);
    expect(model.data.sourceId).toBe(sourceId);
    expect(
      runtime.client
        .getQueryCache()
        .getAll()
        .some(
          (query) =>
            (query.meta?.lumoraClientRead as { scope: string } | undefined)
              ?.scope === "a",
        ),
    ).toBe(false);
  });

  it("deduplicates overlapping offset pages without using visible row count as the next offset", async () => {
    request.mockImplementation(async (path) => {
      const data = library();
      const offset = Number(
        new URL(path, "https://backend.test").searchParams.get(
          "items_offset",
        ) ?? 0,
      );
      data.sources[0].item_count = 3;
      data.sources[0].items_offset = offset;
      data.sources[0].has_more_items = offset < 2;
      return Response.json(data);
    });
    await mount();
    await act(async () => {
      await model.actions.loadMore();
    });
    await flush();
    expect(model.data.sources[0].items).toHaveLength(1);
    await act(async () => {
      await model.actions.loadMore();
    });
    await flush();
    expect(
      request.mock.calls.some(
        ([path]) =>
          new URL(path, "https://backend.test").searchParams.get(
            "items_offset",
          ) === "2",
      ),
    ).toBe(true);
    expect(model.data.sources[0].items).toHaveLength(1);
    expect(model.data.hasNextPage).toBe(false);
  });
});
