import { afterEach, describe, expect, it, vi } from "vitest";

async function loadStreamModule({
  nativeModule,
  os = "android",
}: {
  nativeModule: unknown;
  os?: "android" | "ios";
}) {
  vi.resetModules();
  vi.doMock("react-native", () => ({
    Platform: { OS: os },
  }));
  vi.doMock("expo-modules-core", () => ({
    requireOptionalNativeModule: vi.fn(() => nativeModule),
  }));
  return import("./androidLiveCaptionPcmStream");
}

describe("android live caption PCM stream", () => {
  afterEach(() => {
    vi.doUnmock("react-native");
    vi.doUnmock("expo-modules-core");
    vi.resetModules();
  });

  it("is unavailable outside Android", async () => {
    const module = await loadStreamModule({ nativeModule: {}, os: "ios" });

    expect(module.isAndroidLiveCaptionPcmStreamAvailable()).toBe(false);
  });

  it("is available when the Android native module is linked", async () => {
    const module = await loadStreamModule({
      nativeModule: {
        isAvailable: vi.fn(() => true),
      },
    });

    expect(module.isAndroidLiveCaptionPcmStreamAvailable()).toBe(true);
  });

  it("normalizes native PCM events and stops native streaming on remove", async () => {
    let nativeListener: ((event: unknown) => void) | null = null;
    const nativeModule = {
      addListener: vi.fn((_eventName, listener) => {
        nativeListener = listener;
        return { remove: vi.fn() };
      }),
      isAvailable: vi.fn(() => true),
      pause: vi.fn(),
      resume: vi.fn(),
      seekTo: vi.fn(),
      setPlaybackRate: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    const module = await loadStreamModule({ nativeModule });
    const listener = vi.fn();

    const subscription = await module.startAndroidLiveCaptionPcmStream(
      {
        isPlaying: true,
        playbackRate: 1.25,
        startPositionSeconds: 12,
        uri: "file:///episode.mp3",
      },
      listener,
    );

    expect(nativeModule.start).toHaveBeenCalledWith({
      isPlaying: true,
      playbackRate: 1.25,
      startPositionSeconds: 12,
      uri: "file:///episode.mp3",
    });
    nativeListener?.({ frames: [0, 0.5, -0.5], sampleRate: 44100, timestamp: 12 });

    expect(listener).toHaveBeenCalledWith({
      channels: [{ frames: [0, 0.5, -0.5] }],
      sampleRate: 44100,
      timestamp: 12,
    });

    subscription?.pause?.();
    subscription?.resume?.();
    subscription?.seek?.(20);
    subscription?.setPlaybackRate?.(1.5);
    subscription?.remove();

    expect(nativeModule.pause).toHaveBeenCalledOnce();
    expect(nativeModule.resume).toHaveBeenCalledOnce();
    expect(nativeModule.seekTo).toHaveBeenCalledWith(20);
    expect(nativeModule.setPlaybackRate).toHaveBeenCalledWith(1.5);
    expect(nativeModule.stop).toHaveBeenCalledOnce();
  });
});
