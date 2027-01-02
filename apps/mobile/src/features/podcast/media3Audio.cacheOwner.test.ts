import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  scope: '["https://api.example/tenant-a","account-a"]' as string | null,
  runtime: 0,
  credentials: 0,
  nativeGeneration: 0,
}));
const native = vi.hoisted(() => ({
  isAvailable: vi.fn(() => true),
  bindCacheOwner: vi.fn(() => ++state.nativeGeneration),
  addListener: vi.fn((_event: string, _handler: (value: unknown) => void) => ({
    remove: vi.fn(),
  })),
  start: vi.fn(
    async (
      _options: Record<string, unknown>,
    ): Promise<void | { epoch: string; sourceGeneration: number }> => undefined,
  ),
  getActualPlayingSnapshot: vi.fn<() => unknown>(() => null),
  stop: vi.fn(async () => undefined),
  appendQueue: vi.fn(async () => ({ appended: true })),
  resume: vi.fn(),
  pause: vi.fn(),
  setPcmEnabled: vi.fn(),
}));

vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: () => native,
}));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("@noquitlingo/api", () => ({
  authService: {
    getSessionScope: () => state.scope,
    captureRuntimeGuard: () => {
      const generation = state.runtime;
      const credentials = state.credentials;
      return () =>
        generation === state.runtime && credentials === state.credentials;
    },
    captureLocalAdmissionGuard: () => {
      const generation = state.runtime;
      return () => generation === state.runtime;
    },
  },
}));
vi.mock("../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: vi.fn(),
}));

import {
  bindMedia3PlaybackCacheOwner,
  startMedia3Audio,
  startMedia3PcmTap,
} from "./media3Audio";
import { intensivePodcastSource } from "./podcastPlaybackCache";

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
  native.getActualPlayingSnapshot.mockReset().mockReturnValue(null);
  switchOwner(scopeA);
  vi.clearAllMocks();
});

describe("Media3 authenticated cache owner bridge", () => {
  it("gives Intensive streams the current native lease, never local files or another account", () => {
    const stream = () => intensivePodcastSource(options.uri, "42", scopeA);
    expect(stream()).toEqual({
      uri: options.uri,
      podcastEpisodeId: "42",
      podcastCacheGeneration: state.nativeGeneration,
    });
    const file = "file:///saved/42.mp3";
    expect(intensivePodcastSource(file, "42", scopeA)).toEqual({ uri: file });
    switchOwner(scopeB);
    expect(stream()).toEqual({ uri: options.uri });
  });

  it("pauses and removes CC without disabling recent playback history, and fences retired taps", async () => {
    await startMedia3Audio({ ...options, emitPcm: true });
    const listener = vi.fn();
    const tap = await startMedia3PcmTap(listener, { keepPcmEnabled: true });
    const emit = native.addListener.mock.calls
      .filter(([name]) => name === "onPcmChunk")
      .at(-1)![1];
    emit({ sequence: 1 });
    expect(listener).toHaveBeenCalledOnce();
    tap?.pause?.();
    emit({ sequence: 2 });
    expect(listener).toHaveBeenCalledOnce();
    tap?.resume?.();
    emit({ sequence: 3 });
    expect(listener).toHaveBeenCalledTimes(2);
    tap?.remove();
    expect(native.setPcmEnabled).not.toHaveBeenCalledWith(false);
    const oldTap = await startMedia3PcmTap(listener);
    await startMedia3Audio(options);
    native.setPcmEnabled.mockClear();
    oldTap?.pause?.();
    oldTap?.remove();
    expect(native.setPcmEnabled).not.toHaveBeenCalled();
  });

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

  it("does not let a replaced session cleanup stop or measure a newer session in the same scope", async () => {
    native.start.mockResolvedValue({ epoch: "first", sourceGeneration: 1 });
    const first = await startMedia3Audio(options);
    await startMedia3Audio({ ...options, episodeId: "43" });
    expect(first?.getActualPlayingSnapshot()).toBeNull();
    expect(native.getActualPlayingSnapshot).not.toHaveBeenCalled();
    await first?.remove();
    expect(native.stop).not.toHaveBeenCalled();
  });

  it("binds elapsed measurement to the accepted receipt, never the first queued event", async () => {
    let accept!: (receipt: { epoch: string; sourceGeneration: number }) => void;
    native.start.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accept = resolve;
        }),
    );
    const onStatus = vi.fn();
    const starting = startMedia3Audio(options, { onStatus });
    const emitStatus = native.addListener.mock.calls.find(
      ([name]) => name === "onPlaybackStatus",
    )![1];
    const old = { epoch: "old", sampledAtMs: 5_000, actualPlayingMs: 2_000 };
    emitStatus({ playing: true, actualPlayingSnapshot: old });
    expect(onStatus.mock.lastCall?.[0].actualPlayingSnapshot).toBeNull();
    accept({ epoch: "accepted", sourceGeneration: 2 });
    const session = (await starting)!;
    native.getActualPlayingSnapshot.mockReturnValue(old);
    expect(session.getActualPlayingSnapshot()).toBeNull();
    const current = { ...old, epoch: "accepted" };
    native.getActualPlayingSnapshot.mockReturnValue(current);
    expect(session.getActualPlayingSnapshot()).toEqual(current);
    switchOwner(scopeB);
    expect(session.getActualPlayingSnapshot()).toBeNull();
  });

  it("preserves only the local scalar across credential expiry, never commands or retired identity", async () => {
    native.start.mockResolvedValue({ epoch: "accepted", sourceGeneration: 1 });
    const session = (await startMedia3Audio(options))!;
    const snapshot = {
      epoch: "accepted",
      sampledAtMs: 500_000,
      actualPlayingMs: 300_000,
    };
    native.getActualPlayingSnapshot.mockReturnValue(snapshot);
    state.credentials++;
    expect(session.getActualPlayingSnapshot()).toEqual(snapshot);
    session.resume();
    expect(native.resume).not.toHaveBeenCalled();
    state.runtime++; // Actual local identity retirement, even with the same scope string.
    native.getActualPlayingSnapshot.mockClear();
    expect(session.getActualPlayingSnapshot()).toBeNull();
    expect(native.getActualPlayingSnapshot).not.toHaveBeenCalled();
  });

  it("keeps missing and failing measurement capabilities out of playback", async () => {
    const legacy = (await startMedia3Audio(options))!;
    expect(legacy.getActualPlayingSnapshot()).toBeNull();
    expect(native.getActualPlayingSnapshot).not.toHaveBeenCalled();
    native.start.mockResolvedValue({ epoch: "accepted", sourceGeneration: 1 });
    const current = (await startMedia3Audio(options))!;
    native.getActualPlayingSnapshot.mockImplementation(() => {
      throw new Error("unavailable");
    });
    expect(current.getActualPlayingSnapshot()).toBeNull();
    current.resume();
    expect(native.resume).toHaveBeenCalledOnce();
  });
});
