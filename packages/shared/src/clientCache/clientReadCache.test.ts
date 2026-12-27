import { describe, expect, it, vi } from "vitest";
import {
  CACHE_RESTORE_HEAD_START_MS,
  ClientReadCache,
} from "./clientReadCache";
import { CacheReadError, cacheReadErrorForStatus } from "./errors";
import { createCacheKey, createCacheScope, utf8ByteLength } from "./identity";
import { createMemoryCacheStorage } from "./memoryStorage";
import { CLIENT_CACHE_LIMITS } from "./policies";
import { CACHE_STORAGE_DEADLINE_MS } from "./storageDeadline";
import type {
  CacheFetchResult,
  CacheResource,
  ClientCacheStorage,
} from "./types";

type Data = { title: string };
const scopeA = createCacheScope("https://example.test/noquitlingo", "alice");
const scopeB = createCacheScope("https://example.test/noquitlingo", "bob");
const changed = (title: string, etag = '"v1"'): CacheFetchResult<Data> => ({
  status: "modified",
  data: { title },
  etag,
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
function resource(
  fetch: CacheResource<Data>["fetch"] = vi.fn(async () => changed("first")),
): CacheResource<Data> {
  return {
    domain: "navigation",
    representation: "summary-v1",
    id: "home",
    validate: (value): value is Data =>
      !!value &&
      typeof value === "object" &&
      typeof (value as Data).title === "string",
    fetch,
  };
}
function harness(storage: ClientCacheStorage = createMemoryCacheStorage()) {
  let clock = 1_000_000;
  const events = vi.fn();
  const cache = new ClientReadCache(storage, {
    now: () => clock,
    diagnostics: { record: events },
  });
  cache.setScope(scopeA);
  return {
    cache,
    storage,
    events,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("client read cache", () => {
  it.each([
    ["resolve", false],
    ["reject", false],
    ["resolve", true],
    ["reject", true],
  ] as const)(
    "retains a maxFetch=1 slot until %s after abort, including 304 repair=%s and A→B→A",
    async (settlement, repair) => {
      vi.useFakeTimers();
      const storage = createMemoryCacheStorage();
      const cache = new ClientReadCache(storage, { maxFetch: 1 });
      const physical = deferred<CacheFetchResult<Data>>();
      const fetchOld = vi.fn<CacheResource<Data>["fetch"]>(
        () => physical.promise,
      );
      if (repair) fetchOld.mockResolvedValueOnce({ status: "not-modified" });
      const fetchNew = vi.fn(async () => changed("current"));
      const current = resource(fetchNew);
      const controller = new AbortController();
      const published = vi.fn();
      cache.setScope(scopeA);
      try {
        const old = cache.read(resource(fetchOld), {
          signal: controller.signal,
        });
        void old.then(published, () => undefined);
        const cancelled = expect(old).rejects.toMatchObject({
          code: "obsolete",
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(fetchOld).toHaveBeenCalledTimes(repair ? 2 : 1);
        controller.abort();
        await cancelled; // Caller retirement does not wait for physical teardown.
        cache.setScope(scopeB);
        cache.setScope(scopeA);
        const queued = cache.read(current);
        await vi.advanceTimersByTimeAsync(100);
        expect(fetchNew).not.toHaveBeenCalled();
        expect(published).not.toHaveBeenCalled();
        expect((await storage.usage()).entries).toBe(0);
        if (settlement === "reject")
          physical.reject(new Error("retired transport"));
        else physical.resolve(changed("obsolete"));
        expect((await queued).data.title).toBe("current");
        await vi.advanceTimersByTimeAsync(0);
        expect(fetchNew).toHaveBeenCalledOnce();
        expect(published).not.toHaveBeenCalled();
        const saved = await storage.read(
          scopeA,
          createCacheKey(current),
          Date.now(),
        );
        expect(JSON.parse(saved.entry!.payload)).toEqual({ title: "current" });
      } finally {
        physical.resolve(changed("obsolete"));
        cache.dispose();
        vi.useRealTimers();
      }
    },
  );

  it.each(["persist", "clear", "retire"] as const)(
    "keeps a queued storage snapshot alive after network success, respecting later %s",
    async (afterSuccess) => {
      const base = createMemoryCacheStorage();
      const release = deferred<void>();
      let storageSignal: AbortSignal | undefined;
      const commit = vi.fn(base.commit);
      const { cache } = harness({
        ...base,
        read: async (...args) => {
          storageSignal = args[4];
          await release.promise;
          if (storageSignal?.aborted) throw new Error("cancelled native read");
          return base.read(...args);
        },
        commit,
      });
      const value = resource();
      try {
        // Network wins the restore head start; optional native work is still queued.
        expect((await cache.read(value)).source).toBe("network");
        expect(storageSignal?.aborted).toBe(false);
        expect(commit).not.toHaveBeenCalled();
        if (afterSuccess === "clear") await cache.invalidate();
        if (afterSuccess === "retire") cache.setScope(scopeB);
        release.resolve();
        if (afterSuccess === "persist") {
          await vi.waitFor(() => expect(commit).toHaveBeenCalledOnce());
          expect(
            (await base.read(scopeA, createCacheKey(value), 1_000_000)).entry,
          ).not.toBeNull();
        } else {
          await new Promise((done) => setTimeout(done, 0));
          expect(commit).not.toHaveBeenCalled();
          expect(
            (await base.read(scopeA, createCacheKey(value), 1_000_000)).entry,
          ).toBeNull();
        }
      } finally {
        release.resolve();
        cache.dispose();
      }
    },
  );

  it.each(["denial", "cleanup"])(
    "keeps recovery quarantined when its %s step fails without widening the denial",
    async (failedStep) => {
      const base = createMemoryCacheStorage();
      const invalidate = vi
        .fn<ClientCacheStorage["invalidate"]>(async (...args) => {
          const isDenial = args[2] === "forbidden";
          if (isDenial === (failedStep === "denial"))
            throw new Error("native clear failed");
          return base.invalidate(...args);
        })
        .mockRejectedValueOnce(new Error("initial clear failed"));
      const { cache } = harness({ ...base, invalidate });
      try {
        expect(await cache.invalidate(["statistics"])).toBe(false);
        expect(
          await cache.invalidateScope(scopeA, ["visual-content"], "forbidden"),
        ).toBe(false);
        expect(cache.canRestoreScope(scopeA)).toBe(false);
        expect(invalidate.mock.calls.slice(1)).toEqual(
          failedStep === "denial"
            ? [[scopeA, ["visual-content"], "forbidden"]]
            : [
                [scopeA, ["visual-content"], "forbidden"],
                [scopeA, undefined, undefined],
              ],
        );
      } finally {
        cache.dispose();
      }
    },
  );

  it("does not start a recovery cleanup after its denial step settles beyond the shared deadline", async () => {
    vi.useFakeTimers();
    const base = createMemoryCacheStorage();
    const entered = deferred<void>();
    const release = deferred<void>();
    const invalidate = vi
      .fn<ClientCacheStorage["invalidate"]>(async (...args) => {
        entered.resolve();
        await release.promise;
        return base.invalidate(...args);
      })
      .mockRejectedValueOnce(new Error("initial clear failed"));
    const { cache } = harness({ ...base, invalidate });
    try {
      expect(await cache.invalidate(["statistics"])).toBe(false);
      const recovery = cache.invalidateScope(
        scopeA,
        ["visual-content"],
        "forbidden",
      );
      await entered.promise;
      await vi.advanceTimersByTimeAsync(CACHE_STORAGE_DEADLINE_MS);
      expect(await recovery).toBe(false);
      expect(cache.canRestoreScope(scopeA)).toBe(false);
      release.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(invalidate.mock.calls.slice(1)).toEqual([
        [scopeA, ["visual-content"], "forbidden"],
      ]);
      expect(cache.canRestoreScope(scopeA)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      release.resolve();
      cache.dispose();
      vi.useRealTimers();
    }
  });

  it("shares one deadline between a recovery denial and full cleanup, without trusting late success", async () => {
    vi.useFakeTimers();
    const base = createMemoryCacheStorage();
    const denialEntered = deferred<void>();
    const denialRelease = deferred<void>();
    const cleanupEntered = deferred<void>();
    const cleanupRelease = deferred<void>();
    const invalidate = vi
      .fn<ClientCacheStorage["invalidate"]>(async (...args) => {
        if (args[2]) {
          denialEntered.resolve();
          await denialRelease.promise;
        } else {
          cleanupEntered.resolve();
          await cleanupRelease.promise;
        }
        return base.invalidate(...args);
      })
      .mockRejectedValueOnce(new Error("initial clear failed"));
    const { cache } = harness({ ...base, invalidate });
    try {
      expect(await cache.invalidate(["statistics"])).toBe(false);
      const settled = vi.fn();
      const recovery = cache
        .invalidateScope(scopeA, ["visual-content"], "forbidden")
        .then((value) => {
          settled(value);
          return value;
        });
      await denialEntered.promise;
      await vi.advanceTimersByTimeAsync(CACHE_STORAGE_DEADLINE_MS - 500);
      denialRelease.resolve();
      await cleanupEntered.promise;
      await vi.advanceTimersByTimeAsync(499);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await recovery).toBe(false);
      cleanupRelease.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(cache.canRestoreScope(scopeA)).toBe(false);
      expect(invalidate.mock.calls.slice(1)).toEqual([
        [scopeA, ["visual-content"], "forbidden"],
        [scopeA, undefined, undefined],
      ]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      denialRelease.resolve();
      cleanupRelease.resolve();
      cache.dispose();
      vi.useRealTimers();
    }
  });

  it("does not release a succeeding recovery's quarantine while a later clear still owns its tail", async () => {
    const base = createMemoryCacheStorage();
    const recoveryEntered = deferred<void>();
    const recoveryRelease = deferred<void>();
    const tailEntered = deferred<void>();
    const tailRelease = deferred<void>();
    const invalidate = vi
      .fn<ClientCacheStorage["invalidate"]>(async (...args) => {
        if (!args[1]) {
          recoveryEntered.resolve();
          await recoveryRelease.promise;
        } else if (args[1][0] === "review-preview") {
          tailEntered.resolve();
          await tailRelease.promise;
          throw new Error("tail clear failed");
        }
        return base.invalidate(...args);
      })
      .mockRejectedValueOnce(new Error("initial clear failed"));
    const { cache } = harness({ ...base, invalidate });
    try {
      expect(await cache.invalidate(["statistics"])).toBe(false);
      const recovery = cache.invalidateScope(
        scopeA,
        ["visual-content"],
        "forbidden",
      );
      await recoveryEntered.promise;
      const tail = cache.invalidate(["review-preview"]);
      recoveryRelease.resolve();
      expect(await recovery).toBe(true);
      await tailEntered.promise;
      expect(cache.canRestoreScope(scopeA)).toBe(false);
      tailRelease.resolve();
      expect(await tail).toBe(false);
      expect(cache.canRestoreScope(scopeA)).toBe(false);
      expect(invalidate.mock.calls.slice(1)).toEqual([
        [scopeA, ["visual-content"], "forbidden"],
        [scopeA, undefined, undefined],
        [scopeA, ["review-preview"], undefined],
      ]);
    } finally {
      recoveryRelease.resolve();
      tailRelease.resolve();
      cache.dispose();
    }
  });

  it.each(["after a prior clear", "after an initially empty queue"])(
    "persists a player refresh when another domain clear starts %s",
    async (timing) => {
      const base = createMemoryCacheStorage();
      const firstEntered = deferred<void>();
      const secondEntered = deferred<void>();
      const firstRelease = deferred<void>();
      const secondRelease = deferred<void>();
      let clears = 0;
      const storage: ClientCacheStorage = {
        ...base,
        invalidate: async (...args) => {
          if (++clears === 1 && timing === "after a prior clear") {
            firstEntered.resolve();
            await firstRelease.promise;
          } else {
            secondEntered.resolve();
            await secondRelease.promise;
          }
          return base.invalidate(...args);
        },
      };
      const { cache } = harness(storage);
      const core: CacheResource<Data> = {
        ...resource(),
        domain: "player-core",
      };
      await cache.read(core);
      let firstClear: Promise<boolean> | undefined;
      if (timing === "after a prior clear") {
        firstClear = cache.invalidate(["navigation"]);
        await firstEntered.promise;
      }
      const fetch = vi.fn(async () => changed("updated subtitles", '"v2"'));
      const read = cache.read({ ...core, fetch }, { force: true });
      // Enter run() and suspend at its initial queue observation, before adding
      // the next clear. Neither storage barrier depends on a network/UI result.
      await Promise.resolve();
      const secondClear = cache.invalidate(["statistics"]);
      firstRelease.resolve();
      await secondEntered.promise;
      secondRelease.resolve();
      await Promise.all([firstClear, secondClear]);
      await expect(read).resolves.toMatchObject({
        data: { title: "updated subtitles" },
      });
      expect(fetch).toHaveBeenCalledOnce();
      expect(
        JSON.parse(
          (await base.read(scopeA, createCacheKey(core), 1_000_000)).entry!
            .payload,
        ),
      ).toEqual({ title: "updated subtitles" });
      cache.dispose();
      const restarted = harness(storage).cache;
      const unexpected = vi.fn(async () => changed("unexpected"));
      await expect(
        restarted.read({ ...core, fetch: unexpected }),
      ).resolves.toMatchObject({
        source: "disk",
        data: { title: "updated subtitles" },
      });
      expect(unexpected).not.toHaveBeenCalled();
      restarted.dispose();
    },
  );
  it("keeps a failed queue tail quarantined instead of restoring or persisting", async () => {
    const base = createMemoryCacheStorage();
    const firstEntered = deferred<void>();
    const firstRelease = deferred<void>();
    const secondEntered = deferred<void>();
    const secondRelease = deferred<void>();
    let clears = 0;
    const storage: ClientCacheStorage = {
      ...base,
      read: vi.fn(base.read),
      commit: vi.fn(base.commit),
      invalidate: vi.fn(
        async (...args: Parameters<ClientCacheStorage["invalidate"]>) => {
          if (++clears === 1) {
            firstEntered.resolve();
            await firstRelease.promise;
          } else if (clears === 2) {
            secondEntered.resolve();
            await secondRelease.promise;
            throw new Error("storage unavailable");
          }
          return base.invalidate(...args);
        },
      ),
    };
    const { cache } = harness(storage);
    const core: CacheResource<Data> = {
      ...resource(),
      domain: "player-core",
    };
    await cache.read(core);
    const first = cache.invalidate(["navigation"]);
    await firstEntered.promise;
    const onCached = vi.fn();
    const read = cache.read(
      { ...core, fetch: async () => changed("updated subtitles") },
      { force: true, onCached },
    );
    await Promise.resolve();
    const second = cache.invalidate(["statistics"]);
    firstRelease.resolve();
    await secondEntered.promise;
    secondRelease.resolve();
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(false);
    await expect(read).resolves.toMatchObject({
      source: "network",
      data: { title: "updated subtitles" },
    });
    expect(onCached).not.toHaveBeenCalled();
    expect(storage.read).toHaveBeenCalledOnce();
    expect(storage.commit).toHaveBeenCalledOnce();
    expect(cache.canRestoreScope(scopeA)).toBe(false);
    await expect(cache.invalidate(["statistics"])).resolves.toBe(true);
    expect(storage.invalidate).toHaveBeenLastCalledWith(
      scopeA,
      undefined,
      undefined,
    );
    expect(cache.canRestoreScope(scopeA)).toBe(true);
    expect(
      (await base.read(scopeA, createCacheKey(core), 1_000_000)).entry,
    ).toBeNull();
    cache.dispose();
  });

  it.each(["abort", "ABA", "dispose"])(
    "retires a read waiting on a clear after %s without disk or network work",
    async (retirement) => {
      const base = createMemoryCacheStorage();
      const entered = deferred<void>();
      const release = deferred<void>();
      const storage: ClientCacheStorage = {
        ...base,
        read: vi.fn(base.read),
        invalidate: async (...args) => {
          entered.resolve();
          await release.promise;
          return base.invalidate(...args);
        },
      };
      const { cache } = harness(storage);
      const clear = cache.invalidate(["statistics"]);
      await entered.promise;
      const fetch = vi.fn(async () => changed("unexpected"));
      const controller = new AbortController();
      const read = cache.read(
        { ...resource(fetch), domain: "player-core" },
        { signal: controller.signal },
      );
      await Promise.resolve();
      if (retirement === "abort") controller.abort();
      else if (retirement === "dispose") cache.dispose();
      else {
        cache.setScope(scopeB);
        cache.setScope(scopeA);
      }
      await expect(read).rejects.toMatchObject({ code: "obsolete" });
      release.resolve();
      await clear;
      expect(storage.read).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      cache.dispose();
    },
  );

  it("bounds the whole clear queue wait without following it after network-only fallback", async () => {
    vi.useFakeTimers();
    const base = createMemoryCacheStorage();
    const firstEntered = deferred<void>();
    const firstRelease = deferred<void>();
    const secondEntered = deferred<void>();
    const secondRelease = deferred<void>();
    let clears = 0;
    const storage: ClientCacheStorage = {
      ...base,
      read: vi.fn(base.read),
      commit: vi.fn(base.commit),
      invalidate: async (...args) => {
        if (++clears === 1) {
          firstEntered.resolve();
          await firstRelease.promise;
        } else {
          secondEntered.resolve();
          await secondRelease.promise;
        }
        return base.invalidate(...args);
      },
    };
    const { cache } = harness(storage);
    try {
      const core: CacheResource<Data> = {
        ...resource(),
        domain: "player-core",
      };
      await cache.read(core);
      const first = cache.invalidate(["navigation"]);
      await firstEntered.promise;
      const fetch = vi.fn(async () => changed("updated subtitles"));
      const read = cache.read({ ...core, fetch }, { force: true });
      await Promise.resolve();
      const second = cache.invalidate(["statistics"]);
      await vi.advanceTimersByTimeAsync(CACHE_STORAGE_DEADLINE_MS / 2);
      firstRelease.resolve();
      await secondEntered.promise;
      await vi.advanceTimersByTimeAsync(CACHE_STORAGE_DEADLINE_MS / 2);
      await expect(read).resolves.toMatchObject({
        source: "network",
        data: { title: "updated subtitles" },
      });
      expect(fetch).toHaveBeenCalledOnce();
      expect(storage.read).toHaveBeenCalledOnce();
      expect(storage.commit).toHaveBeenCalledOnce();
      expect(cache.canRestoreScope(scopeA)).toBe(false);
      // Only the still-pending native clear has a timer: the read owns no
      // background queue-drain task and cannot commit later when it unblocks.
      expect(vi.getTimerCount()).toBe(1);
      secondRelease.resolve();
      await Promise.all([first, second]);
      expect(vi.getTimerCount()).toBe(0);
      expect(storage.read).toHaveBeenCalledOnce();
      expect(storage.commit).toHaveBeenCalledOnce();
      expect(cache.canRestoreScope(scopeA)).toBe(true);
      expect(
        JSON.parse(
          (await base.read(scopeA, createCacheKey(core), 1_000_000)).entry!
            .payload,
        ),
      ).toEqual({ title: "first" });
    } finally {
      firstRelease.resolve();
      secondRelease.resolve();
      cache.dispose();
      vi.useRealTimers();
    }
  });

  it.each(["owner", "peer-without-notification"])(
    "a %s statistics invalidation does not abort or obsolete a player read",
    async (origin) => {
      const { cache, storage } = harness();
      const pending = deferred<CacheFetchResult<Data>>();
      let signal!: AbortSignal;
      const fetch = vi.fn((context) => {
        signal = context.signal;
        return pending.promise;
      });
      const core: CacheResource<Data> = {
        ...resource(fetch),
        domain: "player-core",
      };
      const read = cache.read(core);
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      if (origin === "owner") await cache.invalidate(["statistics"]);
      else await storage.invalidate(scopeA, ["statistics"]);
      expect(signal.aborted).toBe(false);
      pending.resolve(changed("updated subtitles"));
      await expect(read).resolves.toMatchObject({
        data: { title: "updated subtitles" },
      });
      expect(
        (await storage.read(scopeA, createCacheKey(core), Date.now())).entry,
      ).not.toBeNull();
    },
  );
  it("restores a fresh snapshot across owners without a network call", async () => {
    const { cache, storage } = harness();
    await cache.read(resource());
    cache.dispose();
    const second = harness(storage).cache;
    const fetch = vi.fn(async () => changed("unexpected"));
    await expect(second.read(resource(fetch))).resolves.toMatchObject({
      data: { title: "first" },
      source: "disk",
      stale: false,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("publishes stale disk data before a delayed conditional refresh completes", async () => {
    const { cache, advance } = harness();
    await cache.read(resource());
    advance(61_000);
    const pending = deferred<CacheFetchResult<Data>>();
    const published = deferred<void>();
    const fetch = vi.fn<CacheResource<Data>["fetch"]>(() => pending.promise);
    const onCached = vi.fn(() => published.resolve());
    const read = cache.read(resource(fetch), { onCached });
    await published.promise;
    expect(onCached).toHaveBeenCalledWith(
      expect.objectContaining({ data: { title: "first" }, stale: true }),
    );
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    expect(fetch.mock.calls[0][0]).toMatchObject({
      validators: { etag: '"v1"' },
    });
    pending.resolve(changed("updated", '"v2"'));
    await expect(read).resolves.toMatchObject({
      data: { title: "updated" },
      source: "network",
    });
  });

  it.each(["disk-first", "network-first"] as const)(
    "does not retroactively add validators when restoration finishes after the head start (%s)",
    async (winner) => {
      vi.useFakeTimers();
      const base = createMemoryCacheStorage();
      const warm = harness(base);
      const value = resource();
      await warm.cache.read(value);
      const snapshot = await base.read(
        scopeA,
        createCacheKey(value),
        1_000_000,
      );
      expect(snapshot.entry?.etag).toBe('"v1"');
      warm.cache.dispose();
      const restoration = deferred<typeof snapshot>();
      const response = deferred<CacheFetchResult<Data>>();
      const fetch = vi.fn<CacheResource<Data>["fetch"]>(() => response.promise);
      const onCached = vi.fn();
      const { cache, advance } = harness({
        ...base,
        read: () => restoration.promise,
      });
      advance(61_000);
      try {
        const read = cache.read(resource(fetch), { onCached });
        await vi.advanceTimersByTimeAsync(CACHE_RESTORE_HEAD_START_MS - 1);
        expect(fetch).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(fetch).toHaveBeenCalledOnce();
        expect(fetch.mock.calls[0][0].validators).toEqual({});
        expect(onCached).not.toHaveBeenCalled();
        if (winner === "network-first") {
          response.resolve(changed("updated", '"v2"'));
          await expect(read).resolves.toMatchObject({
            data: { title: "updated" },
            source: "network",
          });
        }
        restoration.resolve(snapshot);
        await vi.advanceTimersByTimeAsync(0);
        if (winner === "disk-first") {
          expect(onCached).toHaveBeenCalledOnce();
          expect(onCached).toHaveBeenCalledWith(
            expect.objectContaining({
              data: { title: "first" },
              source: "disk",
              stale: true,
            }),
          );
          response.resolve(changed("updated", '"v2"'));
          await expect(read).resolves.toMatchObject({
            data: { title: "updated" },
            source: "network",
          });
        } else {
          expect(onCached).not.toHaveBeenCalled();
        }
        expect(fetch).toHaveBeenCalledOnce();
        expect(fetch.mock.calls[0][0].validators).toEqual({});
      } finally {
        restoration.resolve(snapshot);
        response.resolve(changed("updated", '"v2"'));
        cache.dispose();
        vi.useRealTimers();
      }
    },
  );

  it("coalesces readers and publishes to late subscribers without sharing mutable results", async () => {
    const { cache, advance } = harness();
    await cache.read(resource());
    advance(61_000);
    const pending = deferred<CacheFetchResult<Data>>();
    const fetch = vi.fn(() => pending.promise);
    const firstSeen = deferred<void>();
    const first = cache.read(resource(fetch), {
      onCached: (result) => {
        result.data.title = "mutated";
        firstSeen.resolve();
      },
    });
    await firstSeen.promise;
    const secondSeen = vi.fn();
    const second = cache.read(resource(fetch), { onCached: secondSeen });
    expect(secondSeen).toHaveBeenCalledWith(
      expect.objectContaining({ data: { title: "first" } }),
    );
    pending.resolve({ status: "not-modified" });
    const [a, b] = await Promise.all([first, second]);
    a.data.title = "changed by a consumer";
    expect(b.data.title).toBe("first");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("revalidates an unshowable but retained entity without publishing it early", async () => {
    const { cache, advance } = harness();
    await cache.read(resource());
    advance(2 * 86_400_000);
    const fetch = vi.fn<CacheResource<Data>["fetch"]>(async () => ({
      status: "not-modified",
    }));
    const onCached = vi.fn();
    await expect(
      cache.read(resource(fetch), { onCached }),
    ).resolves.toMatchObject({
      data: { title: "first" },
      source: "validated",
      stale: false,
    });
    expect(onCached).not.toHaveBeenCalled();
    expect(fetch.mock.calls[0][0]).toMatchObject({
      validators: { etag: '"v1"' },
    });
  });

  it("retries an entity-less 304 unconditionally, but rejects a second unusable 304", async () => {
    const { cache } = harness();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ status: "not-modified" })
      .mockResolvedValueOnce(changed("recovered"));
    await expect(cache.read(resource(fetch))).resolves.toMatchObject({
      data: { title: "recovered" },
    });
    expect(fetch.mock.calls[1][0].validators).toEqual({});
    await cache.invalidate();
    fetch.mockReset().mockResolvedValue({ status: "not-modified" });
    await expect(cache.read(resource(fetch))).rejects.toMatchObject({
      code: "invalid-response",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("retains usable data on transport failure without extending its display lifetime", async () => {
    const { cache, advance } = harness();
    await cache.read(resource());
    advance(61_000);
    const fetch = vi.fn(async () => {
      throw new Error("private server message");
    });
    await expect(cache.read(resource(fetch))).resolves.toMatchObject({
      data: { title: "first" },
      source: "disk",
      refreshFailed: true,
    });
    advance(86_400_000);
    const onCached = vi.fn();
    await expect(
      cache.read(resource(fetch), { onCached }),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(onCached).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 410])(
    "invalidates and never falls back after HTTP %i",
    async (status) => {
      const { cache, storage, advance } = harness();
      await cache.read(resource());
      advance(61_000);
      const changes = vi.fn();
      cache.subscribe(changes);
      const fetch = vi.fn(async () => {
        throw cacheReadErrorForStatus(status);
      });
      await expect(cache.read(resource(fetch))).rejects.toMatchObject({
        code: cacheReadErrorForStatus(status).code,
      });
      await vi.waitFor(async () =>
        expect((await storage.usage()).entries).toBe(0),
      );
      expect(changes).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "denied",
          reason: cacheReadErrorForStatus(status).code,
        }),
      );
    },
  );

  it("does not let an old network response publish or write after switching accounts", async () => {
    const { cache, storage } = harness();
    const pending = deferred<CacheFetchResult<Data>>();
    const fetch = vi.fn(() => pending.promise);
    const onCached = vi.fn();
    const first = cache.read(resource(fetch), { onCached });
    const rejected = expect(first).rejects.toMatchObject({ code: "obsolete" });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    cache.setScope(scopeB);
    await rejected;
    await cache.read(resource(vi.fn(async () => changed("bob"))));
    pending.resolve(changed("alice"));
    expect(onCached).not.toHaveBeenCalled();
    expect(
      (await storage.read(scopeA, createCacheKey(resource()), Date.now()))
        .entry,
    ).toBeNull();
    await expect(cache.read(resource())).resolves.toMatchObject({
      data: { title: "bob" },
    });
  });

  it("discards a late disk restore after a scope change", async () => {
    const base = createMemoryCacheStorage();
    await harness(base).cache.read(resource());
    const oldSnapshot = await base.read(
      scopeA,
      createCacheKey(resource()),
      1_000_000,
    );
    const pending = deferred<typeof oldSnapshot>();
    const storage = { ...base, read: vi.fn(() => pending.promise) };
    const { cache } = harness(storage);
    const onCached = vi.fn();
    const read = cache.read(resource(), { onCached });
    const rejected = expect(read).rejects.toMatchObject({ code: "obsolete" });
    await vi.waitFor(() => expect(storage.read).toHaveBeenCalledOnce());
    cache.setScope(scopeB);
    pending.resolve(oldSnapshot);
    await rejected;
    expect(onCached).not.toHaveBeenCalled();
  });

  it("uses the durable generation to reject a late write even without peer notification", async () => {
    const { cache, storage } = harness();
    const pending = deferred<CacheFetchResult<Data>>();
    const fetch = vi.fn(() => pending.promise);
    const read = cache.read(resource(fetch));
    const published = expect(read).resolves.toMatchObject({
      data: { title: "obsolete" },
      source: "network",
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await storage.invalidate(scopeA);
    pending.resolve(changed("obsolete"));
    await published;
    // A silent storage fence rejects persistence, not already valid live data.
    expect(await storage.usage()).toEqual({ entries: 0, bytes: 0 });
  });

  it("clearing during a delayed commit cannot recreate the deleted cache", async () => {
    const base = createMemoryCacheStorage();
    const pending = deferred<void>();
    const storage: ClientCacheStorage = {
      ...base,
      commit: vi.fn(
        async (...args: Parameters<ClientCacheStorage["commit"]>) => {
          await pending.promise;
          return base.commit(...args);
        },
      ),
    };
    const { cache } = harness(storage);
    const read = cache.read(resource());
    await expect(read).resolves.toMatchObject({ source: "network" });
    await vi.waitFor(() => expect(storage.commit).toHaveBeenCalledOnce());
    await cache.invalidate();
    pending.resolve();
    await expect(
      vi.mocked(storage.commit).mock.results[0].value,
    ).resolves.toMatchObject({ status: "obsolete" });
    expect((await base.usage()).entries).toBe(0);
  });

  it("storage failures do not turn a successful remote read into failure", async () => {
    const base = createMemoryCacheStorage();
    const writeFailure = {
      ...base,
      commit: vi.fn(async () => {
        throw new Error("disk full");
      }),
    };
    const first = harness(writeFailure);
    await expect(first.cache.read(resource())).resolves.toMatchObject({
      data: { title: "first" },
      source: "network",
    });
    expect(first.events).toHaveBeenCalledWith(
      "navigation",
      "storage-failure",
      1,
    );
    const readFailure = {
      ...base,
      read: vi.fn(async () => {
        throw new Error("unavailable disk");
      }),
    };
    await expect(
      harness(readFailure).cache.read(resource()),
    ).resolves.toMatchObject({ source: "network" });
  });

  it("a failed clear disables disk reads until a successful whole-scope recovery", async () => {
    const base = createMemoryCacheStorage();
    const invalidate = vi
      .fn()
      .mockRejectedValueOnce(new Error("full"))
      .mockImplementation(base.invalidate);
    const { cache } = harness({ ...base, invalidate });
    await cache.read(resource());
    expect(await cache.invalidate()).toBe(false);
    const onCached = vi.fn();
    await cache.read(resource(vi.fn(async () => changed("online"))), {
      onCached,
    });
    expect(onCached).not.toHaveBeenCalled();
    expect(await cache.invalidate(["statistics"])).toBe(true);
    expect(invalidate).toHaveBeenLastCalledWith(scopeA, undefined, undefined);
    expect((await base.usage()).entries).toBe(0);
  });

  it("ignores corrupt or future-clock disk entries", async () => {
    const { cache, storage } = harness();
    await cache.read(resource());
    const key = createCacheKey(resource());
    const row = (await storage.read(scopeA, key, 1_000_000)).entry!;
    await storage.commit(
      { ...row, payload: "broken", bytes: 6 },
      0,
      CLIENT_CACHE_LIMITS,
      1_000_000,
    );
    const onCached = vi.fn();
    const fetch = vi.fn(async () => changed("repaired"));
    await expect(
      cache.read(resource(fetch), { onCached }),
    ).resolves.toMatchObject({ data: { title: "repaired" } });
    expect(onCached).not.toHaveBeenCalled();
    const repaired = (await storage.read(scopeA, key, 1_000_000)).entry!;
    await storage.commit(
      { ...repaired, validatedAt: 2_000_000 },
      0,
      CLIENT_CACHE_LIMITS,
      1_000_000,
    );
    await cache.read(resource(fetch), { onCached });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(onCached).not.toHaveBeenCalled();
  });

  it("one cancelled subscriber does not cancel another subscriber's request", async () => {
    const { cache } = harness();
    const pending = deferred<CacheFetchResult<Data>>();
    const fetch = vi.fn(() => pending.promise);
    const controller = new AbortController();
    const first = cache.read(resource(fetch), { signal: controller.signal });
    const rejected = expect(first).rejects.toMatchObject({
      code: "obsolete",
      stage: "cancelled",
    });
    const second = cache.read(resource(fetch));
    controller.abort();
    await rejected;
    pending.resolve(changed("second reader"));
    await expect(second).resolves.toMatchObject({
      data: { title: "second reader" },
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("labels a read without an active scope as a runtime fence without starting work", async () => {
    const { cache } = harness();
    cache.setScope(null);
    const fetch = vi.fn(async () => changed("unused"));
    await expect(cache.read(resource(fetch))).rejects.toMatchObject({
      code: "obsolete",
      stage: "runtime-fence",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("bounds network concurrency through actual completion of aborted old-scope work", async () => {
    vi.useFakeTimers();
    const { cache } = harness();
    const physical = deferred<CacheFetchResult<Data>>();
    const fetch = vi.fn(() => physical.promise);
    try {
      const reads = Array.from({ length: 12 }, (_, index) =>
        cache
          .read({ ...resource(fetch), id: String(index) })
          .catch((error: CacheReadError) => error.code),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(fetch).toHaveBeenCalledTimes(4);
      cache.setScope(scopeB);
      expect(await Promise.all(reads)).toEqual(Array(12).fill("obsolete"));
      const nextFetch = vi.fn(async () => changed("new scope"));
      const next = cache.read(resource(nextFetch));
      await vi.advanceTimersByTimeAsync(0);
      expect(nextFetch).not.toHaveBeenCalled();
      physical.resolve(changed("retired scope"));
      await expect(next).resolves.toMatchObject({
        source: "network",
        data: { title: "new scope" },
      });
      expect(fetch).toHaveBeenCalledTimes(4);
      expect(nextFetch).toHaveBeenCalledOnce();
    } finally {
      physical.resolve(changed("retired scope"));
      cache.dispose();
      vi.useRealTimers();
    }
  });
});

describe("cache identities and budgets", () => {
  it("preserves deployment/account identity while normalizing origins", () => {
    expect(
      createCacheScope("https://EXAMPLE.test:443/noquitlingo/", "alice"),
    ).toBe(scopeA);
    expect(createCacheScope("https://example.test/other", "alice")).not.toBe(
      scopeA,
    );
    expect(scopeA).not.toBe(scopeB);
    expect(() =>
      createCacheScope("https://example.test?token=private", "alice"),
    ).toThrow();
    expect(() =>
      createCacheScope("https://secret@example.test", "alice"),
    ).toThrow();
  });

  it("canonicalizes parameters and rejects temporary credentials or URLs", () => {
    const base = resource();
    expect(createCacheKey({ ...base, parameters: { b: 2, a: 1 } })).toBe(
      createCacheKey({ ...base, parameters: { a: 1, b: 2 } }),
    );
    expect(createCacheKey({ ...base, parameters: { page: 1 } })).not.toBe(
      createCacheKey({ ...base, parameters: { page: 2 } }),
    );
    expect(() =>
      createCacheKey({ ...base, parameters: { access_token: "private" } }),
    ).toThrow();
    expect(() =>
      createCacheKey({ ...base, id: "https://example.test/image?sig=private" }),
    ).toThrow();
    expect(utf8ByteLength("a中🙂")).toBe(8);
  });

  it("enforces cross-account LRU and returns oversized reads without storing them", async () => {
    const storage = createMemoryCacheStorage();
    let clock = 1_000_000;
    const cache = new ClientReadCache(storage, {
      now: () => clock++,
      limits: { ...CLIENT_CACHE_LIMITS, maxEntries: 2, maxBytes: 200 },
    });
    cache.setScope(scopeA);
    await cache.read({ ...resource(), id: "a" });
    await cache.read({ ...resource(), id: "b" });
    cache.setScope(scopeB);
    await cache.read({ ...resource(), id: "c" });
    expect((await storage.usage()).entries).toBe(2);
    expect(
      (
        await storage.read(
          scopeA,
          createCacheKey({ ...resource(), id: "a" }),
          clock,
        )
      ).entry,
    ).toBeNull();
    await expect(
      cache.read({
        ...resource(vi.fn(async () => changed("x".repeat(500)))),
        id: "huge",
      }),
    ).resolves.toMatchObject({ source: "network" });
    expect((await storage.usage()).bytes).toBeLessThanOrEqual(200);
  });
});
