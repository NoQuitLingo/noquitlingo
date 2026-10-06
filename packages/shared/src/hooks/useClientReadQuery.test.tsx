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
  ClientCacheStorage,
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
let onReadSettled: (() => void) | undefined;

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
function Harness({ suspend }: { suspend?: Promise<void> }) {
  hook = useClientReadQuery({
    cache,
    resource,
    queryKey: ["test-read"],
    onReadSettled,
  });
  if (suspend) throw suspend;
  return React.createElement("title", null, hook.data?.title ?? "empty");
}
async function mount() {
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
  onReadSettled = undefined;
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
  it("snapshots the settlement callback for each invocation, not the latest render", async () => {
    const held = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValueOnce(held.promise);
    const first = vi.fn(),
      second = vi.fn();
    onReadSettled = first;
    await mount();
    expect(first).not.toHaveBeenCalled();
    onReadSettled = second;
    await act(async () => {
      renderer!.update(
        <QueryClientProvider client={client}>
          <Harness />
        </QueryClientProvider>,
      );
    });
    held.resolve(changed("settled"));
    await flush();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    await act(async () => {
      await hook.refetch();
    });
    await flush();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("settles disk reads but does not fabricate a queryFn for fresh Query snapshots", async () => {
    await cache.read(resource);
    const settled = vi.fn();
    onReadSettled = settled;
    await mount();
    expect(settled).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => {
      renderer!.unmount();
    });
    renderer = undefined;
    await mount();
    expect(settled).toHaveBeenCalledTimes(1);
    await act(async () => {
      await hook.refetch();
    });
    await flush();
    expect(settled).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("settles a failed cache read", async () => {
    const settled = vi.fn();
    onReadSettled = settled;
    fetcher.mockRejectedValue(new CacheReadError("unavailable"));
    await mount();
    expect(hook.error).toMatchObject({ code: "unavailable" });
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("settles a cancelled consumer without cancelling another consumer's shared flight", async () => {
    const held = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValueOnce(held.promise);
    const existing = cache.read(resource);
    const settled = vi.fn();
    onReadSettled = settled;
    await mount();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();
    await act(async () => {
      renderer!.unmount();
    });
    renderer = undefined;
    await flush();
    expect(settled).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0].signal.aborted).toBe(false);
    held.resolve(changed("other consumer"));
    expect((await existing).data.title).toBe("other consumer");
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("does not publish a suspended render's resource or callback to committed refetches", async () => {
    const committed = vi.fn(),
      speculative = vi.fn();
    const uncommittedFetch = vi.fn(async () => changed("uncommitted"));
    onReadSettled = committed;
    await act(async () => {
      renderer = create(
        <QueryClientProvider client={client}>
          <React.Suspense>
            <Harness />
          </React.Suspense>
        </QueryClientProvider>,
      );
    });
    await flush();
    const committedHook = hook;
    resource = { ...resource, fetch: uncommittedFetch };
    onReadSettled = speculative;
    await act(async () => {
      React.startTransition(() =>
        renderer!.update(
          <QueryClientProvider client={client}>
            <React.Suspense>
              <Harness suspend={new Promise(() => {})} />
            </React.Suspense>
          </QueryClientProvider>,
        ),
      );
    });
    await act(async () => {
      await committedHook.refetch();
    });
    await flush();
    expect(uncommittedFetch).not.toHaveBeenCalled();
    expect(speculative).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(committed).toHaveBeenCalledTimes(2);
  });

  it.each(["settled", "pending"])(
    "retires and refreshes a retained navigation owner when a %s failed clear widens recovery to its scope",
    async (timing) => {
      const base = createMemoryCacheStorage();
      const invalidate = vi
        .fn<ClientCacheStorage["invalidate"]>(base.invalidate)
        .mockRejectedValueOnce(new Error("native clear failed"));
      cache.dispose();
      cache = new ClientReadCache({ ...base, invalidate });
      cache.setScope("account-a");
      const notified = vi.fn();
      cache.subscribe(notified);
      resource = { ...resource, domain: "navigation" };
      await cache.read(resource);
      await vi.advanceTimersByTimeAsync(61_000);
      const oldResponse = deferred<CacheFetchResult<Data>>();
      fetcher.mockReturnValueOnce(oldResponse.promise);
      await mount();
      expect(hook.data?.title).toBe("cached");
      expect(hook.isFetching).toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(2);

      fetcher.mockResolvedValue(changed("recovered navigation"));
      await act(async () => {
        const failed = cache.invalidate(["statistics"]);
        if (timing === "settled") expect(await failed).toBe(false);
        expect(cache.canRestoreScope("account-a")).toBe(false);
        const recovery = cache.invalidate(["user-state-preview"]);
        expect(await failed).toBe(false);
        expect(await recovery).toBe(true);
      });
      expect(invalidate).toHaveBeenLastCalledWith(
        "account-a",
        undefined,
        undefined,
      );
      oldResponse.resolve(changed("late obsolete navigation"));
      await flush();

      expect(hook.error).toBeNull();
      expect(hook.data?.title).toBe("recovered navigation");
      expect(hook.isFetching).toBe(false);
      expect(fetcher).toHaveBeenCalledTimes(3);
      expect(
        notified.mock.calls.filter(
          ([change]) =>
            change.kind === "invalidate" &&
            change.scope === "account-a" &&
            change.domains === undefined,
        ),
      ).toHaveLength(1);
    },
  );

  it.each(["rejection", "timeout"])(
    "keeps a ready reader after an unrelated optional write %s and repeated progress/idle refreshes",
    async (failure) => {
      const base = createMemoryCacheStorage();
      const write = deferred<void>();
      const repair = deferred<void>();
      const storage: ClientCacheStorage = {
        ...base,
        commit: async (...args) => {
          if (args[0].domain === "dictionary") await write.promise;
          return base.commit(...args);
        },
        invalidate: async (...args) => {
          if (args[3] === "repair") await repair.promise;
          return base.invalidate(...args);
        },
      };
      cache.dispose();
      cache = new ClientReadCache(storage);
      cache.setScope("account-a");
      resource = { ...resource, domain: "reading-core" };
      await mount();
      const before = hook.data;
      const notified = vi.fn();
      const stop = cache.subscribe(notified);
      await act(async () => {
        await cache.read({ ...resource, domain: "dictionary", id: "lookup" });
        if (failure === "rejection")
          write.reject(new Error("optional write failed"));
        else await vi.advanceTimersByTimeAsync(2_001);
      });
      await flush();
      // Only actual uncertainty quarantines storage. A caller wait timeout
      // leaves native ownership running and cannot justify scope repair.
      expect(cache.canRestoreScope("account-a")).toBe(failure === "timeout");
      await act(async () => {
        await cache.refresh(["user-state-preview", "statistics"]);
        await cache.refresh(["user-state-preview", "statistics"]);
      });
      await flush();
      expect(hook.data).toBe(before);
      expect(hook.error).toBeNull();
      expect(hook.isLoading).toBe(false);
      expect(notified.mock.calls.map(([change]) => change)).toEqual([
        {
          kind: "invalidate",
          scope: "account-a",
          domains: ["user-state-preview", "statistics"],
          mode: "refresh",
        },
        {
          kind: "invalidate",
          scope: "account-a",
          domains: ["user-state-preview", "statistics"],
          mode: "refresh",
        },
      ]);
      await act(async () => {
        repair.resolve();
      });
      await flush();
      if (failure === "timeout") write.resolve();
      await flush();
      expect(hook.data).toBe(before);
      expect(cache.canRestoreScope("account-a")).toBe(true);
      stop();
    },
  );

  it("keeps an in-flight retained navigation refresh when an ordinary unrelated clear succeeds", async () => {
    resource = { ...resource, domain: "navigation" };
    await cache.read(resource);
    await vi.advanceTimersByTimeAsync(61_000);
    const pending = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValueOnce(pending.promise);
    await mount();
    expect(hook.data?.title).toBe("cached");
    expect(hook.isFetching).toBe(true);
    await act(async () => {
      expect(
        await cache.invalidate([
          "user-state-preview",
          "statistics",
          "review-preview",
        ]),
      ).toBe(true);
    });
    pending.resolve(changed("fresh navigation"));
    await flush();
    expect(hook.error).toBeNull();
    expect(hook.data?.title).toBe("fresh navigation");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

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

  it("retries a retained refresh on remount inside the original fresh window", async () => {
    const etag = `"${"a".repeat(64)}"`;
    const retention = {
      kind: "revision" as const,
      key: "fixture/read",
      revision: "r1",
      etag,
    };
    fetcher.mockResolvedValue({ ...changed("cached"), etag, retention });
    await cache.prefetch(resource, { signal: new AbortController().signal });
    const validatedAt = Date.now();
    await cache.refresh([resource.domain]);
    fetcher.mockRejectedValue(new CacheReadError("unavailable"));
    await mount();
    expect(hook.cacheResult).toMatchObject({
      source: "disk",
      stale: true,
      refreshFailed: true,
      updatedAt: validatedAt,
    });
    expect(hook.data?.title).toBe("cached");
    await act(async () => renderer!.unmount());
    renderer = undefined;
    const calls = fetcher.mock.calls.length;
    const pending = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValue(pending.promise);
    await mount();
    expect(fetcher).toHaveBeenCalledTimes(calls + 1);
    expect(fetcher.mock.calls.at(-1)?.[0].validators.etag).toBe(etag);
    expect(hook.data?.title).toBe("cached");
    expect(hook.isFetching).toBe(true);
    pending.resolve({ status: "not-modified", etag, retention });
    await flush();
    expect(hook.cacheResult).toMatchObject({
      source: "validated",
      stale: false,
      refreshFailed: false,
    });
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

  it("persists a settled Query response after unmount and a late original generation read", async () => {
    const base = createMemoryCacheStorage();
    const generation = deferred<void>();
    cache.dispose();
    cache = new ClientReadCache({
      ...base,
      read: async (...args) => {
        await generation.promise;
        return base.read(...args);
      },
    });
    cache.setScope("account-a");
    await mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    await flush();
    expect(hook.data?.title).toBe("cached");
    await act(async () => renderer?.unmount());
    renderer = undefined;
    await vi.advanceTimersByTimeAsync(2001);
    generation.resolve();
    await flush();
    cache.dispose();
    client.clear();
    cache = new ClientReadCache(base);
    cache.setScope("account-a");
    fetcher.mockRejectedValue(new CacheReadError("unavailable"));
    await mount();
    expect(hook.cacheResult?.source).toBe("disk");
    expect(hook.data?.title).toBe("cached");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([0, 6_000])(
    "restores eligible local data with connectivity already offline (age %s)",
    async (age) => {
      await cache.read(resource);
      await vi.advanceTimersByTimeAsync(age);
      onlineManager.setOnline(false);
      fetcher.mockRejectedValue(new CacheReadError("unavailable"));
      await mount();
      expect(hook.data?.title).toBe("cached");
      expect(hook.isLoading).toBe(false);
      expect(fetcher).toHaveBeenCalledTimes(age ? 2 : 1);
    },
  );

  it("keeps admitted data past cache age while an outstanding refresh can publish new data", async () => {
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
    expect(hook.data?.title).toBe("cached");
    expect(hook.error).toBeNull();
    expect(hook.isLoading).toBe(false);
    pending.resolve(changed("fresh"));
    await flush();
    expect(hook.data?.title).toBe("fresh");
    expect(hook.error).toBeNull();
  });

  it("keeps idle Home data after 15 minutes without fabricating a failure or polling", async () => {
    await mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16 * 60_000);
    });
    expect(hook.data?.title).toBe("cached");
    expect(hook.error).toBeNull();
    expect(hook.isLoading).toBe(false);
    expect(fetcher).toHaveBeenCalledOnce();
    fetcher.mockRejectedValue(new Error("temporary outage"));
    await act(async () => {
      await hook.refetch();
    });
    await flush();
    expect(hook.data?.title).toBe("cached");
    expect(hook.isLoading).toBe(false);
  });

  it("does not grant a new observer the expired admission of a detached snapshot", async () => {
    await mount();
    await act(async () => renderer?.unmount());
    renderer = undefined;
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    const pending = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValue(pending.promise);
    await mount();
    expect(hook.data).toBeUndefined();
    expect(hook.isLoading).toBe(true);
    pending.resolve(changed("newly validated"));
    await flush();
    expect(hook.data?.title).toBe("newly validated");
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

  it("retains mounted data while a mutation refresh is pending", async () => {
    await cache.read(resource);
    await mount();
    const pending = deferred<CacheFetchResult<Data>>();
    fetcher.mockReturnValueOnce(pending.promise);

    await act(async () => {
      await cache.refresh([resource.domain]);
    });
    await flush();

    expect(hook.data?.title).toBe("cached");
    expect(hook.isLoading).toBe(false);
    expect(hook.isFetching).toBe(true);

    pending.resolve(changed("after mutation"));
    await flush();
    expect(hook.data?.title).toBe("after mutation");
    expect(hook.isFetching).toBe(false);
  });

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

  it("keeps a recovery clear's peer denial scoped while unrelated navigation refreshes", async () => {
    const base = createMemoryCacheStorage();
    let emitPeer!: (change: CacheInvalidation) => void;
    const published: CacheInvalidation[] = [];
    const invalidate = vi
      .fn<ClientCacheStorage["invalidate"]>(async (scope, domains, reason) => {
        await base.invalidate(scope, domains, reason);
        const event = { scope, domains, reason };
        published.push(event);
        emitPeer(event);
      })
      .mockRejectedValueOnce(new Error("native clear failed"));
    const origin = new ClientReadCache({ ...base, invalidate });
    origin.setScope("account-a");
    cache.dispose();
    cache = new ClientReadCache({
      ...base,
      subscribe(listener) {
        emitPeer = listener;
        return () => undefined;
      },
    });
    cache.setScope("account-a");
    resource = { ...resource, domain: "navigation" };
    const visualFetch = vi.fn(async () => changed("visual content"));
    const visualResource: CacheResource<Data> = {
      ...resource,
      domain: "visual-content",
      fetch: visualFetch,
    };
    let visual!: ReturnType<typeof useClientReadQuery<Data>>;
    function Peer() {
      hook = useClientReadQuery({
        cache,
        resource,
        queryKey: ["peer-navigation"],
      });
      visual = useClientReadQuery({
        cache,
        resource: visualResource,
        queryKey: ["peer-visual"],
      });
      return null;
    }
    try {
      await act(async () => {
        renderer = create(
          <QueryClientProvider client={client}>
            <Peer />
          </QueryClientProvider>,
        );
      });
      await flush();
      expect(hook.data?.title).toBe("cached");
      expect(visual.data?.title).toBe("visual content");
      expect(await origin.invalidate(["statistics"])).toBe(false);
      fetcher.mockResolvedValue(changed("refreshed navigation"));
      await act(async () => {
        expect(
          await origin.invalidateScope(
            "account-a",
            ["visual-content"],
            "forbidden",
          ),
        ).toBe(true);
      });
      await flush();
      expect(hook.error).toBeNull();
      expect(hook.data?.title).toBe("refreshed navigation");
      expect(visual.error).toMatchObject({ code: "forbidden" });
      expect(visual.data).toBeUndefined();
      expect(visualFetch).toHaveBeenCalledOnce();
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(published).toEqual([
        {
          scope: "account-a",
          domains: ["visual-content"],
          reason: "forbidden",
        },
        { scope: "account-a", domains: undefined, reason: undefined },
      ]);
    } finally {
      origin.dispose();
    }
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
