import { afterEach, describe, expect, it, vi } from "vitest";
import { deferClientCacheStorage } from "./deferredStorage";
import { createMemoryCacheStorage } from "./memoryStorage";
import type { CacheInvalidation } from "./types";
afterEach(() => vi.useRealTimers());

describe("deferred cache storage recovery", () => {
  it("coalesces open attempts, backs off failures and retains subscriptions through recovery", async () => {
    vi.useFakeTimers();
    const memory = createMemoryCacheStorage();
    let emit!: (change: CacheInvalidation) => void;
    const remove = vi.fn();
    memory.subscribe = vi.fn((listener) => {
      emit = listener;
      return remove;
    });
    const open = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporarily unavailable"))
      .mockResolvedValue(memory);
    const storage = deferClientCacheStorage(open);
    const listener = vi.fn();
    const unsubscribe = storage.subscribe!(listener);
    await expect(storage.usage()).rejects.toThrow();
    await expect(storage.usage()).rejects.toThrow();
    expect(open).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(storage.usage()).resolves.toEqual({ entries: 0, bytes: 0 });
    expect(open).toHaveBeenCalledTimes(2);
    emit({
      scope: "peer-account",
      domains: ["navigation"],
      reason: "forbidden",
    });
    expect(listener).toHaveBeenCalledWith({
      scope: "peer-account",
      domains: ["navigation"],
      reason: "forbidden",
    });
    unsubscribe();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("does not install a subscription after its owner has already disposed", async () => {
    let resolve!: (value: ReturnType<typeof createMemoryCacheStorage>) => void;
    const storage = deferClientCacheStorage(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const unsubscribe = storage.subscribe!(vi.fn());
    unsubscribe();
    await Promise.resolve();
    const memory = createMemoryCacheStorage();
    memory.subscribe = vi.fn();
    resolve(memory);
    await storage.usage();
    expect(memory.subscribe).not.toHaveBeenCalled();
  });
});
