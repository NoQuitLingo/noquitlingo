import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useDownloadStore,
  usePodcastStore,
  useSettingsStore,
} from "@lumoralingo/store";
import { createAudioPlayer } from "expo-audio";
import { authService, podcastApi } from "@lumoralingo/api";
import { notifyContentProgressChanged } from "@lumoralingo/shared";
import { InteractionManager, Platform } from "react-native";
import {
  isMedia3AudioAvailable,
  startMedia3Audio,
  startMedia3PcmTap,
} from "../features/podcast/media3Audio";

vi.mock("expo-audio", () => ({
  createAudioPlayer: vi.fn(),
  setAudioModeAsync: vi.fn(),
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
  localStorageAdapter: {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
  podcastApi: {
    getEpisodesBatch: vi.fn(),
    session: {
      start: vi.fn(),
      update: vi.fn(),
      end: vi.fn(),
      startV2: vi.fn(),
      ingestV2: vi.fn(),
      endV2: vi.fn(),
      getCurrentList: vi.fn(),
      getCurrentListNext: vi.fn(),
    },
    syncPosition: vi.fn(),
  },
  authService: {
    authFetch: vi.fn(),
    getAccessToken: vi.fn(() => Promise.resolve(null)),
    getBaseUrl: vi.fn(() => "https://api.example.com"),
    isTokenExpired: vi.fn(() => Promise.resolve(false)),
    refreshAccessToken: vi.fn(() => Promise.resolve("access-token")),
  },
}));

vi.mock("@lumoralingo/shared", () => ({
  notifyContentProgressChanged: vi.fn(),
}));

vi.mock("../features/podcast/media3Audio", () => ({
  isMedia3AudioAvailable: vi.fn(() => false),
  startMedia3Audio: vi.fn(),
  startMedia3PcmTap: vi.fn(),
}));

import { audioService } from "./AudioService";

function createMockPlayer(overrides: Record<string, any> = {}) {
  const { currentStatus: currentStatusOverride, ...playerOverrides } = overrides;
  const currentStatus = {
    currentTime: 1.2,
    didJustFinish: false,
    duration: 60,
    isBuffering: false,
    isLoaded: true,
    playing: false,
    ...(currentStatusOverride || {}),
  };
  const player: Record<string, any> = {
    addListener: vi.fn(() => ({ remove: vi.fn() })),
    clearLockScreenControls: vi.fn(),
    currentTime: currentStatus.currentTime,
    duration: currentStatus.duration,
    isAudioSamplingSupported: true,
    shouldCorrectPitch: false,
    pause: vi.fn(() => {
      player.playing = false;
      player.currentStatus.playing = false;
    }),
    play: vi.fn(() => {
      player.playing = true;
      player.currentStatus.playing = true;
    }),
    playing: currentStatus.playing,
    remove: vi.fn(),
    seekTo: vi.fn().mockResolvedValue(undefined),
    setActiveForLockScreen: vi.fn(),
    setAudioSamplingEnabled: vi.fn(),
    setPlaybackRate: vi.fn(),
    updateLockScreenMetadata: vi.fn(),
    ...playerOverrides,
    currentStatus,
  };
  return player;
}

function createMedia3Status(overrides: Record<string, any> = {}) {
  return {
    currentTime: 0,
    didJustFinish: false,
    duration: 60,
    durationMillis: 60_000,
    isBuffering: false,
    isLoaded: true,
    playbackState: 3,
    playing: true,
    positionMillis: 0,
    reason: "test",
    sourceGeneration: 1,
    ...overrides,
  };
}

async function flushMicrotasksUntil(
  predicate: () => boolean,
  maxIterations = 10,
) {
  for (let i = 0; i < maxIterations && !predicate(); i += 1) {
    await Promise.resolve();
  }
}

describe("AudioService playback state", () => {
  let player: Record<string, any>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked((podcastApi as any).getEpisodesBatch).mockImplementation(
      (episodeIds: number[]) =>
        Promise.resolve(
          episodeIds.map((episodeId) => ({
            episode: {
              id: episodeId,
              title: `Episode ${episodeId}`,
              audio_url: `https://example.com/${episodeId}.mp3`,
              duration_seconds: 60,
            },
          })),
        ),
    );
    vi.mocked(podcastApi.syncPosition).mockResolvedValue(undefined as any);
    vi.mocked((podcastApi.session as any).end).mockResolvedValue(
      undefined as any,
    );
    vi.mocked((podcastApi.session as any).start).mockResolvedValue(
      undefined as any,
    );
    vi.mocked((podcastApi.session as any).update).mockResolvedValue(
      undefined as any,
    );
    vi.mocked((podcastApi.session as any).startV2).mockResolvedValue({
      session_id: 123,
      session_token: "token-123",
      tracking_version: 2,
      started_at: "2026-01-01T00:00:00Z",
    });
    vi.mocked((podcastApi.session as any).ingestV2).mockResolvedValue({
      accepted: true,
      applied_delta_seconds: 5,
      server_total_active_seconds: 5,
      last_seq: 1,
    });
    vi.mocked((podcastApi.session as any).endV2).mockResolvedValue({
      accepted: true,
      applied_delta_seconds: 1,
      server_total_active_seconds: 6,
      last_seq: 2,
    });
    vi.mocked((podcastApi.session as any).getCurrentListNext).mockResolvedValue(
      null,
    );
    vi.mocked((podcastApi.session as any).getCurrentList).mockResolvedValue({
      current_episode: {
        episode: {
          id: -1,
          title: "No current list match",
          audio_url: "https://example.com/no-current-list-match.mp3",
          duration_seconds: 60,
        },
        feed: { id: -1, title: "No current list feed" },
      },
      current_episode_id: -1,
      is_complete: true,
      items: [],
      order_mode: "ordered",
      source_type: "single",
      upcoming: [],
    });
    vi.mocked(authService.getAccessToken).mockResolvedValue(null);
    vi.mocked(authService.getBaseUrl).mockReturnValue("https://api.example.com");
    vi.mocked(authService.authFetch).mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ media_token: "media-token" }),
    } as any);
    vi.mocked(authService.isTokenExpired).mockResolvedValue(false);
    vi.mocked(authService.refreshAccessToken).mockResolvedValue("access-token");
    player = createMockPlayer();
    vi.mocked(createAudioPlayer).mockReturnValue(player as any);
    (Platform as any).OS = "ios";
    usePodcastStore.getState().reset();
    usePodcastStore.getState().setRate(1);
    useSettingsStore.setState({ podcastProxyPlaybackEnabled: false });
    useDownloadStore.setState({ downloads: {}, activeDownloads: {} });
    (audioService as any).player = player;
    (audioService as any).isLoaded = true;
    (audioService as any).playbackSubscription = null;
    (audioService as any).sessionId = null;
    (audioService as any).sessionToken = null;
    (audioService as any).sessionSeq = 0;
    (audioService as any).playbackIntent = null;
    (audioService as any).pendingInitialPlayback = false;
    (audioService as any).currentLocalAudioUri = null;
    (audioService as any).currentPlaybackAudioUri = null;
    (audioService as any).currentPlaybackScopeId = null;
    (audioService as any).hasMarkedCurrentEpisodeFinished = false;
    (audioService as any).playbackContext = { mode: "single" };
    (audioService as any).lockScreenControlsUnavailable = false;
    (audioService as any).media3PlaybackDurationSeconds = 0;
    (audioService as any).media3PlaybackGeneration = 0;
    (audioService as any).media3PlaybackPositionSeconds = 0;
    (audioService as any).media3PlaybackSession = null;
    (audioService as any).media3PlaybackSourceGeneration = null;
    (audioService as any).media3LedgerReconciliationInFlight = null;
    (audioService as any).lastMedia3LedgerReconcileAtMs = 0;
    (audioService as any).media3TapLiveCaptionControls = null;
    (audioService as any).media3TapLiveCaptionPlayer = null;
    (audioService as any).media3TapLiveCaptionPositionSeconds = null;
    (audioService as any).playbackHandle = null;
    (audioService as any).queuedSessionSync = null;
    (audioService as any).syncSessionInFlight = null;
    (audioService as any).playerGeneration = 0;
    (audioService as any).audioCommandId = 0;
    const resumeProbe = (audioService as any).resumeProbe;
    if (resumeProbe) {
      if (resumeProbe.softTimer) clearTimeout(resumeProbe.softTimer);
      if (resumeProbe.hardTimer) clearTimeout(resumeProbe.hardTimer);
    }
    (audioService as any).resumeProbe = null;
  });

  it("marks playback as paused immediately after pausing", async () => {
    usePodcastStore.getState().setIsPlaying(true);

    await audioService.pause();

    expect(usePodcastStore.getState().isPlaying).toBe(false);
  });

  it("subscribes the active audio player to sample events for Live CC", async () => {
    const subscription = { remove: vi.fn() };
    player.addListener = vi.fn(() => subscription);
    const listener = vi.fn();

    const liveCaptionSubscription =
      await audioService.startLiveCaptionSampleStream(listener);

    expect(player.setAudioSamplingEnabled).toHaveBeenCalledWith(true);
    expect(player.addListener).toHaveBeenCalledWith("audioSampleUpdate", listener);

    liveCaptionSubscription?.remove();

    expect(subscription.remove).toHaveBeenCalledOnce();
    expect(player.setAudioSamplingEnabled).toHaveBeenLastCalledWith(false);
  });

  it("does not start a Live CC sample stream when sampling is unavailable", async () => {
    player.isAudioSamplingSupported = false;

    const liveCaptionSubscription = await audioService.startLiveCaptionSampleStream(
      vi.fn(),
    );

    expect(liveCaptionSubscription).toBeNull();
    expect(player.addListener).not.toHaveBeenCalledWith(
      "audioSampleUpdate",
      expect.any(Function),
    );
  });

  it("does not treat Expo visualizer samples as Android Live CC PCM", () => {
    (Platform as any).OS = "android";

    expect(audioService.isLiveCaptionSamplingAvailable()).toBe(false);
  });

  it("allows Android Media3 PCM tap Live CC in release-like builds", () => {
    (Platform as any).OS = "android";
    vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);

    expect(
      audioService.isLiveCaptionSamplingAvailable(
        "https://cdn.example.test/podcast.mp3",
      ),
    ).toBe(true);
  });

  it("does not request Android recording permission for the current Live CC path", async () => {
    (Platform as any).OS = "android";

    const liveCaptionSubscription = await audioService.startLiveCaptionSampleStream(
      vi.fn(),
    );

    expect(liveCaptionSubscription).toBeNull();
    expect(player.setAudioSamplingEnabled).not.toHaveBeenCalled();
    expect(player.addListener).not.toHaveBeenCalledWith(
      "audioSampleUpdate",
      expect.any(Function),
    );
  });

  it("prefers the Media3 PCM tap for Live CC during Media3 playback", async () => {
    (Platform as any).OS = "android";
    const tapSubscription = {
      pause: vi.fn(),
      remove: vi.fn(),
      resume: vi.fn(),
      seek: vi.fn(),
      setPlaybackRate: vi.fn(),
    };
    vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
    vi.mocked(startMedia3PcmTap).mockResolvedValue(tapSubscription);
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).currentPlaybackAudioUri =
      "https://cdn.example.test/media3.mp3";
    const listener = vi.fn();

    expect(audioService.isLiveCaptionSamplingAvailable()).toBe(true);

    const liveCaptionSubscription = await audioService.startLiveCaptionSampleStream(
      listener,
    );

    expect(liveCaptionSubscription).not.toBeNull();
    expect(startMedia3PcmTap).toHaveBeenCalledOnce();

    const tapListener = vi.mocked(startMedia3PcmTap).mock.calls[0]?.[0];
    tapListener?.({
      byteLength: 8,
      channelCount: 1,
      droppedPacketCount: 0,
      frameCount: 4,
      mediaEndTime: 14.1,
      mediaStartTime: 14,
      pcm16Base64: "AAAA",
      sampleRate: 16000,
      sequence: 1,
      sourceGeneration: 1,
      tapGeneration: 1,
    });

    expect(listener).toHaveBeenCalledWith({
      channelCount: 1,
      mediaEndTime: 14.1,
      mediaStartTime: 14,
      pcm16Base64: "AAAA",
      sampleRate: 16000,
    });

    liveCaptionSubscription?.seek?.(15);
    expect(tapSubscription.seek).toHaveBeenCalledWith(15);
    liveCaptionSubscription?.remove();
    expect(tapSubscription.remove).toHaveBeenCalledOnce();
  });

  it("does not fall back when the Media3 PCM tap is unavailable", async () => {
    (Platform as any).OS = "android";
    vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
    vi.mocked(startMedia3PcmTap).mockResolvedValue(null);
    usePodcastStore.getState().setIsPlaying(true);
    usePodcastStore.getState().setRate(1.5);
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).media3PlaybackPositionSeconds = 20;
    (audioService as any).currentPlaybackAudioUri =
      "https://cdn.example.test/media3.mp3";
    const listener = vi.fn();

    const liveCaptionSubscription = await audioService.startLiveCaptionSampleStream(
      listener,
      undefined,
      -2,
    );

    expect(liveCaptionSubscription).toBeNull();
    expect(startMedia3PcmTap).toHaveBeenCalledOnce();
  });

  it("keeps the UI paused while the native pause command is pending", async () => {
    usePodcastStore.getState().setIsPlaying(true);

    const pausePromise = audioService.pause();

    expect(usePodcastStore.getState().isPlaying).toBe(false);

    await (audioService as any).onPlaybackStatusUpdate({
      currentTime: 1.2,
      didJustFinish: false,
      duration: 60,
      isLoaded: true,
      isBuffering: false,
      playing: true,
    });
    expect(usePodcastStore.getState().isPlaying).toBe(false);

    await pausePromise;
    expect(usePodcastStore.getState().isPlaying).toBe(false);
  });

  it("returns from pause before the native pause call settles", async () => {
    vi.useFakeTimers();
    try {
      usePodcastStore.getState().setIsPlaying(true);

      let pauseReturned = false;
      const pausePromise = audioService.pause().then(() => {
        pauseReturned = true;
      });
      await Promise.resolve();

      expect(usePodcastStore.getState().isPlaying).toBe(false);
      expect(pauseReturned).toBe(true);
      expect(player.pause).not.toHaveBeenCalled();

      await vi.runOnlyPendingTimersAsync();
      expect(player.pause).toHaveBeenCalledOnce();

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

  it("coalesces overlapping session syncs to the latest snapshot", async () => {
    let resolveFirstIngest:
      | ((value: {
          accepted: boolean;
          applied_delta_seconds: number;
          server_total_active_seconds: number;
          last_seq: number;
        }) => void)
      | null = null;
    vi.mocked((podcastApi.session as any).ingestV2)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstIngest = resolve;
          }),
      )
      .mockResolvedValue({
        accepted: true,
        applied_delta_seconds: 1,
        server_total_active_seconds: 2,
        last_seq: 2,
      });
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).deviceId = "device-a";
    usePodcastStore.getState().setEpisode({ id: 42 } as any);

    const firstSync = (audioService as any).syncSession(1, "heartbeat", true);
    const secondSync = (audioService as any).syncSession(2.5, "pause", false);
    await Promise.resolve();

    expect((podcastApi.session as any).ingestV2).toHaveBeenCalledOnce();
    expect(podcastApi.syncPosition).not.toHaveBeenCalled();

    resolveFirstIngest?.({
      accepted: true,
      applied_delta_seconds: 1,
      server_total_active_seconds: 1,
      last_seq: 1,
    });
    await firstSync;
    await secondSync;

    expect((podcastApi.session as any).ingestV2).toHaveBeenCalledTimes(2);
    expect((podcastApi.session as any).ingestV2).toHaveBeenLastCalledWith(
      expect.objectContaining({
        is_playing: false,
        position_seconds: 2.5,
        reason: "pause",
        seq: 2,
      }),
    );
    expect(podcastApi.syncPosition).toHaveBeenCalledTimes(2);
    expect(podcastApi.syncPosition).toHaveBeenLastCalledWith(
      42,
      2.5,
      "device-a",
      "ios",
    );
  });

  it("does not apply queued syncs to a replacement session", async () => {
    let resolveFirstIngest:
      | ((value: {
          accepted: boolean;
          applied_delta_seconds: number;
          server_total_active_seconds: number;
          last_seq: number;
        }) => void)
      | null = null;
    vi.mocked((podcastApi.session as any).ingestV2)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstIngest = resolve;
          }),
      )
      .mockResolvedValue({
        accepted: true,
        applied_delta_seconds: 1,
        server_total_active_seconds: 2,
        last_seq: 2,
      });
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).deviceId = "device-a";
    usePodcastStore.getState().setEpisode({ id: 42 } as any);

    const firstSync = (audioService as any).syncSession(1, "heartbeat", true);
    const queuedSync = (audioService as any).syncSession(2.5, "pause", false);
    await Promise.resolve();

    expect((podcastApi.session as any).ingestV2).toHaveBeenCalledOnce();
    expect((podcastApi.session as any).ingestV2).toHaveBeenLastCalledWith(
      expect.objectContaining({
        position_seconds: 1,
        session_id: 123,
        session_token: "token-123",
      }),
    );

    (audioService as any).sessionId = 456;
    (audioService as any).sessionToken = "token-456";
    (audioService as any).sessionSeq = 0;
    usePodcastStore.getState().setEpisode({ id: 99 } as any);

    resolveFirstIngest?.({
      accepted: true,
      applied_delta_seconds: 1,
      server_total_active_seconds: 1,
      last_seq: 1,
    });
    await firstSync;
    await queuedSync;

    expect((podcastApi.session as any).ingestV2).toHaveBeenCalledTimes(1);
    expect(podcastApi.syncPosition).not.toHaveBeenCalled();
  });

  it("sets the episode immediately but defers native loading when playback starts", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Slow bridge episode",
        audio_url: "https://example.com/episode.mp3",
        duration_seconds: 60,
      } as any);

      expect(usePodcastStore.getState().currentEpisode?.id).toBe(42);
      expect(usePodcastStore.getState().isBuffering).toBe(true);
      expect(createAudioPlayer).not.toHaveBeenCalled();

      await vi.runOnlyPendingTimersAsync();
      expect(createAudioPlayer).toHaveBeenCalledOnce();
      expect(player.play).toHaveBeenCalledOnce();

      await playPromise;
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses long-lived backend media token when proxy playback is enabled", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;
      useSettingsStore.setState({ podcastProxyPlaybackEnabled: true });
      vi.mocked(authService.getBaseUrl).mockReturnValue("https://api.example.com");

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Proxy stream episode",
        audio_url: "https://cdn.example.com/audio.mp3",
        duration_seconds: 60,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(createAudioPlayer).toHaveBeenCalledWith(
        {
          uri: "https://api.example.com/api/podcast/episode/42/download?media_token=media-token",
        },
        { updateInterval: 500 },
      );
      expect(authService.authFetch).toHaveBeenCalledWith(
        "/api/podcast/episode/42/playback-token",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("pauses the existing native player before loading direct playback", async () => {
    vi.useFakeTimers();
    try {
      usePodcastStore.getState().setEpisode({
        id: 41,
        title: "Current episode",
        audio_url: "https://example.com/current.mp3",
        duration_seconds: 60,
      } as any);
      usePodcastStore.getState().setIsPlaying(true);
      (audioService as any).player = player;
      (audioService as any).isLoaded = true;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Next episode",
        audio_url: "https://example.com/next.mp3",
        duration_seconds: 60,
      } as any);

      await flushMicrotasksUntil(() => player.pause.mock.calls.length > 0);

      expect(player.pause).toHaveBeenCalledOnce();

      await vi.runOnlyPendingTimersAsync();
      await playPromise;
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps direct remote uri when backend proxy playback is disabled", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;
      useSettingsStore.setState({ podcastProxyPlaybackEnabled: false });

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Direct stream episode",
        audio_url: "https://cdn.example.com/audio.mp3",
        duration_seconds: 60,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(createAudioPlayer).toHaveBeenCalledWith(
        { uri: "https://cdn.example.com/audio.mp3" },
        { updateInterval: 500 },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses Media3 podcast playback on Android when the native module is available", async () => {
    vi.useFakeTimers();
    try {
      const media3Session = {
        getStats: vi.fn(() => null),
        pause: vi.fn(),
        remove: vi.fn(),
        resume: vi.fn(),
        seek: vi.fn(),
        setPcmEnabled: vi.fn(),
        setPlaybackRate: vi.fn(),
      };
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio).mockResolvedValue(media3Session as any);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Android Media3 episode",
        audio_url: "https://cdn.example.com/android-media3.mp3",
        duration_seconds: 60,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(startMedia3Audio).toHaveBeenCalledWith(
        expect.objectContaining({
          emitPcm: false,
          isPlaying: true,
          startPositionSeconds: 0,
          uri: "https://cdn.example.com/android-media3.mp3",
        }),
        expect.objectContaining({
          onStatus: expect.any(Function),
        }),
      );
      expect(createAudioPlayer).not.toHaveBeenCalled();
      expect((audioService as any).media3PlaybackSession).toBe(media3Session);
    } finally {
      vi.useRealTimers();
    }
  });

  it("seeds Media3 with upcoming playlist items for native background auto-advance", async () => {
    vi.useFakeTimers();
    try {
      const media3Session = {
        getStats: vi.fn(() => null),
        pause: vi.fn(),
        remove: vi.fn(),
        resume: vi.fn(),
        seek: vi.fn(),
        setPcmEnabled: vi.fn(),
        setPlaybackRate: vi.fn(),
      };
      const currentEpisode = {
        id: 42,
        title: "Queue current episode",
        audio_url: "https://cdn.example.com/current.mp3",
        duration_seconds: 60,
      } as any;
      const nextEpisode = {
        id: 43,
        title: "Queue next episode",
        audio_url: "https://cdn.example.com/next.mp3",
        duration_seconds: 80,
      } as any;
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio).mockResolvedValue(media3Session as any);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode(
        currentEpisode,
        0,
        "normal",
        {
          mode: "playlist",
          playlistId: "pl_learning",
          playlistName: "Learning Queue",
          queue: [currentEpisode, nextEpisode],
        },
      );

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(startMedia3Audio).toHaveBeenCalledWith(
        expect.objectContaining({
          queue: [
            expect.objectContaining({
              episodeId: "42",
              title: "Queue current episode",
              uri: "https://cdn.example.com/current.mp3",
            }),
            expect.objectContaining({
              episodeId: "43",
              title: "Queue next episode",
              uri: "https://cdn.example.com/next.mp3",
            }),
          ],
        }),
        expect.any(Object),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to Expo audio when Android Media3 startup rejects", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio).mockRejectedValue(
        new Error("native media3 start failed"),
      );
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Android fallback episode",
        audio_url: "https://cdn.example.com/android-fallback.mp3",
        duration_seconds: 60,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await expect(playPromise).resolves.toBeUndefined();

      expect(startMedia3Audio).toHaveBeenCalledOnce();
      expect(createAudioPlayer).toHaveBeenCalledWith(
        { uri: "https://cdn.example.com/android-fallback.mp3" },
        { updateInterval: 500 },
      );
      expect(player.play).toHaveBeenCalledOnce();
      expect((audioService as any).media3PlaybackSession).toBeNull();
      expect((audioService as any).playbackHandle?.id).toBe("expo-audio");
      expect(warn).toHaveBeenCalledWith(
        "[AudioService] Media3 podcast playback failed, falling back to Expo:",
        "native media3 start failed",
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("keeps initial playback loading until native status confirms playback", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Slow stream episode",
        audio_url: "https://example.com/slow.mp3",
        duration_seconds: 60,
      } as any);

      expect(usePodcastStore.getState().isBuffering).toBe(true);
      expect(usePodcastStore.getState().isPlaying).toBe(false);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(usePodcastStore.getState().isBuffering).toBe(true);
      expect(usePodcastStore.getState().isPlaying).toBe(false);

      await (audioService as any).onPlaybackStatusUpdate({
        currentTime: 1.2,
        didJustFinish: false,
        duration: 60,
        isBuffering: false,
        isLoaded: true,
        playing: true,
      });

      expect(usePodcastStore.getState().isBuffering).toBe(false);
      expect(usePodcastStore.getState().isPlaying).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps initial playback loading through a transient unloaded native status", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Loading stream episode",
        audio_url: "https://example.com/loading.mp3",
        duration_seconds: 60,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;
      vi.mocked((podcastApi.session as any).ingestV2).mockClear();

      await (audioService as any).onPlaybackStatusUpdate({
        currentTime: 0,
        didJustFinish: false,
        duration: 0,
        isBuffering: true,
        isLoaded: false,
        playing: false,
      });

      expect(usePodcastStore.getState().isBuffering).toBe(true);
      expect(usePodcastStore.getState().isPlaying).toBe(false);
      expect((audioService as any).pendingInitialPlayback).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect((podcastApi.session as any).ingestV2).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears initial playback loading when startup native status reports an error", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Failed startup episode",
        audio_url: "https://example.com/startup-fail.mp3",
        duration_seconds: 60,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;
      vi.mocked((podcastApi.session as any).ingestV2).mockClear();

      await (audioService as any).onPlaybackStatusUpdate({
        isLoaded: false,
        error: "Could not load stream",
      });

      expect(usePodcastStore.getState().isBuffering).toBe(false);
      expect(usePodcastStore.getState().isPlaying).toBe(false);
      expect((audioService as any).pendingInitialPlayback).toBe(false);
      expect((audioService as any).isLoaded).toBe(false);
      await vi.advanceTimersByTimeAsync(1000);
      expect((podcastApi.session as any).ingestV2).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps initial playback loading when native status is still buffering", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Buffering stream episode",
        audio_url: "https://example.com/buffering.mp3",
        duration_seconds: 60,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      await (audioService as any).onPlaybackStatusUpdate({
        currentTime: 1.2,
        didJustFinish: false,
        duration: 60,
        isBuffering: true,
        isLoaded: true,
        playing: true,
      });

      expect(usePodcastStore.getState().isBuffering).toBe(true);
      expect(usePodcastStore.getState().isPlaying).toBe(false);

      await (audioService as any).onPlaybackStatusUpdate({
        currentTime: 1.2,
        didJustFinish: false,
        duration: 60,
        isBuffering: false,
        isLoaded: true,
        playing: true,
      });

      expect(usePodcastStore.getState().isBuffering).toBe(false);
      expect(usePodcastStore.getState().isPlaying).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores stale playback status from the previous player while switching episodes", async () => {
    vi.useFakeTimers();
    try {
      const oldPlayer = player;
      (audioService as any).audioCommandId = 0;
      (audioService as any).player = oldPlayer;
      (audioService as any).isLoaded = true;
      usePodcastStore.getState().setEpisode({
        id: 7,
        title: "Old episode",
        audio_url: "https://example.com/old.mp3",
      } as any);
      usePodcastStore.getState().setIsPlaying(true);

      const nextPlayer = createMockPlayer();
      vi.mocked(createAudioPlayer).mockReturnValue(nextPlayer as any);

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "New episode",
        audio_url: "https://example.com/new.mp3",
        duration_seconds: 60,
      } as any);

      expect(usePodcastStore.getState().currentEpisode?.id).toBe(42);
      expect(usePodcastStore.getState().isBuffering).toBe(true);
      expect(usePodcastStore.getState().isPlaying).toBe(false);

      await (audioService as any).onPlaybackStatusUpdate(
        {
          currentTime: 33,
          didJustFinish: false,
          duration: 90,
          isBuffering: false,
          isLoaded: true,
          playing: true,
        },
        oldPlayer,
        0,
      );

      expect(usePodcastStore.getState().currentEpisode?.id).toBe(42);
      expect(usePodcastStore.getState().isBuffering).toBe(true);
      expect(usePodcastStore.getState().isPlaying).toBe(false);
      expect(usePodcastStore.getState().position).toBe(0);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores stale unloaded native status from a previous playback generation", async () => {
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Current episode",
      audio_url: "https://example.com/current.mp3",
      duration_seconds: 60,
    } as any);
    usePodcastStore.getState().setProgress(12_000, 60_000);
    usePodcastStore.getState().setIsPlaying(true);
    usePodcastStore.getState().setBuffering(false);
    (audioService as any).playerGeneration = 2;
    (audioService as any).pendingInitialPlayback = false;
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";

    await (audioService as any).onPlaybackStatusUpdate(
      {
        isLoaded: false,
        error: "Old player failed",
      },
      player,
      1,
    );

    expect(usePodcastStore.getState().isPlaying).toBe(true);
    expect(usePodcastStore.getState().isBuffering).toBe(false);
    expect((audioService as any).pendingInitialPlayback).toBe(false);
    expect((podcastApi.session as any).ingestV2).not.toHaveBeenCalled();
  });

  it("keeps accepting active player status after manual pause increments command id", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Pause status episode",
        audio_url: "https://example.com/pause-status.mp3",
        duration_seconds: 60,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      const activePlayer = (audioService as any).player;
      const capturedPlayerGeneration = 1;

      await audioService.pause();

      await (audioService as any).onPlaybackStatusUpdate(
        {
          currentTime: 12,
          didJustFinish: false,
          duration: 60,
          isBuffering: false,
          isLoaded: true,
          playing: false,
        },
        activePlayer,
        capturedPlayerGeneration,
      );

      expect(usePodcastStore.getState().position).toBe(12000);
      expect(usePodcastStore.getState().isPlaying).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("prevents an older overlapping play request from replacing the newer player", async () => {
    vi.useFakeTimers();
    try {
      const newerPlayer = createMockPlayer();
      const olderPlayer = createMockPlayer();
      vi.mocked(createAudioPlayer)
        .mockReturnValueOnce(newerPlayer as any)
        .mockReturnValueOnce(olderPlayer as any);
      vi.mocked(InteractionManager.runAfterInteractions)
        .mockImplementation((work: () => void) => {
          const timer = setTimeout(work, 0);
          return { cancel: vi.fn(() => clearTimeout(timer)) } as any;
        });
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const firstPromise = audioService.playEpisode({
        id: 41,
        title: "Older episode",
        audio_url: "https://example.com/older.mp3",
        duration_seconds: 60,
      } as any);
      const secondPromise = audioService.playEpisode({
        id: 42,
        title: "Newer episode",
        audio_url: "https://example.com/newer.mp3",
        duration_seconds: 90,
      } as any);

      await flushMicrotasksUntil(
        () =>
          vi.mocked(InteractionManager.runAfterInteractions).mock.calls.length >=
          1,
      );
      await vi.advanceTimersByTimeAsync(0);
      await secondPromise;
      await vi.advanceTimersByTimeAsync(20);
      await firstPromise;

      expect((audioService as any).player).toBe(newerPlayer);
      expect(olderPlayer.play).not.toHaveBeenCalled();
      expect(newerPlayer.play).toHaveBeenCalledOnce();
      expect(usePodcastStore.getState().currentEpisode?.id).toBe(42);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not let a stale setup failure tear down the newer player", async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const olderPlayer = createMockPlayer({
        seekTo: vi.fn(
          () =>
            new Promise((_resolve, reject) => {
              setTimeout(() => reject(new Error("stale seek failed")), 20);
            }),
        ),
      });
      const newerPlayer = createMockPlayer();
      vi.mocked(createAudioPlayer)
        .mockReturnValueOnce(olderPlayer as any)
        .mockReturnValueOnce(newerPlayer as any);
      vi.mocked(InteractionManager.runAfterInteractions)
        .mockImplementationOnce((work: () => void) => {
          const timer = setTimeout(work, 0);
          return { cancel: vi.fn(() => clearTimeout(timer)) } as any;
        })
        .mockImplementationOnce((work: () => void) => {
          const timer = setTimeout(work, 0);
          return { cancel: vi.fn(() => clearTimeout(timer)) } as any;
        });
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const olderPromise = audioService.playEpisode({
        id: 41,
        title: "Older failing episode",
        audio_url: "https://example.com/older-fail.mp3",
        duration_seconds: 60,
        position_seconds: 10,
      } as any);

      await flushMicrotasksUntil(
        () =>
          vi.mocked(InteractionManager.runAfterInteractions).mock.calls.length >=
          1,
      );
      await vi.advanceTimersByTimeAsync(0);
      for (let i = 0; i < 5 && vi.mocked(createAudioPlayer).mock.calls.length === 0; i += 1) {
        await Promise.resolve();
      }
      expect(createAudioPlayer).toHaveBeenCalledOnce();

      const newerPromise = audioService.playEpisode({
        id: 42,
        title: "Newer stable episode",
        audio_url: "https://example.com/newer-stable.mp3",
        duration_seconds: 90,
      } as any);

      await flushMicrotasksUntil(
        () =>
          vi.mocked(InteractionManager.runAfterInteractions).mock.calls.length >=
          2,
      );
      await vi.advanceTimersByTimeAsync(0);
      await newerPromise;
      await vi.advanceTimersByTimeAsync(20);
      await olderPromise;

      const createdPlayers = vi
        .mocked(createAudioPlayer)
        .mock.results.map((result) => result.value as Record<string, any>);
      expect(createdPlayers).toHaveLength(2);
      const stablePlayer = createdPlayers[1];
      expect((audioService as any).player).toBe(stablePlayer);
      expect((audioService as any).isLoaded).toBe(true);
      expect(stablePlayer.remove).not.toHaveBeenCalled();
      expect(usePodcastStore.getState().currentEpisode?.id).toBe(42);
    } finally {
      error.mockRestore();
      vi.useRealTimers();
    }
  });

  it("does not let a stale unload tear down a newer player", async () => {
    let resolveEnd: (value: any) => void = () => {};
    vi.mocked((podcastApi.session as any).endV2).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveEnd = resolve;
        }),
    );
    const oldPlayer = player;
    const newerPlayer = createMockPlayer();
    const newerSubscription = { remove: vi.fn() };
    (audioService as any).player = oldPlayer;
    (audioService as any).isLoaded = true;
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";

    const unloadPromise = audioService.unload();
    await Promise.resolve();

    (audioService as any).player = newerPlayer;
    (audioService as any).isLoaded = true;
    (audioService as any).playbackSubscription = newerSubscription;

    resolveEnd({ accepted: true, last_seq: 1 });
    await unloadPromise;

    expect((audioService as any).player).toBe(newerPlayer);
    expect((audioService as any).isLoaded).toBe(true);
    expect(newerPlayer.remove).not.toHaveBeenCalled();
    expect(newerSubscription.remove).not.toHaveBeenCalled();
  });

  it("stops native playback before waiting for session end", async () => {
    let resolveEnd: (value: any) => void = () => {};
    vi.mocked((podcastApi.session as any).endV2).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveEnd = resolve;
        }),
    );
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";

    const unloadPromise = audioService.unload();
    await Promise.resolve();

    expect(player.pause).toHaveBeenCalledOnce();
    expect(player.remove).toHaveBeenCalledOnce();
    expect((audioService as any).player).toBeNull();
    expect((audioService as any).isLoaded).toBe(false);

    resolveEnd({ accepted: true, last_seq: 1 });
    await unloadPromise;
  });

  it("initializes progress from episode metadata before native status arrives", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Resume metadata episode",
        audio_url: "https://example.com/resume.mp3",
        duration_seconds: 120,
        position_seconds: 37.5,
      } as any);

      expect(usePodcastStore.getState().position).toBe(37500);
      expect(usePodcastStore.getState().duration).toBe(120000);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the progress bar empty while resuming before duration is known", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Resume pending duration episode",
        audio_url: "https://example.com/resume-pending-duration.mp3",
        position_seconds: 37.5,
      } as any);

      expect(usePodcastStore.getState().position).toBe(0);
      expect(usePodcastStore.getState().duration).toBe(1);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(player.seekTo).toHaveBeenCalledWith(37.5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not fill Media3 progress from a resume position before duration is known", async () => {
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).media3PlaybackGeneration = 1;

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 147.408,
        duration: 0,
        durationMillis: 0,
        isBuffering: true,
        playbackState: 2,
        playing: false,
        positionMillis: 147_408,
        reason: "started",
      }),
      1,
    );

    expect(usePodcastStore.getState().position).toBe(0);
    expect(usePodcastStore.getState().duration).toBe(1);
    expect((audioService as any).media3PlaybackPositionSeconds).toBe(147.408);
  });

  it("keeps Media3 initial playback loading until native playback is confirmed", async () => {
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).pendingInitialPlayback = true;
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Media3 startup episode",
      audio_url: "https://example.com/media3-startup.mp3",
      duration_seconds: 60,
    } as any);
    usePodcastStore.getState().setProgress(0, 60_000);
    usePodcastStore.getState().setBuffering(true);
    usePodcastStore.getState().setIsPlaying(false);

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 0,
        isBuffering: true,
        playing: true,
        reason: "buffering",
      }),
      1,
    );

    expect(usePodcastStore.getState().isBuffering).toBe(true);
    expect(usePodcastStore.getState().isPlaying).toBe(false);
    expect((audioService as any).pendingInitialPlayback).toBe(true);

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 0.25,
        isBuffering: false,
        playing: true,
        positionMillis: 250,
        reason: "ready",
      }),
      1,
    );

    expect(usePodcastStore.getState().isBuffering).toBe(false);
    expect(usePodcastStore.getState().isPlaying).toBe(true);
    expect((audioService as any).pendingInitialPlayback).toBe(false);
  });

  it("ignores stale Media3 status from a previous playback generation", async () => {
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).media3PlaybackGeneration = 2;
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Current Media3 episode",
      audio_url: "https://example.com/current-media3.mp3",
      duration_seconds: 60,
    } as any);
    usePodcastStore.getState().setProgress(12_000, 60_000);
    usePodcastStore.getState().setIsPlaying(true);
    usePodcastStore.getState().setBuffering(false);

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 0,
        isBuffering: true,
        playing: false,
        positionMillis: 0,
        reason: "stale",
      }),
      1,
    );

    expect(usePodcastStore.getState().position).toBe(12_000);
    expect(usePodcastStore.getState().isPlaying).toBe(true);
    expect(usePodcastStore.getState().isBuffering).toBe(false);
  });

  it("resumes a podcast from its saved position_seconds when no explicit start position is provided", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Resume episode",
        audio_url: "https://example.com/resume.mp3",
        duration_seconds: 120,
        position_seconds: 37.5,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(player.seekTo).toHaveBeenCalledWith(37.5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("anchors the first v2 snapshot at the resume position after seeking", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Resume snapshot episode",
        audio_url: "https://example.com/resume-snapshot.mp3",
        duration_seconds: 120,
        position_seconds: 37.5,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect((podcastApi.session as any).ingestV2).toHaveBeenCalledWith(
        expect.objectContaining({
          seq: 1,
          position_seconds: 37.5,
          reason: "manual",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("resumes a finished replay from its saved mid-track position", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Completed replay",
        audio_url: "https://example.com/replay.mp3",
        duration_seconds: 1000,
        position_seconds: 120,
        is_finished: true,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(player.seekTo).toHaveBeenCalledWith(120);
    } finally {
      vi.useRealTimers();
    }
  });

  it("replays a finished podcast from the beginning when saved at the end", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Completed at end",
        audio_url: "https://example.com/completed.mp3",
        duration_seconds: 100,
        position_seconds: 99,
        is_finished: true,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(player.seekTo).not.toHaveBeenCalled();
      expect(usePodcastStore.getState().position).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("replays the current finished podcast from the beginning on resume", async () => {
    vi.useFakeTimers();
    try {
      const endedPlayer = createMockPlayer({
        currentStatus: {
          currentTime: 100,
          duration: 100,
          isBuffering: false,
          playing: false,
        },
      });
      const freshPlayer = createMockPlayer();
      vi.mocked(createAudioPlayer).mockReturnValue(freshPlayer as any);
      (audioService as any).player = endedPlayer;
      (audioService as any).isLoaded = true;
      usePodcastStore.getState().setEpisode({
        id: 42,
        title: "Current completed episode",
        audio_url: "https://example.com/current-completed.mp3",
        duration_seconds: 100,
        position_seconds: 100,
        is_finished: true,
      } as any);
      usePodcastStore.getState().setProgress(100_000, 100_000);
      usePodcastStore.getState().setIsPlaying(false);

      const resumePromise = audioService.resume();

      await vi.runOnlyPendingTimersAsync();
      await resumePromise;

      expect(endedPlayer.play).not.toHaveBeenCalled();
      expect(endedPlayer.remove).toHaveBeenCalledOnce();
      expect(createAudioPlayer).toHaveBeenCalledWith(
        { uri: "https://example.com/current-completed.mp3" },
        expect.objectContaining({ updateInterval: expect.any(Number) }),
      );
      expect(freshPlayer.seekTo).not.toHaveBeenCalled();
      expect(freshPlayer.play).toHaveBeenCalledOnce();
      expect(usePodcastStore.getState().position).toBe(0);
      expect(usePodcastStore.getState().duration).toBe(100_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("honors explicit zero start when replaying the current playlist episode", async () => {
    vi.useFakeTimers();
    try {
      const currentEpisode = {
        id: 42,
        title: "Current playlist episode",
        audio_url: "https://example.com/current-playlist.mp3",
        duration_seconds: 100,
        position_seconds: 100,
        is_finished: true,
      } as any;
      const existingPlayer = createMockPlayer({
        currentStatus: {
          currentTime: 100,
          duration: 100,
          isBuffering: false,
          playing: true,
        },
      });
      const replayPlayer = createMockPlayer();
      vi.mocked(createAudioPlayer).mockReturnValue(replayPlayer as any);
      (audioService as any).player = existingPlayer;
      (audioService as any).isLoaded = true;
      usePodcastStore.getState().setEpisode(currentEpisode);
      usePodcastStore.getState().setProgress(100_000, 100_000);
      usePodcastStore.getState().setIsPlaying(true);

      const replayPromise = audioService.playEpisode(currentEpisode, 0, "normal", {
        mode: "playlist",
        playlistId: "pl_queue",
        playlistName: "Play Queue",
        queue: [currentEpisode],
      });

      await vi.runOnlyPendingTimersAsync();
      await replayPromise;

      expect(existingPlayer.remove).toHaveBeenCalledOnce();
      expect(createAudioPlayer).toHaveBeenCalledWith(
        { uri: "https://example.com/current-playlist.mp3" },
        expect.objectContaining({ updateInterval: expect.any(Number) }),
      );
      expect(replayPlayer.seekTo).not.toHaveBeenCalled();
      expect(replayPlayer.play).toHaveBeenCalledOnce();
      expect(usePodcastStore.getState().position).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("commits v2 playback snapshots while a mobile podcast is playing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Stats episode",
        audio_url: "https://example.com/stats.mp3",
        duration_seconds: 60,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect((podcastApi.session as any).startV2).toHaveBeenCalledWith(
        42,
        "normal",
        { mode: "single" },
      );
      expect((podcastApi.session as any).ingestV2).toHaveBeenCalledWith(
        expect.objectContaining({
          session_id: 123,
          session_token: "token-123",
          seq: 1,
          position_seconds: 1.2,
          playback_rate: 1,
          is_playing: true,
          reason: "manual",
          is_finished: false,
        }),
      );

      vi.setSystemTime(new Date("2026-01-01T00:00:06Z"));
      await (audioService as any).onPlaybackStatusUpdate({
        currentTime: 6.2,
        didJustFinish: false,
        duration: 60,
        isLoaded: true,
        isBuffering: false,
        playing: true,
      });

      expect((podcastApi.session as any).ingestV2).toHaveBeenLastCalledWith(
        expect.objectContaining({
          session_id: 123,
          session_token: "token-123",
          seq: 2,
          position_seconds: 6.2,
          duration_seconds: 60,
          is_playing: true,
          reason: "heartbeat",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("notifies content progress listeners after a finished session commits", async () => {
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Finished episode",
      audio_url: "https://example.com/finished.mp3",
      duration_seconds: 60,
    } as any);
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";

    await (audioService as any).onPlaybackStatusUpdate({
      currentTime: 60,
      didJustFinish: true,
      duration: 60,
      isLoaded: true,
      isBuffering: false,
      playing: false,
    });

    expect((podcastApi.session as any).endV2).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: 123,
        session_token: "token-123",
        reason: "end",
        is_finished: true,
      }),
    );
    expect(notifyContentProgressChanged).toHaveBeenCalledWith({
      sourceType: "podcast",
      contentId: "42",
      status: "finished",
      origin: "mobile",
    });
  });

  it("marks downloaded episodes finished locally even without a server session", async () => {
    const episode = {
      id: 42,
      guid: "episode-42",
      title: "Offline finished episode",
      audio_url: "file:///podcasts/42.mp3",
      transcript_status: "not_started",
      duration_seconds: 60,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const scopeId = "account=demo|backend=local";
    usePodcastStore.getState().setEpisode(episode);
    useDownloadStore.getState().addDownload(
      episode,
      "file:///podcasts/42.mp3",
      1024,
      scopeId,
    );
    (audioService as any).currentPlaybackScopeId = scopeId;
    (audioService as any).sessionId = null;
    (audioService as any).sessionToken = null;

    await (audioService as any).onPlaybackStatusUpdate({
      currentTime: 60,
      didJustFinish: true,
      duration: 60,
      isLoaded: true,
      isBuffering: false,
      playing: false,
    });

    const downloads = Object.values(useDownloadStore.getState().downloads);
    expect(downloads).toHaveLength(1);
    expect(downloads[0]?.episode.is_finished).toBe(true);
    expect(downloads[0]?.episode.position_seconds).toBe(60);
    expect(downloads[0]?.episode.progress_percent).toBe(100);
    expect(usePodcastStore.getState().currentEpisode?.is_finished).toBe(true);
    expect((podcastApi.session as any).endV2).not.toHaveBeenCalled();
    expect(notifyContentProgressChanged).toHaveBeenCalledWith({
      sourceType: "podcast",
      contentId: "42",
      status: "finished",
      origin: "mobile",
    });
  });

  it("treats native playback unload errors as a paused network interruption", async () => {
    vi.useFakeTimers();
    try {
      usePodcastStore.getState().setEpisode({
        id: 42,
        title: "Interrupted stream episode",
        audio_url: "https://example.com/interrupted.mp3",
        duration_seconds: 600,
      } as any);
      usePodcastStore.getState().setProgress(123000, 600000);
      usePodcastStore.getState().setIsPlaying(true);
      usePodcastStore.getState().setBuffering(false);
      (audioService as any).sessionId = 123;
      (audioService as any).sessionToken = "token-123";

      await (audioService as any).onPlaybackStatusUpdate({
        isLoaded: false,
        error: "Network connection lost",
      });

      expect(usePodcastStore.getState().isPlaying).toBe(false);
      expect(usePodcastStore.getState().isBuffering).toBe(false);
      expect(usePodcastStore.getState().currentEpisode?.is_finished).not.toBe(true);
      expect(notifyContentProgressChanged).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1000);
      expect((podcastApi.session as any).ingestV2).toHaveBeenCalledWith(
        expect.objectContaining({
          session_id: 123,
          session_token: "token-123",
          position_seconds: 123,
          duration_seconds: 600,
          is_playing: false,
          reason: "pause",
          is_finished: false,
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats unloaded native status after confirmed playback as a pause even without an error", async () => {
    vi.useFakeTimers();
    try {
      usePodcastStore.getState().setEpisode({
        id: 42,
        title: "Silent interruption episode",
        audio_url: "https://example.com/silent-interruption.mp3",
        duration_seconds: 600,
      } as any);
      usePodcastStore.getState().setProgress(456_000, 600_000);
      usePodcastStore.getState().setIsPlaying(true);
      usePodcastStore.getState().setBuffering(false);
      (audioService as any).sessionId = 123;
      (audioService as any).sessionToken = "token-123";

      await (audioService as any).onPlaybackStatusUpdate({
        isLoaded: false,
      });

      expect(usePodcastStore.getState().isPlaying).toBe(false);
      expect(usePodcastStore.getState().isBuffering).toBe(false);
      expect(usePodcastStore.getState().currentEpisode?.is_finished).not.toBe(true);

      await vi.advanceTimersByTimeAsync(1000);
      expect((podcastApi.session as any).ingestV2).toHaveBeenCalledWith(
        expect.objectContaining({
          session_id: 123,
          session_token: "token-123",
          position_seconds: 456,
          duration_seconds: 600,
          is_playing: false,
          reason: "pause",
          is_finished: false,
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not finish a paused stream near the end without native completion", async () => {
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Near-end network pause episode",
      audio_url: "https://example.com/near-end.mp3",
      duration_seconds: 100,
      position_seconds: 0,
      is_finished: false,
    } as any);
    usePodcastStore.getState().setIsPlaying(true);
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";

    await (audioService as any).onPlaybackStatusUpdate({
      currentTime: 98,
      didJustFinish: false,
      duration: 100,
      isLoaded: true,
      isBuffering: false,
      playing: false,
    });

    expect(usePodcastStore.getState().isPlaying).toBe(false);
    expect(usePodcastStore.getState().currentEpisode?.is_finished).toBe(false);
    expect((podcastApi.session as any).endV2).not.toHaveBeenCalled();
    expect(notifyContentProgressChanged).not.toHaveBeenCalled();
  });

  it("finishes a near-end stream only while native playback is active", async () => {
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Near-end active episode",
      audio_url: "https://example.com/near-end-active.mp3",
      duration_seconds: 100,
      position_seconds: 0,
      is_finished: false,
    } as any);
    usePodcastStore.getState().setIsPlaying(true);
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";

    await (audioService as any).onPlaybackStatusUpdate({
      currentTime: 98,
      didJustFinish: false,
      duration: 100,
      isLoaded: true,
      isBuffering: false,
      playing: true,
    });

    expect(usePodcastStore.getState().isPlaying).toBe(false);
    expect(usePodcastStore.getState().currentEpisode?.is_finished).toBe(true);
    expect((podcastApi.session as any).endV2).toHaveBeenCalledWith(
      expect.objectContaining({
        position_seconds: 100,
        is_finished: true,
        reason: "end",
      }),
    );
    expect(notifyContentProgressChanged).toHaveBeenCalledWith({
      sourceType: "podcast",
      contentId: "42",
      status: "finished",
      origin: "mobile",
    });
  });

  it("continues a playlist after near-end fallback completion", async () => {
    vi.useFakeTimers();
    try {
      const currentEpisode = {
        id: 42,
        title: "Playlist current episode",
        audio_url: "https://example.com/playlist-current.mp3",
        duration_seconds: 100,
        position_seconds: 0,
        is_finished: false,
      } as any;
      const nextEpisode = {
        id: 43,
        title: "Playlist next episode",
        audio_url: "https://example.com/playlist-next.mp3",
        duration_seconds: 80,
        position_seconds: 0,
        is_finished: false,
      } as any;
      const nextPlayer = createMockPlayer();

      vi.mocked(createAudioPlayer).mockReturnValue(nextPlayer as any);
      usePodcastStore.getState().setEpisode(currentEpisode);
      usePodcastStore.getState().setIsPlaying(true);
      (audioService as any).sessionId = 123;
      (audioService as any).sessionToken = "token-123";
      (audioService as any).playbackContext = {
        mode: "playlist",
        playlistId: "pl_queue",
        playlistName: "Play Queue",
        queue: [currentEpisode, nextEpisode],
      };
      const finishPromise = (audioService as any).onPlaybackStatusUpdate({
        currentTime: 98,
        didJustFinish: false,
        duration: 100,
        isLoaded: true,
        isBuffering: false,
        playing: true,
      });

      await vi.advanceTimersByTimeAsync(0);
      await finishPromise;

      expect(usePodcastStore.getState().currentEpisode?.id).toBe(43);
      expect(nextPlayer.play).toHaveBeenCalledOnce();
      expect(notifyContentProgressChanged).toHaveBeenCalledWith({
        sourceType: "podcast",
        contentId: "42",
        status: "finished",
        origin: "mobile",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("advances a playlist once when completion status repeats while finish is pending", async () => {
    vi.useFakeTimers();
    try {
      const currentEpisode = {
        id: 42,
        title: "Playlist current episode",
        audio_url: "https://example.com/playlist-current.mp3",
        duration_seconds: 100,
        position_seconds: 0,
        is_finished: false,
      } as any;
      const nextEpisode = {
        id: 43,
        title: "Playlist next episode",
        audio_url: "https://example.com/playlist-next.mp3",
        duration_seconds: 80,
        position_seconds: 0,
        is_finished: false,
      } as any;

      usePodcastStore.getState().setEpisode(currentEpisode);
      usePodcastStore.getState().setIsPlaying(true);
      (audioService as any).sessionId = 123;
      (audioService as any).sessionToken = "token-123";
      (audioService as any).playbackContext = {
        mode: "playlist",
        playlistId: "pl_queue",
        playlistName: "Play Queue",
        queue: [currentEpisode, nextEpisode],
      };
      const playNextSpy = vi.spyOn(
        audioService as any,
        "playNextFromQueueIfAvailable",
      );

      let resolveEnd: ((value: unknown) => void) | null = null;
      vi.mocked((podcastApi.session as any).endV2).mockReturnValueOnce(
        new Promise((resolve) => {
          resolveEnd = resolve;
        }),
      );

      const status = {
        currentTime: 98,
        didJustFinish: false,
        duration: 100,
        isLoaded: true,
        isBuffering: false,
        playing: true,
      };

      const firstFinish = (audioService as any).onPlaybackStatusUpdate(status);
      await flushMicrotasksUntil(
        () => vi.mocked((podcastApi.session as any).endV2).mock.calls.length > 0,
      );

      const secondFinish = (audioService as any).onPlaybackStatusUpdate(status);
      await vi.runOnlyPendingTimersAsync();
      await secondFinish;

      resolveEnd?.({
        accepted: true,
        applied_delta_seconds: 1,
        server_total_active_seconds: 6,
        last_seq: 2,
      });
      await vi.runOnlyPendingTimersAsync();
      await firstFinish;

      expect(playNextSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not auto-advance after a stale finish resolves during explicit replay", async () => {
    vi.useFakeTimers();
    try {
      const currentEpisode = {
        id: 42,
        title: "Playlist current episode",
        audio_url: "https://example.com/playlist-current.mp3",
        duration_seconds: 100,
        position_seconds: 0,
        is_finished: false,
      } as any;
      const nextEpisode = {
        id: 43,
        title: "Playlist next episode",
        audio_url: "https://example.com/playlist-next.mp3",
        duration_seconds: 80,
        position_seconds: 0,
        is_finished: false,
      } as any;
      const replayPlayer = createMockPlayer();

      usePodcastStore.getState().setEpisode(currentEpisode);
      usePodcastStore.getState().setIsPlaying(true);
      (audioService as any).sessionId = 123;
      (audioService as any).sessionToken = "token-123";
      (audioService as any).playbackContext = {
        mode: "playlist",
        playlistId: "pl_queue",
        playlistName: "Play Queue",
        queue: [currentEpisode, nextEpisode],
      };

      let resolveEnd: ((value: unknown) => void) | null = null;
      vi.mocked((podcastApi.session as any).endV2).mockReturnValueOnce(
        new Promise((resolve) => {
          resolveEnd = resolve;
        }),
      );
      vi.mocked((podcastApi.session as any).startV2).mockResolvedValueOnce({
        session_id: 456,
        session_token: "token-456",
        tracking_version: 2,
        started_at: "2026-01-01T00:00:01Z",
      });
      vi.mocked(createAudioPlayer).mockReturnValue(replayPlayer as any);

      const finishPromise = (audioService as any).onPlaybackStatusUpdate({
        currentTime: 98,
        didJustFinish: false,
        duration: 100,
        isLoaded: true,
        isBuffering: false,
        playing: true,
      });
      await flushMicrotasksUntil(
        () => vi.mocked((podcastApi.session as any).endV2).mock.calls.length > 0,
      );

      const replayPromise = audioService.playEpisode(
        currentEpisode,
        0,
        "normal",
        {
          mode: "playlist",
          playlistId: "pl_queue",
          playlistName: "Play Queue",
          queue: [currentEpisode, nextEpisode],
        },
      );
      await vi.runOnlyPendingTimersAsync();
      await replayPromise;

      resolveEnd?.({
        accepted: true,
        applied_delta_seconds: 1,
        server_total_active_seconds: 6,
        last_seq: 2,
      });
      await vi.runOnlyPendingTimersAsync();
      await finishPromise;

      expect(usePodcastStore.getState().currentEpisode?.id).toBe(42);
      expect(usePodcastStore.getState().position).toBe(0);
      expect(replayPlayer.play).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not finish Media3 paused near the end without native completion", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).media3PlaybackSession = { remove: vi.fn() };
      (audioService as any).media3PlaybackGeneration = 1;
      usePodcastStore.getState().setEpisode({
        id: 42,
        title: "Media3 near-end pause episode",
        audio_url: "https://example.com/media3-near-end.mp3",
        duration_seconds: 100,
        position_seconds: 0,
        is_finished: false,
      } as any);
      usePodcastStore.getState().setIsPlaying(true);
      (audioService as any).sessionId = 123;
      (audioService as any).sessionToken = "token-123";

      await (audioService as any).onMedia3PlaybackStatusUpdate(
        createMedia3Status({
          currentTime: 98,
          duration: 100,
          durationMillis: 100_000,
          isBuffering: false,
          playing: false,
          positionMillis: 98_000,
        }),
        1,
      );

      expect(usePodcastStore.getState().isPlaying).toBe(false);
      expect(usePodcastStore.getState().currentEpisode?.is_finished).toBe(false);
      expect((podcastApi.session as any).endV2).not.toHaveBeenCalled();
      expect(notifyContentProgressChanged).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1000);
      expect((podcastApi.session as any).ingestV2).toHaveBeenCalledWith(
        expect.objectContaining({
          session_id: 123,
          session_token: "token-123",
          position_seconds: 98,
          duration_seconds: 100,
          is_playing: false,
          reason: "pause",
          is_finished: false,
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("finishes a Media3 near-end stream only while native playback is active", async () => {
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).media3PlaybackGeneration = 1;
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Media3 near-end active episode",
      audio_url: "https://example.com/media3-near-end-active.mp3",
      duration_seconds: 100,
      position_seconds: 0,
      is_finished: false,
    } as any);
    usePodcastStore.getState().setIsPlaying(true);
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 98,
        duration: 100,
        durationMillis: 100_000,
        isBuffering: false,
        playing: true,
        positionMillis: 98_000,
      }),
      1,
    );

    expect(usePodcastStore.getState().isPlaying).toBe(false);
    expect(usePodcastStore.getState().currentEpisode?.is_finished).toBe(true);
    expect((podcastApi.session as any).endV2).toHaveBeenCalledWith(
      expect.objectContaining({
        position_seconds: 100,
        is_finished: true,
        reason: "end",
      }),
    );
    expect(notifyContentProgressChanged).toHaveBeenCalledWith({
      sourceType: "podcast",
      contentId: "42",
      status: "finished",
      origin: "mobile",
    });
  });

  it("finishes Media3 playback on explicit native completion even when playing is false", async () => {
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).media3PlaybackGeneration = 1;
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Media3 explicit finish episode",
      audio_url: "https://example.com/media3-finished.mp3",
      duration_seconds: 100,
      position_seconds: 0,
      is_finished: false,
    } as any);
    usePodcastStore.getState().setIsPlaying(true);
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 100,
        didJustFinish: true,
        duration: 100,
        durationMillis: 100_000,
        isBuffering: false,
        playing: false,
        positionMillis: 100_000,
      }),
      1,
    );

    expect(usePodcastStore.getState().isPlaying).toBe(false);
    expect(usePodcastStore.getState().currentEpisode?.is_finished).toBe(true);
    expect((podcastApi.session as any).endV2).toHaveBeenCalledWith(
      expect.objectContaining({
        position_seconds: 100,
        is_finished: true,
        reason: "end",
      }),
    );
  });

  it("reconciles Media3 native queue transitions after background auto-advance", async () => {
    const currentEpisode = {
      id: 42,
      title: "Media3 queue current",
      audio_url: "https://example.com/media3-current.mp3",
      duration_seconds: 100,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const nextEpisode = {
      id: 43,
      title: "Media3 queue next",
      audio_url: "https://example.com/media3-next.mp3",
      duration_seconds: 80,
      position_seconds: 0,
      is_finished: false,
    } as any;
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).playerGeneration = 1;
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackDurationSeconds = 100;
    (audioService as any).playbackContext = {
      mode: "playlist",
      playlistId: "pl_learning",
      playlistName: "Learning Queue",
      queue: [currentEpisode, nextEpisode],
    };
    usePodcastStore.getState().setEpisode(currentEpisode);
    usePodcastStore.getState().setIsPlaying(true);
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    vi.mocked((podcastApi.session as any).startV2).mockResolvedValueOnce({
      session_id: 456,
      session_token: "token-456",
      tracking_version: 2,
      started_at: "2026-01-01T00:00:01Z",
    });

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 2,
        didJustFinish: false,
        duration: 80,
        durationMillis: 80_000,
        mediaId: "43",
        mediaItemIndex: 1,
        playing: true,
        positionMillis: 2_000,
      }),
      1,
    );

    expect(usePodcastStore.getState().currentEpisode).toEqual(
      expect.objectContaining({ id: 43, title: "Media3 queue next" }),
    );
    expect(notifyContentProgressChanged).toHaveBeenCalledWith({
      sourceType: "podcast",
      contentId: "42",
      status: "finished",
      origin: "mobile",
    });
    expect((podcastApi.session as any).endV2).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: 123,
        is_finished: true,
        reason: "end",
      }),
    );
    expect((podcastApi.session as any).startV2).toHaveBeenCalledWith(
      43,
      "normal",
      expect.objectContaining({ playlistId: "pl_learning" }),
    );
    expect((audioService as any).sessionId).toBe(456);
  });

  it("does not mark downloaded episodes finished from near-end logic before duration is known", async () => {
    const episode = {
      id: 42,
      guid: "episode-42",
      title: "Pending duration episode",
      audio_url: "file:///podcasts/42.mp3",
      transcript_status: "not_started",
      position_seconds: 0,
      is_finished: false,
    } as any;
    const scopeId = "account=demo|backend=local";
    usePodcastStore.getState().setEpisode(episode);
    useDownloadStore.getState().addDownload(
      episode,
      "file:///podcasts/42.mp3",
      1024,
      scopeId,
    );
    (audioService as any).currentPlaybackScopeId = scopeId;

    await (audioService as any).onPlaybackStatusUpdate({
      currentTime: 0,
      didJustFinish: false,
      duration: undefined,
      isLoaded: true,
      isBuffering: false,
      playing: false,
    });

    const downloads = Object.values(useDownloadStore.getState().downloads);
    expect(downloads[0]?.episode.is_finished).toBe(false);
    expect(usePodcastStore.getState().currentEpisode?.is_finished).toBe(false);
    expect(notifyContentProgressChanged).not.toHaveBeenCalled();
  });

  it("does not fall back to legacy podcast session endpoints when v2 start fails", async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked((podcastApi.session as any).startV2).mockRejectedValueOnce(
      new Error("v2 unavailable"),
    );
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Stats episode",
        audio_url: "https://example.com/stats.mp3",
        duration_seconds: 60,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect((podcastApi.session as any).start).not.toHaveBeenCalled();
      expect((podcastApi.session as any).update).not.toHaveBeenCalled();
      expect((podcastApi.session as any).end).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
      vi.useRealTimers();
    }
  });

  it("cleans up the native player if playback setup fails", async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const failedPlayer = createMockPlayer({
        seekTo: vi.fn().mockRejectedValue(new Error("seek failed")),
      });
      vi.mocked(createAudioPlayer).mockReturnValue(failedPlayer as any);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode(
        {
          id: 45,
          title: "Failed episode",
          audio_url: "https://example.com/fail.mp3",
          duration_seconds: 60,
        } as any,
        12,
      );

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(failedPlayer.clearLockScreenControls).toHaveBeenCalledOnce();
      expect(failedPlayer.remove).toHaveBeenCalledOnce();
      expect((audioService as any).player).toBeNull();
      expect((audioService as any).isLoaded).toBe(false);
      expect(usePodcastStore.getState().isPlaying).toBe(false);
    } finally {
      error.mockRestore();
      vi.useRealTimers();
    }
  });

  it("keeps resume loading until native status confirms playback", async () => {
    usePodcastStore.getState().setIsPlaying(false);
    usePodcastStore.getState().setBuffering(false);

    await audioService.resume();

    expect(usePodcastStore.getState().isBuffering).toBe(true);
    expect(usePodcastStore.getState().isPlaying).toBe(false);

    await (audioService as any).onPlaybackStatusUpdate({
      currentTime: 1.3,
      didJustFinish: false,
      duration: 60,
      isBuffering: false,
      isLoaded: true,
      playing: true,
    });

    expect(usePodcastStore.getState().isBuffering).toBe(false);
    expect(usePodcastStore.getState().isPlaying).toBe(true);
  });

  it("rebuilds a stale native player when resume never confirms playback", async () => {
    vi.useFakeTimers();
    try {
      const stalePlayer = createMockPlayer({
        currentStatus: {
          currentTime: 37,
          duration: 120,
          isBuffering: false,
          playing: false,
        },
        play: vi.fn(() => {
          stalePlayer.playing = false;
          stalePlayer.currentStatus.playing = false;
        }),
      });
      const freshPlayer = createMockPlayer();
      vi.mocked(createAudioPlayer).mockReturnValue(freshPlayer as any);
      (audioService as any).player = stalePlayer;
      (audioService as any).isLoaded = true;
      usePodcastStore.getState().setEpisode({
        id: 42,
        title: "Paused episode",
        audio_url: "https://example.com/paused.mp3",
        duration_seconds: 120,
      } as any);
      usePodcastStore.getState().setProgress(37_000, 120_000);
      usePodcastStore.getState().setIsPlaying(false);

      await audioService.resume();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(4500);
      await vi.runOnlyPendingTimersAsync();

      expect(stalePlayer.play).toHaveBeenCalledOnce();
      expect(stalePlayer.remove).toHaveBeenCalledOnce();
      expect(createAudioPlayer).toHaveBeenCalledWith(
        { uri: "https://example.com/paused.mp3" },
        expect.objectContaining({ updateInterval: expect.any(Number) }),
      );
      expect(freshPlayer.seekTo).toHaveBeenCalledWith(37);
      expect(freshPlayer.play).toHaveBeenCalledOnce();
      expect(usePodcastStore.getState().currentEpisode?.id).toBe(42);
      expect(usePodcastStore.getState().isPlaying).toBe(false);
      expect(usePodcastStore.getState().isBuffering).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not rebuild when playback position is actually advancing", async () => {
    vi.useFakeTimers();
    try {
      const livePlayer = createMockPlayer({
        currentStatus: {
          currentTime: 50,
          duration: 120,
          isBuffering: false,
          playing: true,
        },
      });
      vi.mocked(createAudioPlayer).mockReturnValue(
        createMockPlayer() as any,
      );
      (audioService as any).player = livePlayer;
      (audioService as any).isLoaded = true;
      usePodcastStore.getState().setEpisode({
        id: 50,
        title: "Advancing episode",
        audio_url: "https://example.com/advancing.mp3",
        duration_seconds: 120,
      } as any);
      usePodcastStore.getState().setProgress(50_000, 120_000);
      usePodcastStore.getState().setIsPlaying(false);

      await audioService.resume();
      await vi.advanceTimersByTimeAsync(0);

      // Native confirms playback by advancing the clock past the threshold.
      await (audioService as any).onPlaybackStatusUpdate({
        currentTime: 51,
        didJustFinish: false,
        duration: 120,
        isBuffering: false,
        isLoaded: true,
        playing: true,
      });

      await vi.advanceTimersByTimeAsync(5000);

      expect(livePlayer.remove).not.toHaveBeenCalled();
      expect(createAudioPlayer).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("defers rebuild while native reports buffering during a slow CDN load", async () => {
    vi.useFakeTimers();
    try {
      const bufferingPlayer = createMockPlayer({
        currentStatus: {
          currentTime: 0,
          duration: 0,
          isBuffering: true,
          playing: false,
        },
      });
      vi.mocked(createAudioPlayer).mockReturnValue(
        createMockPlayer() as any,
      );
      (audioService as any).player = bufferingPlayer;
      (audioService as any).isLoaded = true;
      usePodcastStore.getState().setEpisode({
        id: 51,
        title: "Slow CDN episode",
        audio_url: "https://example.com/slow.mp3",
        duration_seconds: 600,
      } as any);
      usePodcastStore.getState().setIsPlaying(false);

      await audioService.resume();
      await vi.advanceTimersByTimeAsync(0);

      // Native reports buffering at the 2s mark - probe should remember it.
      await (audioService as any).onPlaybackStatusUpdate({
        currentTime: 0,
        didJustFinish: false,
        duration: 0,
        isBuffering: true,
        isLoaded: true,
        playing: false,
      });

      await vi.advanceTimersByTimeAsync(5000);

      expect(bufferingPlayer.remove).not.toHaveBeenCalled();
      expect(createAudioPlayer).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the loading spinner when resume never confirms within the hard timeout", async () => {
    vi.useFakeTimers();
    try {
      const bufferingPlayer = createMockPlayer({
        currentStatus: {
          currentTime: 0,
          duration: 0,
          isBuffering: true,
          playing: false,
        },
      });
      (audioService as any).player = bufferingPlayer;
      (audioService as any).isLoaded = true;
      usePodcastStore.getState().setEpisode({
        id: 52,
        title: "Stuck buffering episode",
        audio_url: "https://example.com/stuck.mp3",
        duration_seconds: 600,
      } as any);
      usePodcastStore.getState().setIsPlaying(false);

      await audioService.resume();
      await vi.advanceTimersByTimeAsync(0);

      await (audioService as any).onPlaybackStatusUpdate({
        currentTime: 0,
        didJustFinish: false,
        duration: 0,
        isBuffering: true,
        isLoaded: true,
        playing: false,
      });

      await vi.advanceTimersByTimeAsync(16_000);

      expect(usePodcastStore.getState().isBuffering).toBe(false);
      expect(usePodcastStore.getState().isPlaying).toBe(false);
      expect((audioService as any).pendingInitialPlayback).toBe(false);
      expect((audioService as any).resumeProbe).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rebuilds an unloaded native player instead of reusing the stale reference", async () => {
    vi.useFakeTimers();
    try {
      const stalePlayer = createMockPlayer();
      const freshPlayer = createMockPlayer();
      vi.mocked(createAudioPlayer).mockReturnValue(freshPlayer as any);
      (audioService as any).player = stalePlayer;
      (audioService as any).isLoaded = false;
      usePodcastStore.getState().setEpisode({
        id: 43,
        title: "Unloaded episode",
        audio_url: "https://example.com/unloaded.mp3",
        duration_seconds: 90,
      } as any);
      usePodcastStore.getState().setProgress(12_000, 90_000);

      await audioService.resume();
      await vi.runOnlyPendingTimersAsync();

      expect(stalePlayer.remove).toHaveBeenCalledOnce();
      expect(createAudioPlayer).toHaveBeenCalledWith(
        { uri: "https://example.com/unloaded.mp3" },
        expect.objectContaining({ updateInterval: expect.any(Number) }),
      );
      expect(freshPlayer.seekTo).toHaveBeenCalledWith(12);
      expect(freshPlayer.play).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not restart a stale resume after the player is cleared", async () => {
    vi.useFakeTimers();
    try {
      let resolveEnd: (value: any) => void = () => {};
      vi.mocked((podcastApi.session as any).endV2).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveEnd = resolve;
          }),
      );
      const stalePlayer = createMockPlayer({
        currentStatus: {
          currentTime: 15,
          duration: 120,
          isBuffering: false,
          playing: false,
        },
        play: vi.fn(() => {
          stalePlayer.playing = false;
          stalePlayer.currentStatus.playing = false;
        }),
      });
      const freshPlayer = createMockPlayer();
      vi.mocked(createAudioPlayer).mockReturnValue(freshPlayer as any);
      (audioService as any).player = stalePlayer;
      (audioService as any).isLoaded = true;
      (audioService as any).sessionId = 123;
      (audioService as any).sessionToken = "token-123";
      usePodcastStore.getState().setEpisode({
        id: 44,
        title: "Cleared episode",
        audio_url: "https://example.com/cleared.mp3",
        duration_seconds: 120,
      } as any);

      await audioService.resume();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(4500);
      expect(stalePlayer.remove).toHaveBeenCalledOnce();

      usePodcastStore.getState().reset();
      resolveEnd({ accepted: true, last_seq: 1 });
      await Promise.resolve();
      await vi.runOnlyPendingTimersAsync();

      expect(createAudioPlayer).not.toHaveBeenCalled();
      expect(usePodcastStore.getState().currentEpisode).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies playback rate to the loaded native sound", async () => {
    await (audioService as any).setRate(1.5);

    expect(usePodcastStore.getState().playbackRate).toBe(1.5);
    expect(player.shouldCorrectPitch).toBe(true);
    expect(player.setPlaybackRate).toHaveBeenCalledWith(1.5, "medium");
  });

  it("starts new episodes with the selected playback rate", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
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

      expect(createAudioPlayer).toHaveBeenCalledWith(
        { uri: "https://example.com/fast.mp3" },
        expect.objectContaining({ updateInterval: expect.any(Number) }),
      );
      expect(player.shouldCorrectPitch).toBe(true);
      expect(player.setPlaybackRate).toHaveBeenCalledWith(1.25, "medium");
    } finally {
      vi.useRealTimers();
    }
  });

  it("registers the active podcast episode for system lock screen controls", async () => {
    vi.useFakeTimers();
    try {
      const player = createMockPlayer({
        currentStatus: {
          currentTime: 0,
          playing: true,
        },
      });
      vi.mocked(createAudioPlayer).mockReturnValue(player as any);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 44,
        title: "Status bar episode",
        audio_url: "https://example.com/status.mp3",
        image_url: "https://example.com/status.jpg",
        duration_seconds: 60,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(createAudioPlayer).toHaveBeenCalledWith(
        { uri: "https://example.com/status.mp3" },
        expect.objectContaining({ updateInterval: expect.any(Number) }),
      );
      expect(player.setActiveForLockScreen).toHaveBeenCalledWith(
        true,
        expect.objectContaining({
          title: "Status bar episode",
          artist: "LumoraLingo Podcast",
          artworkUrl: "https://example.com/status.jpg",
        }),
        expect.objectContaining({
          showSeekBackward: true,
          showSeekForward: true,
        }),
      );
      expect(player.play).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not use Expo lock screen controls for Android Expo fallback playback", async () => {
    vi.useFakeTimers();
    try {
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(false);
      const fallbackPlayer = createMockPlayer();
      vi.mocked(createAudioPlayer).mockReturnValue(fallbackPlayer as any);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 44,
        title: "Android Expo fallback episode",
        audio_url: "https://example.com/android-fallback.mp3",
        image_url: "https://example.com/status.jpg",
        duration_seconds: 60,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(createAudioPlayer).toHaveBeenCalledWith(
        { uri: "https://example.com/android-fallback.mp3" },
        expect.objectContaining({ updateInterval: expect.any(Number) }),
      );
      expect(fallbackPlayer.setActiveForLockScreen).not.toHaveBeenCalled();

      audioService.updateEpisodeMetadata({
        id: 44,
        title: "Android Expo fallback episode",
        audio_url: "https://example.com/android-fallback.mp3",
        image_url: "https://example.com/updated.jpg",
        duration_seconds: 60,
      } as any);

      expect(fallbackPlayer.updateLockScreenMetadata).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops retrying lock screen activation after expo-audio service binding fails", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const failedPlayer = createMockPlayer({
        setActiveForLockScreen: vi.fn(() => {
          throw new Error("service binding failed");
        }),
      });
      const secondPlayer = createMockPlayer();
      vi.mocked(createAudioPlayer)
        .mockReturnValueOnce(failedPlayer as any)
        .mockReturnValueOnce(secondPlayer as any);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const firstPlay = audioService.playEpisode({
        id: 44,
        title: "Status bar episode",
        audio_url: "https://example.com/status.mp3",
        duration_seconds: 60,
      } as any);
      await vi.runOnlyPendingTimersAsync();
      await firstPlay;

      const secondPlay = audioService.playEpisode({
        id: 45,
        title: "Next status bar episode",
        audio_url: "https://example.com/status-next.mp3",
        duration_seconds: 60,
      } as any);
      await vi.runOnlyPendingTimersAsync();
      await secondPlay;

      expect(failedPlayer.setActiveForLockScreen).toHaveBeenCalledOnce();
      expect(secondPlayer.setActiveForLockScreen).not.toHaveBeenCalled();
      expect(secondPlayer.play).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("refreshes lock screen metadata when an active episode gains cover art", () => {
    usePodcastStore.getState().setEpisode({
      id: 44,
      title: "Status bar episode",
      audio_url: "https://example.com/status.mp3",
    } as any);

    audioService.updateEpisodeMetadata({
      id: 44,
      title: "Status bar episode",
      audio_url: "https://example.com/status.mp3",
      image_url: "https://example.com/status.jpg",
    } as any);

    expect(player.updateLockScreenMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        artworkUrl: "https://example.com/status.jpg",
        title: "Status bar episode",
      }),
    );
  });

  it("stops retrying lock screen metadata updates after service connection fails", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      player.updateLockScreenMetadata = vi.fn(() => {
        throw new Error("service not connected enableBackgroundPlayback");
      });
      usePodcastStore.getState().setEpisode({
        id: 44,
        title: "Status bar episode",
        audio_url: "https://example.com/status.mp3",
      } as any);

      const episode = {
        id: 44,
        title: "Status bar episode",
        audio_url: "https://example.com/status.mp3",
        image_url: "https://example.com/status.jpg",
      } as any;
      audioService.updateEpisodeMetadata(episode);
      audioService.updateEpisodeMetadata(episode);

      expect(player.updateLockScreenMetadata).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  });

  it("replaces feed fallback artwork when same episode later has specific artwork", async () => {
    usePodcastStore.getState().setEpisode({
      id: 44,
      title: "Status bar episode",
      audio_url: "https://example.com/status.mp3",
      image_url: "https://example.com/feed.jpg",
    } as any);

    await audioService.playEpisode({
      id: 44,
      title: "Status bar episode",
      audio_url: "https://example.com/status.mp3",
      image_url: "https://example.com/episode.jpg",
    } as any);

    expect(usePodcastStore.getState().currentEpisode?.image_url).toBe(
      "https://example.com/episode.jpg",
    );
    expect(player.updateLockScreenMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        artworkUrl: "https://example.com/episode.jpg",
      }),
    );
  });

  it("refreshes same-episode lock screen metadata when fallback feed metadata changes", async () => {
    usePodcastStore.getState().setEpisode({
      id: 44,
      title: "Status bar episode",
      audio_url: "https://example.com/status.mp3",
    } as any);

    await audioService.playEpisode({
      id: 44,
      title: "Status bar episode",
      audio_url: "https://example.com/status.mp3",
      feed: {
        image_url: "https://example.com/feed.jpg",
        title: "Feed title",
      },
    } as any);

    expect(usePodcastStore.getState().currentEpisode).toEqual(
      expect.objectContaining({
        feed: expect.objectContaining({
          image_url: "https://example.com/feed.jpg",
          title: "Feed title",
        }),
      }),
    );
    expect(player.updateLockScreenMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        artist: "Feed title",
        artworkUrl: "https://example.com/feed.jpg",
      }),
    );
  });

  it("keeps Media3 same-episode metadata refresh scoped to store state", async () => {
    const media3Session = {
      getStats: vi.fn(() => null),
      pause: vi.fn(),
      remove: vi.fn(),
      resume: vi.fn(),
      seek: vi.fn(),
      setPcmEnabled: vi.fn(),
      setPlaybackRate: vi.fn(),
      updateMetadata: vi.fn(),
    };
    (audioService as any).player = null;
    (audioService as any).media3PlaybackSession = media3Session;
    usePodcastStore.getState().setEpisode({
      id: 44,
      title: "Status bar episode",
      audio_url: "https://example.com/status.mp3",
    } as any);
    usePodcastStore.getState().setIsPlaying(true);

    await audioService.playEpisode({
      id: 44,
      title: "Status bar episode",
      audio_url: "https://example.com/status.mp3",
      feed: {
        image_url: "https://example.com/feed.jpg",
        title: "Feed title",
      },
    } as any);

    expect(usePodcastStore.getState().currentEpisode).toEqual(
      expect.objectContaining({
        feed: expect.objectContaining({
          image_url: "https://example.com/feed.jpg",
          title: "Feed title",
        }),
      }),
    );
    expect(media3Session.updateMetadata).not.toHaveBeenCalled();
    expect(player.updateLockScreenMetadata).not.toHaveBeenCalled();
  });

  it("does not expose background buffering as a blocking loading state while audio is playing", async () => {
    usePodcastStore.getState().setIsPlaying(true);
    usePodcastStore.getState().setBuffering(false);

    await (audioService as any).onPlaybackStatusUpdate({
      currentTime: 2,
      didJustFinish: false,
      duration: 60,
      isLoaded: true,
      isBuffering: true,
      playing: true,
    });

    expect(usePodcastStore.getState().isPlaying).toBe(true);
    expect(usePodcastStore.getState().isBuffering).toBe(false);
  });

  it("syncs position when system media controls pause playback", async () => {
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

      await (audioService as any).onPlaybackStatusUpdate({
        currentTime: 8.5,
        didJustFinish: false,
        duration: 60,
        isBuffering: false,
        isLoaded: true,
        playing: false,
      });

      expect(usePodcastStore.getState().isPlaying).toBe(false);
      expect(podcastApi.syncPosition).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1000);
      expect(podcastApi.syncPosition).toHaveBeenCalledWith(
        42,
        8.5,
        "device-a",
        "ios",
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
