import { beforeEach, describe, expect, it, vi } from "vitest";

const createAudioPlayerMock = vi.hoisted(() => vi.fn());
const isMedia3AudioAvailableMock = vi.hoisted(() => vi.fn(() => false));
const startMedia3AudioMock = vi.hoisted(() => vi.fn());
const startMedia3PcmTapMock = vi.hoisted(() => vi.fn());

vi.mock("expo-audio", () => ({
  createAudioPlayer: createAudioPlayerMock,
}));

vi.mock("expo-modules-core", () => ({
  CodedError: class CodedError extends Error {},
  EventEmitter: class EventEmitter {},
  NativeModule: class NativeModule {},
  UnavailabilityError: class UnavailabilityError extends Error {},
  requireNativeModule: () => ({}),
  requireOptionalNativeModule: () => null,
}));

vi.mock("../features/podcast/media3Audio", () => ({
  isMedia3AudioAvailable: isMedia3AudioAvailableMock,
  startMedia3Audio: startMedia3AudioMock,
  startMedia3PcmTap: startMedia3PcmTapMock,
}));

import {
  ExpoAudioPodcastBackend,
  Media3PodcastBackend,
  getExpoAudioPodcastBackendCapabilities,
  getMedia3PodcastBackendCapabilities,
  resolvePodcastPlaybackBackendId,
} from "./podcastPlaybackBackend";
import { createPodcastResumeDurationProbe } from "./podcastResumePosition";

function createMockEpisode(overrides: Record<string, unknown> = {}) {
  return {
    audio_url: "https://cdn.example.test/episode.mp3",
    duration_seconds: 60,
    guid: "episode-guid",
    id: 42,
    is_finished: false,
    position_seconds: 0,
    title: "Backend Episode",
    transcript_status: "not_started",
    ...overrides,
  } as any;
}

function createMockPlayer(overrides: Record<string, any> = {}) {
  const subscription = { remove: vi.fn() };
  return {
    addListener: vi.fn(
      (
        _eventName: string,
        _listener: (status: Record<string, unknown>) => void,
      ) => subscription,
    ),
    clearLockScreenControls: vi.fn(),
    currentStatus: {
      currentTime: 0,
      duration: 60,
      isLoaded: true,
    },
    currentTime: 0,
    duration: 60,
    pause: vi.fn(),
    play: vi.fn(),
    remove: vi.fn(),
    seekTo: vi.fn().mockResolvedValue(undefined),
    setPlaybackRate: vi.fn(),
    shouldCorrectPitch: false,
    updateLockScreenMetadata: vi.fn(),
    ...overrides,
    subscription,
  };
}

function createMedia3Session() {
  return {
    appendQueue: vi.fn(),
    getStats: vi.fn(() => null),
    getActualPlayingSnapshot: vi.fn(() => ({
      epoch: "run-a",
      sampledAtMs: 5_000,
      actualPlayingMs: 2_000,
    })),
    pause: vi.fn(),
    remove: vi.fn(),
    resume: vi.fn(),
    seek: vi.fn(),
    setPcmEnabled: vi.fn(),
    setPlaybackRate: vi.fn(),
    updateCurrentMetadata: vi
      .fn()
      .mockResolvedValue({ updated: true, reason: "updated" }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  isMedia3AudioAvailableMock.mockReturnValue(false);
  startMedia3AudioMock.mockResolvedValue(null);
  startMedia3PcmTapMock.mockResolvedValue(null);
});

describe("podcast playback backend selection", () => {
  it("uses expo-audio outside Android even when Media3 is available", () => {
    expect(
      resolvePodcastPlaybackBackendId({
        isMedia3Available: () => true,
        platformOS: "ios",
      }),
    ).toBe("expo-audio");
  });

  it("falls back to expo-audio on Android when Media3 is unavailable", () => {
    expect(
      resolvePodcastPlaybackBackendId({
        isMedia3Available: () => false,
        platformOS: "android",
      }),
    ).toBe("expo-audio");
  });

  it("uses Media3 on Android when the native module is available", () => {
    expect(
      resolvePodcastPlaybackBackendId({
        isMedia3Available: () => true,
        platformOS: "android",
      }),
    ).toBe("media3");
  });
});

describe("podcast playback backend capabilities", () => {
  it("does not expose Android expo-audio visualizer samples as Live CC PCM", () => {
    expect(getExpoAudioPodcastBackendCapabilities("android")).toEqual(
      expect.objectContaining({
        liveCaptionSource: "none",
        nativeQueue: false,
        podcastLiveCaptionSource: null,
        remoteCache: false,
        supportsLockScreenMetadataUpdates: true,
        supportsRemotePlaybackCache: false,
      }),
    );
  });

  it("keeps iOS Live CC on the expo-audio sample path", () => {
    expect(getExpoAudioPodcastBackendCapabilities("ios")).toEqual(
      expect.objectContaining({
        backgroundPlayback: false,
        liveCaptionSource: "playback-sample-stream",
        lockScreenControls: true,
        podcastLiveCaptionSource: "expo-audio-sample",
        supportsLockScreenMetadataUpdates: true,
      }),
    );
  });

  it("advertises Media3 Android playback capabilities", () => {
    expect(getMedia3PodcastBackendCapabilities()).toEqual(
      expect.objectContaining({
        durableNativeProgress: true,
        liveCaptionSource: "decoded-playback-pcm",
        lockScreenControls: true,
        nativeAutoNext: true,
        nativeQueue: true,
        podcastLiveCaptionSource: "media3-pcm-tap",
        remoteCache: true,
        supportsLockScreenMetadataUpdates: true,
        supportsNativeQueue: true,
        supportsRemotePlaybackCache: true,
      }),
    );
  });
});

describe("ExpoAudioPodcastBackend", () => {
  it("reads native elapsed time afresh without reusing buffered status or media position", async () => {
    const player = createMockPlayer();
    let snapshot = {
      epoch: "run-a",
      sampledAtMs: 5_000,
      actualPlayingMs: 2_000,
    };
    Object.defineProperty(player, "currentStatus", {
      get: () => ({ actualPlayingSnapshot: snapshot, isLoaded: true }),
    });
    createAudioPlayerMock.mockReturnValue(player);
    const onStatus = vi.fn();
    const handle = await new ExpoAudioPodcastBackend().start({
      episode: createMockEpisode(),
      onStatus,
      playbackRate: 2,
      startPositionSeconds: 0,
      uri: "https://cdn.example.test/episode.mp3",
    });
    const statusListener = player.addListener.mock.calls[0]![1];
    statusListener({ isLoaded: false, actualPlayingSnapshot: snapshot });
    expect(onStatus.mock.lastCall?.[0].actualPlayingSnapshot).toEqual(snapshot);
    snapshot = { ...snapshot, sampledAtMs: 65_000, actualPlayingMs: 32_000 };
    expect(handle.getActualPlayingSnapshot?.()).toEqual(snapshot);
    handle.remove();
    expect(handle.getActualPlayingSnapshot?.()).toBeNull();
  });

  it("waits for the downloaded file's duration before starting a completed Expo replay", async () => {
    const player = createMockPlayer({ isLoaded: false, duration: 0 });
    createAudioPlayerMock.mockReturnValue(player);
    const onStatus = vi.fn();
    const start = new ExpoAudioPodcastBackend().start({
      episode: createMockEpisode({ is_finished: true, position_seconds: 24 }),
      completedDownloadResume: {
        positionSeconds: 24,
        durationProbe: createPodcastResumeDurationProbe(),
        shouldAutoplay: () => true,
      },
      onStatus,
      playbackRate: 1,
      startPositionSeconds: 24,
      uri: "file:///downloads/episode.mp3",
    });
    expect(player.play).not.toHaveBeenCalled();
    expect(player.seekTo).not.toHaveBeenCalled();
    const emit = player.addListener.mock.calls[0]![1];
    emit({ isLoaded: true, duration: 24, currentTime: 0, playing: false });
    expect(onStatus).not.toHaveBeenCalled();

    expect((await start).initialPositionSeconds).toBe(0);
    emit({ isLoaded: true, duration: 24, currentTime: 1, playing: true });
    expect(onStatus.mock.lastCall?.[0].currentTime).toBe(1);
    expect(player.seekTo).not.toHaveBeenCalled();
    expect(player.play).toHaveBeenCalledOnce();
  });

  it("starts expo-audio playback and normalizes status events", async () => {
    const player = createMockPlayer();
    createAudioPlayerMock.mockReturnValue(player);
    const onStatus = vi.fn();
    const backend = new ExpoAudioPodcastBackend();

    const handle = await backend.start({
      episode: createMockEpisode(),
      onStatus,
      playbackRate: 1.5,
      startPositionSeconds: 12,
      uri: "https://cdn.example.test/episode.mp3",
    });

    expect(createAudioPlayerMock).toHaveBeenCalledWith(
      { uri: "https://cdn.example.test/episode.mp3" },
      { updateInterval: 500, enableRecentAudioWithSampling: true },
    );
    expect(player.shouldCorrectPitch).toBe(true);
    expect(player.setPlaybackRate).toHaveBeenCalledWith(1.5, "medium");
    expect(player.seekTo).toHaveBeenCalledWith(12);
    expect(player.play).toHaveBeenCalledOnce();

    const statusListener = player.addListener.mock.calls[0]?.[1];
    statusListener?.({
      currentTime: 7.25,
      didJustFinish: false,
      duration: 60,
      isBuffering: false,
      isLoaded: true,
      playing: true,
    });

    expect(onStatus).toHaveBeenCalledWith({
      backendId: "expo-audio",
      currentTime: 7.25,
      didJustFinish: false,
      duration: 60,
      durationMillis: 60_000,
      isBuffering: false,
      isLoaded: true,
      playing: true,
      positionMillis: 7_250,
    });

    handle.pause();
    handle.resume();
    await handle.seek(20);
    handle.setPlaybackRate(1.25);
    handle.remove();

    expect(player.pause).toHaveBeenCalledOnce();
    expect(player.play).toHaveBeenCalledTimes(2);
    expect(player.seekTo).toHaveBeenLastCalledWith(20);
    expect(player.setPlaybackRate).toHaveBeenLastCalledWith(1.25, "medium");
    expect(player.subscription.remove).toHaveBeenCalledOnce();
    expect(player.remove).toHaveBeenCalledOnce();
  });
});

describe("Media3PodcastBackend", () => {
  it("uses the receipt-fenced native session reader", async () => {
    const session = createMedia3Session();
    startMedia3AudioMock.mockResolvedValue(session);
    const handle = await new Media3PodcastBackend().start({
      episode: createMockEpisode(),
      onStatus: vi.fn(),
      playbackRate: 1,
      startPositionSeconds: 0,
      uri: "https://cdn.example.test/episode.mp3",
    });
    expect(handle?.getActualPlayingSnapshot?.()).toEqual({
      epoch: "run-a",
      sampledAtMs: 5_000,
      actualPlayingMs: 2_000,
    });
  });

  it("starts Media3 playback and normalizes status events", async () => {
    const session = createMedia3Session();
    startMedia3AudioMock.mockResolvedValue(session);
    const onStatus = vi.fn();
    const onEvent = vi.fn();
    const backend = new Media3PodcastBackend();

    const handle = await backend.start({
      episode: createMockEpisode({
        feed_title: "Feed Title",
        image_url: "https://cdn.example.test/art.jpg",
      }),
      onEvent,
      onStatus,
      playbackRate: 1.25,
      startPositionSeconds: 5,
      uri: "https://cdn.example.test/media3.mp3",
    });

    expect(startMedia3AudioMock).toHaveBeenCalledWith(
      expect.objectContaining({
        artist: "Feed Title",
        artworkUrl: "https://cdn.example.test/art.jpg",
        durationSeconds: 60,
        emitPcm: false,
        isPlaying: true,
        playbackRate: 1.25,
        startPositionSeconds: 5,
        title: "Backend Episode",
        uri: "https://cdn.example.test/media3.mp3",
      }),
      expect.objectContaining({
        onEvent: expect.any(Function),
        onStatus: expect.any(Function),
      }),
    );

    const listeners = startMedia3AudioMock.mock.calls[0]?.[1];
    listeners.onEvent({ timestampMs: 1, type: "cache_enabled" });
    listeners.onStatus({
      currentTime: 14.5,
      didJustFinish: false,
      duration: 90,
      durationMillis: 90_000,
      isBuffering: false,
      isLoaded: true,
      playbackState: 3,
      playing: true,
      positionMillis: 14_500,
      reason: "ready",
      sourceGeneration: 4,
    });

    expect(onEvent).toHaveBeenCalledWith({
      timestampMs: 1,
      type: "cache_enabled",
    });
    expect(onStatus).toHaveBeenCalledWith({
      backendId: "media3",
      currentTime: 14.5,
      didJustFinish: false,
      duration: 90,
      durationMillis: 90_000,
      isBuffering: false,
      isLoaded: true,
      playbackState: 3,
      playing: true,
      positionMillis: 14_500,
      reason: "ready",
      sourceGeneration: 4,
    });

    handle.pause();
    handle.resume();
    await handle.seek(25);
    handle.setPlaybackRate(1.75);
    await handle.updateCurrentMetadata?.({
      episodeId: "42",
      title: "Updated title",
    });
    handle.remove();

    expect(session.pause).toHaveBeenCalledOnce();
    expect(session.resume).toHaveBeenCalledOnce();
    expect(session.seek).toHaveBeenCalledWith(25);
    expect(session.setPlaybackRate).toHaveBeenCalledWith(1.75);
    expect(session.updateCurrentMetadata).toHaveBeenCalledWith({
      episodeId: "42",
      title: "Updated title",
    });
    expect(session.remove).toHaveBeenCalledOnce();
  });

  it("appends Media3 queue items without restarting playback", async () => {
    const session = createMedia3Session();
    session.appendQueue.mockResolvedValue({
      appended: true,
      mediaItemCount: 3,
    });
    startMedia3AudioMock.mockResolvedValue(session);
    const backend = new Media3PodcastBackend();

    const handle = await backend.start({
      episode: createMockEpisode(),
      onStatus: vi.fn(),
      playbackRate: 1,
      startPositionSeconds: 0,
      uri: "https://cdn.example.test/media3.mp3",
    });

    const result = await handle?.appendQueue?.([
      {
        episode: createMockEpisode({
          feed_title: "Next Feed",
          id: 43,
          image_url: "https://cdn.example.test/next.jpg",
          title: "Next Episode",
        }),
        uri: "https://cdn.example.test/next.mp3",
      },
    ]);

    expect(result).toEqual({ appended: true, mediaItemCount: 3 });
    expect(session.appendQueue).toHaveBeenCalledWith([
      expect.objectContaining({
        artist: "Next Feed",
        artworkUrl: "https://cdn.example.test/next.jpg",
        durationSeconds: 60,
        episodeId: "43",
        title: "Next Episode",
        uri: "https://cdn.example.test/next.mp3",
      }),
    ]);
    expect(startMedia3AudioMock).toHaveBeenCalledTimes(1);
  });

  it("returns the native Media3 append failure result", async () => {
    const session = createMedia3Session();
    session.appendQueue.mockResolvedValue({
      appended: false,
      reason: "service_missing",
    });
    startMedia3AudioMock.mockResolvedValue(session);
    const backend = new Media3PodcastBackend();

    const handle = await backend.start({
      episode: createMockEpisode(),
      onStatus: vi.fn(),
      playbackRate: 1,
      startPositionSeconds: 0,
      uri: "https://cdn.example.test/media3.mp3",
    });

    await expect(
      handle?.appendQueue?.([
        {
          episode: createMockEpisode({ id: 43 }),
          uri: "https://cdn.example.test/next.mp3",
        },
      ]),
    ).resolves.toEqual({ appended: false, reason: "service_missing" });
  });
});
