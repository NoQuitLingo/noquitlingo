import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import {
  CLIENT_CACHE_LIMITS,
  createCacheKey,
  createCacheScope,
  type CacheEntry,
  type CacheResource,
  ClientReadCache,
  CacheReadError,
} from "@lumoralingo/shared/client-cache";
import { createIndexedDbClientCache } from "./indexedDbClientCache";

const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup.splice(0).forEach((close) => close());
  vi.unstubAllGlobals();
});

it("retains approved content across refresh, fences old writers, and still honors explicit withdrawal", async () => {
  vi.stubGlobal("BroadcastChannel", undefined);
  const storage = await createIndexedDbClientCache({
    factory: new IDBFactory(),
  });
  cleanup.push(() => storage.close());
  const scope = createCacheScope("https://retained.test", "account-a"),
    etag = `"${"a".repeat(64)}"`;
  const key = createCacheKey({
    domain: "reading-core",
    id: "chapter",
    representation: "test-v1",
  });
  const retained: CacheEntry = {
    scope,
    key,
    domain: "reading-core",
    representation: "test-v1",
    schema: 1,
    payload: "{}",
    bytes: 2,
    validatedAt: 100,
    accessedAt: 100,
    retainUntil: 100,
    etag,
    retention: {
      kind: "revision",
      key: "fixture/chapter",
      revision: "r1",
      etag,
    },
  };
  const temporary: CacheEntry = {
    ...retained,
    key: createCacheKey({
      domain: "reading-core",
      id: "temporary",
      representation: "test-v1",
    }),
    retention: undefined,
    retainUntil: 1000,
  };
  const before = await storage.read(scope, key, 100);
  expect(
    (
      await storage.commit(
        retained,
        before.generation,
        CLIENT_CACHE_LIMITS,
        100,
      )
    ).status,
  ).toBe("stored");
  expect(
    (
      await storage.commit(
        temporary,
        before.generation,
        CLIENT_CACHE_LIMITS,
        100,
      )
    ).status,
  ).toBe("stored");
  await storage.invalidate(scope, ["reading-core"], undefined, "refresh");
  expect((await storage.read(scope, key, 200)).entry).toMatchObject({
    retention: retained.retention,
    validatedAt: 100,
    needsRevalidation: true,
  });
  expect((await storage.read(scope, temporary.key, 200)).entry).toBeNull();
  expect(
    (
      await storage.commit(
        retained,
        before.generation,
        CLIENT_CACHE_LIMITS,
        200,
      )
    ).status,
  ).toBe("obsolete");
  await storage.invalidate(scope, ["reading-core"], "forbidden", "refresh");
  expect((await storage.read(scope, key, 200)).entry).toBeNull();
});

it.each(["not-modified", "modified"] as const)(
  "reopens refreshed fresh content as stale until %s validation commits",
  async (status) => {
    const scope = createCacheScope("https://backend.test", "alice");
    vi.stubGlobal("BroadcastChannel", undefined);
    const factory = new IDBFactory();
    let storage = await createIndexedDbClientCache({ factory });
    cleanup.push(() => storage.close());
    const revision = "a".repeat(64);
    const etag = `"${"b".repeat(64)}"`;
    let now = 1000;
    const retention = {
      kind: "revision" as const,
      key: "fixture/chapter",
      revision,
      etag,
    };
    const fetch = vi
      .fn<CacheResource<{ revision: string }>["fetch"]>()
      .mockResolvedValue({
        status: "modified",
        data: { revision },
        etag,
        retention,
      });
    const resource: CacheResource<{ revision: string }> = {
      domain: "reading-core",
      id: "chapter",
      representation: "refresh-test-v1",
      fetch,
      validate: (value): value is { revision: string } =>
        !!value &&
        typeof value === "object" &&
        (value as { revision?: unknown }).revision === revision,
    };
    let cache = new ClientReadCache(storage, { now: () => now });
    cache.setScope(scope);
    const signal = new AbortController().signal;
    try {
      await cache.prefetch(resource, { signal });
      const original = await storage.read(scope, createCacheKey(resource), now);
      expect(await cache.read(resource)).toMatchObject({
        stale: false,
        updatedAt: 1000,
      });
      now = 2000;
      await cache.refresh([resource.domain]);
      cache.dispose();
      storage.close();
      storage = await createIndexedDbClientCache({ factory });
      cache = new ClientReadCache(storage, { now: () => now });
      cache.setScope(scope);
      expect(await cache.read(resource, { cacheOnly: true })).toMatchObject({
        stale: true,
        updatedAt: 1000,
        source: "disk",
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      fetch.mockRejectedValue(new CacheReadError("unavailable"));
      expect(await cache.read(resource)).toMatchObject({
        stale: true,
        refreshFailed: true,
        updatedAt: 1000,
      });
      expect(fetch.mock.calls.at(-1)?.[0].validators).toMatchObject({
        etag,
        retention,
      });
      expect(
        (await storage.read(scope, createCacheKey(resource), now)).entry,
      ).toMatchObject({
        payload: original.entry!.payload,
        etag,
        retention,
        validatedAt: 1000,
        retainUntil: 1000,
        needsRevalidation: true,
      });
      expect(
        (
          await storage.commit(
            original.entry!,
            original.generation,
            CLIENT_CACHE_LIMITS,
            now,
          )
        ).status,
      ).toBe("obsolete");
      fetch.mockResolvedValue(
        status === "not-modified"
          ? { status, etag, retention }
          : { status, data: { revision }, etag, retention },
      );
      expect(await cache.prefetch(resource, { signal })).toMatchObject({
        stale: false,
        updatedAt: 2000,
      });
      expect(
        (await storage.read(scope, createCacheKey(resource), now)).entry
          ?.needsRevalidation,
      ).not.toBe(true);
      const calls = fetch.mock.calls.length;
      expect(await cache.read(resource)).toMatchObject({
        stale: false,
        source: "disk",
        updatedAt: 2000,
      });
      expect(fetch).toHaveBeenCalledTimes(calls);
      await cache.refresh([resource.domain]);
      fetch.mockRejectedValue(new CacheReadError("forbidden"));
      await expect(cache.read(resource)).rejects.toMatchObject({
        code: "forbidden",
      });
      expect(
        (await storage.read(scope, createCacheKey(resource), now)).entry,
      ).toBeNull();
    } finally {
      cache.dispose();
    }
  },
);

it("checks the stored entry ETag rather than trusting retained metadata during refresh", async () => {
  vi.stubGlobal("BroadcastChannel", undefined);
  const factory = new IDBFactory();
  const databaseName = "retention-metadata-fixture";
  const storage = await createIndexedDbClientCache({ factory, databaseName });
  cleanup.push(() => storage.close());
  const scope = createCacheScope("https://retained.test", "account-a");
  const etag = `"${"a".repeat(64)}"`;
  const retained: CacheEntry = {
    scope,
    key: createCacheKey({
      domain: "reading-core",
      id: "valid",
      representation: "test-v1",
    }),
    domain: "reading-core",
    representation: "test-v1",
    schema: 1,
    payload: "{}",
    bytes: 2,
    validatedAt: 100,
    accessedAt: 100,
    retainUntil: 100,
    etag,
    retention: {
      kind: "revision",
      key: "fixture/chapter",
      revision: "r1",
      etag,
    },
  };
  const conflicting = {
    ...retained,
    key: createCacheKey({
      domain: "reading-core",
      id: "conflicting",
      representation: "test-v1",
    }),
  };
  const missing = {
    ...retained,
    key: createCacheKey({
      domain: "reading-core",
      id: "missing",
      representation: "test-v1",
    }),
  };
  for (const row of [retained, conflicting, missing])
    expect(
      (await storage.commit(row, 0, CLIENT_CACHE_LIMITS, 100)).status,
    ).toBe("stored");
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const opening = factory.open(databaseName);
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("entries", "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error);
      tx.objectStore("entries").put({ ...conflicting, etag: '"different"' });
      tx.objectStore("entries").delete([scope, missing.key]);
    });
  } finally {
    db.close();
  }
  await storage.invalidate(scope, ["reading-core"], undefined, "refresh");
  expect((await storage.read(scope, retained.key, 200)).entry).toMatchObject({
    needsRevalidation: true,
    etag,
    retention: retained.retention,
  });
  expect((await storage.read(scope, conflicting.key, 200)).entry).toBeNull();
  expect((await storage.read(scope, missing.key, 200)).entry).toBeNull();
  expect(await storage.usage(scope)).toEqual({ entries: 1, bytes: 2 });
});
