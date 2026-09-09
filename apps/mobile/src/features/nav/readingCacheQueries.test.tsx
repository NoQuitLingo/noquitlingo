import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  sourceLibraryPageResource,
} from "@lumoralingo/shared/client-cache";
import { authFetch } from "@lumoralingo/api";
import {
  useMobileNavReadingSourcesQuery,
  MOBILE_NAV_READING_SOURCE_ID,
} from "./queries";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  cache: null as unknown as ClientReadCache,
}));
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  authFetch: mocks.request,
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mocks.cache,
}));
vi.mock("@lumoralingo/i18n/react", () => ({
  useI18n: () => ({ locale: "en-US" }),
}));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let renderer: ReactTestRenderer | undefined;
let client: QueryClient;
let query: ReturnType<typeof useMobileNavReadingSourcesQuery>;
const response = (offset: number, label: string, more = true) =>
  Response.json({
    sources: [
      {
        source_db_id: 1,
        source_id: MOBILE_NAV_READING_SOURCE_ID,
        source_type: "reading",
        title: "Books",
        items_offset: offset,
        items_limit: 36,
        item_count: 108,
        has_more_items: more,
        items: Array.from({ length: 36 }, (_, index) => ({
          item_db_id: offset + index + 1,
          item_id: `book-${offset + index}`,
          title: `${label} ${offset + index}`,
          item_type: "book",
          mode_capabilities: { reading: "native" },
          index_status: "indexed",
        })),
      },
    ],
  });
const resource = (index: number, revision?: number) =>
  sourceLibraryPageResource(authFetch, {
    sourceId: MOBILE_NAV_READING_SOURCE_ID,
    pageSize: 36,
    offset: index * 36,
    index,
    revision,
    locale: "en-US",
  });
async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
async function mount() {
  function View() {
    query = useMobileNavReadingSourcesQuery("ui-scope");
    return <>{query.data?.pages[0]?.source?.title ?? "empty"}</>;
  }
  await act(async () => {
    renderer = create(
      <QueryClientProvider client={client}>
        <View />
      </QueryClientProvider>,
    );
  });
  await flush();
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  mocks.request
    .mockReset()
    .mockImplementation(async (path: string) =>
      response(
        Number(
          new URL(path, "https://backend.test").searchParams.get(
            "items_offset",
          ),
        ),
        "Saved",
      ),
    );
  mocks.cache = new ClientReadCache(createMemoryCacheStorage());
  mocks.cache.setScope("account-a");
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  client.clear();
  mocks.cache.dispose();
  vi.useRealTimers();
});

describe("mobile Reading shelf cache consumer", () => {
  it("publishes the saved shelf while validation is pending and uses its finite page resources", async () => {
    const head = await mocks.cache.read(resource(0));
    await mocks.cache.read(resource(1, head.pageRevision));
    await vi.advanceTimersByTimeAsync(61_000);
    let resolve!: (value: Response) => void;
    mocks.request.mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    await mount();
    expect(query.data?.pages[0]?.source?.items[0].title).toBe("Saved 0");
    expect(query.isLoading).toBe(false);
    expect(query.isFetching).toBe(true);
    resolve(response(0, "Saved"));
    await flush();
    await act(async () => {
      await query.fetchNextPage();
    });
    await flush();
    expect(query.data?.pages.map((page) => page.offset)).toEqual([0, 36]);
    expect(query.data?.pages[1].source?.items[0].title).toBe("Saved 36");
    expect(await mocks.cache.usage()).toMatchObject({ entries: 2 });
    expect(
      mocks.request.mock.calls.every(([path]) =>
        String(path).includes("include_collections=false"),
      ),
    ).toBe(true);
  });

  it("does not retain any protected page after a confirmed denial", async () => {
    await mount();
    await act(async () => {
      await query.fetchNextPage();
    });
    await flush();
    mocks.request.mockImplementation(async () =>
      Response.json({}, { status: 403 }),
    );
    await act(async () => {
      await query.refetch();
    });
    await flush();
    expect(query.data).toBeUndefined();
    expect(query.error).toMatchObject({ code: "forbidden" });
    expect(await mocks.cache.usage()).toMatchObject({ entries: 0 });
    const calls = mocks.request.mock.calls.length;
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(calls);
  });

  it("uses actual cache account identity even when the UI query scope label is unchanged", async () => {
    await mount();
    await act(async () => {
      await query.fetchNextPage();
    });
    await flush();
    mocks.request.mockReturnValue(new Promise<Response>(() => undefined));
    await act(async () => {
      mocks.cache.setScope("account-b");
    });
    await flush();
    expect(query.data).toBeUndefined();
    expect(query.hasNextPage).toBe(false);
  });
});
