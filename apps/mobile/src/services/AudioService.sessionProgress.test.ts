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
import { Platform } from "react-native";
import {
  ackMedia3PodcastProgressSnapshots,
  getPendingMedia3PodcastProgressSnapshots,
} from "../features/podcast/media3Audio";
import {
  invalidateMobilePersistenceScopeCache,
  refreshActiveNativePodcastSyncScopeId,
} from "../lib/persistenceScope";
import { mobileMMKV } from "../lib/mmkvStorage";

const appStateListeners = vi.hoisted(() => new Set<(state: string) => void>());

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
    addEventListener: vi.fn(
      (_event: string, listener: (state: string) => void) => {
        appStateListeners.add(listener);
        return {
          remove: vi.fn(() => {
            appStateListeners.delete(listener);
          }),
        };
      },
    ),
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
    getSessionScope: vi.fn(() => '["https://api.example.com","account-a"]'),
    captureRuntimeGuard: vi.fn(() => () => true),
    authFetch: vi.fn(),
    getAccessToken: vi.fn(() => Promise.resolve(null)),
    getBaseUrl: vi.fn(() => "https://api.example.com"),
    isTokenExpired: vi.fn(() => Promise.resolve(false)),
    refreshAccessToken: vi.fn(() => Promise.resolve("access-token")),
  },
}));

vi.mock("@lumoralingo/shared", () => ({
  isPodcastPlaybackNearCompletion: (position: number, duration: number) =>
    Number.isFinite(position) &&
    position >= 0 &&
    Number.isFinite(duration) &&
    duration > 0 &&
    duration - position <= 5,
  getActionFailureDiagnostics: vi.fn((_failure, context) => ({
    category: "unknown",
    event: "client.action_failure",
    operation: context.operation,
    severity: context.severity ?? "error",
  })),
  notifyContentProgressChanged: vi.fn(),
  PODCAST_SESSION_HEARTBEAT_MS: 15_000,
}));

vi.mock("../features/podcast/media3Audio", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../features/podcast/media3Audio")>()),
  ackMedia3PodcastProgressSnapshots: vi.fn(),
  getPendingMedia3PodcastProgressSnapshots: vi.fn(),
  isMedia3AudioAvailable: vi.fn(() => false),
  startMedia3Audio: vi.fn(),
  startMedia3PcmTap: vi.fn(),
}));

import { audioService } from "./AudioService";

import {
  createMockPlayer,
  createMedia3Status,
  flushMicrotasksUntil,
} from "./audioServiceTestHelpers";

describe("AudioService session progress", () => {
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
    vi.mocked(
      (podcastApi as any).recordNativeListeningCatchup,
    ).mockResolvedValue({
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
    vi.mocked(authService.getBaseUrl).mockReturnValue(
      "https://api.example.com",
    );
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
      if (media3ResumeProbe.softTimer)
        clearTimeout(media3ResumeProbe.softTimer);
      if (media3ResumeProbe.hardTimer)
        clearTimeout(media3ResumeProbe.hardTimer);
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
      "[client.action_failure:warning]",
      expect.objectContaining({
        event: "client.action_failure",
        operation: "podcast.position.sync",
      }),
    );
    expect(warn.mock.calls.flat()).not.toContain(apiError);
    expect(warn.mock.calls.flat()).not.toContain("Validation failed");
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

      const replayPromise = audioService.playEpisode(
        currentEpisode,
        0,
        "normal",
        {
          mode: "playlist",
          playlistId: "pl_queue",
          playlistName: "Play Queue",
          queue: [currentEpisode],
        },
      );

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
        undefined,
        "client",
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

      vi.setSystemTime(new Date("2026-01-01T00:00:16Z"));
      await (audioService as any).onPlaybackStatusUpdate({
        currentTime: 16.2,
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
          position_seconds: 16.2,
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
    useDownloadStore
      .getState()
      .addDownload(episode, "file:///podcasts/42.mp3", 1024, scopeId);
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
      expect(usePodcastStore.getState().currentEpisode?.is_finished).not.toBe(
        true,
      );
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
      expect(usePodcastStore.getState().currentEpisode?.is_finished).not.toBe(
        true,
      );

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

  it("does not finish paused playback at the five-second boundary", async () => {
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
      currentTime: 95,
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

  it("finishes active playback at the five-second boundary", async () => {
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
      currentTime: 95,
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

  it("continues a playlist at the five-second completion boundary", async () => {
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
        currentTime: 95,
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

        const firstFinish = (audioService as any).onPlaybackStatusUpdate(
          status,
        );
        await flushMicrotasksUntil(
          () =>
            vi.mocked((podcastApi.session as any).endV2).mock.calls.length > 0,
        );

        const secondFinish = (audioService as any).onPlaybackStatusUpdate(
          status,
        );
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
        () =>
          vi.mocked((podcastApi.session as any).endV2).mock.calls.length > 0,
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
    useDownloadStore
      .getState()
      .addDownload(episode, "file:///podcasts/42.mp3", 1024, scopeId);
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

  it("cleans up the native player and exposes recovery if playback setup fails", async () => {
    vi.useFakeTimers();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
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
      expect(usePodcastStore.getState().playbackError).toEqual(
        expect.objectContaining({
          category: "unknown",
          positionMillis: 12_000,
          recoverable: true,
        }),
      );
      expect(JSON.stringify(warning.mock.calls)).not.toContain("seek failed");
    } finally {
      warning.mockRestore();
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
      vi.mocked(createAudioPlayer).mockReturnValue(createMockPlayer() as any);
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
      vi.mocked(createAudioPlayer).mockReturnValue(createMockPlayer() as any);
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
      expect(usePodcastStore.getState().playbackError).toEqual(
        expect.objectContaining({
          category: "network_timeout",
          recoverable: true,
        }),
      );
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
});
