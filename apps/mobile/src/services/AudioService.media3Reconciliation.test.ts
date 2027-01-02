import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useDownloadStore,
  usePodcastStore,
  useSettingsStore,
} from "@noquitlingo/store";
import { createAudioPlayer } from "expo-audio";
import { authService, podcastApi } from "@noquitlingo/api";
import { notifyContentProgressChanged } from "@noquitlingo/shared";
import { saveNativePodcastActivity } from "@noquitlingo/shared/local-data";
import { getInfoAsync } from "expo-file-system/legacy";
import { Platform } from "react-native";
import {
  ackMedia3Activity,
  ackMedia3PodcastProgressSnapshots,
  getPendingMedia3Activity,
  getPendingMedia3PodcastProgressSnapshots,
  hasMedia3LocalActivity,
} from "../features/podcast/media3Audio";
import {
  getActiveMobilePersistenceScope,
  invalidateMobilePersistenceScopeCache,
  refreshActiveNativePodcastSyncScopeId,
} from "../lib/persistenceScope";
import { mobileMMKV } from "../lib/mmkvStorage";
import { readLocalPodcastPosition } from "../features/podcast/localPodcastPosition";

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

vi.mock("@noquitlingo/api", () => ({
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
    captureLocalAdmissionGuard: vi.fn(() => () => true),
    authFetch: vi.fn(),
    getAccessToken: vi.fn(() => Promise.resolve(null)),
    getBaseUrl: vi.fn(() => "https://api.example.com"),
    isTokenExpired: vi.fn(() => Promise.resolve(false)),
    refreshAccessToken: vi.fn(() => Promise.resolve("access-token")),
  },
}));

vi.mock("@noquitlingo/shared", () => ({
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

vi.mock("@noquitlingo/shared/local-data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@noquitlingo/shared/local-data")>()),
  saveNativePodcastActivity: vi.fn(),
}));

vi.mock("../features/podcast/media3Audio", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../features/podcast/media3Audio")>()),
  ackMedia3Activity: vi.fn(),
  ackMedia3PodcastProgressSnapshots: vi.fn(),
  getPendingMedia3Activity: vi.fn(),
  getPendingMedia3PodcastProgressSnapshots: vi.fn(),
  hasMedia3LocalActivity: vi.fn(() => false),
  isMedia3AudioAvailable: vi.fn(() => false),
  startMedia3Audio: vi.fn(),
  startMedia3PcmTap: vi.fn(),
}));

import { audioService } from "./AudioService";
import { mobileAudioOwnership } from "./MobileAudioOwnership";

import {
  createMockPlayer,
  createMedia3Status,
  flushMicrotasksUntil,
  configureAudioApiDefaults,
  resetAudioServiceForTest,
} from "../test/audioServiceTestHelpers";

describe("AudioService Media3 reconciliation", () => {
  let player: Record<string, any>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(hasMedia3LocalActivity).mockReturnValue(false);
    vi.mocked(getPendingMedia3Activity).mockResolvedValue([]);
    vi.mocked(ackMedia3Activity).mockResolvedValue(undefined);
    vi.mocked(saveNativePodcastActivity).mockResolvedValue(undefined);
    mobileMMKV.clearAll();
    invalidateMobilePersistenceScopeCache();
    await refreshActiveNativePodcastSyncScopeId();
    configureAudioApiDefaults({
      podcastApi,
      authService,
      getPendingMedia3PodcastProgressSnapshots,
      ackMedia3PodcastProgressSnapshots,
    });
    player = createMockPlayer();
    vi.mocked(createAudioPlayer).mockReturnValue(player as any);
    vi.mocked(getInfoAsync).mockResolvedValue({ exists: false } as any);
    (Platform as any).OS = "ios";
    usePodcastStore.getState().reset();
    usePodcastStore.getState().setRate(1);
    useSettingsStore.setState({ podcastProxyPlaybackEnabled: false });
    useDownloadStore.setState({ downloads: {}, activeDownloads: {} });
    resetAudioServiceForTest(audioService, player);
    appStateListeners.clear();
  });

  it("journals foreground native activity before ack and drains pause inside the ledger cadence", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    let commit!: () => void;
    const journalCommit = new Promise<void>((resolve) => {
      commit = resolve;
    });
    const first = {
      scope: "test-native-scope",
      eventId: "local:native-00000000-0000-4000-8000-000000000001:2",
      episodeId: 42,
      endedAtMs: Date.now(),
      seconds: 15,
      timezone: "UTC",
    };
    const paused = {
      ...first,
      eventId: "local:native-00000000-0000-4000-8000-000000000002:2",
      endedAtMs: Date.now() + 2_000,
      seconds: 2,
    };
    vi.mocked(hasMedia3LocalActivity).mockReturnValue(true);
    vi.mocked(getPendingMedia3Activity)
      .mockResolvedValueOnce([first])
      .mockResolvedValueOnce([paused]);
    vi.mocked(saveNativePodcastActivity).mockReturnValueOnce(journalCommit);
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Foreground native activity",
      audio_url: "https://example.com/42.mp3",
      duration_seconds: 100,
    } as any);
    const status = createMedia3Status({
      currentTime: 20,
      duration: 100,
      durationMillis: 100_000,
      mediaId: "42",
    });

    try {
      await (audioService as any).onMedia3PlaybackStatusUpdate(status, 1);
      await flushMicrotasksUntil(
        () => vi.mocked(saveNativePodcastActivity).mock.calls.length === 1,
        30,
      );
      expect(saveNativePodcastActivity).toHaveBeenCalledWith(
        first,
        expect.any(Function),
      );
      expect(ackMedia3Activity).not.toHaveBeenCalled();
      clock.mockReturnValue(first.endedAtMs + 1_000);
      await (audioService as any).onMedia3PlaybackStatusUpdate(status, 1);
      expect(getPendingMedia3Activity).toHaveBeenCalledTimes(1);
      clock.mockReturnValue(paused.endedAtMs);
      await (audioService as any).onMedia3PlaybackStatusUpdate(
        { ...status, currentTime: 22, playing: false },
        1,
      );
      commit();
      await flushMicrotasksUntil(
        () => vi.mocked(ackMedia3Activity).mock.calls.length === 2,
        100,
      );
      expect(ackMedia3Activity).toHaveBeenNthCalledWith(
        1,
        "test-native-scope",
        [first.eventId],
      );
      expect(getPendingMedia3Activity).toHaveBeenCalledTimes(2);
      expect(saveNativePodcastActivity).toHaveBeenLastCalledWith(
        paused,
        expect.any(Function),
      );
      expect(ackMedia3Activity).toHaveBeenLastCalledWith("test-native-scope", [
        paused.eventId,
      ]);
    } finally {
      commit();
      await (audioService as any).media3LedgerReconciliationInFlight;
      await (audioService as any).media3NativeProgressReconciliationInFlight;
      clock.mockRestore();
    }
  });

  it("keeps the live Media3 clock when a checkpoint has an older position and longer saved duration", async () => {
    const service = audioService as any;
    service.player = null;
    service.media3PlaybackSession = { remove: vi.fn() };
    service.media3PlaybackGeneration = 1;
    vi.mocked(hasMedia3LocalActivity).mockReturnValue(true);
    usePodcastStore.getState().setEpisode({
      id: 42,
      guid: "episode-42",
      title: "Playing episode",
      audio_url: "https://example.com/42.mp3",
      transcript_status: "none",
      duration_seconds: 60,
    });
    const syncScopeId = "test-native-scope";
    vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValueOnce([
      {
        syncScopeId,
        episodeId: 42,
        progress: {
          fact: "progress",
          activityVersion: 3,
          syncScopeId,
          episodeId: 42,
          reason: "playing_checkpoint",
          isPlaying: true,
          positionSeconds: 10,
          durationSeconds: 55,
          updatedAtMs: Date.now(),
          nativeRunId: "run-playing",
          snapshotSeq: 1,
          sourceGeneration: 1,
        },
      },
    ]);

    await service.onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        mediaId: "42",
        reason: "tick",
        currentTime: 10.5,
        positionMillis: 10_500,
        duration: 55,
        durationMillis: 55_000,
      }),
      1,
    );
    // Inspect the repair result before the next native tick can hide a jump.
    await service.media3LedgerReconciliationInFlight;
    expect(usePodcastStore.getState()).toMatchObject({
      currentEpisode: { position_seconds: 10, duration_seconds: 60 },
      position: 10_500,
      duration: 55_000,
    });
  });

  it("reconciles Media3 native queue transitions after background auto-advance", async ({
    onTestFinished,
  }) => {
    const lease = await mobileAudioOwnership.claim({
      kind: "podcast-normal",
      ownerId: "media3-auto-advance-test",
      stop: vi.fn(),
    });
    (audioService as any).audioOwnershipLease = lease;
    onTestFinished(() => {
      lease.release();
      (audioService as any).audioOwnershipLease = null;
    });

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
      position_seconds: 80,
      is_finished: true,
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
      expect.objectContaining({
        id: 43,
        title: "Media3 queue next",
        is_finished: true,
        position_seconds: 2,
      }),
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
      undefined,
      "client",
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
      undefined,
      "client",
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
      undefined,
      "client",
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
        undefined,
        "client",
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

    const reconciliation = (
      audioService as any
    ).reconcileMedia3PlaybackLedgerOnce(1);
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

  it("acks a delayed native completion without stopping or rewinding a newer replay", async () => {
    (Platform as any).OS = "android";
    const { scopeId } = await getActiveMobilePersistenceScope();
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
    const reply =
      Promise.withResolvers<
        Awaited<ReturnType<typeof podcastApi.syncCompletionPosition>>
      >();
    vi.mocked(podcastApi.syncCompletionPosition).mockReturnValueOnce(
      reply.promise,
    );
    const service = audioService as any;
    const pending = service.reconcileMedia3NativeProgressSnapshots();
    await flushMicrotasksUntil(
      () => vi.mocked(podcastApi.syncCompletionPosition).mock.calls.length > 0,
      40,
    );
    expect(ackMedia3PodcastProgressSnapshots).not.toHaveBeenCalled();
    service.currentPlaybackScopeId = scopeId;
    service.media3PlaybackSession = { seek: vi.fn() };
    usePodcastStore.getState().setEpisodeProgress(
      {
        id: 42,
        guid: "episode-42",
        title: "Replay",
        transcript_status: "none",
        audio_url: "https://publisher.test/audio",
        duration_seconds: 100,
        is_finished: true,
      },
      0,
      100_000,
    );
    usePodcastStore.getState().setIsPlaying(true);
    await audioService.seek(4000);
    reply.resolve({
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
    await pending;
    expect(usePodcastStore.getState()).toMatchObject({
      isPlaying: true,
      position: 4000,
    });
    expect(await readLocalPodcastPosition(scopeId, 42)).toMatchObject({
      position_seconds: 4,
      is_finished: true,
    });

    expect((podcastApi as any).syncCompletionPosition).toHaveBeenCalledWith(
      42,
      {
        position_seconds: 99,
        duration_seconds: 100,
        timestamp: expect.any(Number),
        device_id: expect.any(String),
        device_type: "android",
        playback_rate: 1.25,
      },
    );
    expect(
      (podcastApi as any).recordNativeListeningCatchup,
    ).toHaveBeenCalledWith(42, {
      idempotency_key: "test-native-scope:run-1:7:completion:12:42",
      from_position_seconds: 0,
      to_position_seconds: 99,
      occurred_at: 1780653600000,
      playback_rate: 1.25,
      listening_mode: "normal",
    });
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

    expect(
      (podcastApi as any).recordNativeListeningCatchup,
    ).not.toHaveBeenCalled();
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
    vi.mocked((podcastApi as any).syncCompletionPosition).mockResolvedValueOnce(
      {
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
      },
    );

    await (audioService as any).reconcileMedia3NativeProgressSnapshots("test");

    expect(
      (podcastApi as any).recordNativeListeningCatchup,
    ).toHaveBeenCalledTimes(1);
    expect(
      (podcastApi as any).recordNativeListeningCatchup,
    ).toHaveBeenCalledWith(
      42,
      expect.objectContaining({
        idempotency_key: "test-native-scope:run-combined:7:completion:12:42",
      }),
    );
    expect(
      (podcastApi as any).repairPositionConditional,
    ).not.toHaveBeenCalled();
    expect(ackMedia3PodcastProgressSnapshots).not.toHaveBeenCalled();
  });

  it.each(["active", "retired"])(
    "only adopts and acknowledges a newer cross-device rewind for the active account (scope %s)",
    async (scope) => {
      (Platform as any).OS = "android";
      const { scopeId } = await getActiveMobilePersistenceScope();
      const owner = { syncScopeId: "test-native-scope", episodeId: 42 };
      vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValueOnce(
        [
          {
            ...owner,
            progress: {
              ...owner,
              fact: "progress",
              reason: "release",
              isPlaying: false,
              nativeRunId: "previous-run",
              sourceGeneration: 2,
              positionSeconds: 75,
              updatedAtMs: 1000,
              snapshotSeq: 7,
            },
          },
        ],
      );
      vi.mocked(podcastApi.getPositionPreflight).mockImplementationOnce(
        async () => {
          if (scope === "retired") invalidateMobilePersistenceScopeCache();
          return {
            exists: true,
            position_seconds: 5,
            duration_seconds: 100,
            is_finished: false,
            server_timestamp: 2000,
            progress_version: 8,
          };
        },
      );
      await (audioService as any).reconcileMedia3NativeProgressSnapshots();
      expect(podcastApi.repairPositionConditional).not.toHaveBeenCalled();
      if (scope === "retired") {
        expect(ackMedia3PodcastProgressSnapshots).not.toHaveBeenCalled();
        expect(await readLocalPodcastPosition(scopeId, 42)).toBeUndefined();
        return;
      }
      expect(ackMedia3PodcastProgressSnapshots).toHaveBeenCalledWith([
        { ...owner, fact: "progress", snapshotSeq: 7 },
      ]);
      expect(await readLocalPodcastPosition(scopeId, 42)).toMatchObject({
        position_seconds: 5,
        position_updated_at_ms: 2000,
      });
    },
  );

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

    expect(
      (podcastApi as any).recordNativeListeningCatchup,
    ).toHaveBeenCalledWith(42, {
      idempotency_key: "test-native-scope:run-progress:7:progress:21:42",
      from_position_seconds: 0,
      to_position_seconds: 70,
      occurred_at: 1780653600000,
      playback_rate: 1.25,
      listening_mode: "normal",
    });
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

    expect(
      (podcastApi as any).recordNativeListeningCatchup,
    ).not.toHaveBeenCalled();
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

    expect((podcastApi as any).syncCompletionPosition).toHaveBeenCalledWith(
      42,
      {
        position_seconds: 60,
        duration_seconds: 60,
        timestamp: expect.any(Number),
        device_id: expect.any(String),
        device_type: "android",
        playback_rate: 1,
      },
    );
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
    useDownloadStore
      .getState()
      .addDownload(completedEpisode, completedEpisode.audio_url, 1024, scopeId);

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

  it("acks locally persisted Media3 checkpoints without legacy position HTTP", async () => {
    const ackPlaybackLedgerEvents = vi.fn().mockResolvedValue(undefined);
    (audioService as any).media3PlaybackSession = {
      ackPlaybackLedgerEvents,
      getPlaybackLedgerEventsSince: vi.fn().mockResolvedValue([
        {
          nativeSeq: 14,
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "progress_checkpoint",
          currentMediaId: "43",
          positionMs: 12_000,
          durationMs: 80_000,
          isPlaying: true,
        },
      ]),
    };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    (audioService as any).sessionId = "local:retained-playback";
    (audioService as any).sessionToken = null;
    (audioService as any).sessionEpisodeId = 43;
    usePodcastStore.getState().setEpisode({ id: 43 } as any);
    vi.mocked(podcastApi.syncPosition).mockRejectedValue(
      Object.assign(new Error("Network credentials unavailable"), {
        name: "ApiError",
        status: 503,
      }),
    );

    await expect(
      (audioService as any).reconcileMedia3PlaybackLedger(1, true),
    ).resolves.toBeUndefined();

    expect(podcastApi.session.ingestV2).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: "local:retained-playback",
        position_seconds: 12,
      }),
    );
    expect(podcastApi.syncPosition).not.toHaveBeenCalled();
    expect(ackPlaybackLedgerEvents).toHaveBeenCalledWith(14);
  });

  it("retains a failed server checkpoint for retry without rejecting the background task", async () => {
    const ackPlaybackLedgerEvents = vi.fn().mockResolvedValue(undefined);
    (audioService as any).media3PlaybackSession = {
      ackPlaybackLedgerEvents,
      getPlaybackLedgerEventsSince: vi.fn().mockResolvedValue([
        {
          nativeSeq: 14,
          sourceGeneration: 7,
          syncScopeId: "test-native-scope",
          type: "progress_checkpoint",
          currentMediaId: "43",
          positionMs: 12_000,
          durationMs: 80_000,
          isPlaying: true,
        },
      ]),
    };
    (audioService as any).media3PlaybackGeneration = 1;
    (audioService as any).media3PlaybackSourceGeneration = 7;
    (audioService as any).sessionId = 123;
    (audioService as any).sessionToken = "token-123";
    (audioService as any).sessionEpisodeId = 43;
    usePodcastStore.getState().setEpisode({ id: 43 } as any);
    vi.mocked(podcastApi.syncPosition).mockRejectedValueOnce(
      Object.assign(new Error("Network credentials unavailable"), {
        name: "ApiError",
        status: 503,
      }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(
        (audioService as any).reconcileMedia3PlaybackLedger(1, true),
      ).resolves.toBeUndefined();
      expect(ackPlaybackLedgerEvents).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        "[client.action_failure:warning]",
        expect.objectContaining({
          operation: "podcast.media3_ledger.reconcile",
        }),
      );

      await (audioService as any).reconcileMedia3PlaybackLedger(1, true);
      expect(ackPlaybackLedgerEvents).toHaveBeenCalledWith(14);
    } finally {
      warn.mockRestore();
    }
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

  it("does not emit routine Media3 ledger payloads to the console", async () => {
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
      getPlaybackLedgerEventsSince: vi
        .fn()
        .mockResolvedValue([oldRunDiagnosticEvent, progressEvent]),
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

      expect(logSpy).not.toHaveBeenCalled();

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
});
