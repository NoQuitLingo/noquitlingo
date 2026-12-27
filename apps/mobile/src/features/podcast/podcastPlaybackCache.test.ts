import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  bind: vi.fn<(scope: string | null) => string>(),
  clear: vi.fn(),
  read: vi.fn(),
  androidBind: vi.fn(),
  isCurrent: (): boolean => true,
  hasBridge: true,
}));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("@noquitlingo/api", () => ({
  authService: { captureRuntimeGuard: () => mocks.isCurrent },
}));
vi.mock("./media3Audio", () => ({
  bindMedia3PlaybackCacheOwner: mocks.androidBind,
}));
vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: (name: string) =>
    name === "ExpoAudio" && mocks.hasBridge
      ? {
          bindPodcastPlaybackCacheOwner: mocks.bind,
          getPodcastPlaybackCacheInfo: mocks.read,
          clearPodcastPlaybackCache: mocks.clear,
        }
      : null,
}));

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  mocks.isCurrent = () => true;
  mocks.hasBridge = true;
});

describe("iOS Podcast Playback Cache bridge", () => {
  it("requires a current owner and attaches the cache only to remote Podcast sources", async () => {
    const { bindPodcastPlaybackCacheOwner, getIosPodcastCacheSource } =
      await import("./podcastPlaybackCache");
    const runtime = { active: true };
    mocks.isCurrent = () => runtime.active;
    mocks.bind.mockReturnValueOnce("lease-1").mockReturnValueOnce("lease-2");
    expect(getIosPodcastCacheSource("backend/A", 42, "direct")).toBeUndefined();

    bindPodcastPlaybackCacheOwner("backend/A");
    bindPodcastPlaybackCacheOwner("backend/A");
    expect(mocks.bind).toHaveBeenCalledTimes(1);
    expect(getIosPodcastCacheSource("backend/A", 42, "proxy")).toEqual({
      episodeId: "42",
      ownerGeneration: "lease-1",
      proxy: true,
    });
    expect(
      getIosPodcastCacheSource("backend/A", 42, undefined),
    ).toBeUndefined();
    expect(getIosPodcastCacheSource("backend/B", 42, "direct")).toBeUndefined();

    runtime.active = false;
    expect(getIosPodcastCacheSource("backend/A", 42, "direct")).toBeUndefined();
    mocks.isCurrent = () => true;
    bindPodcastPlaybackCacheOwner("backend/A");
    expect(getIosPodcastCacheSource("backend/A", 42, "direct")).toEqual({
      episodeId: "42",
      ownerGeneration: "lease-2",
      proxy: false,
    });
    bindPodcastPlaybackCacheOwner(null);
    expect(getIosPodcastCacheSource("backend/A", 42, "direct")).toBeUndefined();
  });

  it("leaves playback uncached on an older iOS build without the bridge", async () => {
    mocks.hasBridge = false;
    const {
      bindPodcastPlaybackCacheOwner,
      getIosPodcastCacheSource,
      getPodcastPlaybackCacheInfo,
      supportsIosPodcastPlaybackCache,
    } = await import("./podcastPlaybackCache");

    bindPodcastPlaybackCacheOwner("backend/A");
    expect(supportsIosPodcastPlaybackCache()).toBe(false);
    expect(getIosPodcastCacheSource("backend/A", 42, "direct")).toBeUndefined();
    await expect(getPodcastPlaybackCacheInfo()).resolves.toMatchObject({
      available: false,
    });
  });

  it("reads size and clears through Expo Audio on iPhone", async () => {
    const {
      clearPodcastPlaybackCache,
      getPodcastPlaybackCacheInfo,
      supportsIosPodcastPlaybackCache,
    } = await import("./podcastPlaybackCache");
    const info = { available: true, sizeBytes: 128, maxSizeBytes: 536_870_912 };
    const cleared = { ...info, sizeBytes: 0, cleared: true };
    mocks.read.mockResolvedValue(info);
    mocks.clear.mockResolvedValue(cleared);
    expect(supportsIosPodcastPlaybackCache()).toBe(true);
    await expect(getPodcastPlaybackCacheInfo()).resolves.toEqual(info);
    await expect(clearPodcastPlaybackCache()).resolves.toEqual(cleared);
  });
});
