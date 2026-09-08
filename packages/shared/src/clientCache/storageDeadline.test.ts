import { afterEach, expect, it, vi } from "vitest";
import { createStorageDeadline } from "./storageDeadline";
import { ClientReadCache } from "./clientReadCache";
import { createMemoryCacheStorage } from "./memoryStorage";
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
  await expect(run(operation)).rejects.toThrow("Cache storage unavailable");
  expect(operation).toHaveBeenCalledTimes(8);
  pending.resolve(1);
  await vi.advanceTimersByTimeAsync(0);
  await expect(run(async () => 2)).resolves.toBe(2);
});

it("abandons a hung disk read, shows online data and ignores late disk publication", async () => {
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
  expect(await storage.usage()).toEqual({ bytes: 0, entries: 0 });
  cache.dispose();
});

it("quarantines a timed-out write until clear, fencing even a late native commit", async () => {
  vi.useFakeTimers();
  const storage = createMemoryCacheStorage();
  const pending = deferred<void>();
  const commit = vi.fn(async (...args: Parameters<typeof storage.commit>) => {
    await pending.promise;
    return storage.commit(...args);
  });
  const cache = new ClientReadCache({ ...storage, commit });
  cache.setScope("account-a");
  const result = cache.read(resource);
  await vi.advanceTimersByTimeAsync(2_000);
  await expect(result).resolves.toMatchObject({ source: "network" });
  await expect(cache.read(resource)).resolves.toMatchObject({
    source: "network",
  });
  expect(commit).toHaveBeenCalledOnce();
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
