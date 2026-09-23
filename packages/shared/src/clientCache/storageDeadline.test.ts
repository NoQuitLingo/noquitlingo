import { afterEach, expect, it, vi } from "vitest";
import {
  CacheStorageNotStartedError,
  createStorageDeadline,
} from "./storageDeadline";
import { ClientReadCache } from "./clientReadCache";
import { createMemoryCacheStorage } from "./memoryStorage";
import { CLIENT_CACHE_LIMITS } from "./policies";
import { createCacheKey } from "./identity";
import type { CacheResource, CacheStorageSnapshot } from "./types";

afterEach(() => vi.useRealTimers());

const resource: CacheResource<{ title: string }> = {
  id: "home",
  domain: "navigation",
  representation: "test-v1",
  validate: (value): value is { title: string } =>
    !!value &&
    typeof value === "object" &&
    typeof (value as { title?: unknown }).title === "string",
  fetch: async () => ({ status: "modified", data: { title: "online" } }),
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

it("bounds unresolved native operations and recovers slots only when they settle", async () => {
  vi.useFakeTimers();
  const run = createStorageDeadline(10);
  const pending = deferred<number>();
  const operation = vi.fn(() => pending.promise);
  const results = Array.from({ length: 8 }, () =>
    run(operation).catch(() => "timeout"),
  );
  await vi.advanceTimersByTimeAsync(10);
  expect(await Promise.all(results)).toEqual(Array(8).fill("timeout"));
  const queued = run(operation).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(10);
  expect(await queued).toBeInstanceOf(CacheStorageNotStartedError);
  expect(operation).toHaveBeenCalledTimes(8);
  pending.resolve(1);
  await vi.advanceTimersByTimeAsync(0);
  await expect(run(async () => 2)).resolves.toBe(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("queues at most 64 operations behind eight native slots in FIFO order and recovers after overflow", async () => {
  vi.useFakeTimers();
  const run = createStorageDeadline();
  const held = deferred<number>();
  const active = Array.from({ length: 8 }, () => run(() => held.promise));
  const started: number[] = [];
  const waiting = Array.from({ length: 64 }, (_, index) =>
    run(async () => {
      started.push(index);
      return index;
    }),
  );
  const overflow = vi.fn(async () => -1);
  await expect(run(overflow)).rejects.toBeInstanceOf(
    CacheStorageNotStartedError,
  );
  expect(overflow).not.toHaveBeenCalled();
  expect(started).toEqual([]);
  expect(vi.getTimerCount()).toBe(72);
  held.resolve(1);
  await Promise.all(active);
  expect(await Promise.all(waiting)).toEqual(
    Array.from({ length: 64 }, (_, index) => index),
  );
  expect(started).toEqual(Array.from({ length: 64 }, (_, index) => index));
  await expect(run(async () => 2)).resolves.toBe(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("shares one deadline between queue wait and execution while retaining a timed-out native slot", async () => {
  vi.useFakeTimers();
  const run = createStorageDeadline(10);
  const held = deferred<number>();
  const active = Array.from({ length: 8 }, () => run(() => held.promise));
  const native = deferred<number>();
  const operation = vi.fn(() => native.promise);
  const onLate = vi.fn();
  const waiting = run(operation, onLate).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(6);
  expect(operation).not.toHaveBeenCalled();
  held.resolve(1);
  await Promise.all(active);
  await vi.advanceTimersByTimeAsync(0);
  expect(operation).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(4);
  expect(await waiting).toBeInstanceOf(Error);
  expect(await waiting).not.toBeInstanceOf(CacheStorageNotStartedError);
  native.resolve(7);
  await vi.advanceTimersByTimeAsync(0);
  expect(onLate).toHaveBeenCalledExactlyOnceWith(7);
  expect(vi.getTimerCount()).toBe(0);
});

it("removes cancelled queued operations without starting them or retaining their timers", async () => {
  vi.useFakeTimers();
  const run = createStorageDeadline();
  const held = deferred<number>();
  const active = Array.from({ length: 8 }, () => run(() => held.promise));
  const controller = new AbortController();
  const operation = vi.fn(async () => 2);
  const cancelled = run(operation, undefined, controller.signal).catch(
    (error: unknown) => error,
  );
  controller.abort();
  expect(await cancelled).toBeInstanceOf(CacheStorageNotStartedError);
  await expect(
    run(operation, undefined, controller.signal),
  ).rejects.toBeInstanceOf(CacheStorageNotStartedError);
  expect(vi.getTimerCount()).toBe(8);
  held.resolve(1);
  await Promise.all(active);
  await vi.advanceTimersByTimeAsync(0);
  expect(operation).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("does not quarantine JSON persistence when a queued write expires before starting", async () => {
  vi.useFakeTimers();
  const storage = createMemoryCacheStorage();
  const heldReads = deferred<void>();
  const readsEntered = deferred<void>();
  let holding = false;
  let heldCount = 0;
  const read = vi.fn(async (...args: Parameters<typeof storage.read>) => {
    if (holding) {
      if (++heldCount === 8) readsEntered.resolve();
      await heldReads.promise;
    }
    return storage.read(...args);
  });
  const commit = vi.fn(storage.commit);
  const cache = new ClientReadCache({ ...storage, read, commit });
  cache.setScope("account-a");
  const fetchEntered = deferred<void>();
  const response = deferred<Awaited<ReturnType<typeof resource.fetch>>>();
  const first = cache.read({
    ...resource,
    fetch: () => {
      fetchEntered.resolve();
      return response.promise;
    },
  });
  await fetchEntered.promise;
  holding = true;
  const others = Array.from({ length: 8 }, (_, index) =>
    cache.read({ ...resource, id: `other-${index}` }),
  );
  await readsEntered.promise;
  response.resolve({ status: "modified", data: { title: "online" } });
  await vi.advanceTimersByTimeAsync(2_000);
  await first;
  await Promise.all(others);
  expect(commit).not.toHaveBeenCalled();
  holding = false;
  heldReads.resolve();
  await vi.advanceTimersByTimeAsync(0);
  // The eight started reads can now supply their original generations. The
  // first write, whose admission expired, must never be resurrected with them.
  expect(commit).toHaveBeenCalledTimes(8);
  expect(
    commit.mock.calls.every(
      ([entry]) => entry.key !== createCacheKey(resource),
    ),
  ).toBe(true);
  await expect(cache.read(resource)).resolves.toMatchObject({
    source: "network",
  });
  expect(commit).toHaveBeenCalledTimes(9);
  await expect(cache.read(resource)).resolves.toMatchObject({ source: "disk" });
  cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("bounds display waiting but retains original generation acquisition for persistence", async () => {
  vi.useFakeTimers();
  const storage = createMemoryCacheStorage();
  const pending = deferred<CacheStorageSnapshot>();
  const cache = new ClientReadCache({
    ...storage,
    read: () => pending.promise,
  });
  cache.setScope("account-a");
  const onCached = vi.fn();
  const result = cache.read(resource, { onCached });
  await vi.advanceTimersByTimeAsync(2_000);
  await expect(result).resolves.toMatchObject({
    source: "network",
    data: { title: "online" },
  });
  pending.resolve({ generation: 0, entry: null });
  await vi.advanceTimersByTimeAsync(0);
  expect(onCached).not.toHaveBeenCalled();
  expect(await storage.usage()).toEqual({ bytes: 18, entries: 1 });
  cache.dispose();
});

it("does not infer corruption from a write wait deadline and still fences late native commits", async () => {
  vi.useFakeTimers();
  const storage = createMemoryCacheStorage();
  const pending = deferred<void>();
  const commit = vi.fn(async (...args: Parameters<typeof storage.commit>) => {
    await pending.promise;
    return storage.commit(...args);
  });
  const invalidate = vi.fn(storage.invalidate);
  const cache = new ClientReadCache({ ...storage, commit, invalidate });
  cache.setScope("account-a");
  const changes = vi.fn();
  cache.subscribe(changes);
  const result = cache.read(resource);
  await vi.advanceTimersByTimeAsync(2_000);
  await expect(result).resolves.toMatchObject({ source: "network" });
  await expect(cache.read(resource)).resolves.toMatchObject({
    source: "network",
  });
  expect(invalidate).not.toHaveBeenCalled();
  expect(changes).not.toHaveBeenCalled();
  expect(commit).toHaveBeenCalledTimes(2);
  expect(await cache.invalidate()).toBe(true);
  pending.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(await storage.usage()).toEqual({ bytes: 0, entries: 0 });
  await expect(cache.read(resource)).resolves.toMatchObject({
    source: "network",
  });
  await expect(cache.read(resource)).resolves.toMatchObject({ source: "disk" });
  cache.dispose();
});

it("exposes actual completion without releasing timed-out native ownership", async () => {
  vi.useFakeTimers();
  const run = createStorageDeadline(10, { maxPending: 1 });
  const gate = deferred<number>();
  const active = run(() => gate.promise);
  const queuedWork = vi.fn(async () => 2);
  const queued = run(queuedWork);
  await vi.advanceTimersByTimeAsync(11);
  await expect(active).rejects.toThrow();
  await expect(queued.completion).rejects.toBeInstanceOf(
    CacheStorageNotStartedError,
  );
  expect(queuedWork).not.toHaveBeenCalled();
  gate.resolve(1);
  expect(await active.completion).toBe(1);
  expect(queuedWork).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("admits the next serialized operation before publishing the previous result", async () => {
  const run = createStorageDeadline(undefined, { maxPending: 1 });
  const release = deferred<void>();
  const order: string[] = [];
  const first = run(() => release.promise).then(() => order.push("publish"));
  const second = run(async () => {
    order.push("next-native");
  });
  release.resolve();
  await Promise.all([first, second]);
  expect(order).toEqual(["next-native", "publish"]);
});

it("accepts an eligible late native snapshot only while network validation is pending", async () => {
  vi.useFakeTimers();
  const storage = createMemoryCacheStorage();
  const seed = new ClientReadCache(storage);
  seed.setScope("account-a");
  await seed.read(resource);
  await vi.advanceTimersByTimeAsync(0);
  seed.dispose();
  const delayed = deferred<void>();
  const network = deferred<Awaited<ReturnType<typeof resource.fetch>>>();
  const cache = new ClientReadCache({
    ...storage,
    read: async (...args) => {
      await delayed.promise;
      return storage.read(...args);
    },
  });
  cache.setScope("account-a");
  const onCached = vi.fn();
  const result = cache.read(
    { ...resource, fetch: () => network.promise },
    { onCached },
  );
  await vi.advanceTimersByTimeAsync(2_001);
  expect(onCached).not.toHaveBeenCalled();
  delayed.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(onCached).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ source: "disk", data: { title: "online" } }),
  );
  network.resolve({ status: "modified", data: { title: "new" } });
  expect((await result).data.title).toBe("new");
  cache.dispose();
});

it.each(["clear", "retire", "expire", "network"] as const)(
  "rejects a late native snapshot after %s without reviving protected display",
  async (reason) => {
    vi.useFakeTimers();
    const storage = createMemoryCacheStorage();
    const seed = new ClientReadCache(storage);
    seed.setScope("account-a");
    await seed.read(resource);
    await vi.advanceTimersByTimeAsync(0);
    seed.dispose();
    const delayed = deferred<void>();
    const network = deferred<Awaited<ReturnType<typeof resource.fetch>>>();
    const cache = new ClientReadCache({
      ...storage,
      read: async (...args) => {
        const captured = await storage.read(...args);
        await delayed.promise;
        return captured;
      },
    });
    cache.setScope("account-a");
    const onCached = vi.fn();
    const result = cache
      .read({ ...resource, fetch: () => network.promise }, { onCached })
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(2_001);
    if (reason === "clear") await cache.invalidate();
    if (reason === "retire") {
      cache.setScope("account-b");
      cache.setScope("account-a");
    }
    if (reason === "expire")
      await vi.advanceTimersByTimeAsync(
        CLIENT_CACHE_LIMITS.domains.navigation.displayMs,
      );
    if (reason === "network") {
      network.resolve({ status: "modified", data: { title: "new" } });
      await result;
    }
    delayed.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(onCached).not.toHaveBeenCalled();
    network.resolve({ status: "modified", data: { title: "new" } });
    await result;
    cache.dispose();
  },
);

it("reports hung clear/usage as failures and keeps protected disk reads disabled", async () => {
  vi.useFakeTimers();
  const storage = createMemoryCacheStorage();
  const never = new Promise<never>(() => undefined);
  const cache = new ClientReadCache({
    ...storage,
    invalidate: () => never,
    usage: () => never,
  });
  cache.setScope("account-a");
  await cache.read(resource);
  const clear = cache.invalidate();
  const usage = cache.usage().catch(() => "unavailable");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await clear).toBe(false);
  expect(await usage).toBe("unavailable");
  await expect(cache.read(resource)).resolves.toMatchObject({
    source: "network",
  });
  cache.dispose();
});
