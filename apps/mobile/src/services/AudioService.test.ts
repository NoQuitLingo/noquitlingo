import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePodcastStore } from "@lumoralingo/store";
import { Audio } from "expo-av";
import { podcastApi } from "@lumoralingo/api";

vi.mock("expo-av", () => ({
  Audio: {
    setAudioModeAsync: vi.fn(),
    Sound: {
      createAsync: vi.fn(),
    },
  },
  InterruptionModeIOS: {
    DoNotMix: "DoNotMix",
  },
  InterruptionModeAndroid: {
    DoNotMix: "DoNotMix",
  },
}));

vi.mock("expo-file-system/legacy", () => ({
  getInfoAsync: vi.fn(),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(),
    setItem: vi.fn(),
  },
}));

vi.mock("react-native", () => ({
  InteractionManager: {
    runAfterInteractions: vi.fn((work: () => void) => {
      setTimeout(work, 0);
      return { cancel: vi.fn() };
    }),
  },
  Platform: {
    OS: "ios",
  },
}));

vi.mock("@lumoralingo/api", () => ({
  podcastApi: {
    session: {
      start: vi.fn(),
      update: vi.fn(),
      end: vi.fn(),
    },
    syncPosition: vi.fn(),
  },
}));

import { audioService } from "./AudioService";

describe("AudioService playback state", () => {
  const sound = {
    pauseAsync: vi.fn().mockResolvedValue(undefined),
    playAsync: vi.fn().mockResolvedValue(undefined),
    setRateAsync: vi.fn().mockResolvedValue(undefined),
    unloadAsync: vi.fn().mockResolvedValue(undefined),
    getStatusAsync: vi.fn().mockResolvedValue({
      isLoaded: true,
      positionMillis: 1200,
      durationMillis: 60000,
    }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    usePodcastStore.getState().reset();
    (audioService as any).sound = sound;
    (audioService as any).isLoaded = true;
    (audioService as any).sessionId = null;
    (audioService as any).lastUpdateTimestamp = 0;
    (audioService as any).playbackIntent = null;
    (audioService as any).audioCommandId = 0;
  });

  it("marks playback as paused immediately after pausing", async () => {
    usePodcastStore.getState().setIsPlaying(true);

    await audioService.pause();

    expect(usePodcastStore.getState().isPlaying).toBe(false);
  });

  it("keeps the UI paused while pauseAsync is still settling", async () => {
    let resolvePause: (() => void) | undefined;
    const delayedSound = {
      ...sound,
      pauseAsync: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolvePause = resolve;
          }),
      ),
      getStatusAsync: vi.fn().mockResolvedValue({
        isLoaded: true,
        isPlaying: false,
        positionMillis: 1200,
        durationMillis: 60000,
      }),
    };
    (audioService as any).sound = delayedSound;
    usePodcastStore.getState().setIsPlaying(true);

    const pausePromise = audioService.pause();

    expect(usePodcastStore.getState().isPlaying).toBe(false);

    await (audioService as any).onPlaybackStatusUpdate({
      isLoaded: true,
      isPlaying: true,
      isBuffering: false,
      positionMillis: 1200,
      durationMillis: 60000,
    });
    expect(usePodcastStore.getState().isPlaying).toBe(false);

    resolvePause?.();
    await pausePromise;
    expect(usePodcastStore.getState().isPlaying).toBe(false);
  });

  it("returns from pause before the native pause call settles", async () => {
    vi.useFakeTimers();
    try {
      let resolvePause: (() => void) | undefined;
      const delayedSound = {
        ...sound,
        pauseAsync: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              resolvePause = resolve;
            }),
        ),
      };
      (audioService as any).sound = delayedSound;
      usePodcastStore.getState().setIsPlaying(true);

      let pauseReturned = false;
      const pausePromise = audioService.pause().then(() => {
        pauseReturned = true;
      });
      await Promise.resolve();

      expect(usePodcastStore.getState().isPlaying).toBe(false);
      expect(pauseReturned).toBe(true);
      expect(delayedSound.pauseAsync).not.toHaveBeenCalled();

      await vi.runOnlyPendingTimersAsync();
      expect(delayedSound.pauseAsync).toHaveBeenCalledOnce();

      resolvePause?.();
      await pausePromise;
    } finally {
      vi.useRealTimers();
    }
  });

  it("delays pause position sync outside the immediate control tap path", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).sessionId = 123;
      (audioService as any).deviceId = "device-a";
      usePodcastStore.getState().setEpisode({
        id: 42,
        title: "Episode",
        audio_url: "https://example.com/audio.mp3",
      } as any);
      usePodcastStore.getState().setIsPlaying(true);

      await audioService.pause();
      await Promise.resolve();
      expect(podcastApi.syncPosition).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(0);
      expect(podcastApi.syncPosition).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(999);
      expect(podcastApi.syncPosition).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(podcastApi.syncPosition).toHaveBeenCalledWith(
        42,
        1.2,
        "device-a",
        "ios",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("logs sync failures without passing raw API error objects to console", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const apiError = { status: 422, message: "Validation failed" };
    vi.mocked(podcastApi.syncPosition).mockRejectedValue(apiError);
    (audioService as any).sessionId = 123;
    (audioService as any).deviceId = "device-a";
    usePodcastStore.getState().setEpisode({ id: 42 } as any);

    await (audioService as any).syncSession(1.2);

    expect(warn).toHaveBeenCalledWith(
      "[AudioService] Sync failed:",
      "Validation failed",
    );
    expect(warn).not.toHaveBeenCalledWith(
      "[AudioService] Sync failed:",
      apiError,
    );
    warn.mockRestore();
  });

  it("sets the episode immediately but defers native loading when playback starts", async () => {
    vi.useFakeTimers();
    try {
      let resolveCreate: (() => void) | undefined;
      const createAsync = vi.mocked(Audio.Sound.createAsync);
      createAsync.mockReturnValue(
        new Promise<any>((resolve) => {
          resolveCreate = () => resolve({ sound });
        }),
      );
      (audioService as any).sound = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Slow bridge episode",
        audio_url: "https://example.com/episode.mp3",
        duration_seconds: 60,
      } as any);

      expect(usePodcastStore.getState().currentEpisode?.id).toBe(42);
      expect(usePodcastStore.getState().isBuffering).toBe(true);
      expect(createAsync).not.toHaveBeenCalled();

      await vi.runOnlyPendingTimersAsync();
      expect(createAsync).toHaveBeenCalledOnce();

      resolveCreate?.();
      await playPromise;
    } finally {
      vi.useRealTimers();
    }
  });

  it("marks playback as playing immediately after resuming", async () => {
    usePodcastStore.getState().setIsPlaying(false);

    await audioService.resume();

    expect(usePodcastStore.getState().isPlaying).toBe(true);
  });

  it("applies playback rate to the loaded native sound", async () => {
    await (audioService as any).setRate(1.5);

    expect(usePodcastStore.getState().playbackRate).toBe(1.5);
    expect(sound.setRateAsync).toHaveBeenCalledWith(1.5, true);
  });

  it("starts new episodes with the selected playback rate", async () => {
    vi.useFakeTimers();
    try {
      const createAsync = vi.mocked(Audio.Sound.createAsync);
      createAsync.mockResolvedValue({ sound } as any);
      (audioService as any).sound = null;
      (audioService as any).isLoaded = false;
      usePodcastStore.getState().setRate(1.25);

      const playPromise = audioService.playEpisode({
        id: 43,
        title: "Fast episode",
        audio_url: "https://example.com/fast.mp3",
        duration_seconds: 60,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(createAsync).toHaveBeenCalledWith(
        { uri: "https://example.com/fast.mp3" },
        expect.objectContaining({
          rate: 1.25,
          shouldCorrectPitch: true,
        }),
        expect.any(Function),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not expose background buffering as a blocking loading state while audio is playing", async () => {
    usePodcastStore.getState().setIsPlaying(true);
    usePodcastStore.getState().setBuffering(false);

    await (audioService as any).onPlaybackStatusUpdate({
      isLoaded: true,
      isPlaying: true,
      isBuffering: true,
      positionMillis: 2000,
      durationMillis: 60000,
    });

    expect(usePodcastStore.getState().isPlaying).toBe(true);
    expect(usePodcastStore.getState().isBuffering).toBe(false);
  });
});
