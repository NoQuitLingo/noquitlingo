import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
  focusManager,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useClientReadQuery } from "./useClientReadQuery";
import { bindClientReadQueryCache } from "./clientReadQueryLifecycle";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { CacheReadError } from "../clientCache/errors";
import { CLIENT_CACHE_LIMITS } from "../clientCache/policies";
import type {
  CacheFetchResult,
  CacheResource,
  CacheInvalidation,
} from "../clientCache/types";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
type Data = { title: string };
const changed = (title: string): CacheFetchResult<Data> => ({
  status: "modified",
  data: { title },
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
let renderer: ReactTestRenderer | undefined;
let client: QueryClient;
let cache: ClientReadCache;
let fetcher: ReturnType<typeof vi.fn<CacheResource<Data>["fetch"]>>;
let resource: CacheResource<Data>;
let hook: ReturnType<typeof useClientReadQuery<Data>>;

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
async function mount() {
  function Harness() {
    hook = useClientReadQuery({ cache, resource, queryKey: ["test-read"] });
    return React.createElement("title", null, hook.data?.title ?? "empty");
  }
  await act(async () => {
    renderer = create(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>,
    );
  });
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  const log = console.error;
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (String(args[0]).includes("react-test-renderer is deprecated")) return;
    log(...args);
  });
  client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false } },
  });
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("account-a");
  fetcher = vi.fn(async () => changed("cached"));
  resource = {
    domain: "user-state-preview",
    representation: "test-v1",
    id: "home",
    fetch: fetcher,
    validate: (value): value is Data =>
      !!value && typeof (value as Data).title === "string",
  };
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

describe("cache-backed live queries", () => {
  it("does not resurrect a fresh query snapshot when a mutation happened while its view was unmounted", async () => {
    const stop = bindClientReadQueryCache(client, cache);
    await mount();
    expect(hook.data?.title).toBe("cached");
    await act(async () => renderer?.unmount());
    renderer = undefined;
    fetcher.mockResolvedValue(changed("updated while away"));
    await cache.invalidate([resource.domain]);
    await mount();
    expect(hook.data?.title).toBe("updated while away");
    expect(fetcher).toHaveBeenCalledTimes(2);
    stop();
  });

  it("shows disk data before a slow refresh and updates to the validated response", async () => {
    await cache.read(resource);
    await vi.advanceTimersByTimeAsync(6_000);
    const pending = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValueOnce(pending.promise);
    await mount();
    expect(hook.data).toEqual({ title: "cached" });
    expect(hook.isLoading).toBe(false);
    expect(hook.isFetching).toBe(true);
    pending.resolve(changed("fresh"));
    await flush();
    expect(hook.data).toEqual({ title: "fresh" });
    expect(hook.isFetching).toBe(false);
  });

  it("restores a fresh local entity even while connectivity is offline", async () => {
    await cache.read(resource);
    onlineManager.setOnline(false);
    await mount();
    expect(hook.data?.title).toBe("cached");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("expires cached data while keeping an outstanding refresh able to publish new data", async () => {
    await cache.read(resource);
    await vi.advanceTimersByTimeAsync(
      CLIENT_CACHE_LIMITS.domains[resource.domain].displayMs - 1000,
    );
    const pending = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValueOnce(pending.promise);
    await mount();
    expect(hook.data?.title).toBe("cached");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await flush();
    expect(hook.data).toBeUndefined();
    expect(hook.error).toBeInstanceOf(CacheReadError);
    pending.resolve(changed("fresh"));
    await flush();
    expect(hook.data?.title).toBe("fresh");
    expect(hook.error).toBeNull();
  });

  it.each(["forbidden", "revision-changed"] as const)(
    "removes %s data immediately and does not auto-retry the follow-on invalidation",
    async (reason) => {
      await cache.read(resource);
      await vi.advanceTimersByTimeAsync(6_000);
      const pending = deferred<CacheFetchResult<Data>>();
      fetcher.mockReturnValueOnce(pending.promise);
      await mount();
      pending.reject(new CacheReadError(reason));
      await flush();
      expect(hook.data).toBeUndefined();
      expect(hook.error).toMatchObject({ code: reason });
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await flush();
      expect(fetcher).toHaveBeenCalledTimes(2);
      fetcher.mockResolvedValue(changed("restored"));
      await act(async () => {
        await hook.refetch();
      });
      await flush();
      expect(hook.data?.title).toBe("restored");
    },
  );

  it("invalidates mounted data after a mutation without accepting the prior generation", async () => {
    await cache.read(resource);
    await mount();
    fetcher.mockResolvedValue(changed("after mutation"));
    await act(async () => {
      await cache.invalidate([resource.domain]);
    });
    await flush();
    expect(hook.data?.title).toBe("after mutation");
  });

  it("does not echo or retry a peer denial, while a normal peer mutation still refreshes", async () => {
    cache.dispose();
    const storage = createMemoryCacheStorage();
    let emitPeer!: (change: CacheInvalidation) => void;
    storage.subscribe = (listener) => {
      emitPeer = listener;
      return () => undefined;
    };
    const invalidate = vi.spyOn(storage, "invalidate");
    cache = new ClientReadCache(storage);
    cache.setScope("account-a");
    await cache.read(resource);
    await mount();
    await storage.invalidate("account-a", [resource.domain]);
    invalidate.mockClear();
    await act(async () => {
      emitPeer({
        scope: "account-a",
        domains: [resource.domain],
        reason: "forbidden",
      });
    });
    await flush();
    expect(hook.data).toBeUndefined();
    expect(hook.error).toMatchObject({ code: "forbidden" });
    expect(invalidate).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockResolvedValue(changed("allowed again"));
    await act(async () => {
      await hook.refetch();
    });
    await flush();
    expect(hook.data?.title).toBe("allowed again");
    await storage.invalidate("account-a", [resource.domain]);
    fetcher.mockResolvedValue(changed("peer mutation"));
    await act(async () => {
      emitPeer({ scope: "account-a", domains: [resource.domain] });
    });
    await flush();
    expect(hook.data?.title).toBe("peer mutation");
  });

  it("does not expose another account's in-memory query data", async () => {
    await cache.read(resource);
    await mount();
    const pending = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValue(pending.promise);
    await act(async () => cache.setScope("account-b"));
    await flush();
    expect(hook.data).toBeUndefined();
    pending.resolve(changed("other account"));
    await flush();
    expect(hook.data?.title).toBe("other account");
    await act(async () => cache.setScope(null));
    expect(hook.data).toBeUndefined();
  });

  it("forces a manual refresh even within the freshness interval", async () => {
    await cache.read(resource);
    await mount();
    fetcher.mockResolvedValue(changed("manual"));
    await act(async () => {
      await hook.refetch();
    });
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(hook.data?.title).toBe("manual");
  });
});
