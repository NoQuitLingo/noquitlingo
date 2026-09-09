import { expect, it, vi } from "vitest";
import { createClientCacheRuntime } from "./clientCacheRuntime";
import { createMemoryCacheStorage } from "./memoryStorage";
import type { CacheInvalidation } from "./types";
import type { MediaStorage } from "./media/types";
import { cacheDomainsForMutation } from "./mutationInvalidation";

function mediaStore(): MediaStorage {
  return {
    read: vi.fn(async () => ({ generation: 0, entry: null, file: null })),
    commit: vi.fn(async () => "stored" as const),
    revalidate: vi.fn(async () => "stored" as const),
    invalidate: vi.fn(async () => undefined),
    repair: vi.fn(async () => undefined),
    usage: vi.fn(async () => ({ entries: 0, bytes: 0 })),
  };
}

it.each(["scan", "jobs"])(
  "OCR %s invalidates results without withdrawing source images",
  async (operation) => {
    const covers = mediaStore();
    const pages = mediaStore();
    const json = createMemoryCacheStorage();
    const invalidate = vi.spyOn(json, "invalidate");
    const runtime = createClientCacheRuntime(json, covers, pages);
    runtime.cache.setScope("alice");
    await runtime.cache.invalidate(
      cacheDomainsForMutation({
        method: "POST",
        path: `/api/content/ocr/${operation}`,
      }),
    );
    expect(invalidate).toHaveBeenCalledWith("alice", ["ocr-result"], undefined);
    expect(pages.invalidate).not.toHaveBeenCalled();
    expect(covers.invalidate).not.toHaveBeenCalled();
    // Access denial is different from a normal OCR mutation.
    await runtime.cache.invalidateScope(
      "alice",
      ["ocr-result", "visual-content"],
      "forbidden",
    );
    expect(pages.invalidate).toHaveBeenCalledOnce();
    expect(covers.invalidate).toHaveBeenCalledOnce();
    runtime.dispose();
  },
);

it("includes the page-image owner in account retirement and failed cleanup, without clearing pages on progress", async () => {
  const covers = mediaStore();
  const pages = mediaStore();
  const json = createMemoryCacheStorage();
  const invalidateJson = vi.spyOn(json, "invalidate");
  const runtime = createClientCacheRuntime(json, covers, pages);
  runtime.cache.setScope("alice");
  expect(runtime.pageImages?.getScope()).toBe("alice");
  await runtime.cache.invalidate(["statistics", "user-state-preview"]);
  expect(pages.invalidate).not.toHaveBeenCalled();
  invalidateJson.mockClear();
  runtime.cache.setScope("bob");
  expect(runtime.pageImages?.getScope()).toBe("bob");
  vi.mocked(pages.invalidate).mockRejectedValueOnce(
    new Error("disk unavailable"),
  );
  expect(await runtime.cache.invalidateScope("alice")).toBe(false);
  expect(invalidateJson).not.toHaveBeenCalled();
  expect(covers.invalidate).toHaveBeenCalledWith("alice", undefined, undefined);
  expect(pages.invalidate).toHaveBeenCalledWith("alice", undefined, undefined);
  expect(await runtime.cache.invalidateScope("alice")).toBe(true);
  expect(invalidateJson).toHaveBeenCalledOnce();
  runtime.dispose();
  expect(runtime.pageImages?.getScope()).toBeNull();
});

it("shares account eligibility and clears inactive account files even without mounted images", async () => {
  const images = mediaStore();
  const runtime = createClientCacheRuntime(createMemoryCacheStorage(), images);
  runtime.cache.setScope("alice");
  expect(runtime.media.getScope()).toBe("alice");
  runtime.cache.setScope(null);
  expect(runtime.media.getScope()).toBeNull();
  runtime.cache.setScope("bob");
  expect(await runtime.cache.invalidateScope("alice")).toBe(true);
  expect(images.invalidate).toHaveBeenCalledWith("alice", undefined, undefined);
  expect(runtime.media.getScope()).toBe("bob");
  runtime.dispose();
});

it("keeps image caches when only learning progress/statistics change", async () => {
  const images = mediaStore();
  const runtime = createClientCacheRuntime(createMemoryCacheStorage(), images);
  runtime.cache.setScope("alice");
  await runtime.cache.invalidate([
    "statistics",
    "review-preview",
    "user-state-preview",
  ]);
  expect(images.invalidate).not.toHaveBeenCalled();
  runtime.dispose();
});

it("finishes media cleanup before JSON peers are notified, and never re-clears a peer event", async () => {
  const images = mediaStore();
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.mocked(images.invalidate).mockReturnValue(pending);
  const storage = createMemoryCacheStorage();
  const invalidate = vi.fn(storage.invalidate);
  let peer!: (change: CacheInvalidation) => void;
  const runtime = createClientCacheRuntime(
    {
      ...storage,
      invalidate,
      subscribe: (listener) => {
        peer = listener;
        return () => undefined;
      },
    },
    images,
  );
  runtime.cache.setScope("alice");
  const clearing = runtime.cache.invalidate(["navigation"]);
  await vi.waitFor(() => expect(images.invalidate).toHaveBeenCalledOnce());
  expect(invalidate).not.toHaveBeenCalled();
  finish();
  expect(await clearing).toBe(true);
  expect(invalidate).toHaveBeenCalledOnce();
  const changes: string[] = [];
  runtime.media.subscribe((change) => changes.push(change.kind));
  peer({ scope: "alice", domains: ["navigation"], reason: "forbidden" });
  expect(changes[0]).toBe("denied");
  expect(images.invalidate).toHaveBeenCalledOnce();
  expect(invalidate).toHaveBeenCalledOnce();
  runtime.dispose();
});

it("does not claim that all read cache was cleared when file deletion failed", async () => {
  const images = mediaStore();
  vi.mocked(images.invalidate).mockRejectedValue(
    new Error("private path failure"),
  );
  const runtime = createClientCacheRuntime(createMemoryCacheStorage(), images);
  runtime.cache.setScope("alice");
  expect(await runtime.cache.invalidate()).toBe(false);
  runtime.dispose();
});
