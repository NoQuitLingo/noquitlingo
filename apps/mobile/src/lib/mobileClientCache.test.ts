import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryCacheStorage } from "@lumoralingo/shared/client-cache";

const mocks = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("./mobileCacheDatabase", () => ({
  createMobileCacheDatabase: mocks.open,
}));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("shared native cache storage owner", () => {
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
