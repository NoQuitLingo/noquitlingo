import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "./clientReadCache";
import { createMemoryCacheStorage } from "./memoryStorage";
import { CLIENT_CACHE_LIMITS } from "./policies";
import type { CacheResource, CacheStorageSnapshot } from "./types";

const policy = CLIENT_CACHE_LIMITS.domains["podcast-catalog"];
let storage: ReturnType<typeof createMemoryCacheStorage>;
let cache: ClientReadCache;
let now: number;
let resource: CacheResource<string>;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function seed() {
  await cache.prefetch(resource, { signal: new AbortController().signal });
  vi.mocked(resource.fetch).mockClear();
}

beforeEach(() => {
  now = 1_000_000;
  storage = createMemoryCacheStorage();
  cache = new ClientReadCache(storage, { now: () => now });
  cache.setScope("account-a");
  resource = {
    domain: "podcast-catalog",
    representation: "test-v1",
    id: "playlists",
    validate: (value): value is string => typeof value === "string",
    fetch: vi.fn(async () => ({
      status: "modified" as const,
      data: "Saved playlist",
    })),
  };
});
afterEach(() => {
  cache.dispose();
  vi.useRealTimers();
});

describe("cache-only JSON restoration", () => {
  it("restores a stale snapshot after restart without validation or renewing its age", async () => {
    await seed();
    cache.dispose();
    now += policy.freshMs + 1;
    cache = new ClientReadCache(storage, { now: () => now });
    cache.setScope("account-a");
    const onCached = vi.fn();
    const restored = await cache.read(resource, {
      cacheOnly: true,
      force: true,
      onCached,
    });
    expect(restored).toMatchObject({
      data: "Saved playlist",
      source: "disk",
      updatedAt: 1_000_000,
      stale: true,
      refreshFailed: false,
    });
    expect(onCached).toHaveBeenCalledWith(restored);
    expect(resource.fetch).not.toHaveBeenCalled();
    now = 1_000_000 + policy.displayMs;
    await expect(
      cache.read(resource, { cacheOnly: true }),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(resource.fetch).not.toHaveBeenCalled();
  });

  it("reports a silent miss without fetching, persisting, or emitting a denial", async () => {
    const changes = vi.fn();
    cache.subscribe(changes);
    await expect(
      cache.read(resource, { cacheOnly: true }),
    ).rejects.toMatchObject({ code: "unavailable" });
    expect(resource.fetch).not.toHaveBeenCalled();
    expect((await storage.usage()).entries).toBe(0);
    expect(changes).not.toHaveBeenCalled();
  });

  it.each(["cache-only-first", "foreground-first"])(
    "keeps cache-only and foreground flights independent (%s)",
    async (order) => {
      await seed();
      now += policy.freshMs + 1;
      const response = deferred<void>();
      vi.mocked(resource.fetch).mockImplementation(async () => {
        await response.promise;
        return { status: "modified", data: "Updated playlist" };
      });
      const disk = () => cache.read(resource, { cacheOnly: true });
      const live = () => cache.read(resource);
      const first = order === "cache-only-first" ? disk() : live();
      const second = order === "cache-only-first" ? live() : disk();
      const [restoring, refreshing] =
        order === "cache-only-first" ? [first, second] : [second, first];
      try {
        expect((await restoring).data).toBe("Saved playlist");
        await vi.waitFor(() => expect(resource.fetch).toHaveBeenCalledOnce());
        response.resolve();
        expect((await refreshing).data).toBe("Updated playlist");
      } finally {
        response.resolve();
        await Promise.allSettled([first, second]);
      }
    },
  );

  it.each(["cancel", "account", "clear", "denial"])(
    "rejects a late disk publication after %s",
    async (reason) => {
      await seed();
      const originalRead = storage.read;
      const pending = deferred<CacheStorageSnapshot>();
      let snapshot: CacheStorageSnapshot | undefined;
      vi.spyOn(storage, "read").mockImplementation(async (...args) => {
        snapshot = await originalRead(...args);
        return pending.promise;
      });
      const controller = new AbortController();
      const onCached = vi.fn();
      const reading = cache.read(resource, {
        cacheOnly: true,
        signal: controller.signal,
        onCached,
      });
      const rejected = expect(reading).rejects.toMatchObject({
        code: "obsolete",
      });
      await vi.waitFor(() => expect(snapshot).toBeDefined());
      if (reason === "cancel") controller.abort();
      if (reason === "account") cache.setScope("account-b");
      if (reason === "clear") await cache.invalidate(["podcast-catalog"]);
      if (reason === "denial")
        await cache.invalidateScope(
          "account-a",
          ["podcast-catalog"],
          "forbidden",
        );
      pending.resolve(snapshot!);
      await rejected;
      expect(onCached).not.toHaveBeenCalled();
      expect(resource.fetch).not.toHaveBeenCalled();
    },
  );

  it("bounds a hung storage read without falling through to the network", async () => {
    vi.useFakeTimers();
    vi.spyOn(storage, "read").mockReturnValue(new Promise(() => undefined));
    const reading = cache.read(resource, { cacheOnly: true });
    const rejected = expect(reading).rejects.toMatchObject({
      code: "unavailable",
    });
    await vi.advanceTimersByTimeAsync(2_100);
    await rejected;
    expect(resource.fetch).not.toHaveBeenCalled();
  });
});
