import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  scope: '["https://api.example/tenant-a","account-a"]' as string | null,
  runtime: 0,
  nativeGeneration: 0,
}));
const native = vi.hoisted(() => ({
  isAvailable: vi.fn(() => true),
  bindCacheOwner: vi.fn(() => ++state.nativeGeneration),
  addListener: vi.fn(() => ({ remove: vi.fn() })),
  start: vi.fn(async (_options: Record<string, unknown>) => undefined),
  stop: vi.fn(async () => undefined),
  appendQueue: vi.fn(async () => ({ appended: true })),
  resume: vi.fn(),
  pause: vi.fn(),
}));

vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: () => native,
}));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("@lumoralingo/api", () => ({
  authService: {
    getSessionScope: () => state.scope,
    captureRuntimeGuard: () => {
      const generation = state.runtime;
      return () => generation === state.runtime;
    },
  },
}));
vi.mock("../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: vi.fn(),
}));

import { bindMedia3PlaybackCacheOwner, startMedia3Audio } from "./media3Audio";

const scopeA = '["https://api.example/tenant-a","account-a"]';
const scopeB = '["https://api.example/tenant-b","account-a"]';
const options = {
  episodeId: "42",
  uri: "https://cdn.example/42.mp3?media_token=first",
};

function switchOwner(scope: string | null) {
  state.runtime++;
  state.scope = scope;
  bindMedia3PlaybackCacheOwner(scope);
}

beforeEach(() => {
  native.start.mockReset().mockResolvedValue(undefined);
  switchOwner(scopeA);
  vi.clearAllMocks();
});

describe("Media3 authenticated cache owner bridge", () => {
  it("passes the full backend/basepath/account scope independently of signed URLs", async () => {
    await startMedia3Audio(options);
    const first = native.start.mock.calls[0]?.[0] as any;
    await startMedia3Audio({
      ...options,
      uri: "https://cdn.example/42.mp3?media_token=second",
    });
    const second = native.start.mock.calls[1]?.[0] as any;
    expect(first.cacheOwnerScope).toBe(scopeA);
    expect(second.cacheOwnerScope).toBe(scopeA);
    expect(second.cacheOwnerGeneration).toBe(first.cacheOwnerGeneration);
    expect(first.cacheOwnerGeneration).toBeGreaterThan(0);
    expect(first.cacheOwnerScope).not.toContain("media_token");
  });

  it("captures the native owner lease on queue append and retires old session commands", async () => {
    const first = await startMedia3Audio(options);
    const queue = [{ episodeId: "43", uri: "https://cdn.example/43.mp3" }];
    await first?.appendQueue(queue);
    expect(native.appendQueue).toHaveBeenCalledWith({
      queue,
      cacheOwnerScope: scopeA,
      cacheOwnerGeneration: state.nativeGeneration,
    });
    switchOwner(scopeB);
    await startMedia3Audio(options);
    native.appendQueue.mockClear();
    first?.resume();
    await first?.appendQueue(queue);
    await first?.remove();
    expect(native.resume).not.toHaveBeenCalled();
    expect(native.appendQueue).not.toHaveBeenCalled();
    expect(native.stop).not.toHaveBeenCalled();
  });

  it("rejects a late start across A to B to A without stopping the new player", async () => {
    let completeOld!: () => void;
    native.start.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          completeOld = resolve;
        }),
    );
    const oldStart = startMedia3Audio(options);
    const oldGeneration = state.nativeGeneration;
    switchOwner(scopeB);
    switchOwner(scopeA);
    const current = await startMedia3Audio(options);
    completeOld();
    expect(await oldStart).toBeNull();
    expect(current).not.toBeNull();
    expect(state.nativeGeneration).toBeGreaterThan(oldGeneration);
    expect(native.stop).not.toHaveBeenCalled();
  });

  it("does not reassign an explicit stale owner to the current account", async () => {
    switchOwner(scopeB);
    expect(
      await startMedia3Audio({ ...options, cacheOwnerScope: scopeA }),
    ).toBeNull();
    expect(native.start).not.toHaveBeenCalled();
    switchOwner(null);
    expect(
      await startMedia3Audio({ ...options, cacheOwnerScope: scopeA }),
    ).toBeNull();
    expect(native.start).not.toHaveBeenCalled();
  });

  it("does not let a replaced session cleanup stop a newer session in the same scope", async () => {
    const first = await startMedia3Audio(options);
    await startMedia3Audio({ ...options, episodeId: "43" });
    await first?.remove();
    expect(native.stop).not.toHaveBeenCalled();
  });
});
