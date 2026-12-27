import { describe, expect, it, vi } from "vitest";
import { CacheReadError } from "./errors";
import { ClientReadCache } from "./clientReadCache";
import { fetchConditionalCacheJson } from "./conditionalJson";
import { createCacheKey, createCacheScope, utf8ByteLength } from "./identity";
import { chapterContentKey, readContentRetention } from "./localRetention";
import { createMemoryCacheStorage } from "./memoryStorage";
import { CLIENT_CACHE_LIMITS } from "./policies";
import type { CacheEntry, CacheResource } from "./types";

const source = "epub:book@v1:3";
const key = chapterContentKey(source, true);
const revision = "a".repeat(64);
const etag = `W/"reading-core-v1-${"b".repeat(64)}"`;
const headers = () =>
  new Headers({
    "Cache-Control": "private, max-age=0",
    "X-NoQuitLingo-Local-Retention": "v1",
    "X-NoQuitLingo-Content-Key": key,
    "X-NoQuitLingo-Content-Revision": revision,
    ETag: etag,
  });

describe("authenticated representation retention", () => {
  it.each([200, 304])(
    "binds status %s to the same key, revision and validator",
    async (status) => {
      const response = new Response(
        status === 304 ? null : JSON.stringify({ revision }),
        { status, headers: headers() },
      );
      const retained = readContentRetention(headers(), { key })!;
      const result = await fetchConditionalCacheJson({
        signal: new AbortController().signal,
        validators: { etag, retention: retained },
        request: async () => response,
        project: (value) => value as { revision: string },
        content: { key, revisionOf: (value) => value.revision },
      });
      expect(result).toMatchObject({
        cacheable: true,
        etag,
        retention: retained,
      });
    },
  );

  it.each([
    ["Cache-Control", "private, no-store"],
    ["Cache-Control", "public, max-age=0"],
    ["X-NoQuitLingo-Local-Retention", "v2"],
    ["X-NoQuitLingo-Content-Key", chapterContentKey(source, false)],
    ["X-NoQuitLingo-Content-Revision", "different"],
    ["ETag", '"changed"'],
  ])("rejects conflicting or mismatched %s", (name, value) => {
    const candidate = headers();
    candidate.set(name, value);
    expect(() => readContentRetention(candidate, { key, revision })).toThrow();
  });

  it("does not promote legacy responses or arbitrary external content", async () => {
    expect(
      readContentRetention(
        new Headers({ "Cache-Control": "private, no-store" }),
        { key },
      ),
    ).toBeUndefined();
    const result = await fetchConditionalCacheJson({
      signal: new AbortController().signal,
      validators: {},
      request: async () => new Response("{}", { headers: headers() }),
      project: () => ({}), // No trusted content declaration at this request seam.
    });
    expect(result).not.toHaveProperty("retention");
  });

  it("refuses a 304 for a different revision even with no response body", async () => {
    const candidate = headers();
    candidate.set("X-NoQuitLingo-Content-Revision", "c".repeat(64));
    await expect(
      fetchConditionalCacheJson({
        signal: new AbortController().signal,
        validators: {
          etag,
          retention: readContentRetention(headers(), { key }),
        },
        request: async () =>
          new Response(null, { status: 304, headers: candidate }),
        project: () => ({ revision }),
        content: { key, revisionOf: (data) => data.revision },
      }),
    ).rejects.toMatchObject({ code: "invalid-response" });
  });

  it("restores approved content after a year without refreshing or inventing validation time", async () => {
    const scope = createCacheScope("https://backend.test", "alice");
    const storage = createMemoryCacheStorage();
    const fetch = vi.fn<CacheResource<{ revision: string }>["fetch"]>();
    const resource: CacheResource<{ revision: string }> = {
      domain: "reading-core",
      id: source,
      representation: "retained-test-v1",
      fetch,
      validate: (value): value is { revision: string } =>
        !!value &&
        typeof value === "object" &&
        (value as { revision?: unknown }).revision === revision,
    };
    const payload = JSON.stringify({ revision });
    const entry: CacheEntry = {
      schema: 1,
      scope,
      key: createCacheKey(resource),
      domain: resource.domain,
      representation: resource.representation,
      payload,
      bytes: utf8ByteLength(payload),
      validatedAt: 1000,
      accessedAt: 1000,
      retainUntil: 1000,
      etag,
      retention: readContentRetention(headers(), { key }),
    };
    expect(
      (await storage.commit(entry, 0, CLIENT_CACHE_LIMITS, 1000)).status,
    ).toBe("stored");
    const cache = new ClientReadCache(storage, { now: () => 365 * 86400000 });
    cache.setScope(scope);
    try {
      await cache.refresh(["reading-core"]);
      const result = await cache.read(resource, { cacheOnly: true });
      expect(result).toMatchObject({
        data: { revision },
        updatedAt: 1000,
        source: "disk",
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(
        (await storage.commit(entry, 0, CLIENT_CACHE_LIMITS, 1000)).status,
      ).toBe("obsolete");
      await cache.invalidate(["reading-core"]);
      await expect(
        cache.read(resource, { cacheOnly: true }),
      ).rejects.toMatchObject({ code: "unavailable" });
    } finally {
      cache.dispose();
    }
  });

  it.each(["not-modified", "modified"] as const)(
    "keeps a fresh refresh stale through offline failure until %s validation commits",
    async (status) => {
      const scope = createCacheScope("https://backend.test", "alice");
      const storage = createMemoryCacheStorage();
      let now = 1000;
      const retention = readContentRetention(headers(), { key })!;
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
        id: source,
        representation: "refresh-test-v1",
        fetch,
        validate: (value): value is { revision: string } =>
          !!value &&
          typeof value === "object" &&
          (value as { revision?: unknown }).revision === revision,
      };
      const cache = new ClientReadCache(storage, { now: () => now });
      cache.setScope(scope);
      const signal = new AbortController().signal;
      try {
        await cache.prefetch(resource, { signal });
        const original = await storage.read(
          scope,
          createCacheKey(resource),
          now,
        );
        expect(await cache.read(resource)).toMatchObject({
          stale: false,
          updatedAt: 1000,
        });
        now = 2000;
        await cache.refresh([resource.domain]);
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
});
