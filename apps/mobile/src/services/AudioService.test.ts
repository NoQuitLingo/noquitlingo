import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useDownloadStore,
  usePodcastStore,
  useSettingsStore,
} from "@lumoralingo/store";
import { createAudioPlayer } from "expo-audio";
import { authService, podcastApi } from "@lumoralingo/api";
import { notifyContentProgressChanged } from "@lumoralingo/shared";
import { getInfoAsync } from "expo-file-system/legacy";
import { AppState, InteractionManager, Platform } from "react-native";
import {
  ackMedia3PodcastProgressSnapshots,
  getPendingMedia3PodcastProgressSnapshots,
  isMedia3AudioAvailable,
  startMedia3Audio,
  startMedia3PcmTap,
} from "../features/podcast/media3Audio";
import { Media3PodcastBackend } from "./podcastPlaybackBackend";
import {
  invalidateMobilePersistenceScopeCache,
  refreshActiveNativePodcastSyncScopeId,
} from "../lib/persistenceScope";
import { mobileMMKV } from "../lib/mmkvStorage";

const appStateListeners = vi.hoisted(
  () => new Set<(state: string) => void>(),
);

vi.mock("expo-audio", () => ({
  createAudioPlayer: vi.fn(),
  setAudioModeAsync: vi.fn(),
}));

vi.mock("expo-file-system/legacy", () => ({
  getInfoAsync: vi.fn(),
}));

vi.mock("expo-crypto", () => ({
  randomUUID: vi.fn(() => "test-native-scope"),
}));

vi.mock("react-native", () => ({
  AppState: {
    addEventListener: vi.fn((_event: string, listener: (state: string) => void) => {
      appStateListeners.add(listener);
      return {
        remove: vi.fn(() => {
          appStateListeners.delete(listener);
        }),
      };
    }),
  },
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
    getPlaybackTokens: vi.fn(),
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
    getPositionPreflight: vi.fn(),
    syncCompletionPosition: vi.fn(),
    repairPositionConditional: vi.fn(),
    recordNativeListeningCatchup: vi.fn(),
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
  ackMedia3PodcastProgressSnapshots: vi.fn(),
  getPendingMedia3PodcastProgressSnapshots: vi.fn(),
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
    syncScopeId: "test-native-scope",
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

  beforeEach(async () => {
    vi.clearAllMocks();
    mobileMMKV.clearAll();
    invalidateMobilePersistenceScopeCache();
    await refreshActiveNativePodcastSyncScopeId();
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
    vi.mocked((podcastApi as any).getPlaybackTokens).mockImplementation(
      (episodeIds: number[]) =>
        Promise.resolve({
          tokens: episodeIds.map((episodeId) => ({
            episode_id: episodeId,
            media_token: `media-token-${episodeId}`,
            expires_in: 43200,
          })),
        }),
    );
    vi.mocked(podcastApi.syncPosition).mockResolvedValue(undefined as any);
    vi.mocked((podcastApi as any).getPositionPreflight).mockResolvedValue({
      exists: false,
      position_seconds: 0,
      duration_seconds: 0,
      is_finished: false,
      server_timestamp: 0,
      progress_version: null,
      progress_percent: null,
    });
    vi.mocked((podcastApi as any).syncCompletionPosition).mockResolvedValue({
      success: true,
      outcome: "applied",
      applied: true,
      equivalent: false,
      conflict: false,
      state: {
        exists: true,
        position_seconds: 60,
        duration_seconds: 60,
        is_finished: true,
        server_timestamp: 0,
        progress_version: 1,
      },
    });
    vi.mocked((podcastApi as any).repairPositionConditional).mockResolvedValue({
      success: true,
      outcome: "applied",
      applied: true,
      equivalent: false,
      conflict: false,
      state: {
        exists: true,
        position_seconds: 10,
        duration_seconds: 60,
        is_finished: false,
        server_timestamp: 0,
        progress_version: 1,
      },
    });
    vi.mocked((podcastApi as any).recordNativeListeningCatchup).mockResolvedValue({
      accepted: true,
      applied_delta_seconds: 10,
      equivalent: false,
    });
    vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValue([]);
    vi.mocked(ackMedia3PodcastProgressSnapshots).mockResolvedValue([]);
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
    vi.mocked(getInfoAsync).mockResolvedValue({ exists: false } as any);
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
    (audioService as any).sessionEpisodeId = null;
    (audioService as any).sessionSeq = 0;
    (audioService as any).playbackIntent = null;
    (audioService as any).pendingInitialPlayback = false;
    (audioService as any).currentLocalAudioUri = null;
    (audioService as any).currentPlaybackAudioUri = null;
    (audioService as any).currentPlaybackScopeId = null;
    (audioService as any).hasMarkedCurrentEpisodeFinished = false;
    (audioService as any).playbackContext = { mode: "single" };
    (audioService as any).lockScreenControlsUnavailable = false;
    const initialPlaybackProbe = (audioService as any).initialPlaybackProbe;
    if (initialPlaybackProbe?.hardTimer) {
      clearTimeout(initialPlaybackProbe.hardTimer);
    }
    (audioService as any).initialPlaybackProbe = null;
    (audioService as any).media3PlaybackDurationSeconds = 0;
    (audioService as any).media3PlaybackGeneration = 0;
    (audioService as any).media3NativeQueueEpisodeIds = [];
    (audioService as any).media3NativeQueueEpisodesById = new Map();
    (audioService as any).media3PlaybackPositionSeconds = 0;
    (audioService as any).media3PlaybackSession = null;
    (audioService as any).media3PlaybackSourceGeneration = null;
    const media3ResumeProbe = (audioService as any).media3ResumeProbe;
    if (media3ResumeProbe) {
      if (media3ResumeProbe.softTimer) clearTimeout(media3ResumeProbe.softTimer);
      if (media3ResumeProbe.hardTimer) clearTimeout(media3ResumeProbe.hardTimer);
    }
    (audioService as any).media3ResumeProbe = null;
    (audioService as any).media3LedgerReconciliationInFlight = null;
    (audioService as any).processedMedia3CompletionKeys = new Set();
    (audioService as any).lastMedia3LedgerReconcileAtMs = 0;
    (audioService as any).lastLoggedMedia3LedgerSeq = 0;
    (audioService as any).media3TapLiveCaptionControls = null;
    (audioService as any).media3TapLiveCaptionPlayer = null;
    (audioService as any).media3TapLiveCaptionPositionSeconds = null;
    (audioService as any).playbackHandle = null;
    (audioService as any).queuedSessionSync = null;
    (audioService as any).syncSessionInFlight = null;
    (audioService as any).appStateSubscription = null;
    (audioService as any).playerGeneration = 0;
    (audioService as any).audioCommandId = 0;
    appStateListeners.clear();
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

  it("checkpoints native podcast facts when the app returns active", async () => {
    const checkpointSpy = vi
      .spyOn(audioService, "checkpoint")
      .mockResolvedValue(undefined);

    await audioService.init();
    expect(AppState.addEventListener).toHaveBeenCalledWith(
      "change",
      expect.any(Function),
    );

    const listener = [...appStateListeners][0];
    expect(listener).toBeDefined();
    listener?.("background");
    expect(checkpointSpy).not.toHaveBeenCalled();

    listener?.("active");
    expect(checkpointSpy).toHaveBeenCalledTimes(1);

    checkpointSpy.mockRestore();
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

  it("waits for previous Media3 Live CC tap cleanup before starting a new tap", async () => {
    (Platform as any).OS = "android";
    vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
    let resolvePreviousRemove: (() => void) | null = null;
    const previousRemove = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolvePreviousRemove = resolve;
        }),
    );
    (audioService as any).media3TapLiveCaptionControls = {
      remove: previousRemove,
    };
    vi.mocked(startMedia3Audio).mockResolvedValue({
      getStats: vi.fn(() => null),
      pause: vi.fn(),
      remove: vi.fn(),
      resume: vi.fn(),
      seek: vi.fn(),
      setPlaybackRate: vi.fn(),
    } as any);

    let settled = false;
    const startPromise = audioService
      .startLiveCaptionSampleStream(
        vi.fn(),
        "https://cdn.example.test/podcast.mp3",
      )
      .then((subscription) => {
        settled = true;
        return subscription;
      });

    await flushMicrotasksUntil(() => previousRemove.mock.calls.length > 0);
    expect(previousRemove).toHaveBeenCalledOnce();
    expect(startMedia3Audio).not.toHaveBeenCalled();
    expect(settled).toBe(false);

    resolvePreviousRemove?.();
    await expect(startPromise).resolves.not.toBeNull();
    expect(startMedia3Audio).toHaveBeenCalledOnce();
    expect(settled).toBe(true);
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
          uri: "https://api.example.com/api/podcast/episode/42/download?media_token=media-token-42",
        },
        { updateInterval: 500 },
      );
      expect(podcastApi.getPlaybackTokens).toHaveBeenCalledWith([42]);
      expect(authService.authFetch).not.toHaveBeenCalledWith(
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
          syncScopeId: "test-native-scope",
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

  it("uses the podcast channel name for the Android system media subtitle", async () => {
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

      const playPromise = audioService.playEpisode(
        {
          id: 42,
          title: "The Stubborn Genius of James Dyson",
          audio_url: "https://cdn.example.com/android-media3.mp3",
          duration_seconds: 60,
        } as any,
        undefined,
        "normal",
        {
          mode: "channel",
          feedId: 7,
          feedTitle: "Acquired",
          sourceName: "Acquired",
        },
      );

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      const request = vi.mocked(startMedia3Audio).mock.calls[0]?.[0] as any;
      expect(request.artist).toBe("Acquired");
      expect(usePodcastStore.getState().currentEpisode?.feed_title).toBe(
        "Acquired",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("surfaces a terminal Media3 network failure at the last reported position", async () => {
    vi.useFakeTimers();
    try {
      const media3Session = {
        getStats: vi.fn(() => ({ sourceGeneration: 1 })),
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
        title: "Interrupted Media3 episode",
        audio_url: "https://cdn.example.com/interrupted.mp3",
        duration_seconds: 120,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      const listeners = vi.mocked(startMedia3Audio).mock.calls[0]?.[1];
      listeners?.onEvent?.({
        type: "playback_failed",
        timestampMs: 1_000,
        category: "network_timeout",
        recoverable: true,
        positionMs: 37_500,
        mediaId: "42",
        errorCodeName: "ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT",
        sourceGeneration: 1,
      });

      const store = usePodcastStore.getState();
      expect(store.playbackError).toEqual({
        category: "network_timeout",
        recoverable: true,
        positionMillis: 37_500,
        mediaId: "42",
        errorCodeName: "ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT",
      });
      expect(store.position).toBe(37_500);
      expect(store.duration).toBe(120_000);
      expect(store.isPlaying).toBe(false);
      expect(store.isBuffering).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes the proxy URL and rebuilds Media3 from the failure position on retry", async () => {
    vi.useFakeTimers();
    try {
      const failedSession = {
        getStats: vi.fn(() => ({ sourceGeneration: 1 })),
        pause: vi.fn(),
        remove: vi.fn(),
        resume: vi.fn(),
        seek: vi.fn(),
        setPcmEnabled: vi.fn(),
        setPlaybackRate: vi.fn(),
      };
      const restartedSession = {
        getStats: vi.fn(() => ({ sourceGeneration: 2 })),
        pause: vi.fn(),
        remove: vi.fn(),
        resume: vi.fn(),
        seek: vi.fn(),
        setPcmEnabled: vi.fn(),
        setPlaybackRate: vi.fn(),
      };
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio)
        .mockResolvedValueOnce(failedSession as any)
        .mockResolvedValueOnce(restartedSession as any);
      useSettingsStore.setState({ podcastProxyPlaybackEnabled: true });
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const episode = {
        id: 42,
        title: "Retry Media3 episode",
        audio_url: "https://cdn.example.com/retry.mp3",
        duration_seconds: 120,
      } as any;
      const playPromise = audioService.playEpisode(episode);
      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      const firstListeners = vi.mocked(startMedia3Audio).mock.calls[0]?.[1];
      firstListeners?.onEvent?.({
        type: "playback_failed",
        timestampMs: 1_000,
        category: "network_timeout",
        recoverable: true,
        positionMs: 37_500,
        mediaId: "42",
        errorCodeName: "ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT",
        sourceGeneration: 1,
      });

      const retryPromise = audioService.resume();
      await vi.runOnlyPendingTimersAsync();
      await retryPromise;

      expect(failedSession.resume).not.toHaveBeenCalled();
      expect(failedSession.remove).toHaveBeenCalledOnce();
      expect(podcastApi.getPlaybackTokens).toHaveBeenCalledTimes(2);
      expect(podcastApi.getPlaybackTokens).toHaveBeenNthCalledWith(2, [42]);
      expect(startMedia3Audio).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          episodeId: "42",
          startPositionSeconds: 37.5,
          uri: "https://api.example.com/api/podcast/episode/42/download?media_token=media-token-42",
        }),
        expect.any(Object),
      );
      expect((audioService as any).media3PlaybackSession).toBe(restartedSession);
      expect(usePodcastStore.getState().playbackError).toEqual(
        expect.objectContaining({
          category: "network_timeout",
          positionMillis: 37_500,
          recoverable: true,
        }),
      );

      const restartedListeners = vi.mocked(startMedia3Audio).mock.calls[1]?.[1];
      restartedListeners?.onStatus?.(
        createMedia3Status({
          currentTime: 37.6,
          duration: 120,
          mediaId: "42",
          positionMillis: 37_600,
          sourceGeneration: 2,
        }) as any,
      );
      await flushMicrotasksUntil(
        () => usePodcastStore.getState().playbackError === null,
      );
      expect(usePodcastStore.getState().playbackError).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry an unrecoverable Media3 decoder failure", async () => {
    const failedSession = {
      getStats: vi.fn(() => ({ sourceGeneration: 1 })),
      pause: vi.fn(),
      remove: vi.fn(),
      resume: vi.fn(),
      seek: vi.fn(),
      setPcmEnabled: vi.fn(),
      setPlaybackRate: vi.fn(),
    };
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Undecodable episode",
      audio_url: "https://cdn.example.com/bad.mp3",
      duration_seconds: 120,
    } as any);
    usePodcastStore.getState().setPlaybackError({
      category: "decoder",
      recoverable: false,
      positionMillis: 37_500,
      mediaId: "42",
    });
    (audioService as any).media3PlaybackSession = failedSession;
    (audioService as any).media3PlaybackPositionSeconds = 37.5;

    await audioService.resume();

    expect(failedSession.resume).not.toHaveBeenCalled();
    expect(failedSession.remove).not.toHaveBeenCalled();
    expect(startMedia3Audio).not.toHaveBeenCalled();
    expect(usePodcastStore.getState().playbackError).toEqual(
      expect.objectContaining({ category: "decoder", recoverable: false }),
    );
  });

  it("accepts Media3 startup status emitted before native start resolves", async () => {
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
      vi.mocked(startMedia3Audio).mockImplementation(async (_options, listeners) => {
        listeners.onStatus?.(
          createMedia3Status({
            currentTime: 12,
            duration: 60,
            mediaId: "42",
            positionMillis: 12_000,
          }) as any,
        );
        return media3Session as any;
      });
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Early status Media3 episode",
        audio_url: "https://cdn.example.com/early-status.mp3",
        duration_seconds: 60,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;
      await flushMicrotasksUntil(
        () => usePodcastStore.getState().isBuffering === false,
      );

      const store = usePodcastStore.getState();
      expect(store.isBuffering).toBe(false);
      expect(store.isPlaying).toBe(true);
      expect(store.position).toBe(12_000);
      expect(store.duration).toBe(60_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps Media3 resume loading until native playback advances", async () => {
    const media3Session = {
      pause: vi.fn(),
      remove: vi.fn(),
      resume: vi.fn(),
      seek: vi.fn(),
      setPlaybackRate: vi.fn(),
    };
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Resume Media3 episode",
      audio_url: "https://cdn.example.com/resume-media3.mp3",
      duration_seconds: 60,
      is_finished: false,
    } as any);
    usePodcastStore.getState().setProgress(12_000, 60_000);
    usePodcastStore.getState().setIsPlaying(false);
    usePodcastStore.getState().setBuffering(false);
    (audioService as any).media3PlaybackSession = media3Session;
    (audioService as any).media3PlaybackGeneration = 7;
    (audioService as any).media3PlaybackPositionSeconds = 12;
    (audioService as any).media3PlaybackDurationSeconds = 60;

    await audioService.resume();

    expect(media3Session.resume).toHaveBeenCalledOnce();
    expect(usePodcastStore.getState().isBuffering).toBe(true);
    expect(usePodcastStore.getState().isPlaying).toBe(false);

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 12.5,
        duration: 60,
        mediaId: "42",
        positionMillis: 12_500,
      }),
      7,
    );

    const store = usePodcastStore.getState();
    expect(store.isBuffering).toBe(false);
    expect(store.isPlaying).toBe(true);
    expect(store.position).toBe(12_500);
    expect(store.duration).toBe(60_000);
    expect((audioService as any).media3ResumeProbe).toBeNull();
  });

  it("rebuilds Media3 playback when the native session was released in background", async () => {
    vi.useFakeTimers();
    try {
      const staleMedia3Session = {
        getStats: vi.fn(() => ({ sourceGeneration: 0 })),
        pause: vi.fn(),
        remove: vi.fn(),
        resume: vi.fn(),
        seek: vi.fn(),
        setPcmEnabled: vi.fn(),
        setPlaybackRate: vi.fn(),
      };
      const restartedMedia3Session = {
        getStats: vi.fn(() => ({ sourceGeneration: 8 })),
        pause: vi.fn(),
        remove: vi.fn(),
        resume: vi.fn(),
        seek: vi.fn(),
        setPcmEnabled: vi.fn(),
        setPlaybackRate: vi.fn(),
      };
      const episode = {
        id: 42,
        title: "Stale Media3 resume episode",
        audio_url: "https://cdn.example.com/stale-media3-resume.mp3",
        duration_seconds: 60,
        is_finished: false,
      } as any;
      const nextEpisode = {
        id: 43,
        title: "Preserved context next episode",
        audio_url: "https://cdn.example.com/preserved-context-next.mp3",
        duration_seconds: 60,
        is_finished: false,
      } as any;

      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio).mockResolvedValue(restartedMedia3Session as any);
      usePodcastStore.getState().setEpisode(episode);
      usePodcastStore.getState().setProgress(12_000, 60_000);
      usePodcastStore.getState().setIsPlaying(false);
      usePodcastStore.getState().setBuffering(false);
      (audioService as any).playbackContext = {
        mode: "playlist",
        playlistId: 9,
        playlistName: "Resume playlist",
        queue: [episode, nextEpisode],
      };
      (audioService as any).media3PlaybackSession = staleMedia3Session;
      (audioService as any).playbackHandle = {
        id: "media3",
        remove: staleMedia3Session.remove,
      };
      (audioService as any).media3PlaybackGeneration = 7;
      (audioService as any).media3PlaybackPositionSeconds = 12;
      (audioService as any).media3PlaybackDurationSeconds = 60;

      const resumePromise = audioService.resume();
      await vi.runOnlyPendingTimersAsync();
      await resumePromise;

      expect(staleMedia3Session.resume).not.toHaveBeenCalled();
      expect(staleMedia3Session.remove).toHaveBeenCalledOnce();
      expect(startMedia3Audio).toHaveBeenCalledWith(
        expect.objectContaining({
          episodeId: "42",
          queue: expect.arrayContaining([
            expect.objectContaining({ episodeId: "43" }),
          ]),
          startPositionSeconds: 12,
        }),
        expect.any(Object),
      );
      expect((audioService as any).media3PlaybackSession).toBe(restartedMedia3Session);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rebuilds Media3 playback when resume reports playing but never advances", async () => {
    vi.useFakeTimers();
    try {
      const stuckMedia3Session = {
        getStats: vi.fn(() => ({ sourceGeneration: 7 })),
        pause: vi.fn(),
        remove: vi.fn(),
        resume: vi.fn(),
        seek: vi.fn(),
        setPcmEnabled: vi.fn(),
        setPlaybackRate: vi.fn(),
      };
      const restartedMedia3Session = {
        getStats: vi.fn(() => ({ sourceGeneration: 8 })),
        pause: vi.fn(),
        remove: vi.fn(),
        resume: vi.fn(),
        seek: vi.fn(),
        setPcmEnabled: vi.fn(),
        setPlaybackRate: vi.fn(),
      };
      const episode = {
        id: 42,
        title: "Stuck Media3 resume episode",
        audio_url: "https://cdn.example.com/stuck-media3-resume.mp3",
        duration_seconds: 60,
        is_finished: false,
      } as any;

      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio).mockResolvedValue(restartedMedia3Session as any);
      usePodcastStore.getState().setEpisode(episode);
      usePodcastStore.getState().setProgress(12_000, 60_000);
      usePodcastStore.getState().setIsPlaying(false);
      usePodcastStore.getState().setBuffering(false);
      (audioService as any).media3PlaybackSession = stuckMedia3Session;
      (audioService as any).playbackHandle = {
        id: "media3",
        remove: stuckMedia3Session.remove,
      };
      (audioService as any).media3PlaybackGeneration = 7;
      (audioService as any).media3PlaybackPositionSeconds = 12;
      (audioService as any).media3PlaybackDurationSeconds = 60;

      await audioService.resume();
      await (audioService as any).onMedia3PlaybackStatusUpdate(
        createMedia3Status({
          currentTime: 12,
          duration: 60,
          mediaId: "42",
          positionMillis: 12_000,
        }),
        7,
      );

      expect(usePodcastStore.getState().isPlaying).toBe(true);
      expect(stuckMedia3Session.resume).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(4_001);

      expect(stuckMedia3Session.remove).toHaveBeenCalledOnce();
      expect(startMedia3Audio).toHaveBeenCalledWith(
        expect.objectContaining({
          episodeId: "42",
          startPositionSeconds: 12,
        }),
        expect.any(Object),
      );
      expect((audioService as any).media3PlaybackSession).toBe(restartedMedia3Session);
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes finished replay metadata to Media3 native playback", async () => {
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
        title: "Android Media3 replayed episode",
        audio_url: "https://cdn.example.com/android-media3-replay.mp3",
        duration_seconds: 60,
        position_seconds: 60,
        is_finished: true,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(startMedia3Audio).toHaveBeenCalledWith(
        expect.objectContaining({
          replayRunId: expect.any(String),
          startPositionSeconds: 0,
          startedFromFinished: true,
        }),
        expect.any(Object),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for async Media3 cleanup when startup returns no session", async () => {
    (Platform as any).OS = "android";
    vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
    let resolveRemove: (() => void) | null = null;
    const remove = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRemove = resolve;
        }),
    );
    const backendStart = vi
      .spyOn(Media3PodcastBackend.prototype, "start")
      .mockResolvedValueOnce({
        capabilities: {
          analyserNode: false,
          audioGraph: false,
          backgroundPlayback: true,
          durableNativeProgress: true,
          hlsPlayback: false,
          liveCaptionSource: "decoded-playback-pcm",
          localFilePlayback: true,
          lockScreenControls: true,
          microphoneRecording: false,
          nativeAutoNext: true,
          nativeQueue: true,
          pitchCorrection: false,
          playbackRate: true,
          podcastLiveCaptionSource: "media3-pcm-tap",
          remoteCache: true,
          remoteUrlPlayback: true,
          supportsLockScreenMetadataUpdates: false,
          supportsNativeQueue: true,
          supportsRemotePlaybackCache: true,
        },
        getDurationSeconds: vi.fn(() => 0),
        getMedia3Session: vi.fn(() => null),
        getPositionSeconds: vi.fn(() => 0),
        id: "media3",
        pause: vi.fn(),
        remove,
        resume: vi.fn(),
        seek: vi.fn(),
        setPlaybackRate: vi.fn(),
      } as any);

    let settled = false;
    const startPromise = (audioService as any)
      .startMedia3PodcastPlayback({
        episode: {
          id: 42,
          title: "No session Media3 episode",
          audio_url: "https://cdn.example.com/no-session.mp3",
          duration_seconds: 60,
        },
        listeningMode: "normal",
        localAudioUri: null,
        nativeQueue: undefined,
        playbackGeneration: 1,
        playbackRate: 1,
        resolvedStartPosition: 0,
        uri: "https://cdn.example.com/no-session.mp3",
      })
      .then((result: boolean) => {
        settled = true;
        return result;
      });

    await flushMicrotasksUntil(() => remove.mock.calls.length > 0);
    expect(remove).toHaveBeenCalledOnce();
    expect(settled).toBe(false);

    resolveRemove?.();
    await expect(startPromise).resolves.toBe(false);
    expect(settled).toBe(true);
    backendStart.mockRestore();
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
        position_seconds: 37.5,
      } as any;
      const thirdEpisode = {
        id: 44,
        title: "Queue third episode",
        audio_url: "https://cdn.example.com/third.mp3",
        duration_seconds: 90,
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
          queue: [currentEpisode, nextEpisode, thirdEpisode],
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
              startPositionSeconds: 37.5,
              title: "Queue next episode",
              uri: "https://cdn.example.com/next.mp3",
            }),
            expect.objectContaining({
              episodeId: "44",
              title: "Queue third episode",
              uri: "https://cdn.example.com/third.mp3",
            }),
          ],
        }),
        expect.any(Object),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("batch resolves proxy URLs before seeding Media3 native queue", async () => {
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
        title: "Proxy queue current episode",
        audio_url: "https://cdn.example.com/current.mp3",
        duration_seconds: 60,
      } as any;
      const nextEpisode = {
        id: 43,
        title: "Proxy queue next episode",
        audio_url: "https://cdn.example.com/next.mp3",
        duration_seconds: 80,
      } as any;
      const thirdEpisode = {
        id: 44,
        title: "Proxy queue third episode",
        audio_url: "https://cdn.example.com/third.mp3",
        duration_seconds: 90,
      } as any;
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio).mockResolvedValue(media3Session as any);
      useSettingsStore.setState({ podcastProxyPlaybackEnabled: true });
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode(
        currentEpisode,
        0,
        "normal",
        {
          mode: "playlist",
          playlistId: "pl_proxy",
          playlistName: "Proxy Queue",
          queue: [currentEpisode, nextEpisode, thirdEpisode],
        },
      );

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(podcastApi.getPlaybackTokens).toHaveBeenCalledWith([42, 43, 44]);
      expect(authService.authFetch).not.toHaveBeenCalledWith(
        "/api/podcast/episode/43/playback-token",
      );
      expect(startMedia3Audio).toHaveBeenCalledWith(
        expect.objectContaining({
          queue: [
            expect.objectContaining({
              episodeId: "42",
              uri: "https://api.example.com/api/podcast/episode/42/download?media_token=media-token-42",
            }),
            expect.objectContaining({
              episodeId: "43",
              uri: "https://api.example.com/api/podcast/episode/43/download?media_token=media-token-43",
            }),
            expect.objectContaining({
              episodeId: "44",
              uri: "https://api.example.com/api/podcast/episode/44/download?media_token=media-token-44",
            }),
          ],
        }),
        expect.any(Object),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("warns when the Media3 autoplay queue is under-seeded", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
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
        title: "Under-seeded current episode",
        audio_url: "https://cdn.example.com/under-seeded-current.mp3",
        duration_seconds: 60,
      } as any;
      const nextEpisode = {
        id: 43,
        title: "Under-seeded next episode",
        audio_url: "https://cdn.example.com/under-seeded-next.mp3",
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
          playlistId: "pl_under_seeded",
          playlistName: "Under Seeded Queue",
          queue: [currentEpisode, nextEpisode],
        },
      );

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(warn).toHaveBeenCalledWith(
        "[AudioService] Media3 autoplay queue under-seeded",
        expect.objectContaining({
          contextMode: "playlist",
          episodeId: 42,
          nativeQueueEpisodeIds: [42, 43],
          nativeQueueLength: 2,
          planItemCount: 2,
          sourceType: "playlist",
        }),
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("does not warn about the Media3 autoplay queue for a single fallback", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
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
        title: "Single fallback episode",
        audio_url: "https://cdn.example.com/single-fallback.mp3",
        duration_seconds: 60,
      } as any);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(warn).not.toHaveBeenCalledWith(
        "[AudioService] Media3 autoplay queue under-seeded",
        expect.anything(),
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("repairs the Media3 queue from current-list when autoplay context is under-seeded", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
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
        title: "Repair current episode",
        audio_url: "https://cdn.example.com/repair-current.mp3",
        duration_seconds: 60,
      } as any;
      const nextEpisode = {
        id: 43,
        title: "Repair next episode",
        audio_url: "https://cdn.example.com/repair-next.mp3",
        duration_seconds: 80,
      } as any;
      const thirdEpisode = {
        id: 44,
        title: "Repair third episode",
        audio_url: "https://cdn.example.com/repair-third.mp3",
        duration_seconds: 70,
      } as any;
      const fourthEpisode = {
        id: 45,
        title: "Repair fourth episode",
        audio_url: "https://cdn.example.com/repair-fourth.mp3",
        duration_seconds: 90,
      } as any;
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio).mockResolvedValue(media3Session as any);
      vi.mocked((podcastApi.session as any).getCurrentList).mockResolvedValue({
        current_episode: { episode: currentEpisode, feed: { id: 7, title: "Feed" } },
        current_episode_id: currentEpisode.id,
        is_complete: false,
        items: [currentEpisode, nextEpisode, thirdEpisode, fourthEpisode].map(
          (episode) => ({ episode, feed: { id: 7, title: "Feed" } }),
        ),
        order_mode: "ordered",
        source_id: "pl_repair",
        source_name: "Repair Queue",
        source_type: "playlist",
        upcoming: [nextEpisode, thirdEpisode, fourthEpisode].map((episode) => ({
          episode,
          feed: { id: 7, title: "Feed" },
        })),
      });
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode(
        currentEpisode,
        0,
        "normal",
        {
          mode: "playlist",
          playlistId: "pl_under_seeded",
          playlistName: "Under Seeded Queue",
          queue: [currentEpisode, nextEpisode],
        },
      );

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      const request = vi.mocked(startMedia3Audio).mock.calls[0]?.[0] as any;
      expect(request.queue.map((item: any) => item.episodeId)).toEqual([
        "42",
        "43",
        "44",
        "45",
      ]);
      expect(warn).not.toHaveBeenCalledWith(
        "[AudioService] Media3 autoplay queue under-seeded",
        expect.anything(),
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("repairs the Media3 queue through current-list-next when current-list misses the current item", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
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
        title: "Next fallback current episode",
        audio_url: "https://cdn.example.com/next-fallback-current.mp3",
        duration_seconds: 60,
      } as any;
      const nextEpisode = {
        id: 43,
        title: "Next fallback next episode",
        audio_url: "https://cdn.example.com/next-fallback-next.mp3",
        duration_seconds: 80,
      } as any;
      const thirdEpisode = {
        id: 44,
        title: "Next fallback third episode",
        audio_url: "https://cdn.example.com/next-fallback-third.mp3",
        duration_seconds: 70,
      } as any;
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio).mockResolvedValue(media3Session as any);
      vi.mocked((podcastApi.session as any).getCurrentList).mockResolvedValue({
        current_episode: {
          episode: {
            id: 99,
            title: "Unrelated episode",
            audio_url: "https://cdn.example.com/unrelated.mp3",
            duration_seconds: 60,
          },
          feed: { id: 7, title: "Feed" },
        },
        current_episode_id: 99,
        is_complete: false,
        items: [],
        order_mode: "ordered",
        source_type: "playlist",
        upcoming: [],
      });
      vi.mocked((podcastApi.session as any).getCurrentListNext)
        .mockResolvedValueOnce({ episode: thirdEpisode, feed: { id: 7, title: "Feed" } })
        .mockResolvedValue(null);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode(
        currentEpisode,
        0,
        "normal",
        {
          mode: "playlist",
          playlistId: "pl_next_fallback",
          playlistName: "Next Fallback Queue",
          queue: [currentEpisode, nextEpisode],
        },
      );

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      const request = vi.mocked(startMedia3Audio).mock.calls[0]?.[0] as any;
      expect(request.queue.map((item: any) => item.episodeId)).toEqual([
        "42",
        "43",
        "44",
      ]);
      expect((podcastApi.session as any).getCurrentListNext).toHaveBeenCalledWith(43);
      expect(warn).not.toHaveBeenCalledWith(
        "[AudioService] Media3 autoplay queue under-seeded",
        expect.anything(),
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("seeds direct Media3 playback from current-list when no explicit queue is provided", async () => {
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
        title: "Direct current-list current episode",
        audio_url: "https://cdn.example.com/direct-current-list-current.mp3",
        duration_seconds: 60,
      } as any;
      const nextEpisode = {
        id: 43,
        title: "Direct current-list next episode",
        audio_url: "https://cdn.example.com/direct-current-list-next.mp3",
        duration_seconds: 80,
      } as any;
      const thirdEpisode = {
        id: 44,
        title: "Direct current-list third episode",
        audio_url: "https://cdn.example.com/direct-current-list-third.mp3",
        duration_seconds: 70,
      } as any;
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio).mockResolvedValue(media3Session as any);
      useSettingsStore.setState({ podcastProxyPlaybackEnabled: true });
      vi.mocked((podcastApi.session as any).getCurrentList).mockResolvedValue({
        current_episode: { episode: currentEpisode, feed: { id: 7, title: "Feed" } },
        current_episode_id: currentEpisode.id,
        is_complete: false,
        items: [currentEpisode, nextEpisode, thirdEpisode].map((episode) => ({
          episode,
          feed: { id: 7, title: "Feed" },
        })),
        order_mode: "ordered",
        source_id: "7",
        source_name: "Direct Feed",
        source_type: "channel",
        upcoming: [nextEpisode, thirdEpisode].map((episode) => ({
          episode,
          feed: { id: 7, title: "Feed" },
        })),
      });
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode(currentEpisode);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      const request = vi.mocked(startMedia3Audio).mock.calls[0]?.[0] as any;
      expect(request.queue.map((item: any) => item.episodeId)).toEqual([
        "42",
        "43",
        "44",
      ]);
      expect(podcastApi.getPlaybackTokens).toHaveBeenNthCalledWith(1, [42]);
      expect(podcastApi.getPlaybackTokens).toHaveBeenNthCalledWith(2, [43, 44]);
      expect(authService.authFetch).not.toHaveBeenCalledWith(
        "/api/podcast/episode/43/playback-token",
      );
      expect(authService.authFetch).not.toHaveBeenCalledWith(
        "/api/podcast/episode/44/playback-token",
      );
      expect(request.queue.map((item: any) => item.uri)).toEqual([
        "https://api.example.com/api/podcast/episode/42/download?media_token=media-token-42",
        "https://api.example.com/api/podcast/episode/43/download?media_token=media-token-43",
        "https://api.example.com/api/podcast/episode/44/download?media_token=media-token-44",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("repairs direct single-fallback Media3 queue through current-list-next", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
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
        title: "Direct next repair current episode",
        audio_url: "https://cdn.example.com/direct-next-repair-current.mp3",
        duration_seconds: 60,
      } as any;
      const nextEpisode = {
        id: 43,
        title: "Direct next repair next episode",
        audio_url: "https://cdn.example.com/direct-next-repair-next.mp3",
        duration_seconds: 80,
      } as any;
      const thirdEpisode = {
        id: 44,
        title: "Direct next repair third episode",
        audio_url: "https://cdn.example.com/direct-next-repair-third.mp3",
        duration_seconds: 70,
      } as any;
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio).mockResolvedValue(media3Session as any);
      vi.mocked((podcastApi.session as any).getCurrentList).mockResolvedValue({
        current_episode: {
          episode: {
            id: 99,
            title: "Unrelated episode",
            audio_url: "https://cdn.example.com/direct-unrelated.mp3",
            duration_seconds: 60,
          },
          feed: { id: 7, title: "Feed" },
        },
        current_episode_id: 99,
        is_complete: false,
        items: [],
        order_mode: "ordered",
        source_type: "channel",
        upcoming: [],
      });
      vi.mocked((podcastApi.session as any).getCurrentListNext)
        .mockResolvedValueOnce({ episode: nextEpisode, feed: { id: 7, title: "Feed" } })
        .mockResolvedValueOnce({ episode: thirdEpisode, feed: { id: 7, title: "Feed" } })
        .mockResolvedValue(null);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode(currentEpisode);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      const request = vi.mocked(startMedia3Audio).mock.calls[0]?.[0] as any;
      expect(request.queue.map((item: any) => item.episodeId)).toEqual([
        "42",
        "43",
        "44",
      ]);
      expect((podcastApi.session as any).getCurrentListNext).toHaveBeenCalledWith(42);
      expect((podcastApi.session as any).getCurrentListNext).toHaveBeenCalledWith(43);
      expect(warn).not.toHaveBeenCalledWith(
        "[AudioService] Media3 autoplay queue under-seeded",
        expect.anything(),
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("transitions JS session after repaired single-fallback Media3 queue advances natively", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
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
        title: "Direct transition repair current episode",
        audio_url: "https://cdn.example.com/direct-transition-current.mp3",
        duration_seconds: 60,
      } as any;
      const nextEpisode = {
        id: 43,
        title: "Direct transition repair next episode",
        audio_url: "https://cdn.example.com/direct-transition-next.mp3",
        duration_seconds: 80,
      } as any;
      const thirdEpisode = {
        id: 44,
        title: "Direct transition repair third episode",
        audio_url: "https://cdn.example.com/direct-transition-third.mp3",
        duration_seconds: 70,
      } as any;
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio).mockResolvedValue(media3Session as any);
      vi.mocked((podcastApi.session as any).getCurrentListNext)
        .mockResolvedValueOnce({ episode: nextEpisode, feed: { id: 7, title: "Feed" } })
        .mockResolvedValueOnce({ episode: thirdEpisode, feed: { id: 7, title: "Feed" } })
        .mockResolvedValue(null);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode(currentEpisode);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      await (audioService as any).onMedia3PlaybackStatusUpdate(
        createMedia3Status({
          currentTime: 3,
          duration: 80,
          durationMillis: 80_000,
          mediaId: "43",
          mediaItemIndex: 1,
          positionMillis: 3_000,
          sourceGeneration: 1,
        }),
        (audioService as any).media3PlaybackGeneration,
      );

      expect(usePodcastStore.getState().currentEpisode?.id).toBe(43);
      expect(usePodcastStore.getState().currentEpisode?.title).toBe(
        "Direct transition repair next episode",
      );
      expect(vi.mocked((podcastApi.session as any).startV2).mock.calls.map((call) => call[0])).toEqual([
        42,
        43,
      ]);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("repairs channel Media3 queue from current-list when explicit channel queue is under-seeded", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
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
        title: "Channel repair current episode",
        audio_url: "https://cdn.example.com/channel-repair-current.mp3",
        duration_seconds: 60,
      } as any;
      const nextEpisode = {
        id: 43,
        title: "Channel repair next episode",
        audio_url: "https://cdn.example.com/channel-repair-next.mp3",
        duration_seconds: 80,
      } as any;
      const thirdEpisode = {
        id: 44,
        title: "Channel repair third episode",
        audio_url: "https://cdn.example.com/channel-repair-third.mp3",
        duration_seconds: 70,
      } as any;
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio).mockResolvedValue(media3Session as any);
      vi.mocked((podcastApi.session as any).getCurrentList).mockResolvedValue({
        current_episode: { episode: currentEpisode, feed: { id: 7, title: "Feed" } },
        current_episode_id: currentEpisode.id,
        is_complete: false,
        items: [currentEpisode, nextEpisode, thirdEpisode].map((episode) => ({
          episode,
          feed: { id: 7, title: "Feed" },
        })),
        order_mode: "ordered",
        source_id: "7",
        source_name: "Channel Repair Feed",
        source_type: "channel",
        upcoming: [nextEpisode, thirdEpisode].map((episode) => ({
          episode,
          feed: { id: 7, title: "Feed" },
        })),
      });
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode(currentEpisode, 0, "normal", {
        mode: "channel",
        feedId: 7,
        feedTitle: "Channel Repair Feed",
        queue: [currentEpisode, nextEpisode],
      });

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      const request = vi.mocked(startMedia3Audio).mock.calls[0]?.[0] as any;
      expect(request.queue.map((item: any) => item.episodeId)).toEqual([
        "42",
        "43",
        "44",
      ]);
      expect(warn).not.toHaveBeenCalledWith(
        "[AudioService] Media3 autoplay queue under-seeded",
        expect.anything(),
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("logs source exhaustion instead of fabricating Media3 queue items", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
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
        title: "Exhausted current episode",
        audio_url: "https://cdn.example.com/exhausted-current.mp3",
        duration_seconds: 60,
      } as any;
      const nextEpisode = {
        id: 43,
        title: "Exhausted next episode",
        audio_url: "https://cdn.example.com/exhausted-next.mp3",
        duration_seconds: 80,
      } as any;
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio).mockResolvedValue(media3Session as any);
      vi.mocked((podcastApi.session as any).getCurrentList).mockResolvedValue({
        current_episode: { episode: currentEpisode, feed: { id: 7, title: "Feed" } },
        current_episode_id: currentEpisode.id,
        is_complete: true,
        items: [currentEpisode, nextEpisode].map((episode) => ({
          episode,
          feed: { id: 7, title: "Feed" },
        })),
        order_mode: "ordered",
        source_id: "pl_exhausted",
        source_name: "Exhausted Queue",
        source_type: "playlist",
        upcoming: [{ episode: nextEpisode, feed: { id: 7, title: "Feed" } }],
      });
      vi.mocked((podcastApi.session as any).getCurrentListNext).mockResolvedValue(null);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode(
        currentEpisode,
        0,
        "normal",
        {
          mode: "playlist",
          playlistId: "pl_exhausted",
          playlistName: "Exhausted Queue",
          queue: [currentEpisode, nextEpisode],
        },
      );

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      const request = vi.mocked(startMedia3Audio).mock.calls[0]?.[0] as any;
      expect(request.queue.map((item: any) => item.episodeId)).toEqual([
        "42",
        "43",
      ]);
      expect(warn).toHaveBeenCalledWith(
        "[AudioService] Media3 autoplay queue under-seeded",
        expect.objectContaining({
          nativeQueueLength: 2,
          reason: "source_exhausted",
        }),
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("still starts Media3 when current-list-next queue repair fails", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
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
        title: "Repair failure current episode",
        audio_url: "https://cdn.example.com/repair-failure-current.mp3",
        duration_seconds: 60,
      } as any;
      const nextEpisode = {
        id: 43,
        title: "Repair failure next episode",
        audio_url: "https://cdn.example.com/repair-failure-next.mp3",
        duration_seconds: 80,
      } as any;
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio).mockResolvedValue(media3Session as any);
      vi.mocked((podcastApi.session as any).getCurrentList).mockResolvedValue({
        current_episode: {
          episode: {
            id: 99,
            title: "Unrelated episode",
            audio_url: "https://cdn.example.com/unrelated.mp3",
            duration_seconds: 60,
          },
          feed: { id: 7, title: "Feed" },
        },
        current_episode_id: 99,
        is_complete: false,
        items: [],
        order_mode: "ordered",
        source_type: "playlist",
        upcoming: [],
      });
      vi.mocked((podcastApi.session as any).getCurrentListNext).mockRejectedValue(
        new Error("next lookup failed"),
      );
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode(
        currentEpisode,
        0,
        "normal",
        {
          mode: "playlist",
          playlistId: "pl_repair_failure",
          playlistName: "Repair Failure Queue",
          queue: [currentEpisode, nextEpisode],
        },
      );

      await vi.runOnlyPendingTimersAsync();
      await expect(playPromise).resolves.toBeUndefined();

      const request = vi.mocked(startMedia3Audio).mock.calls[0]?.[0] as any;
      expect(request.queue.map((item: any) => item.episodeId)).toEqual([
        "42",
        "43",
      ]);
      expect(warn).toHaveBeenCalledWith(
        "[AudioService] Failed to repair Media3 autoplay queue from current-list-next:",
        "next lookup failed",
      );
    } finally {
      warn.mockRestore();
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

  it("falls back from backend proxy to direct audio when initial playback never confirms", async () => {
    vi.useFakeTimers();
    try {
      const proxyPlayer = createMockPlayer({
        currentStatus: {
          currentTime: 0,
          duration: 60,
          isBuffering: true,
          playing: false,
        },
      });
      const directPlayer = createMockPlayer();
      vi.mocked(createAudioPlayer)
        .mockReturnValueOnce(proxyPlayer as any)
        .mockReturnValueOnce(directPlayer as any);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;
      useSettingsStore.setState({ podcastProxyPlaybackEnabled: true });

      const episode = {
        id: 42,
        title: "Proxy stall episode",
        audio_url: "https://cdn.example.com/proxy-stall.mp3",
        duration_seconds: 60,
      } as any;

      const playPromise = audioService.playEpisode(episode);
      await vi.advanceTimersByTimeAsync(0);
      await playPromise;

      await (audioService as any).onPlaybackStatusUpdate({
        currentTime: 0,
        didJustFinish: false,
        duration: 60,
        isBuffering: true,
        isLoaded: true,
        playing: true,
      });

      await vi.advanceTimersByTimeAsync(16_000);
      await vi.advanceTimersByTimeAsync(0);
      await flushMicrotasksUntil(
        () => vi.mocked(createAudioPlayer).mock.calls.length >= 2,
      );

      expect(createAudioPlayer).toHaveBeenNthCalledWith(
        1,
        {
          uri: "https://api.example.com/api/podcast/episode/42/download?media_token=media-token-42",
        },
        { updateInterval: 500 },
      );
      expect(createAudioPlayer).toHaveBeenNthCalledWith(
        2,
        { uri: "https://cdn.example.com/proxy-stall.mp3" },
        { updateInterval: 500 },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears initial direct playback loading when playback never confirms", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 43,
        title: "Direct stall episode",
        audio_url: "https://cdn.example.com/direct-stall.mp3",
        duration_seconds: 60,
      } as any);
      await vi.advanceTimersByTimeAsync(0);
      await playPromise;

      await (audioService as any).onPlaybackStatusUpdate({
        currentTime: 0,
        didJustFinish: false,
        duration: 60,
        isBuffering: true,
        isLoaded: true,
        playing: true,
      });

      expect(usePodcastStore.getState().isBuffering).toBe(true);
      expect(usePodcastStore.getState().isPlaying).toBe(false);

      await vi.advanceTimersByTimeAsync(16_000);

      expect(usePodcastStore.getState().isBuffering).toBe(false);
      expect(usePodcastStore.getState().isPlaying).toBe(false);
      expect((audioService as any).pendingInitialPlayback).toBe(false);
      expect(createAudioPlayer).toHaveBeenCalledTimes(1);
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

  it("reconciles Media3 native snapshots after unload waits for native remove", async () => {
    const remove = vi.fn(async () => {
      vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValueOnce([
        {
          syncScopeId: "test-native-scope",
          episodeId: 42,
          completion: {
            fact: "completion",
            syncScopeId: "test-native-scope",
            episodeId: 42,
            reason: "item_completed",
            isPlaying: false,
            completedAtMs: 1780653600000,
            updatedAtMs: 1780653600000,
            completedPositionSeconds: 60,
            completedDurationSeconds: 60,
            nativeRunId: "run-unload",
            snapshotSeq: 21,
            sourceGeneration: 9,
          },
        },
      ] as any);
    });
    (audioService as any).media3PlaybackSession = { remove };
    (audioService as any).playbackHandle = { id: "media3", remove };
    (audioService as any).sessionId = null;

    await audioService.unload();

    expect(remove).toHaveBeenCalledOnce();
    expect((podcastApi as any).syncCompletionPosition).toHaveBeenCalledWith(42, {
      position_seconds: 60,
      duration_seconds: 60,
      timestamp: expect.any(Number),
      device_id: expect.any(String),
      device_type: "android",
      playback_rate: 1,
    });
    expect(ackMedia3PodcastProgressSnapshots).toHaveBeenCalledWith([
      {
        syncScopeId: "test-native-scope",
        episodeId: 42,
        fact: "completion",
        snapshotSeq: 21,
      },
    ]);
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

  it("ignores Media3 status from a different native sync scope", async () => {
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).media3PlaybackGeneration = 1;
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Scoped Media3 episode",
      audio_url: "https://example.com/scoped-media3.mp3",
      duration_seconds: 60,
    } as any);
    usePodcastStore.getState().setProgress(12_000, 60_000);
    usePodcastStore.getState().setIsPlaying(false);
    usePodcastStore.getState().setBuffering(false);
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).sessionEpisodeId = 42;
    (audioService as any).lastApiSyncTimestamp = 0;

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 25,
        duration: 60,
        durationMillis: 60_000,
        isBuffering: false,
        playing: true,
        positionMillis: 25_000,
        syncScopeId: "other-native-scope",
      }),
      1,
    );

    expect(usePodcastStore.getState().position).toBe(12_000);
    expect(usePodcastStore.getState().isPlaying).toBe(false);
    expect(usePodcastStore.getState().isBuffering).toBe(false);
    expect((podcastApi.session as any).ingestV2).not.toHaveBeenCalled();
    expect(podcastApi.syncPosition).not.toHaveBeenCalled();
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

      try {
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
        playNextSpy.mockRestore();
      }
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

  it("lets Media3 native queue advance from the second item instead of rebuilding near the end", async () => {
    const previousEpisode = {
      id: 42,
      title: "Media3 native queue previous",
      audio_url: "https://example.com/media3-previous.mp3",
      duration_seconds: 100,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const currentEpisode = {
      id: 43,
      title: "Media3 native queue current",
      audio_url: "https://example.com/media3-second.mp3",
      duration_seconds: 100,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const nextEpisode = {
      id: 44,
      title: "Media3 native queue next",
      audio_url: "https://example.com/media3-third.mp3",
      duration_seconds: 90,
      position_seconds: 0,
      is_finished: false,
    } as any;
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackDurationSeconds = 100;
    (audioService as any).media3NativeQueueEpisodeIds = [42, 43, 44];
    (audioService as any).playbackContext = {
      mode: "playlist",
      playlistId: "pl_learning",
      playlistName: "Learning Queue",
      queue: [previousEpisode, currentEpisode, nextEpisode],
    };
    usePodcastStore.getState().setEpisode(currentEpisode);
    usePodcastStore.getState().setIsPlaying(true);
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    const playNextSpy = vi
      .spyOn(audioService as any, "playNextFromQueueIfAvailable")
      .mockResolvedValue(undefined);

    try {
      await (audioService as any).onMedia3PlaybackStatusUpdate(
        createMedia3Status({
          currentTime: 98,
          duration: 100,
          durationMillis: 100_000,
          isBuffering: false,
          mediaId: "43",
          mediaItemIndex: 1,
          playing: true,
          positionMillis: 98_000,
        }),
        1,
      );

      expect(playNextSpy).not.toHaveBeenCalled();
      expect(usePodcastStore.getState().currentEpisode?.id).toBe(43);
      expect(usePodcastStore.getState().currentEpisode?.is_finished).toBe(false);
      expect((podcastApi.session as any).endV2).not.toHaveBeenCalled();
      expect(notifyContentProgressChanged).not.toHaveBeenCalled();
    } finally {
      playNextSpy.mockRestore();
    }
  });

  it("appends active Media3 continuation without rebuilding playback", async () => {
    const currentEpisode = {
      id: 42,
      title: "Media3 append current",
      audio_url: "https://example.com/media3-append-current.mp3",
      duration_seconds: 100,
    } as any;
    const nextEpisode = {
      id: 43,
      title: "Media3 append next",
      audio_url: "https://example.com/media3-append-next.mp3",
      duration_seconds: 90,
    } as any;
    const appendQueue = vi.fn().mockResolvedValue({
      appended: true,
      mediaItemCount: 2,
    });
    const context = {
      mode: "playlist",
      playlistId: "pl_append",
      playlistName: "Append Queue",
      queue: [currentEpisode, nextEpisode],
    } as any;
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).playbackHandle = { appendQueue, id: "media3" };
    (audioService as any).media3NativeQueueEpisodeIds = [42];
    (audioService as any).playbackContext = context;
    const playEpisodeSpy = vi
      .spyOn(audioService, "playEpisode")
      .mockResolvedValue(undefined);

    try {
      await (audioService as any).playNextFromQueueIfAvailable(42);

      expect(appendQueue).toHaveBeenCalledWith([
        {
          episode: nextEpisode,
          uri: "https://example.com/media3-append-next.mp3",
        },
      ]);
      expect(playEpisodeSpy).not.toHaveBeenCalled();
      expect((audioService as any).media3NativeQueueEpisodeIds).toEqual([42, 43]);
    } finally {
      playEpisodeSpy.mockRestore();
    }
  });

  it("keeps Media3 queue ids unchanged and does not rebuild when append continuation fails", async () => {
    const currentEpisode = {
      id: 42,
      title: "Media3 append failure current",
      audio_url: "https://example.com/media3-append-failure-current.mp3",
      duration_seconds: 100,
    } as any;
    const nextEpisode = {
      id: 43,
      title: "Media3 append failure next",
      audio_url: "https://example.com/media3-append-failure-next.mp3",
      duration_seconds: 90,
    } as any;
    const appendQueue = vi.fn().mockResolvedValue({
      appended: false,
      reason: "player_missing",
    });
    const context = {
      mode: "playlist",
      playlistId: "pl_append_failure",
      playlistName: "Append Failure Queue",
      queue: [currentEpisode, nextEpisode],
    } as any;
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).playbackHandle = { appendQueue, id: "media3" };
    (audioService as any).media3NativeQueueEpisodeIds = [42];
    (audioService as any).playbackContext = context;
    const playEpisodeSpy = vi
      .spyOn(audioService, "playEpisode")
      .mockResolvedValue(undefined);

    try {
      await (audioService as any).playNextFromQueueIfAvailable(42);

      expect(appendQueue).toHaveBeenCalledOnce();
      expect((audioService as any).media3NativeQueueEpisodeIds).toEqual([42]);
      expect(playEpisodeSpy).not.toHaveBeenCalled();
    } finally {
      playEpisodeSpy.mockRestore();
    }
  });

  it("does not rebuild Media3 playback when current-list-next append fails", async () => {
    const currentEpisode = {
      id: 42,
      title: "Media3 append current-list current",
      audio_url: "https://example.com/media3-current-list-current.mp3",
      duration_seconds: 100,
    } as any;
    const nextEpisode = {
      id: 43,
      title: "Media3 append current-list next",
      audio_url: "https://example.com/media3-current-list-next.mp3",
      duration_seconds: 90,
    } as any;
    const appendQueue = vi.fn().mockResolvedValue({
      appended: false,
      reason: "service_missing",
    });
    const context = {
      mode: "playlist",
      playlistId: "pl_append_current_list_failure",
      playlistName: "Append Current List Failure Queue",
      queue: [currentEpisode],
    } as any;
    vi.mocked((podcastApi.session as any).getCurrentListNext).mockResolvedValueOnce({
      episode: nextEpisode,
    });
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).playbackHandle = { appendQueue, id: "media3" };
    (audioService as any).media3NativeQueueEpisodeIds = [42];
    (audioService as any).playbackContext = context;
    const playEpisodeSpy = vi
      .spyOn(audioService, "playEpisode")
      .mockResolvedValue(undefined);

    try {
      await (audioService as any).playNextFromQueueIfAvailable(42);

      expect(appendQueue).toHaveBeenCalledOnce();
      expect((audioService as any).media3NativeQueueEpisodeIds).toEqual([42]);
      expect(playEpisodeSpy).not.toHaveBeenCalled();
    } finally {
      playEpisodeSpy.mockRestore();
    }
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

  it("uses native mediaId for Media3 completion when the store episode is stale", async () => {
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Stale store episode",
      audio_url: "https://example.com/stale-store.mp3",
      duration_seconds: 100,
      position_seconds: 10,
      is_finished: false,
    } as any);
    usePodcastStore.getState().setIsPlaying(true);
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).sessionEpisodeId = 43;

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 80,
        didJustFinish: true,
        duration: 80,
        durationMillis: 80_000,
        isBuffering: false,
        mediaId: "43",
        mediaItemIndex: 1,
        playing: false,
        positionMillis: 80_000,
        sourceGeneration: 7,
      }),
      1,
    );

    expect(usePodcastStore.getState().currentEpisode).toEqual(
      expect.objectContaining({ id: 42, is_finished: false }),
    );
    expect((podcastApi.session as any).endV2).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: 123,
        is_finished: true,
        position_seconds: 80,
        reason: "end",
      }),
    );
    expect(notifyContentProgressChanged).toHaveBeenCalledWith({
      sourceType: "podcast",
      contentId: "43",
      status: "finished",
      origin: "mobile",
    });
    expect(notifyContentProgressChanged).not.toHaveBeenCalledWith(
      expect.objectContaining({ contentId: "42", status: "finished" }),
    );
  });

  it("uses native mediaId for Media3 heartbeat position sync when the store episode is stale", async () => {
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Stale heartbeat store episode",
      audio_url: "https://example.com/stale-heartbeat-store.mp3",
      duration_seconds: 100,
      position_seconds: 10,
      is_finished: false,
    } as any);
    usePodcastStore.getState().setIsPlaying(true);
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).sessionEpisodeId = 43;
    (audioService as any).lastApiSyncTimestamp = 0;

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 12,
        didJustFinish: false,
        duration: 80,
        durationMillis: 80_000,
        isBuffering: false,
        mediaId: "43",
        mediaItemIndex: 1,
        playing: true,
        positionMillis: 12_000,
        sourceGeneration: 7,
      }),
      1,
    );
    await flushMicrotasksUntil(
      () => vi.mocked(podcastApi.syncPosition).mock.calls.length > 0,
    );

    expect((podcastApi.session as any).ingestV2).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: 123,
        duration_seconds: 80,
        position_seconds: 12,
        reason: "heartbeat",
      }),
    );
    expect(podcastApi.syncPosition).toHaveBeenCalledWith(
      43,
      12,
      expect.any(String),
      "ios",
    );
    expect(podcastApi.syncPosition).not.toHaveBeenCalledWith(
      42,
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it("uses native mediaId for Media3 pause position sync when the store episode is stale", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).media3PlaybackSession = { remove: vi.fn() };
      (audioService as any).media3PlaybackGeneration = 1;
      (audioService as any).media3PlaybackSourceGeneration = 7;
      usePodcastStore.getState().setEpisode({
        id: 42,
        title: "Stale pause store episode",
        audio_url: "https://example.com/stale-pause-store.mp3",
        duration_seconds: 100,
        position_seconds: 10,
        is_finished: false,
      } as any);
      usePodcastStore.getState().setIsPlaying(true);
      (audioService as any).sessionId = 123;
      (audioService as any).sessionToken = "token-123";
      (audioService as any).sessionEpisodeId = 43;

      await (audioService as any).onMedia3PlaybackStatusUpdate(
        createMedia3Status({
          currentTime: 12,
          didJustFinish: false,
          duration: 80,
          durationMillis: 80_000,
          isBuffering: false,
          mediaId: "43",
          mediaItemIndex: 1,
          playing: false,
          positionMillis: 12_000,
          sourceGeneration: 7,
        }),
        1,
      );
      await vi.runOnlyPendingTimersAsync();
      await flushMicrotasksUntil(
        () => vi.mocked(podcastApi.syncPosition).mock.calls.length > 0,
      );

      expect((podcastApi.session as any).ingestV2).toHaveBeenCalledWith(
        expect.objectContaining({
          session_id: 123,
          duration_seconds: 80,
          position_seconds: 12,
          reason: "pause",
        }),
      );
      expect(podcastApi.syncPosition).toHaveBeenCalledWith(
        43,
        12,
        expect.any(String),
        "ios",
      );
      expect(podcastApi.syncPosition).not.toHaveBeenCalledWith(
        42,
        expect.anything(),
        expect.anything(),
        expect.anything(),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not heartbeat sync an unreconciled Media3 native mediaId with the old session", async () => {
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    (audioService as any).playbackContext = { mode: "single" };
    (audioService as any).media3NativeQueueEpisodesById = new Map();
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Unreconciled heartbeat store episode",
      audio_url: "https://example.com/unreconciled-store.mp3",
      duration_seconds: 100,
      position_seconds: 10,
      is_finished: false,
    } as any);
    usePodcastStore.getState().setIsPlaying(true);
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).sessionEpisodeId = 42;
    (audioService as any).lastApiSyncTimestamp = 0;

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 12,
        didJustFinish: false,
        duration: 80,
        durationMillis: 80_000,
        isBuffering: false,
        mediaId: "43",
        mediaItemIndex: 1,
        playing: true,
        positionMillis: 12_000,
        sourceGeneration: 7,
      }),
      1,
    );
    await flushMicrotasksUntil(
      () =>
        vi.mocked(podcastApi.syncPosition).mock.calls.length > 0 ||
        vi.mocked((podcastApi.session as any).ingestV2).mock.calls.length > 0,
    );

    expect((podcastApi.session as any).ingestV2).not.toHaveBeenCalled();
    expect(podcastApi.syncPosition).not.toHaveBeenCalled();
    expect(usePodcastStore.getState().currentEpisode?.id).toBe(42);
    expect((audioService as any).sessionEpisodeId).toBe(42);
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
    (audioService as any).sessionEpisodeId = 42;
    vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValueOnce([
      {
        syncScopeId: "test-native-scope",
        episodeId: 42,
        completion: {
          fact: "completion",
          syncScopeId: "test-native-scope",
          episodeId: 42,
          reason: "auto_transition",
          isPlaying: false,
          completedAtMs: 1782289110000,
          updatedAtMs: 1782289110000,
          completedPositionSeconds: 100,
          completedDurationSeconds: 100,
          nativeRunId: "run-auto-transition",
          snapshotSeq: 10,
          sourceGeneration: 1,
        },
      },
    ] as any);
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

  it("does not mark the previous episode finished for manual Media3 queue transitions", async () => {
    const currentEpisode = {
      id: 42,
      title: "Manual transition current",
      audio_url: "https://example.com/manual-transition-current.mp3",
      duration_seconds: 100,
      position_seconds: 25,
      is_finished: false,
    } as any;
    const nextEpisode = {
      id: 43,
      title: "Manual transition next",
      audio_url: "https://example.com/manual-transition-next.mp3",
      duration_seconds: 80,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const ackPlaybackLedgerEvents = vi.fn().mockResolvedValue(undefined);
    (audioService as any).media3PlaybackSession = {
      ackPlaybackLedgerEvents,
      getPlaybackLedgerEventsSince: vi.fn().mockResolvedValue([
        {
          nativeSeq: 1,
          nativeRunId: "run-manual-transition",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "media_item_transition",
          currentMediaId: "43",
          currentIndex: 1,
          previousMediaId: "42",
          positionMs: 0,
          durationMs: 80_000,
          reason: 2,
          isPlaying: true,
        },
      ]),
      remove: vi.fn(),
    };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    (audioService as any).media3PlaybackPositionSeconds = 25;
    (audioService as any).playbackContext = {
      mode: "playlist",
      playlistId: "pl_manual_transition",
      playlistName: "Manual Transition Queue",
      queue: [currentEpisode, nextEpisode],
    };
    usePodcastStore.getState().setEpisode(currentEpisode);
    usePodcastStore.getState().setIsPlaying(true);
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).sessionEpisodeId = 42;
    vi.mocked((podcastApi.session as any).startV2).mockResolvedValueOnce({
      session_id: 456,
      session_token: "token-456",
      tracking_version: 2,
      started_at: "2026-01-01T00:00:01Z",
    });

    await (audioService as any).reconcileMedia3PlaybackLedgerOnce(1);

    expect(usePodcastStore.getState().currentEpisode).toEqual(
      expect.objectContaining({
        id: 43,
        is_finished: false,
        title: "Manual transition next",
      }),
    );
    expect((podcastApi.session as any).endV2).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: 123,
        is_finished: false,
        position_seconds: 25,
        reason: "end",
      }),
    );
    expect(notifyContentProgressChanged).not.toHaveBeenCalledWith({
      sourceType: "podcast",
      contentId: "42",
      status: "finished",
      origin: "mobile",
    });
    expect((podcastApi.session as any).startV2).toHaveBeenCalledWith(
      43,
      "normal",
      expect.objectContaining({ playlistId: "pl_manual_transition" }),
    );
    expect(ackPlaybackLedgerEvents).toHaveBeenCalledWith(1);
  });

  it("collapses stale Media3 ledger transitions during foreground catch-up", async () => {
    const firstEpisode = {
      id: 42,
      title: "Catch-up first",
      audio_url: "https://example.com/catch-up-first.mp3",
      duration_seconds: 100,
      position_seconds: 25,
      is_finished: false,
    } as any;
    const middleEpisode = {
      id: 43,
      title: "Catch-up middle",
      audio_url: "https://example.com/catch-up-middle.mp3",
      duration_seconds: 80,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const latestEpisode = {
      id: 44,
      title: "Catch-up latest",
      audio_url: "https://example.com/catch-up-latest.mp3",
      duration_seconds: 90,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const ackPlaybackLedgerEvents = vi.fn().mockResolvedValue(undefined);
    (audioService as any).media3PlaybackSession = {
      ackPlaybackLedgerEvents,
      getPlaybackLedgerEventsSince: vi.fn().mockResolvedValue([
        {
          nativeSeq: 1,
          nativeRunId: "run-catch-up-transition",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "media_item_transition",
          currentMediaId: "43",
          currentIndex: 1,
          previousMediaId: "42",
          positionMs: 0,
          durationMs: 80_000,
          isPlaying: true,
        },
        {
          nativeSeq: 2,
          nativeRunId: "run-catch-up-transition",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "media_item_transition",
          currentMediaId: "44",
          currentIndex: 2,
          previousMediaId: "43",
          positionMs: 12_000,
          durationMs: 90_000,
          isPlaying: true,
        },
      ]),
      remove: vi.fn(),
    };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    (audioService as any).media3PlaybackPositionSeconds = 25;
    (audioService as any).playbackContext = {
      mode: "playlist",
      playlistId: "pl_catch_up_transition",
      playlistName: "Catch-up Queue",
      queue: [firstEpisode, middleEpisode, latestEpisode],
    };
    usePodcastStore.getState().setEpisode(firstEpisode);
    usePodcastStore.getState().setIsPlaying(true);
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).sessionEpisodeId = 42;
    vi.mocked((podcastApi.session as any).startV2).mockResolvedValueOnce({
      session_id: 456,
      session_token: "token-456",
      tracking_version: 2,
      started_at: "2026-01-01T00:00:01Z",
    });

    await (audioService as any).reconcileMedia3PlaybackLedgerOnce(1);

    expect(usePodcastStore.getState().currentEpisode).toEqual(
      expect.objectContaining({
        id: 44,
        position_seconds: 12,
        title: "Catch-up latest",
      }),
    );
    expect((podcastApi.session as any).startV2).toHaveBeenCalledTimes(1);
    expect((podcastApi.session as any).startV2).toHaveBeenCalledWith(
      44,
      "normal",
      expect.objectContaining({ playlistId: "pl_catch_up_transition" }),
    );
    expect(ackPlaybackLedgerEvents).toHaveBeenCalledWith(2);
  });

  it("replays a terminal Media3 failure from the native ledger", async () => {
    const episode = {
      id: 42,
      title: "Background failure episode",
      audio_url: "https://example.com/background-failure.mp3",
      duration_seconds: 120,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const ackPlaybackLedgerEvents = vi.fn().mockResolvedValue(undefined);
    (audioService as any).media3PlaybackSession = {
      ackPlaybackLedgerEvents,
      getPlaybackLedgerEventsSince: vi.fn().mockResolvedValue([
        {
          nativeSeq: 1,
          nativeRunId: "run-background-failure",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "playback_failed",
          category: "network_timeout",
          recoverable: true,
          currentMediaId: "42",
          positionMs: 37_500,
          durationMs: 120_000,
          errorCodeName: "ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT",
        },
      ]),
      remove: vi.fn(),
    };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    (audioService as any).media3PlaybackDurationSeconds = 120;
    usePodcastStore.getState().setEpisode(episode);

    await (audioService as any).reconcileMedia3PlaybackLedgerOnce(1);

    expect(usePodcastStore.getState().playbackError).toEqual({
      category: "network_timeout",
      recoverable: true,
      positionMillis: 37_500,
      mediaId: "42",
      errorCodeName: "ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT",
    });
    expect(usePodcastStore.getState().position).toBe(37_500);
    expect(usePodcastStore.getState().isBuffering).toBe(false);
    expect(ackPlaybackLedgerEvents).toHaveBeenCalledWith(1);
  });

  it("does not replay a Media3 failure superseded by durable playing state", async () => {
    const episode = {
      id: 42,
      title: "Recovered background episode",
      audio_url: "https://example.com/recovered-background.mp3",
      duration_seconds: 120,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const ackPlaybackLedgerEvents = vi.fn().mockResolvedValue(undefined);
    (audioService as any).media3PlaybackSession = {
      ackPlaybackLedgerEvents,
      getPlaybackLedgerEventsSince: vi.fn().mockResolvedValue([
        {
          nativeSeq: 1,
          nativeRunId: "run-background-failure",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "playback_failed",
          category: "network_timeout",
          recoverable: true,
          currentMediaId: "42",
          positionMs: 37_500,
        },
        {
          nativeSeq: 2,
          nativeRunId: "run-lock-screen-retry",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "is_playing_changed",
          currentMediaId: "42",
          positionMs: 37_600,
          isPlaying: true,
        },
      ]),
      remove: vi.fn(),
    };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    usePodcastStore.getState().setEpisode(episode);
    usePodcastStore.getState().setPlaybackError({
      category: "network_timeout",
      recoverable: true,
      positionMillis: 37_500,
    });

    await (audioService as any).reconcileMedia3PlaybackLedgerOnce(1);

    expect(usePodcastStore.getState().playbackError).toBeNull();
    expect(ackPlaybackLedgerEvents).toHaveBeenCalledWith(2);
  });

  it("preserves explicit channel source order when starting a v2 session", async () => {
    vi.useFakeTimers();
    try {
      const currentEpisode = {
        id: 42,
        guid: "guid-filtered-current",
        title: "Filtered current episode",
        audio_url: "https://example.com/filtered-current.mp3",
        duration_seconds: 60,
        position_seconds: 0,
        is_finished: false,
        transcript_status: "none",
      } as any;
      const nextEpisode = {
        id: 43,
        guid: "guid-filtered-next",
        title: "Filtered next episode",
        audio_url: "https://example.com/filtered-next.mp3",
        duration_seconds: 60,
        position_seconds: 0,
        is_finished: false,
        transcript_status: "none",
      } as any;

      const playPromise = audioService.playEpisode(
        currentEpisode,
        0,
        "normal",
        {
          mode: "channel",
          feedId: 7,
          feedTitle: "Filtered Feed",
          sourceOrder: {
            progress_filter: "unfinished",
            query: "focus",
          },
          queue: [currentEpisode, nextEpisode],
        },
      );

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect((podcastApi.session as any).startV2).toHaveBeenCalledWith(
        42,
        "normal",
        expect.objectContaining({
          feedId: 7,
          mode: "channel",
          sourceOrder: {
            progress_filter: "unfinished",
            query: "focus",
          },
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves sync scope on Media3 statuses rebuilt from ledger events", () => {
    const status = (audioService as any).toMedia3StatusFromLedgerEvent(
      {
        nativeSeq: 9,
        nativeRunId: "run-scoped-ledger",
        sourceGeneration: 7,
        syncScopeId: "test-native-scope",
        type: "media_item_transition",
        currentMediaId: "43",
        currentIndex: 1,
        positionMs: 2_000,
        durationMs: 80_000,
        isPlaying: true,
      },
      43,
    );

    expect(status).toEqual(
      expect.objectContaining({
        mediaId: "43",
        syncScopeId: "test-native-scope",
      }),
    );
  });

  it("reconciles Media3 ledger on checkpoint after native playlist completion clears loading", async () => {
    const firstEpisode = {
      id: 42,
      title: "Checkpoint ledger first",
      audio_url: "https://example.com/checkpoint-first.mp3",
      duration_seconds: 10,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const finalEpisode = {
      id: 43,
      title: "Checkpoint ledger final",
      audio_url: "https://example.com/checkpoint-final.mp3",
      duration_seconds: 10,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const ackPlaybackLedgerEvents = vi.fn().mockResolvedValue(undefined);
    (audioService as any).media3PlaybackSession = {
      ackPlaybackLedgerEvents,
      getPlaybackLedgerEventsSince: vi.fn().mockResolvedValue([
        {
          nativeSeq: 1,
          nativeRunId: "run-checkpoint-ledger",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "media_item_transition",
          currentMediaId: "43",
          currentIndex: 1,
          positionMs: 0,
          durationMs: 10_000,
          isPlaying: true,
        },
        {
          nativeSeq: 2,
          nativeRunId: "run-checkpoint-ledger",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "item_completed",
          currentMediaId: "43",
          currentIndex: 1,
          positionMs: 10_000,
          durationMs: 10_000,
          reason: "playlist_ended",
          isPlaying: false,
        },
      ]),
      remove: vi.fn(),
    };
    (audioService as any).isLoaded = true;
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    (audioService as any).media3PlaybackDurationSeconds = 10;
    (audioService as any).sessionId = null;
    (audioService as any).sessionToken = null;
    (audioService as any).sessionEpisodeId = null;
    (audioService as any).playbackContext = {
      mode: "channel",
      feedId: 9,
      feedTitle: "Checkpoint Ledger Feed",
      queue: [firstEpisode, finalEpisode],
    };
    usePodcastStore.getState().setEpisode(firstEpisode);
    usePodcastStore.getState().setBuffering(true);
    vi.mocked((podcastApi.session as any).startV2).mockResolvedValueOnce({
      session_id: 456,
      session_token: "token-456",
      tracking_version: 2,
      started_at: "2026-01-01T00:00:01Z",
    });

    await audioService.checkpoint();

    expect(usePodcastStore.getState().currentEpisode).toEqual(
      expect.objectContaining({
        id: 43,
        is_finished: true,
        position_seconds: 10,
      }),
    );
    expect(usePodcastStore.getState().isBuffering).toBe(false);
    expect(usePodcastStore.getState().isPlaying).toBe(false);
    expect(ackPlaybackLedgerEvents).toHaveBeenCalledWith(2);
  });

  it("replays Media3 ledger item_completed by episode id before acking", async () => {
    const previousEpisode = {
      id: 42,
      title: "Ledger completed previous",
      audio_url: "https://example.com/ledger-previous.mp3",
      duration_seconds: 100,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const currentEpisode = {
      id: 43,
      title: "Ledger current episode",
      audio_url: "https://example.com/ledger-current.mp3",
      duration_seconds: 80,
      position_seconds: 2,
      is_finished: false,
    } as any;
    let resolveEnd: ((value: unknown) => void) | null = null;
    const ackPlaybackLedgerEvents = vi.fn().mockResolvedValue(undefined);
    (audioService as any).media3PlaybackSession = {
      ackPlaybackLedgerEvents,
      getPlaybackLedgerEventsSince: vi.fn().mockResolvedValue([
        {
          nativeSeq: 10,
          nativeRunId: "run-ledger",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "item_completed",
          currentMediaId: "42",
          currentIndex: 0,
          positionMs: 100_000,
          durationMs: 100_000,
          reason: "auto_transition",
        },
      ]),
      remove: vi.fn(),
    };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).sessionEpisodeId = 42;
    (audioService as any).playbackContext = {
      mode: "playlist",
      playlistId: "pl_ledger",
      playlistName: "Ledger Queue",
      queue: [previousEpisode, currentEpisode],
    };
    usePodcastStore.getState().setEpisode(currentEpisode);
    vi.mocked((podcastApi.session as any).endV2).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveEnd = resolve;
      }),
    );

    const reconciliation = (audioService as any).reconcileMedia3PlaybackLedgerOnce(
      1,
    );
    await flushMicrotasksUntil(
      () => vi.mocked((podcastApi.session as any).endV2).mock.calls.length > 0,
    );

    expect((podcastApi.session as any).endV2).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: 123,
        is_finished: true,
        position_seconds: 100,
        reason: "end",
      }),
    );
    expect(ackPlaybackLedgerEvents).not.toHaveBeenCalled();

    resolveEnd?.({
      accepted: true,
      applied_delta_seconds: 100,
      server_total_active_seconds: 100,
      last_seq: 1,
    });
    await reconciliation;

    expect(notifyContentProgressChanged).toHaveBeenCalledWith({
      sourceType: "podcast",
      contentId: "42",
      status: "finished",
      origin: "mobile",
    });
    expect(usePodcastStore.getState().currentEpisode?.id).toBe(43);
    expect(ackPlaybackLedgerEvents).toHaveBeenCalledWith(10);
  });

  it("syncs active-scope native completion snapshots before acking", async () => {
    await refreshActiveNativePodcastSyncScopeId();
    vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValue([
      {
        syncScopeId: "test-native-scope",
        episodeId: 42,
        completion: {
          fact: "completion",
          syncScopeId: "test-native-scope",
          episodeId: 42,
          reason: "auto_transition",
          isPlaying: false,
          completedAtMs: 1780653600000,
          updatedAtMs: 1780653600000,
          completedPositionSeconds: 99,
          completedDurationSeconds: 100,
          nativeRunId: "run-1",
          snapshotSeq: 12,
          playbackRate: 1.25,
          sourceGeneration: 7,
        },
      },
    ] as any);
    vi.mocked((podcastApi as any).syncCompletionPosition).mockResolvedValue({
      success: true,
      outcome: "applied",
      applied: true,
      equivalent: false,
      conflict: false,
      state: {
        exists: true,
        position_seconds: 99,
        duration_seconds: 100,
        is_finished: true,
        server_timestamp: 1780653600000,
        progress_version: 4,
      },
    });

    await (audioService as any).reconcileMedia3NativeProgressSnapshots("test");

    expect((podcastApi as any).syncCompletionPosition).toHaveBeenCalledWith(42, {
      position_seconds: 99,
      duration_seconds: 100,
      timestamp: expect.any(Number),
      device_id: expect.any(String),
      device_type: "android",
      playback_rate: 1.25,
    });
    expect((podcastApi as any).recordNativeListeningCatchup).toHaveBeenCalledWith(
      42,
      {
        idempotency_key: "test-native-scope:run-1:7:completion:12:42",
        from_position_seconds: 0,
        to_position_seconds: 99,
        occurred_at: 1780653600000,
        playback_rate: 1.25,
        listening_mode: "normal",
      },
    );
    expect(
      vi.mocked((podcastApi as any).recordNativeListeningCatchup).mock
        .invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked((podcastApi as any).syncCompletionPosition).mock
        .invocationCallOrder[0],
    );
    expect(ackMedia3PodcastProgressSnapshots).toHaveBeenCalledWith([
      {
        syncScopeId: "test-native-scope",
        episodeId: 42,
        fact: "completion",
        snapshotSeq: 12,
      },
    ]);
  });

  it("uses the active v2 session instead of native catch-up for current completion snapshots", async () => {
    await refreshActiveNativePodcastSyncScopeId();
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).sessionEpisodeId = 42;
    (audioService as any).sessionSeq = 6;
    vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValue([
      {
        syncScopeId: "test-native-scope",
        episodeId: 42,
        completion: {
          fact: "completion",
          syncScopeId: "test-native-scope",
          episodeId: 42,
          reason: "auto_transition",
          isPlaying: false,
          completedAtMs: 1780653600000,
          updatedAtMs: 1780653600000,
          completedPositionSeconds: 99,
          completedDurationSeconds: 100,
          nativeRunId: "run-active-completion",
          snapshotSeq: 12,
          playbackRate: 1.25,
          sourceGeneration: 7,
        },
      },
    ] as any);

    await (audioService as any).reconcileMedia3NativeProgressSnapshots("test");

    expect((podcastApi as any).recordNativeListeningCatchup).not.toHaveBeenCalled();
    expect((podcastApi.session as any).endV2).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: 123,
        session_token: "token-123",
        seq: 7,
        position_seconds: 99,
        duration_seconds: 100,
        playback_rate: expect.any(Number),
        reason: "end",
        is_finished: true,
      }),
    );
    expect((audioService as any).sessionId).toBeNull();
    expect((podcastApi as any).syncCompletionPosition).toHaveBeenCalled();
    expect(ackMedia3PodcastProgressSnapshots).toHaveBeenCalledWith([
      {
        syncScopeId: "test-native-scope",
        episodeId: 42,
        fact: "completion",
        snapshotSeq: 12,
      },
    ]);
  });

  it("does not fall back to progress catch-up after completion catch-up already ran", async () => {
    await refreshActiveNativePodcastSyncScopeId();
    vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValue([
      {
        syncScopeId: "test-native-scope",
        episodeId: 42,
        completion: {
          fact: "completion",
          syncScopeId: "test-native-scope",
          episodeId: 42,
          reason: "auto_transition",
          isPlaying: false,
          completedAtMs: 1780653600000,
          updatedAtMs: 1780653600000,
          completedPositionSeconds: 99,
          completedDurationSeconds: 100,
          nativeRunId: "run-combined",
          snapshotSeq: 12,
          playbackRate: 1.25,
          sourceGeneration: 7,
        },
        progress: {
          fact: "progress",
          syncScopeId: "test-native-scope",
          episodeId: 42,
          reason: "release",
          isPlaying: false,
          positionSeconds: 99,
          durationSeconds: 100,
          updatedAtMs: 1780653600000,
          nativeRunId: "run-combined",
          snapshotSeq: 12,
          playbackRate: 1.25,
          sourceGeneration: 7,
        },
      },
    ] as any);
    vi.mocked((podcastApi as any).syncCompletionPosition).mockResolvedValueOnce({
      success: false,
      outcome: "conflict",
      applied: false,
      equivalent: false,
      conflict: true,
      state: {
        exists: true,
        position_seconds: 0,
        duration_seconds: 100,
        is_finished: false,
        server_timestamp: 0,
        progress_version: 1,
      },
    });

    await (audioService as any).reconcileMedia3NativeProgressSnapshots("test");

    expect((podcastApi as any).recordNativeListeningCatchup).toHaveBeenCalledTimes(1);
    expect((podcastApi as any).recordNativeListeningCatchup).toHaveBeenCalledWith(
      42,
      expect.objectContaining({
        idempotency_key: "test-native-scope:run-combined:7:completion:12:42",
      }),
    );
    expect((podcastApi as any).repairPositionConditional).not.toHaveBeenCalled();
    expect(ackMedia3PodcastProgressSnapshots).not.toHaveBeenCalled();
  });

  it("records active-scope native progress snapshots as listening catch-up before repair", async () => {
    await refreshActiveNativePodcastSyncScopeId();
    vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValue([
      {
        syncScopeId: "test-native-scope",
        episodeId: 42,
        progress: {
          fact: "progress",
          syncScopeId: "test-native-scope",
          episodeId: 42,
          reason: "playing_checkpoint",
          isPlaying: true,
          positionSeconds: 70,
          durationSeconds: 100,
          updatedAtMs: 1780653600000,
          nativeRunId: "run-progress",
          snapshotSeq: 21,
          playbackRate: 1.25,
          sourceGeneration: 7,
        },
      },
    ] as any);

    await (audioService as any).reconcileMedia3NativeProgressSnapshots("test");

    expect((podcastApi as any).recordNativeListeningCatchup).toHaveBeenCalledWith(
      42,
      {
        idempotency_key: "test-native-scope:run-progress:7:progress:21:42",
        from_position_seconds: 0,
        to_position_seconds: 70,
        occurred_at: 1780653600000,
        playback_rate: 1.25,
        listening_mode: "normal",
      },
    );
    expect((podcastApi as any).repairPositionConditional).toHaveBeenCalledWith(
      42,
      expect.objectContaining({
        position_seconds: 70,
        duration_seconds: 100,
      }),
    );
    expect(
      vi.mocked((podcastApi as any).recordNativeListeningCatchup).mock
        .invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked((podcastApi as any).repairPositionConditional).mock
        .invocationCallOrder[0],
    );
    expect(ackMedia3PodcastProgressSnapshots).toHaveBeenCalledWith([
      {
        syncScopeId: "test-native-scope",
        episodeId: 42,
        fact: "progress",
        snapshotSeq: 21,
      },
    ]);
  });

  it("uses the active v2 session instead of native catch-up for current progress snapshots", async () => {
    await refreshActiveNativePodcastSyncScopeId();
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).sessionEpisodeId = 42;
    (audioService as any).sessionSeq = 4;
    vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValue([
      {
        syncScopeId: "test-native-scope",
        episodeId: 42,
        progress: {
          fact: "progress",
          syncScopeId: "test-native-scope",
          episodeId: 42,
          reason: "playing_checkpoint",
          isPlaying: true,
          positionSeconds: 70,
          durationSeconds: 100,
          updatedAtMs: 1780653600000,
          nativeRunId: "run-active-progress",
          snapshotSeq: 21,
          playbackRate: 1.25,
          sourceGeneration: 7,
        },
      },
    ] as any);

    await (audioService as any).reconcileMedia3NativeProgressSnapshots("test");

    expect((podcastApi as any).recordNativeListeningCatchup).not.toHaveBeenCalled();
    expect((podcastApi.session as any).ingestV2).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: 123,
        session_token: "token-123",
        seq: 5,
        position_seconds: 70,
        duration_seconds: 100,
        reason: "heartbeat",
        is_playing: true,
        is_finished: false,
      }),
    );
    expect((podcastApi as any).repairPositionConditional).toHaveBeenCalledWith(
      42,
      expect.objectContaining({
        position_seconds: 70,
        duration_seconds: 100,
      }),
    );
    expect(ackMedia3PodcastProgressSnapshots).toHaveBeenCalledWith([
      {
        syncScopeId: "test-native-scope",
        episodeId: 42,
        fact: "progress",
        snapshotSeq: 21,
      },
    ]);
  });

  it("skips and retains native snapshots from a different sync scope", async () => {
    await refreshActiveNativePodcastSyncScopeId();
    vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValue([
      {
        syncScopeId: "other-scope",
        episodeId: 42,
        completion: {
          fact: "completion",
          syncScopeId: "other-scope",
          episodeId: 42,
          reason: "auto_transition",
          isPlaying: false,
          completedAtMs: 1780653600000,
          updatedAtMs: 1780653600000,
          completedPositionSeconds: 99,
          completedDurationSeconds: 100,
          nativeRunId: "run-1",
          snapshotSeq: 12,
          sourceGeneration: 7,
        },
      },
    ] as any);

    await (audioService as any).reconcileMedia3NativeProgressSnapshots("test");

    expect((podcastApi as any).syncCompletionPosition).not.toHaveBeenCalled();
    expect(ackMedia3PodcastProgressSnapshots).not.toHaveBeenCalled();
  });

  it("reconciles pending Media3 native snapshots on checkpoint without an active handle", async () => {
    vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValue([
      {
        syncScopeId: "test-native-scope",
        episodeId: 42,
        completion: {
          fact: "completion",
          syncScopeId: "test-native-scope",
          episodeId: 42,
          reason: "playlist_ended",
          isPlaying: false,
          completedAtMs: 1780653600000,
          updatedAtMs: 1780653600000,
          completedPositionSeconds: 60,
          completedDurationSeconds: 60,
          nativeRunId: "run-checkpoint",
          snapshotSeq: 20,
          sourceGeneration: 9,
        },
      },
    ] as any);
    (audioService as any).media3PlaybackSession = null;
    (audioService as any).sessionId = null;

    await audioService.checkpoint();

    expect((podcastApi as any).syncCompletionPosition).toHaveBeenCalledWith(42, {
      position_seconds: 60,
      duration_seconds: 60,
      timestamp: expect.any(Number),
      device_id: expect.any(String),
      device_type: "android",
      playback_rate: 1,
    });
    expect(ackMedia3PodcastProgressSnapshots).toHaveBeenCalledWith([
      {
        syncScopeId: "test-native-scope",
        episodeId: 42,
        fact: "completion",
        snapshotSeq: 20,
      },
    ]);
  });

  it("records non-current Media3 ledger completions locally without duplicate effects", async () => {
    const completedEpisode = {
      id: 42,
      title: "Ledger local completed",
      audio_url: "file:///podcasts/ledger-local-completed.mp3",
      duration_seconds: 100,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const currentEpisode = {
      id: 43,
      title: "Ledger local current",
      audio_url: "https://example.com/ledger-local-current.mp3",
      duration_seconds: 80,
      position_seconds: 2,
      is_finished: false,
    } as any;
    const scopeId = "account=ledger|backend=local";
    const ackPlaybackLedgerEvents = vi.fn().mockResolvedValue(undefined);
    (audioService as any).media3PlaybackSession = {
      ackPlaybackLedgerEvents,
      getPlaybackLedgerEventsSince: vi.fn().mockResolvedValue([
        {
          nativeSeq: 12,
          nativeRunId: "run-local-ledger",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "item_completed",
          currentMediaId: "42",
          currentIndex: 0,
          positionMs: 100_000,
          durationMs: 100_000,
          reason: "auto_transition",
        },
        {
          nativeSeq: 12,
          nativeRunId: "run-local-ledger",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "item_completed",
          currentMediaId: "42",
          currentIndex: 0,
          positionMs: 100_000,
          durationMs: 100_000,
          reason: "auto_transition",
        },
      ]),
      remove: vi.fn(),
    };
    (audioService as any).currentPlaybackScopeId = scopeId;
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    (audioService as any).playbackContext = {
      mode: "playlist",
      playlistId: "pl_ledger_local",
      playlistName: "Ledger Local Queue",
      queue: [completedEpisode, currentEpisode],
    };
    usePodcastStore.getState().setEpisode(currentEpisode);
    useDownloadStore.getState().addDownload(
      completedEpisode,
      completedEpisode.audio_url,
      1024,
      scopeId,
    );

    await (audioService as any).reconcileMedia3PlaybackLedgerOnce(1);

    const downloads = Object.values(useDownloadStore.getState().downloads);
    expect(downloads[0]?.episode).toEqual(
      expect.objectContaining({
        id: 42,
        is_finished: true,
        position_seconds: 100,
        progress_percent: 100,
      }),
    );
    expect(notifyContentProgressChanged).toHaveBeenCalledTimes(1);
    expect(notifyContentProgressChanged).toHaveBeenCalledWith({
      sourceType: "podcast",
      contentId: "42",
      status: "finished",
      origin: "mobile",
    });
    expect((podcastApi.session as any).endV2).not.toHaveBeenCalled();
    expect(ackPlaybackLedgerEvents).toHaveBeenCalledWith(12);
  });

  it("replays Media3 ledger progress checkpoints by native episode id", async () => {
    const staleEpisode = {
      id: 42,
      title: "Ledger progress stale store",
      audio_url: "https://example.com/ledger-progress-stale.mp3",
      duration_seconds: 100,
      position_seconds: 10,
      is_finished: false,
    } as any;
    const activeNativeEpisode = {
      id: 43,
      title: "Ledger progress native active",
      audio_url: "https://example.com/ledger-progress-native.mp3",
      duration_seconds: 80,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const ackPlaybackLedgerEvents = vi.fn().mockResolvedValue(undefined);
    (audioService as any).media3PlaybackSession = {
      ackPlaybackLedgerEvents,
      getPlaybackLedgerEventsSince: vi.fn().mockResolvedValue([
        {
          nativeSeq: 14,
          nativeRunId: "run-progress-ledger",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "progress_checkpoint",
          currentMediaId: "43",
          currentIndex: 1,
          positionMs: 12_000,
          durationMs: 80_000,
          isPlaying: true,
        },
      ]),
      remove: vi.fn(),
    };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).sessionEpisodeId = 43;
    (audioService as any).playbackContext = {
      mode: "playlist",
      playlistId: "pl_ledger_progress",
      playlistName: "Ledger Progress Queue",
      queue: [staleEpisode, activeNativeEpisode],
    };
    usePodcastStore.getState().setEpisode(staleEpisode);

    await (audioService as any).reconcileMedia3PlaybackLedgerOnce(1);

    expect((podcastApi.session as any).ingestV2).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: 123,
        position_seconds: 12,
        duration_seconds: 80,
        reason: "heartbeat",
        is_finished: false,
      }),
    );
    expect(podcastApi.syncPosition).toHaveBeenCalledWith(
      43,
      12,
      expect.any(String),
      "ios",
    );
    expect(podcastApi.syncPosition).not.toHaveBeenCalledWith(
      42,
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    expect(usePodcastStore.getState().currentEpisode?.id).toBe(42);
    expect(ackPlaybackLedgerEvents).toHaveBeenCalledWith(14);
  });

  it("does not process or ack Media3 ledger events from another sync scope", async () => {
    const activeEpisode = {
      id: 43,
      title: "Ledger foreign scope",
      audio_url: "https://example.com/ledger-foreign-scope.mp3",
      duration_seconds: 80,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const ackPlaybackLedgerEvents = vi.fn().mockResolvedValue(undefined);
    (audioService as any).media3PlaybackSession = {
      ackPlaybackLedgerEvents,
      getPlaybackLedgerEventsSince: vi.fn().mockResolvedValue([
        {
          nativeSeq: 18,
          nativeRunId: "run-foreign-scope",
          sourceGeneration: 7,
          syncScopeId: "other-native-scope",
          type: "progress_checkpoint",
          currentMediaId: "43",
          currentIndex: 1,
          positionMs: 12_000,
          durationMs: 80_000,
          isPlaying: true,
        },
      ]),
      remove: vi.fn(),
    };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).sessionEpisodeId = 43;
    (audioService as any).playbackContext = {
      mode: "playlist",
      playlistId: "pl_ledger_foreign_scope",
      playlistName: "Ledger Foreign Scope Queue",
      queue: [activeEpisode],
    };
    usePodcastStore.getState().setEpisode(activeEpisode);

    await (audioService as any).reconcileMedia3PlaybackLedgerOnce(1);

    expect((podcastApi.session as any).ingestV2).not.toHaveBeenCalled();
    expect(podcastApi.syncPosition).not.toHaveBeenCalled();
    expect(ackPlaybackLedgerEvents).not.toHaveBeenCalled();
  });

  it("does not ack past unprocessed lower-seq Media3 ledger events", async () => {
    const currentEpisode = {
      id: 43,
      title: "Ledger contiguous ack current",
      audio_url: "https://example.com/ledger-contiguous-current.mp3",
      duration_seconds: 80,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const ackPlaybackLedgerEvents = vi.fn().mockResolvedValue(undefined);
    (audioService as any).media3PlaybackSession = {
      ackPlaybackLedgerEvents,
      getPlaybackLedgerEventsSince: vi.fn().mockResolvedValue([
        {
          nativeSeq: 10,
          nativeRunId: "run-contiguous-ledger",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "progress_checkpoint",
          currentMediaId: "not-a-podcast-episode",
          currentIndex: 0,
          positionMs: 5_000,
          durationMs: 60_000,
          isPlaying: true,
        },
        {
          nativeSeq: 11,
          nativeRunId: "run-contiguous-ledger",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "progress_checkpoint",
          currentMediaId: "43",
          currentIndex: 1,
          positionMs: 12_000,
          durationMs: 80_000,
          isPlaying: true,
        },
      ]),
      remove: vi.fn(),
    };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).sessionEpisodeId = 43;
    (audioService as any).playbackContext = {
      mode: "playlist",
      playlistId: "pl_ledger_contiguous",
      playlistName: "Ledger Contiguous Queue",
      queue: [currentEpisode],
    };
    usePodcastStore.getState().setEpisode(currentEpisode);

    await (audioService as any).reconcileMedia3PlaybackLedgerOnce(1);

    expect((podcastApi.session as any).ingestV2).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: 123,
        position_seconds: 12,
        reason: "heartbeat",
      }),
    );
    expect(podcastApi.syncPosition).toHaveBeenCalledWith(
      43,
      12,
      expect.any(String),
      "ios",
    );
    expect(ackPlaybackLedgerEvents).not.toHaveBeenCalled();
  });

  it("logs selected Media3 ledger diagnostics before source-generation filtering", async () => {
    const currentEpisode = {
      id: 43,
      title: "Ledger diagnostic log current",
      audio_url: "https://example.com/ledger-diagnostic-log-current.mp3",
      duration_seconds: 80,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const oldRunDiagnosticEvent = {
      nativeSeq: 10,
      nativeRunId: "run-old-diagnostic-ledger",
      sourceGeneration: 6,
      syncScopeId: "test-native-scope",
      type: "session_player_command",
      playerCommand: 3,
      packageName: "com.coloros.systemui",
      uid: 1000,
    };
    const progressEvent = {
      nativeSeq: 11,
      nativeRunId: "run-current-progress-ledger",
      sourceGeneration: 7,
      syncScopeId: "test-native-scope",
      type: "progress_checkpoint",
      currentMediaId: "43",
      currentIndex: 1,
      positionMs: 12_000,
      durationMs: 80_000,
      isPlaying: true,
    };
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const ackPlaybackLedgerEvents = vi.fn().mockResolvedValue(undefined);
    (audioService as any).media3PlaybackSession = {
      ackPlaybackLedgerEvents,
      getPlaybackLedgerEventsSince: vi.fn().mockResolvedValue([
        oldRunDiagnosticEvent,
        progressEvent,
      ]),
      remove: vi.fn(),
    };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).sessionEpisodeId = 43;
    usePodcastStore.getState().setEpisode(currentEpisode);

    try {
      await (audioService as any).reconcileMedia3PlaybackLedgerOnce(1);

      expect(logSpy).toHaveBeenCalledWith(
        "[AudioService] Media3 ledger event:",
        oldRunDiagnosticEvent,
      );
      expect(logSpy).not.toHaveBeenCalledWith(
        "[AudioService] Media3 ledger event:",
        progressEvent,
      );

      logSpy.mockClear();
      await (audioService as any).reconcileMedia3PlaybackLedgerOnce(1);

      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });

  it("acks past non-actionable Media3 ledger diagnostics after processing later events", async () => {
    const currentEpisode = {
      id: 43,
      title: "Ledger diagnostic ack current",
      audio_url: "https://example.com/ledger-diagnostic-current.mp3",
      duration_seconds: 80,
      position_seconds: 0,
      is_finished: false,
    } as any;
    const ackPlaybackLedgerEvents = vi.fn().mockResolvedValue(undefined);
    (audioService as any).media3PlaybackSession = {
      ackPlaybackLedgerEvents,
      getPlaybackLedgerEventsSince: vi.fn().mockResolvedValue([
        {
          nativeSeq: 10,
          nativeRunId: "run-diagnostic-ledger",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "item_started",
          currentMediaId: "43",
          currentIndex: 1,
          positionMs: 0,
          durationMs: 80_000,
          isPlaying: true,
        },
        {
          nativeSeq: 11,
          nativeRunId: "run-diagnostic-ledger",
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "progress_checkpoint",
          currentMediaId: "43",
          currentIndex: 1,
          positionMs: 12_000,
          durationMs: 80_000,
          isPlaying: true,
        },
      ]),
      remove: vi.fn(),
    };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).sessionEpisodeId = 43;
    (audioService as any).playbackContext = {
      mode: "playlist",
      playlistId: "pl_ledger_diagnostic",
      playlistName: "Ledger Diagnostic Queue",
      queue: [currentEpisode],
    };
    usePodcastStore.getState().setEpisode(currentEpisode);

    await (audioService as any).reconcileMedia3PlaybackLedgerOnce(1);

    expect((podcastApi.session as any).ingestV2).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: 123,
        position_seconds: 12,
        reason: "heartbeat",
      }),
    );
    expect(ackPlaybackLedgerEvents).toHaveBeenCalledWith(11);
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
      await vi.advanceTimersByTimeAsync(0);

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

  it("uses the podcast channel name for iOS lock screen metadata", async () => {
    vi.useFakeTimers();
    try {
      const lockScreenPlayer = createMockPlayer({
        currentStatus: {
          currentTime: 0,
          playing: true,
        },
      });
      vi.mocked(createAudioPlayer).mockReturnValue(lockScreenPlayer as any);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode(
        {
          id: 44,
          title: "Status bar episode",
          audio_url: "https://example.com/status.mp3",
          image_url: "https://example.com/status.jpg",
          duration_seconds: 60,
        } as any,
        undefined,
        "normal",
        {
          mode: "channel",
          feedId: 7,
          feedTitle: "Acquired",
          sourceName: "Acquired",
        },
      );

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(lockScreenPlayer.setActiveForLockScreen).toHaveBeenCalledWith(
        true,
        expect.objectContaining({
          title: "Status bar episode",
          artist: "Acquired",
          artworkUrl: "https://example.com/status.jpg",
        }),
        expect.any(Object),
      );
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
