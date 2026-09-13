import { describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "./clientReadCache";
import { createMemoryCacheStorage } from "./memoryStorage";
import { createCacheKey } from "./identity";
import type { CacheFetchResult, CacheResource } from "./types";

type Data = { ids: string[] };
function resource(
  index: number,
  revision?: number,
  ids = [`page-${index}`],
): CacheResource<Data> {
  return {
    domain: "navigation",
    representation: "shelf-v1",
    id: "reading",
    parameters: { locale: "zh-CN", size: 36, filter: null },
    page: { index, ...(revision ? { revision } : {}) },
    validate: (value): value is Data =>
      Boolean(value && Array.isArray((value as Data).ids)),
    fetch: vi.fn<CacheResource<Data>["fetch"]>(async () => ({
      status: "modified",
      data: { ids },
    })),
  };
}
function setup() {
  const storage = createMemoryCacheStorage();
  const cache = new ClientReadCache(storage);
  cache.setScope("account-a");
  return { storage, cache };
}

describe("finite cache pagination", () => {
  it("discards a changed middle-page family and fences delayed disk tails, while allowing online continuation", async () => {
    const { cache, storage } = setup();
    await cache.read(resource(0));
    await cache.read(resource(1, 1));
    await cache.read(resource(2, 1));
    const changed = await cache.read(resource(1, 1, ["different middle"]), {
      force: true,
    });
    expect(changed).toMatchObject({
      source: "network",
      data: { ids: ["different middle"] },
    });
    expect(changed.pageRevision).toBeUndefined();
    expect((await storage.usage()).entries).toBe(0);
    await expect(cache.read(resource(2, 1))).rejects.toMatchObject({
      code: "obsolete",
    });
    expect((await cache.read(resource(2, changed.pageRevision))).source).toBe(
      "network",
    );
    expect((await storage.usage()).entries).toBe(0);
    expect((await cache.read(resource(0))).pageRevision).toBe(2);
    expect((await cache.read(resource(1, 2))).source).toBe("network");
  });

  it("restores only the first three pages and fetches subsequent pages online", async () => {
    const { cache, storage } = setup();
    const first = await cache.read(resource(0));
    expect(first.pageRevision).toBe(1);
    for (const index of [1, 2, 3, 4]) {
      const page = resource(index, first.pageRevision);
      await cache.read(page);
      const restored = await cache.read(page);
      expect(restored.source).toBe(index < 3 ? "disk" : "network");
      expect(page.fetch).toHaveBeenCalledTimes(index < 3 ? 1 : 2);
    }
    expect((await storage.usage()).entries).toBe(3);
    cache.dispose();
    const reopened = new ClientReadCache(storage);
    reopened.setScope("account-a");
    expect((await reopened.read(resource(0))).pageRevision).toBe(1);
    expect((await reopened.read(resource(2, 1))).source).toBe("disk");
  });

  it("reserves a changed head's revision before publication and atomically replaces the stored tail", async () => {
    const { cache, storage } = setup();
    await cache.read(resource(0));
    await cache.read(resource(1, 1));
    await cache.read(resource(2, 1));
    expect((await cache.read(resource(0), { force: true })).pageRevision).toBe(
      1,
    );
    expect((await storage.usage()).entries).toBe(3);
    const updated = await cache.read(resource(0, undefined, ["reordered"]), {
      force: true,
    });
    // The unchanged validation reserved (but did not use) revision 2.
    expect(updated.pageRevision).toBe(3);
    expect((await storage.usage()).entries).toBe(1);
    expect(
      (
        await storage.read(
          "account-a",
          createCacheKey(resource(1, 1)),
          Date.now(),
        )
      ).entry,
    ).toBeNull();
    const next = await cache.read(
      resource(1, updated.pageRevision, ["new tail"]),
    );
    expect(next.data.ids).toEqual(["new tail"]);
  });

  it("fences an old in-flight tail, including after a scope clear and recreated head", async () => {
    const { cache, storage } = setup();
    await cache.read(resource(0));
    let resolve!: (response: CacheFetchResult<Data>) => void;
    const tail = resource(1, 1);
    tail.fetch = vi.fn<CacheResource<Data>["fetch"]>(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const delayed = cache.read(tail);
    const rejected = expect(delayed).rejects.toMatchObject({
      code: "obsolete",
    });
    await vi.waitFor(() => expect(tail.fetch).toHaveBeenCalledOnce());
    await cache.read(resource(0, undefined, ["changed"]), { force: true });
    resolve({ status: "modified", data: { ids: ["old tail"] } });
    await rejected;
    expect((await storage.usage()).entries).toBe(1);
    await cache.invalidate();
    expect((await cache.read(resource(0))).pageRevision).toBe(3);
    await expect(cache.read(resource(1, 1))).rejects.toMatchObject({
      code: "obsolete",
    });
  });

  it("does not persist tail data without a validated first-page revision", async () => {
    const { cache, storage } = setup();
    const tail = resource(1);
    expect((await cache.read(tail)).source).toBe("network");
    expect((await cache.read(tail)).source).toBe("network");
    expect((await storage.usage()).entries).toBe(0);
  });

  it("includes pagination and all family parameters in identity and rejects invalid indices", () => {
    expect(createCacheKey(resource(1, 1))).not.toBe(
      createCacheKey(resource(1, 2)),
    );
    expect(createCacheKey(resource(0))).not.toBe(
      createCacheKey({ ...resource(0), parameters: { locale: "en-US" } }),
    );
    for (const page of [
      { index: -1 },
      { index: 1.5 },
      { index: 0, revision: 1 },
      { index: 1, revision: -1 },
    ])
      expect(() => createCacheKey({ ...resource(0), page })).toThrow(
        "Invalid cache page",
      );
  });
});
