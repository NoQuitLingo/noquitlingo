import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from "@tanstack/react-query";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { useClientReadInfiniteQuery } from "./useClientReadInfiniteQuery";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { CacheReadError } from "../clientCache/errors";
import { CLIENT_CACHE_LIMITS } from "../clientCache/policies";
import type { CacheResource, CacheFetchResult } from "../clientCache/types";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
type Data = { offset: number; ids: string[]; more: boolean };
const changed = (
  offset: number,
  ids = [String(offset), String(offset + 1)],
  more = true,
): CacheFetchResult<Data> => ({
  status: "modified",
  data: { offset, ids, more },
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
let cache: ClientReadCache;
let client: QueryClient;
let renderer: ReactTestRenderer | undefined;
let fetcher: ReturnType<
  typeof vi.fn<(offset: number) => Promise<CacheFetchResult<Data>>>
>;
let hook: ReturnType<typeof useClientReadInfiniteQuery<Data, number>>;
let source: string;
let explicitClient: boolean;
const pageResource = ({
  pageParam,
  index,
  revision,
}: {
  pageParam: number;
  index: number;
  revision?: number;
}): CacheResource<Data> => ({
  domain: "navigation",
  id: source,
  representation: "test-pages-v1",
  page: { index, revision },
  fetch: () => fetcher(pageParam),
  validate: (data): data is Data =>
    !!data &&
    (data as Data).offset === pageParam &&
    Array.isArray((data as Data).ids),
});
const nextPage = (last: Data) =>
  last.more && last.ids.length ? last.offset + last.ids.length : undefined;
function Harness() {
  hook = useClientReadInfiniteQuery({
    cache,
    resource: pageResource,
    queryKey: ["test-pages", source],
    initialPageParam: 0,
    getNextPageParam: nextPage,
    queryClient: explicitClient ? client : undefined,
  });
  return (
    <title>
      {hook.data?.pages.flatMap((page) => page.ids).join(",") ?? "empty"}
    </title>
  );
}
async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
async function mount() {
  await act(async () => {
    renderer = create(
      explicitClient ? (
        <Harness />
      ) : (
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>
      ),
    );
  });
  await flush();
}
async function loadMore() {
  await act(async () => {
    await hook.fetchNextPage();
  });
  await flush();
}
async function warm(count: number) {
  const head = await cache.read(pageResource({ pageParam: 0, index: 0 }));
  for (let index = 1; index < count; index++)
    await cache.read(
      pageResource({
        pageParam: index * 2,
        index,
        revision: head.pageRevision,
      }),
    );
}
const ids = () => hook.data?.pages.flatMap((page) => page.ids);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  const log = console.error;
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (!String(args[0]).includes("react-test-renderer is deprecated"))
      log(...args);
  });
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("account-a");
  client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });
  source = "reading";
  explicitClient = false;
  fetcher = vi.fn(async (offset) => changed(offset));
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  client.clear();
  cache.dispose();
  onlineManager.setOnline(true);
  focusManager.setFocused(undefined);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("finite persisted pages with live infinite-query coordination", () => {
  it("supports a non-provider Web host with the same owned query lifecycle and detached-page invalidation", async () => {
    const runtime = createClientReadQueryClient(cache);
    client.clear();
    client = runtime.client;
    explicitClient = true;
    await mount();
    await loadMore();
    expect(ids()).toEqual(["0", "1", "2", "3"]);
    await act(async () => renderer?.unmount());
    renderer = undefined;
    await cache.invalidate(["navigation"]);
    fetcher.mockResolvedValue(changed(0, ["fresh after leaving"], false));
    await mount();
    expect(ids()).toEqual(["fresh after leaving"]);
    await act(async () => renderer?.unmount());
    renderer = undefined;
    runtime.dispose();
  });

  it("does not renew a retained page's freshness after failed refresh and remount", async () => {
    const etag = `"${"a".repeat(64)}"`;
    const retention = {
      kind: "revision" as const,
      key: "fixture/pages",
      revision: "r1",
      etag,
    };
    fetcher.mockResolvedValue({
      ...changed(0, ["saved"], false),
      etag,
      retention,
    });
    await cache.prefetch(pageResource({ pageParam: 0, index: 0 }), {
      signal: new AbortController().signal,
    });
    await cache.refresh(["navigation"]);
    fetcher.mockRejectedValue(new CacheReadError("unavailable"));
    await mount();
    expect(ids()).toEqual(["saved"]);
    expect(hook.isFetching).toBe(false);
    await act(async () => renderer!.unmount());
    renderer = undefined;
    const calls = fetcher.mock.calls.length;
    const pending = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValue(pending.promise);
    await mount();
    expect(fetcher).toHaveBeenCalledTimes(calls + 1);
    expect(ids()).toEqual(["saved"]);
    expect(hook.isFetching).toBe(true);
    pending.resolve({ ...changed(0, ["updated"], false), etag, retention });
    await flush();
    expect(ids()).toEqual(["updated"]);
    expect(hook.isFetching).toBe(false);
  });

  it("shows the cached head before validation and restores only requested pages, joining repeated list-end events", async () => {
    await warm(3);
    await vi.advanceTimersByTimeAsync(
      CLIENT_CACHE_LIMITS.domains.navigation.freshMs + 1,
    );
    const head = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValueOnce(head.promise);
    await mount();
    expect(ids()).toEqual(["0", "1"]);
    expect(hook.isLoading).toBe(false);
    expect(hook.isFetching).toBe(true);
    head.resolve(changed(0));
    await flush();
    const tail = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValueOnce(tail.promise);
    let first!: ReturnType<typeof hook.fetchNextPage>;
    let second!: ReturnType<typeof hook.fetchNextPage>;
    await act(async () => {
      first = hook.fetchNextPage();
      second = hook.fetchNextPage();
    });
    await flush();
    expect(ids()).toEqual(["0", "1", "2", "3"]);
    expect(hook.isFetchingNextPage).toBe(true);
    expect(fetcher.mock.calls.map(([offset]) => offset)).toEqual([
      0, 2, 4, 0, 2,
    ]);
    tail.resolve(changed(2, ["two", "three"]));
    await act(async () => {
      await Promise.all([first, second]);
    });
    await flush();
    expect(ids()).toEqual(["0", "1", "two", "three"]);
  });

  it("drops old live tails as soon as the head changes, before later refreshes settle", async () => {
    await mount();
    await loadMore();
    await loadMore();
    const tail = deferred<CacheFetchResult<Data>>();
    fetcher.mockImplementation(async (offset) =>
      offset === 0
        ? changed(0, ["new"])
        : offset === 1
          ? tail.promise
          : changed(offset),
    );
    let refresh!: ReturnType<typeof hook.refetch>;
    await act(async () => {
      refresh = hook.refetch();
    });
    await flush();
    expect(ids()).toEqual(["new"]);
    expect(hook.isFetching).toBe(true);
    expect(fetcher).toHaveBeenLastCalledWith(1);
    tail.resolve(changed(1, ["one", "two"], false));
    await act(async () => {
      await refresh;
    });
    await flush();
    expect(ids()).toEqual(["new", "one", "two"]);
    expect(hook.hasNextPage).toBe(false);
  });

  it("truncates after a changed middle page and recomputes the next offset", async () => {
    await mount();
    await loadMore();
    await loadMore();
    const tail = deferred<CacheFetchResult<Data>>();
    fetcher.mockImplementation(async (offset) =>
      offset === 0
        ? changed(0)
        : offset === 2
          ? changed(2, ["middle"])
          : tail.promise,
    );
    let refresh!: ReturnType<typeof hook.refetch>;
    await act(async () => {
      refresh = hook.refetch();
    });
    await flush();
    expect(ids()).toEqual(["0", "1", "middle"]);
    expect(fetcher).toHaveBeenLastCalledWith(3);
    tail.resolve(changed(3, ["next"]));
    await act(async () => {
      await refresh;
    });
    await flush();
    expect(ids()).toEqual(["0", "1", "middle", "next"]);
  });

  it("restores the first three pages after remount, but page four stays online-only", async () => {
    await mount();
    await loadMore();
    await loadMore();
    await loadMore();
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(await cache.usage()).toMatchObject({ entries: 3 });
    await act(async () => renderer?.unmount());
    client.clear();
    onlineManager.setOnline(false);
    await mount();
    await loadMore();
    await loadMore();
    expect(fetcher).toHaveBeenCalledTimes(4);
    fetcher.mockRejectedValue(new CacheReadError("unavailable"));
    await loadMore();
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(ids()).toEqual(["0", "1", "2", "3", "4", "5"]);
    expect(hook.error).toMatchObject({ code: "unavailable" });
  });

  it("cancels a late tail on mutation invalidation through the existing query prefix", async () => {
    await mount();
    const tail = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValueOnce(tail.promise);
    await act(async () => {
      void hook.fetchNextPage();
    });
    await flush();
    fetcher.mockResolvedValue(changed(0, ["after mutation"], false));
    await act(async () => {
      await cache.invalidate(["navigation"]);
    });
    await flush();
    tail.resolve(changed(2, ["obsolete"]));
    await flush();
    expect(ids()).toEqual(["after mutation"]);
    fetcher.mockResolvedValue(changed(0, ["prefix refreshed"], false));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        CLIENT_CACHE_LIMITS.domains.navigation.freshMs + 1,
      );
      await client.invalidateQueries({ queryKey: ["test-pages"] });
    });
    await flush();
    expect(ids()).toEqual(["prefix refreshed"]);
  });

  it("hides denied pages and stops automatic retries until explicit refresh", async () => {
    await mount();
    await loadMore();
    fetcher.mockRejectedValue(new CacheReadError("forbidden"));
    await act(async () => {
      await hook.refetch();
    });
    await flush();
    expect(hook.data).toBeUndefined();
    expect(hook.error).toMatchObject({ code: "forbidden" });
    const calls = fetcher.mock.calls.length;
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(calls);
    fetcher.mockResolvedValue(changed(0, ["restored"], false));
    await act(async () => {
      await hook.refetch();
    });
    await flush();
    expect(ids()).toEqual(["restored"]);
  });

  it("separates account and resource changes from a still pending old tail", async () => {
    await mount();
    const tail = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValueOnce(tail.promise);
    await act(async () => {
      void hook.fetchNextPage();
    });
    await flush();
    const other = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValue(other.promise);
    await act(async () => {
      cache.setScope("account-b");
    });
    await flush();
    expect(hook.data).toBeUndefined();
    tail.resolve(changed(2, ["wrong account"]));
    await flush();
    expect(hook.data).toBeUndefined();
    other.resolve(changed(0, ["account b"]));
    await flush();
    expect(ids()).toEqual(["account b"]);
    const newSource = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValue(newSource.promise);
    source = "another-library";
    await act(async () => {
      renderer!.update(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
    });
    await flush();
    expect(hook.data).toBeUndefined();
    newSource.resolve(changed(0, ["different library"]));
    await flush();
    expect(ids()).toEqual(["different library"]);
  });

  it("keeps the admitted live prefix past cache age without cancelling a fresh head response", async () => {
    await warm(2);
    await vi.advanceTimersByTimeAsync(
      CLIENT_CACHE_LIMITS.domains.navigation.displayMs - 1000,
    );
    const pending = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValue(pending.promise);
    await mount();
    expect(ids()).toEqual(["0", "1"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await flush();
    expect(ids()).toEqual(["0", "1"]);
    expect(hook.error).toBeNull();
    expect(hook.isLoading).toBe(false);
    pending.resolve(changed(0, ["fresh"]));
    await flush();
    expect(ids()).toEqual(["fresh"]);
    expect(hook.error).toBeNull();
  });

  it("fences live tails even when the persistence adapter cannot supply a revision", async () => {
    cache.dispose();
    const storage = createMemoryCacheStorage();
    storage.read = async () => {
      throw new Error("disk unavailable");
    };
    cache = new ClientReadCache(storage);
    cache.setScope("account-a");
    await mount();
    await loadMore();
    const tail = deferred<CacheFetchResult<Data>>();
    fetcher.mockImplementation(async (offset) =>
      offset === 0 ? changed(0, ["replacement"]) : tail.promise,
    );
    let refresh!: ReturnType<typeof hook.refetch>;
    await act(async () => {
      refresh = hook.refetch();
    });
    await flush();
    expect(ids()).toEqual(["replacement"]);
    tail.resolve(changed(1, ["new tail"], false));
    await act(async () => {
      await refresh;
    });
    await flush();
    expect(ids()).toEqual(["replacement", "new tail"]);
  });
});
