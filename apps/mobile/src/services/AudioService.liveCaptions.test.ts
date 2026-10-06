import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useDownloadStore,
  usePodcastStore,
  useSettingsStore,
} from "@lumoralingo/store";
import { createAudioPlayer } from "expo-audio";
import { authService, podcastApi } from "@lumoralingo/api";
import { getInfoAsync } from "expo-file-system/legacy";
import { Platform } from "react-native";
import {
  ackMedia3PodcastProgressSnapshots,
  getPendingMedia3PodcastProgressSnapshots,
  isMedia3AudioAvailable,
  startMedia3Audio,
  startMedia3PcmTap,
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
  flushMicrotasksUntil,
} from "./audioServiceTestHelpers";

describe("AudioService Live captions", () => {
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
    vi.mocked(isMedia3AudioAvailable).mockReturnValue(false);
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

  it("subscribes the active audio player to sample events for Live CC", async () => {
    const subscription = { remove: vi.fn() };
    player.addListener = vi.fn(() => subscription);
    const listener = vi.fn();

    const liveCaptionSubscription =
      await audioService.startLiveCaptionSampleStream(listener);

    expect(player.setAudioSamplingEnabled).toHaveBeenCalledWith(true);
    expect(player.addListener).toHaveBeenCalledWith(
      "audioSampleUpdate",
      listener,
    );

    liveCaptionSubscription?.remove();

    expect(subscription.remove).toHaveBeenCalledOnce();
    expect(player.setAudioSamplingEnabled).toHaveBeenLastCalledWith(false);
  });

  it("does not start a Live CC sample stream when sampling is unavailable", async () => {
    player.isAudioSamplingSupported = false;

    const liveCaptionSubscription =
      await audioService.startLiveCaptionSampleStream(vi.fn());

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

  it("keeps Android Live CC eligible while the resumed player is still loading", async () => {
    (Platform as any).OS = "android";
    vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
    (audioService as any).player = null;
    (audioService as any).isLoaded = false;
    const uri = "https://cdn.example.test/podcast.mp3";

    expect(audioService.isLiveCaptionSamplingAvailable(uri)).toBe(true);
    // Eligibility must not start a second player or attach a tap before loading.
    expect(
      await audioService.startLiveCaptionSampleStream(vi.fn(), uri),
    ).toBeNull();
    expect(startMedia3Audio).not.toHaveBeenCalled();
    expect(startMedia3PcmTap).not.toHaveBeenCalled();
  });

  it("still requires the Media3 module and a source on Android", () => {
    (Platform as any).OS = "android";
    const uri = "https://cdn.example.test/podcast.mp3";
    expect(audioService.isLiveCaptionSamplingAvailable(uri)).toBe(false);
    vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
    expect(audioService.isLiveCaptionSamplingAvailable()).toBe(false);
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

    const liveCaptionSubscription =
      await audioService.startLiveCaptionSampleStream(vi.fn());

    expect(liveCaptionSubscription).toBeNull();
    expect(player.setAudioSamplingEnabled).not.toHaveBeenCalled();
    expect(player.addListener).not.toHaveBeenCalledWith(
      "audioSampleUpdate",
      expect.any(Function),
    );
  });

  it("does not start an old-account PCM source after its previous tap cleanup", async () => {
    (Platform as any).OS = "android";
    vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
    let current = true;
    vi.mocked(authService.captureRuntimeGuard).mockReturnValueOnce(
      () => current,
    );
    let finishCleanup!: () => void;
    const remove = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishCleanup = resolve;
        }),
    );
    (audioService as any).media3TapLiveCaptionControls = { remove };
    const starting = audioService.startLiveCaptionSampleStream(
      vi.fn(),
      "https://cdn.example.test/old.mp3",
    );
    await flushMicrotasksUntil(() => remove.mock.calls.length > 0);
    current = false;
    finishCleanup();
    expect(await starting).toBeNull();
    expect(startMedia3Audio).not.toHaveBeenCalled();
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

    const liveCaptionSubscription =
      await audioService.startLiveCaptionSampleStream(listener);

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

    const liveCaptionSubscription =
      await audioService.startLiveCaptionSampleStream(listener, undefined, -2);

    expect(liveCaptionSubscription).toBeNull();
    expect(startMedia3PcmTap).toHaveBeenCalledOnce();
  });
});
