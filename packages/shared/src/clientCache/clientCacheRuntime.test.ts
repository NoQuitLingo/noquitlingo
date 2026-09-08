import { expect, it, vi } from "vitest";
import { createClientCacheRuntime } from "./clientCacheRuntime";
import { createMemoryCacheStorage } from "./memoryStorage";
import type { CacheInvalidation } from "./types";
import type { MediaStorage } from "./media/types";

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
