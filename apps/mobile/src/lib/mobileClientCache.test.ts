import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryCacheStorage } from "@lumoralingo/shared/client-cache";

// Transform the real owner graph during collection. Each case still resets its
// module lifetime; the deadline measures native admission, not cold TS transforms.
import "./mobileClientCache";

const mocks = vi.hoisted(() => ({ open: vi.fn(), mediaOpen: vi.fn() }));
vi.mock("./mobileCacheDatabase", () => ({
  createMobileCacheDatabase: mocks.open,
}));
vi.mock("./mobileMediaStorage", () => ({
  createMobileMediaStorage: mocks.mediaOpen,
}));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("shared native cache storage owner", () => {
  it("prepares native drivers before admission without blocking bootstrap on native availability", async () => {
    vi.resetModules();
    let release!: (
      storage: ReturnType<typeof createMemoryCacheStorage>,
    ) => void;
    mocks.open.mockReset().mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    mocks.mediaOpen
      .mockReset()
      .mockRejectedValue(new Error("old native shell"));
    const module = await import("./mobileClientCache");
    const cache = module.getMobileClientCache();
    expect(cache.getScope()).toBeNull();
    expect(mocks.open).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(mocks.mediaOpen).toHaveBeenCalledTimes(1));
    release(createMemoryCacheStorage());
    await module.openMobileCacheStorage();
    expect(module.getMobileClientCache()).toBe(cache);
    expect(mocks.open).toHaveBeenCalledTimes(1);
    cache.dispose();
  });

  it("shares one open and notifies embedded peers only after durable clearing", async () => {
    vi.resetModules();
    const disk = createMemoryCacheStorage();
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(disk, "invalidate").mockImplementation(async () => {
      await barrier;
    });
    mocks.open.mockReset().mockResolvedValue(disk);
    const module = await import("./mobileClientCache");
    const listener = vi.fn();
    const unsubscribe = module.subscribeMobileCacheStorage(listener);
    const [first, second] = await Promise.all([
      module.openMobileCacheStorage(),
      module.openMobileCacheStorage(),
    ]);
    expect(first).toBe(second);
    expect(mocks.open).toHaveBeenCalledTimes(1);
    const clear = first.invalidate("native-account", ["visual-content"]);
    expect(listener).not.toHaveBeenCalled();
    release();
    await clear;
    expect(listener).toHaveBeenCalledWith({
      scope: "native-account",
      domains: ["visual-content"],
      reason: undefined,
    });
    unsubscribe();
  });

  it("keeps the bounded open retry when both native and embedded readers encounter an unavailable module", async () => {
    vi.resetModules();
    vi.useFakeTimers();
    mocks.open
      .mockReset()
      .mockRejectedValueOnce(new Error("module unavailable"))
      .mockResolvedValue(createMemoryCacheStorage());
    const module = await import("./mobileClientCache");
    await expect(module.openMobileCacheStorage()).rejects.toThrow();
    await expect(module.openMobileCacheStorage()).rejects.toThrow();
    expect(mocks.open).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(module.openMobileCacheStorage()).resolves.toBeDefined();
    expect(mocks.open).toHaveBeenCalledTimes(2);
  });
});
