import { expect, it, vi } from "vitest";
import { ClientReadCache } from "./clientReadCache";
import { createMemoryCacheStorage } from "./memoryStorage";
import { createClientCacheControls } from "./controls";
import type { CacheDomain } from "./types";
import { CLIENT_CACHE_LIMITS } from "./policies";

const resource = (domain: CacheDomain, data: string) => ({
  domain,
  id: "fixture",
  representation: "v1",
  validate: (value: unknown): value is string => typeof value === "string",
  fetch: async () => ({ status: "modified" as const, data }),
});
function setup() {
  const storage = createMemoryCacheStorage();
  const cache = new ClientReadCache(storage);
  cache.setScope("alice");
  const images = {
    usage: vi.fn(() => {
      const completion = Promise.resolve({ bytes: 10, entries: 1 });
      return Object.assign(completion, { completion });
    }),
    invalidateScope: vi.fn(async () => true),
  };
  const pages = { ...images, invalidateScope: vi.fn(async () => false) };
  return {
    cache,
    storage,
    images,
    pages,
    controls: createClientCacheControls(cache, images, pages),
  };
}
it("reports only the active account's selected domain and both image owners", async () => {
  const { cache, controls } = setup();
  await cache.read(resource("navigation", "home"));
  await cache.read(resource("ocr-result", "ocr"));
  cache.setScope("bob");
  await cache.read(resource("navigation", "other account"));
  cache.setScope("alice");
  const { rows } = await controls.snapshot();
  expect(rows.find((row) => row.category === "navigation")?.usage).toEqual({
    entries: 1,
    bytes: 6,
  });
  expect(rows.find((row) => row.category === "ocr-result")?.usage).toEqual({
    entries: 1,
    bytes: 5,
  });
  expect(rows.filter((row) => row.category.endsWith("images"))).toHaveLength(2);
  expect(await cache.usage("alice", [])).toEqual({ entries: 0, bytes: 0 });
  controls.dispose();
  cache.dispose();
});
it("clears all disposable content and both image stores for the captured account", async () => {
  const { cache, controls, images, pages } = setup();
  pages.invalidateScope.mockResolvedValue(true);
  await cache.read(resource("navigation", "home"));
  cache.setScope("bob");
  await cache.read(resource("navigation", "other account"));
  cache.setScope("alice");

  expect(await controls.prepareClear("all")()).toBe(true);
  expect((await cache.usage("alice")).entries).toBe(0);
  expect((await cache.usage("bob")).entries).toBe(1);
  expect(images.invalidateScope).toHaveBeenCalledWith("alice");
  expect(pages.invalidateScope).toHaveBeenCalledWith("alice");
  controls.dispose();
  cache.dispose();
});

it("reports partial cleanup failure after attempting both image stores", async () => {
  const { cache, controls, images, pages } = setup();
  images.invalidateScope.mockResolvedValue(false);
  pages.invalidateScope.mockResolvedValue(true);
  expect(await controls.prepareClear("all")()).toBe(false);
  expect(images.invalidateScope).toHaveBeenCalledWith("alice");
  expect(pages.invalidateScope).toHaveBeenCalledWith("alice");
  controls.dispose();
  cache.dispose();
});

it("keeps other domains/accounts and distinguishes failed image cleanup from success", async () => {
  const { cache, controls, images } = setup();
  await cache.read(resource("navigation", "home"));
  await cache.read(resource("ocr-result", "ocr"));
  expect(await controls.prepareClear("ocr-result")()).toBe(true);
  expect((await cache.usage("alice", ["navigation"])).entries).toBe(1);
  expect((await cache.usage("alice", ["ocr-result"])).entries).toBe(0);
  expect(images.invalidateScope).not.toHaveBeenCalled();
  expect(await controls.prepareClear("cover-images")()).toBe(true);
  expect(images.invalidateScope).toHaveBeenCalledWith("alice");
  expect(await controls.prepareClear("page-images")()).toBe(false);
  controls.dispose();
  cache.dispose();
});
it.each(["scope-aba", "dispose"])(
  "retires a confirmation on %s before deletion",
  async (kind) => {
    const { cache, controls, images } = setup();
    const clear = controls.prepareClear("cover-images");
    if (kind === "scope-aba") {
      cache.setScope("bob");
      cache.setScope("alice");
    } else controls.dispose();
    expect(await clear()).toBe(false);
    expect(images.invalidateScope).not.toHaveBeenCalled();
    controls.dispose();
    cache.dispose();
  },
);
it("reports inaccessible storage as unknown, never as an empty successful cache", async () => {
  const { cache, controls, images } = setup();
  vi.spyOn(cache, "usage").mockRejectedValue(new Error("private path"));
  images.usage.mockRejectedValue(new Error("private path"));
  const snapshot = await controls.snapshot();
  expect(snapshot.rows.every((row) => row.usage === null)).toBe(true);
  expect(JSON.stringify(snapshot)).not.toContain("private");
  controls.dispose();
  cache.dispose();
});

it("bounds and coalesces diagnostics reads without making healthy domains unavailable", async () => {
  const { cache, controls, storage } = setup();
  let active = 0;
  let maximum = 0;
  const original = storage.usage;
  const usage = vi
    .spyOn(storage, "usage")
    .mockImplementation(async (...args) => {
      active++;
      maximum = Math.max(maximum, active);
      await Promise.resolve();
      try {
        return await original(...args);
      } finally {
        active--;
      }
    });
  const first = controls.snapshot();
  const second = controls.snapshot();
  expect(first).toBe(second);
  const { rows } = await first;
  expect(rows.every((row) => row.usage !== null)).toBe(true);
  expect(usage).toHaveBeenCalledTimes(
    Object.keys(CLIENT_CACHE_LIMITS.domains).length,
  );
  expect(maximum).toBeLessThanOrEqual(2);
  controls.dispose();
  cache.dispose();
});

it.each(["scope-aba", "dispose"])(
  "rejects an in-flight snapshot on %s and stops scheduling old-account reads",
  async (kind) => {
    const { cache, controls, images } = setup();
    const pending = Promise.withResolvers<{ bytes: number; entries: number }>();
    const usage = vi.spyOn(cache, "usage").mockReturnValue(pending.promise);
    const snapshot = controls.snapshot();
    const rejected = expect(snapshot).rejects.toMatchObject({
      code: "obsolete",
    });
    await Promise.resolve();
    expect(usage).toHaveBeenCalledTimes(2);
    if (kind === "scope-aba") {
      cache.setScope("bob");
      cache.setScope("alice");
    } else controls.dispose();
    pending.resolve({ bytes: 999, entries: 2 });
    await rejected;
    expect(usage).toHaveBeenCalledTimes(2);
    expect(images.usage).not.toHaveBeenCalled();
    controls.dispose();
    cache.dispose();
  },
);

it("does not reuse the old snapshot promise after a scope ABA", async () => {
  const { cache, controls } = setup();
  const pending = Promise.withResolvers<{ bytes: number; entries: number }>();
  const usage = vi.spyOn(cache, "usage").mockReturnValue(pending.promise);
  const first = controls.snapshot();
  const rejected = expect(first).rejects.toMatchObject({ code: "obsolete" });
  await Promise.resolve();
  cache.setScope("bob");
  cache.setScope("alice");
  usage.mockResolvedValue({ bytes: 0, entries: 0 });
  const second = controls.snapshot();
  expect(second).not.toBe(first);
  expect((await second).rows.every((row) => row.usage !== null)).toBe(true);
  pending.resolve({ bytes: 999, entries: 2 });
  await rejected;
  controls.dispose();
  cache.dispose();
});

it("consumes a confirmation once and returns false rather than exposing a storage error", async () => {
  const { cache, controls, images } = setup();
  images.invalidateScope.mockRejectedValue(new Error("private cache path"));
  const clear = controls.prepareClear("cover-images");
  expect(await clear()).toBe(false);
  expect(await clear()).toBe(false);
  expect(images.invalidateScope).toHaveBeenCalledTimes(1);
  controls.dispose();
  cache.dispose();
});

it("does not publish a successful clear into a replacement account runtime", async () => {
  const { cache, controls, images } = setup();
  const pending = Promise.withResolvers<boolean>();
  images.invalidateScope.mockReturnValue(pending.promise);
  const clearing = controls.prepareClear("cover-images")();
  expect(images.invalidateScope).toHaveBeenCalledWith("alice");
  cache.setScope("bob");
  cache.setScope("alice");
  pending.resolve(true);
  expect(await clearing).toBe(false);
  controls.dispose();
  cache.dispose();
});

it("does not coalesce a post-clear refresh with a pre-clear usage snapshot", async () => {
  const { cache, controls } = setup();
  const pending = Promise.withResolvers<{ bytes: number; entries: number }>();
  const usage = vi.spyOn(cache, "usage").mockReturnValue(pending.promise);
  const before = controls.snapshot();
  const rejected = expect(before).rejects.toMatchObject({ code: "obsolete" });
  await Promise.resolve();
  expect(await controls.prepareClear("cover-images")()).toBe(true);
  usage.mockResolvedValue({ bytes: 0, entries: 0 });
  const after = controls.snapshot();
  expect(after).not.toBe(before);
  expect(
    (await after).rows.find((row) => row.category === "navigation")?.usage,
  ).toEqual({ bytes: 0, entries: 0 });
  pending.resolve({ bytes: 999, entries: 2 });
  await rejected;
  controls.dispose();
  cache.dispose();
});
