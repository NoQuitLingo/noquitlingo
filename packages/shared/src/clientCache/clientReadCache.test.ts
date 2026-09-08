import { describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "./clientReadCache";
import { CacheReadError, cacheReadErrorForStatus } from "./errors";
import { createCacheKey, createCacheScope, utf8ByteLength } from "./identity";
import { createMemoryCacheStorage } from "./memoryStorage";
import { CLIENT_CACHE_LIMITS } from "./policies";
import type {
  CacheFetchResult,
  CacheResource,
  ClientCacheStorage,
} from "./types";

type Data = { title: string };
const scopeA = createCacheScope("https://example.test/lumora", "alice");
const scopeB = createCacheScope("https://example.test/lumora", "bob");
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
    const rejected = expect(read).rejects.toMatchObject({ code: "obsolete" });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await storage.invalidate(scopeA);
    pending.resolve(changed("obsolete"));
    await rejected;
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
    const rejected = expect(read).rejects.toMatchObject({ code: "obsolete" });
    await vi.waitFor(() => expect(storage.commit).toHaveBeenCalledOnce());
    await cache.invalidate();
    pending.resolve();
    await rejected;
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
    const rejected = expect(first).rejects.toMatchObject({ code: "obsolete" });
    const second = cache.read(resource(fetch));
    controller.abort();
    await rejected;
    pending.resolve(changed("second reader"));
    await expect(second).resolves.toMatchObject({
      data: { title: "second reader" },
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("bounds network concurrency and releases aborted old-scope work", async () => {
    const { cache } = harness();
    const never = deferred<CacheFetchResult<Data>>();
    const fetch = vi.fn(() => never.promise);
    const reads = Array.from({ length: 12 }, (_, index) =>
      cache
        .read({ ...resource(fetch), id: String(index) })
        .catch((error: CacheReadError) => error.code),
    );
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    cache.setScope(scopeB);
    expect(await Promise.all(reads)).toEqual(Array(12).fill("obsolete"));
    await expect(cache.read(resource())).resolves.toMatchObject({
      source: "network",
    });
    expect(fetch).toHaveBeenCalledTimes(4);
  });
});

describe("cache identities and budgets", () => {
  it("preserves deployment/account identity while normalizing origins", () => {
    expect(createCacheScope("https://EXAMPLE.test:443/lumora/", "alice")).toBe(
      scopeA,
    );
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
