import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useDownloadStore,
  usePodcastStore,
  useSettingsStore,
} from "@noquitlingo/store";
import { createAudioPlayer } from "expo-audio";
import { authService, podcastApi } from "@noquitlingo/api";
import { ensurePodcastAudioRelayAllowed } from "@noquitlingo/shared/client-policy";
import * as localData from "@noquitlingo/shared/local-data";
import { getInfoAsync } from "expo-file-system/legacy";
import { AppState, InteractionManager, Platform } from "react-native";
import {
  ackMedia3PodcastProgressSnapshots,
  getPendingMedia3PodcastProgressSnapshots,
  isMedia3AudioAvailable,
  startMedia3Audio,
} from "../features/podcast/media3Audio";
import { Media3PodcastBackend } from "./podcastPlaybackBackend";
import * as persistenceScope from "../lib/persistenceScope";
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

vi.mock("@noquitlingo/api", () => ({
  authFetch: vi.fn(),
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

vi.mock("@noquitlingo/shared/client-policy", () => ({
  ensurePodcastAudioRelayAllowed: vi.fn(),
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
  configureAudioApiDefaults,
  resetAudioServiceForTest,
} from "../test/audioServiceTestHelpers";

describe("AudioService startup and commands", () => {
  let player: Record<string, any>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(ensurePodcastAudioRelayAllowed)
      .mockReset()
      .mockResolvedValue(false);
    mobileMMKV.clearAll();
    persistenceScope.invalidateMobilePersistenceScopeCache();
    await persistenceScope.refreshActiveNativePodcastSyncScopeId();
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
    (audioService as any).settingsStoreUnsubscribe?.();
    (audioService as any).settingsStoreUnsubscribe = null;
    useSettingsStore.setState({
      podcastProxyPlaybackEnabled: false,
      podcastSpeed: 1,
    });
    useDownloadStore.setState({ downloads: {}, activeDownloads: {} });
    resetAudioServiceForTest(audioService, player);
    (audioService as any).media3PendingSeek = null;
    (audioService as any).media3StatusUpdateSequence = 0;
    appStateListeners.clear();
  });

  it("publishes playback rate state only after the active player accepts it", async () => {
    player.setPlaybackRate.mockImplementationOnce(() => {
      throw new Error("native rate rejected");
    });

    await expect(audioService.setRate(1.5)).rejects.toThrow(
      "native rate rejected",
    );
    expect(usePodcastStore.getState().playbackRate).toBe(1);

    await audioService.setRate(1.5);
    expect(usePodcastStore.getState().playbackRate).toBe(1.5);
    expect(player.setPlaybackRate).toHaveBeenLastCalledWith(
      1.5,
      expect.anything(),
    );
  });

  it("applies a settings playback-rate change to the running player", async () => {
    await audioService.init();

    useSettingsStore.getState().setPodcastSpeed(1.5);

    expect(player.setPlaybackRate).toHaveBeenLastCalledWith(
      1.5,
      expect.anything(),
    );
    expect(usePodcastStore.getState().playbackRate).toBe(1.5);
  });

  it("marks playback as paused immediately after pausing", async () => {
    usePodcastStore.getState().setIsPlaying(true);

    await audioService.pause();

    expect(usePodcastStore.getState().isPlaying).toBe(false);
  });

  it("keeps Media3 seek progress buffered until native status confirms it", async () => {
    const media3Session = { seek: vi.fn() };
    (audioService as any).media3PlaybackSession = media3Session;
    (audioService as any).media3PlaybackDurationSeconds = 120;
    usePodcastStore.getState().setProgress(30_000, 120_000);
    usePodcastStore.getState().setBuffering(false);

    await audioService.seek(90_000);

    expect(media3Session.seek).toHaveBeenCalledWith(90);
    expect(usePodcastStore.getState()).toMatchObject({
      position: 90_000,
      duration: 120_000,
      isBuffering: true,
    });
  });

  it("pins repeated Media3 seek targets through stale native statuses", async () => {
    const media3Session = { seek: vi.fn() };
    (audioService as any).media3PlaybackSession = media3Session;
    (audioService as any).media3PlaybackDurationSeconds = 120;
    (audioService as any).media3PlaybackGeneration = 7;
    (audioService as any).lastMedia3LedgerReconcileAtMs = Date.now();
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Repeated seek episode",
      audio_url: "https://example.com/repeated-seek.mp3",
      duration_seconds: 120,
    } as any);
    usePodcastStore.getState().setProgress(30_000, 120_000);
    usePodcastStore.getState().setIsPlaying(true);
    usePodcastStore.getState().setBuffering(false);

    await audioService.seek(90_000);
    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 30.5,
        duration: 120,
        durationMillis: 120_000,
        mediaId: "42",
        positionMillis: 30_500,
        reason: "stale-ready-after-forward-seek",
      }),
      7,
    );

    expect(usePodcastStore.getState()).toMatchObject({
      position: 90_000,
      isBuffering: true,
    });

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 90,
        duration: 120,
        durationMillis: 120_000,
        isBuffering: true,
        mediaId: "42",
        playbackState: 2,
        playing: false,
        positionMillis: 90_000,
        reason: "forward-seek-confirmed",
      }),
      7,
    );
    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 90.5,
        duration: 120,
        durationMillis: 120_000,
        mediaId: "42",
        positionMillis: 90_500,
        reason: "forward-seek-ready",
      }),
      7,
    );

    await audioService.seek(30_000);
    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 90.75,
        duration: 120,
        durationMillis: 120_000,
        mediaId: "42",
        positionMillis: 90_750,
        reason: "stale-ready-after-backward-seek",
      }),
      7,
    );

    expect(usePodcastStore.getState()).toMatchObject({
      position: 30_000,
      isBuffering: true,
    });
    expect((audioService as any).media3PendingSeek).toMatchObject({
      targetSeconds: 30,
    });

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 89,
        duration: 120,
        durationMillis: 120_000,
        isBuffering: true,
        mediaId: "42",
        playbackState: 2,
        playing: false,
        positionMillis: 89_000,
        reason: "stale-buffering-after-backward-seek",
      }),
      7,
    );

    expect(usePodcastStore.getState()).toMatchObject({
      position: 30_000,
      isBuffering: true,
    });

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 30,
        duration: 120,
        durationMillis: 120_000,
        isBuffering: true,
        mediaId: "42",
        playbackState: 2,
        playing: false,
        positionMillis: 30_000,
        reason: "backward-seek-confirmed",
      }),
      7,
    );

    expect(usePodcastStore.getState()).toMatchObject({
      position: 30_000,
      isBuffering: true,
    });
    expect((audioService as any).media3PendingSeek).toMatchObject({
      targetSeconds: 30,
    });

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 88,
        duration: 120,
        durationMillis: 120_000,
        mediaId: "42",
        positionMillis: 88_000,
        reason: "late-stale-ready-after-backward-target",
      }),
      7,
    );

    expect(usePodcastStore.getState()).toMatchObject({
      position: 30_000,
      isBuffering: true,
    });
    expect((audioService as any).media3PendingSeek).toMatchObject({
      targetSeconds: 30,
    });

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        currentTime: 30.5,
        duration: 120,
        durationMillis: 120_000,
        mediaId: "42",
        positionMillis: 30_500,
        reason: "backward-seek-ready",
      }),
      7,
    );

    expect(usePodcastStore.getState()).toMatchObject({
      position: 30_500,
      isBuffering: false,
    });
    expect((audioService as any).media3PendingSeek).toBeNull();
    expect(media3Session.seek).toHaveBeenNthCalledWith(1, 90);
    expect(media3Session.seek).toHaveBeenNthCalledWith(2, 30);
  });

  it("drops an in-flight Media3 status after a newer seek command", async () => {
    const media3Session = { seek: vi.fn() };
    (audioService as any).media3PlaybackSession = media3Session;
    (audioService as any).media3PlaybackDurationSeconds = 120;
    (audioService as any).media3PlaybackGeneration = 7;
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "In-flight status episode",
      audio_url: "https://example.com/in-flight-status.mp3",
      duration_seconds: 120,
    } as any);
    usePodcastStore.getState().setProgress(90_000, 120_000);
    usePodcastStore.getState().setIsPlaying(true);
    usePodcastStore.getState().setBuffering(false);

    let finishReconciliation!: (didReconcile: boolean) => void;
    const reconciliationSpy = vi
      .spyOn(audioService as any, "reconcileMedia3NativeQueueTransition")
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finishReconciliation = resolve;
          }),
      );

    try {
      const staleStatusUpdate = (
        audioService as any
      ).onMedia3PlaybackStatusUpdate(
        createMedia3Status({
          currentTime: 90.5,
          duration: 120,
          durationMillis: 120_000,
          mediaId: "42",
          positionMillis: 90_500,
          reason: "in-flight-before-backward-seek",
        }),
        7,
      );

      await audioService.seek(30_000);
      finishReconciliation(true);
      await staleStatusUpdate;

      expect(usePodcastStore.getState()).toMatchObject({
        position: 30_000,
        isBuffering: true,
      });
      expect(media3Session.seek).toHaveBeenCalledWith(30);
    } finally {
      reconciliationSpy.mockRestore();
    }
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

  it("keeps position and signals buffering while iOS recovers from a cache failure", async () => {
    const store = usePodcastStore.getState();
    store.setProgress(22_000, 60_000);
    store.setIsPlaying(true);

    await (audioService as any).onPlaybackStatusUpdate({
      currentTime: 0,
      duration: 0,
      didJustFinish: false,
      isLoaded: false,
      isBuffering: true,
      playing: false,
      podcastCacheRecovering: true,
    });

    expect(usePodcastStore.getState()).toMatchObject({
      position: 22_000,
      isBuffering: true,
      isPlaying: false,
      playbackError: null,
    });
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

  it("publishes a new episode and its initial timing atomically", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;
      const store = usePodcastStore.getState();
      store.setEpisode({
        id: 41,
        title: "Nearly finished episode",
        audio_url: "https://example.com/old.mp3",
        duration_seconds: 60,
      } as any);
      store.setProgress(59_000, 60_000);
      const snapshots: Array<{
        episodeId: number | undefined;
        position: number;
        duration: number;
      }> = [];
      const unsubscribe = usePodcastStore.subscribe((state) => {
        snapshots.push({
          episodeId: state.currentEpisode?.id,
          position: state.position,
          duration: state.duration,
        });
      });

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "New episode",
        audio_url: "https://example.com/new.mp3",
        duration_seconds: 60,
      } as any);
      unsubscribe();

      const firstNewEpisodeSnapshot = snapshots.find(
        (snapshot) => snapshot.episodeId === 42,
      );

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(firstNewEpisodeSnapshot).toEqual({
        episodeId: 42,
        position: 0,
        duration: 60_000,
      });
      expect(snapshots).not.toContainEqual({
        episodeId: 42,
        position: 59_000,
        duration: 60_000,
      });
    } finally {
      vi.useRealTimers();
    }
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
      vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(true);
      vi.mocked(authService.getBaseUrl).mockReturnValue(
        "https://api.example.com",
      );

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
        expect.objectContaining({ updateInterval: 500 }),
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
        expect.objectContaining({ updateInterval: 500 }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("exposes recovery when an episode has no playable audio", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      useSettingsStore.setState({ podcastProxyPlaybackEnabled: false });
      await audioService.playEpisode({
        id: 42,
        title: "Unavailable episode",
        audio_url: "",
        duration_seconds: 60,
      } as any);

      expect(createAudioPlayer).not.toHaveBeenCalled();
      expect(usePodcastStore.getState().isBuffering).toBe(false);
      expect(usePodcastStore.getState().isPlaying).toBe(false);
      expect(usePodcastStore.getState().playbackError).toEqual({
        category: "source",
        recoverable: true,
        positionMillis: 0,
      });
      expect(warning).toHaveBeenCalledWith(
        "[client.action_failure:error]",
        expect.objectContaining({
          operation: "podcast.audio.source.resolve",
        }),
      );
    } finally {
      warning.mockRestore();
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
          emitPcm: true,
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

  it("starts Media3 without waiting for navigation interactions", async () => {
    const runAfterInteractions = vi.mocked(
      InteractionManager.runAfterInteractions,
    );
    const previousImplementation = runAfterInteractions.getMockImplementation();
    const media3Session = {
      getStats: vi.fn(() => null),
      pause: vi.fn(),
      remove: vi.fn(),
      resume: vi.fn(),
      seek: vi.fn(),
      setPcmEnabled: vi.fn(),
      setPlaybackRate: vi.fn(),
    };

    try {
      runAfterInteractions.mockImplementation(() => {
        throw new Error("Media3 startup waited for navigation interactions");
      });
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      vi.mocked(startMedia3Audio).mockResolvedValue(media3Session as any);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      await audioService.playEpisode({
        id: 42,
        title: "Immediate Android Media3 episode",
        audio_url: "https://cdn.example.com/immediate-media3.mp3",
        duration_seconds: 60,
      } as any);

      expect(runAfterInteractions).not.toHaveBeenCalled();
      expect(startMedia3Audio).toHaveBeenCalledOnce();
      expect((audioService as any).media3PlaybackSession).toBe(media3Session);
    } finally {
      if (previousImplementation) {
        runAfterInteractions.mockImplementation(previousImplementation);
      }
    }
  });

  it("keeps Expo Audio creation deferred until interactions finish", async () => {
    const runAfterInteractions = vi.mocked(
      InteractionManager.runAfterInteractions,
    );
    const previousImplementation = runAfterInteractions.getMockImplementation();
    let releaseInteraction: (() => void) | undefined;

    try {
      runAfterInteractions.mockImplementation((work: () => void) => {
        releaseInteraction = work;
        return { cancel: vi.fn() } as any;
      });
      (Platform as any).OS = "ios";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(false);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Deferred Expo Audio episode",
        audio_url: "https://cdn.example.com/deferred-expo.mp3",
        duration_seconds: 60,
      } as any);

      await flushMicrotasksUntil(() => Boolean(releaseInteraction), 30);
      expect(releaseInteraction).toBeTypeOf("function");
      expect(createAudioPlayer).not.toHaveBeenCalled();

      releaseInteraction!();
      await playPromise;

      expect(createAudioPlayer).toHaveBeenCalledOnce();
    } finally {
      if (previousImplementation) {
        runAfterInteractions.mockImplementation(previousImplementation);
      }
    }
  });

  it.each([
    { local: true, fallback: true, override: undefined, seconds: 13 },
    { local: true, fallback: false, override: undefined, seconds: 4 },
    { local: false, fallback: true, override: undefined, seconds: 4 },
    { local: true, fallback: true, override: 0, seconds: 0 },
  ])(
    "starts iOS at $seconds seconds (local=$local, fallback=$fallback, override=$override)",
    async ({ local, fallback, override, seconds }) => {
      const episode = {
        id: 42,
        guid: "startup-42",
        title: "Download resume test",
        audio_url: "https://cdn.example.com/episode.mp3",
        transcript_status: "none",
        duration_seconds: 60,
        position_seconds: 4,
      };
      const localPath = "file:///downloads/episode.mp3";
      const scope = {
        accountId: "account-a",
        backendBaseUrl: "https://api.example.com",
        scopeId: "test-download-owner",
      };
      const readScope = vi
        .spyOn(persistenceScope, "getActiveMobilePersistenceScope")
        .mockResolvedValue(scope);
      const readPosition = vi
        .spyOn(localData, "readIosPodcastDownloadResumeEpisode")
        .mockResolvedValue({ ...episode, position_seconds: 13 });
      useDownloadStore
        .getState()
        .addDownload(episode, localPath, 1024, scope.scopeId);
      vi.mocked(getInfoAsync).mockResolvedValue({ exists: local } as any);

      try {
        await audioService.playEpisode(episode, override, "normal", undefined, {
          preferLocalDownloadProgress: fallback,
        });
        expect(createAudioPlayer).toHaveBeenCalledWith(
          { uri: local ? localPath : episode.audio_url },
          expect.any(Object),
        );
        if (seconds > 0) expect(player.seekTo).toHaveBeenCalledWith(seconds);
        else expect(player.seekTo).not.toHaveBeenCalled();
      } finally {
        readPosition.mockRestore();
        readScope.mockRestore();
        await audioService.unload();
      }
    },
  );

  it("ignores previous Media3 progress while an episode switch unloads", async () => {
    vi.useFakeTimers();
    let resolveRemove: (() => void) | undefined;
    try {
      const remove = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveRemove = resolve;
          }),
      );
      const previousSession = {
        getStats: vi.fn(() => ({ sourceGeneration: 1 })),
        pause: vi.fn(),
        remove,
        resume: vi.fn(),
        seek: vi.fn(),
        setPcmEnabled: vi.fn(),
        setPlaybackRate: vi.fn(),
      };
      const nextSession = {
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
      vi.mocked(startMedia3Audio).mockResolvedValue(nextSession as any);
      const store = usePodcastStore.getState();
      store.setEpisodeProgress(
        {
          id: 7,
          title: "Previous episode",
          audio_url: "https://cdn.example.com/previous.mp3",
          duration_seconds: 60,
        } as any,
        59_000,
        60_000,
      );
      (audioService as any).player = null;
      (audioService as any).isLoaded = true;
      (audioService as any).media3PlaybackSession = previousSession;
      (audioService as any).playbackHandle = { id: "media3", remove };
      (audioService as any).media3PlaybackGeneration = 7;
      (audioService as any).media3PlaybackPositionSeconds = 59;
      (audioService as any).media3PlaybackDurationSeconds = 60;

      const playPromise = audioService.playEpisode({
        id: 42,
        title: "New episode",
        audio_url: "https://cdn.example.com/new.mp3",
        duration_seconds: 60,
      } as any);

      expect(usePodcastStore.getState().currentEpisode?.id).toBe(42);
      expect(usePodcastStore.getState().position).toBe(0);

      await (audioService as any).onMedia3PlaybackStatusUpdate(
        createMedia3Status({
          currentTime: 59,
          mediaId: "7",
          playing: false,
          positionMillis: 59_000,
          sourceGeneration: 1,
        }),
        7,
      );
      const positionAfterPreviousStatus = usePodcastStore.getState().position;

      resolveRemove?.();
      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      expect(positionAfterPreviousStatus).toBe(0);
    } finally {
      resolveRemove?.();
      vi.useRealTimers();
    }
  });

  it("leaves stalled Media3 startup loading to the native recovery guard", async () => {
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
        title: "Native startup guard episode",
        audio_url: "https://cdn.example.com/native-startup-guard.mp3",
        duration_seconds: 60,
      } as any);
      await vi.advanceTimersByTimeAsync(0);
      await playPromise;

      const listeners = vi.mocked(startMedia3Audio).mock.calls[0]?.[1];
      listeners?.onStatus?.(
        createMedia3Status({
          isBuffering: true,
          playbackState: 2,
          playing: false,
        }) as any,
      );
      await flushMicrotasksUntil(
        () => usePodcastStore.getState().isBuffering === true,
      );
      await vi.advanceTimersByTimeAsync(16_000);

      const store = usePodcastStore.getState();
      expect(store.isBuffering).toBe(true);
      expect(store.isPlaying).toBe(false);
      expect(store.playbackError).toBeNull();
      expect((audioService as any).pendingInitialPlayback).toBe(true);
      expect(media3Session.remove).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes direct audio to Media3 as the one-time initial proxy fallback", async () => {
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
      useSettingsStore.setState({ podcastProxyPlaybackEnabled: true });
      vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(true);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const directUri = "https://cdn.example.com/media3-proxy-fallback.mp3";
      const playPromise = audioService.playEpisode({
        id: 42,
        title: "Media3 proxy fallback episode",
        audio_url: directUri,
        duration_seconds: 60,
      } as any);
      await vi.advanceTimersByTimeAsync(0);
      await playPromise;

      expect(startMedia3Audio).toHaveBeenCalledWith(
        expect.objectContaining({
          initialFallbackUri: directUri,
          uri: "https://api.example.com/api/podcast/episode/42/download?media_token=media-token-42",
        }),
        expect.any(Object),
      );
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
      vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(true);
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
      expect((audioService as any).media3PlaybackSession).toBe(
        restartedSession,
      );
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
      vi.mocked(startMedia3Audio).mockImplementation(
        async (_options, listeners) => {
          listeners.onStatus?.(
            createMedia3Status({
              currentTime: 12,
              duration: 60,
              mediaId: "42",
              positionMillis: 12_000,
            }) as any,
          );
          return media3Session as any;
        },
      );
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

  it("discards queued source work when auth runtime changes A to B to A", async () => {
    (Platform as any).OS = "android";
    vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
    let current = true;
    vi.mocked(authService.captureRuntimeGuard).mockReturnValueOnce(
      () => current,
    );
    let completeContext!: (value: null) => void;
    const context = vi
      .spyOn(audioService as any, "resolvePlaybackContextForEpisode")
      .mockImplementationOnce(
        () =>
          new Promise<null>((resolve) => {
            completeContext = resolve;
          }),
      );
    try {
      const playback = audioService.playEpisode({
        id: 42,
        title: "Retired owner source",
        audio_url: "https://cdn.example.com/retired.mp3",
        duration_seconds: 60,
      } as any);
      await flushMicrotasksUntil(() => context.mock.calls.length > 0);
      // The same stable scope has returned, but the initiating lifetime is gone.
      current = false;
      completeContext(null);
      await playback;
      expect(startMedia3Audio).not.toHaveBeenCalled();
      expect(createAudioPlayer).not.toHaveBeenCalled();
    } finally {
      context.mockRestore();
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
      vi.mocked(startMedia3Audio).mockResolvedValue(
        restartedMedia3Session as any,
      );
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
      expect((audioService as any).media3PlaybackSession).toBe(
        restartedMedia3Session,
      );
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
      vi.mocked(startMedia3Audio).mockResolvedValue(
        restartedMedia3Session as any,
      );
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
      expect((audioService as any).media3PlaybackSession).toBe(
        restartedMedia3Session,
      );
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

  it.each([
    {
      intent: "play",
      savedDuration: 60,
      savedPosition: 24,
      positions: [24, 0],
    },
    { intent: "play", savedDuration: 8, savedPosition: 9, positions: [0, 9] },
    { intent: "pause", savedDuration: 60, savedPosition: 9, positions: [9] },
    {
      intent: "play",
      savedDuration: 5_940,
      savedPosition: 5_400,
      fileDuration: 5_880,
      positions: [5_400],
    },
    {
      intent: "dismiss",
      savedDuration: 60,
      savedPosition: 9,
      positions: null,
    },
  ])(
    "validates a completed Media3 download at $savedPosition/$savedDuration with $intent intent",
    async ({
      intent,
      savedDuration,
      savedPosition,
      fileDuration = 24,
      positions,
    }) => {
      (Platform as any).OS = "android";
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
      const session = {
        getStats: vi.fn(() => null),
        getActualPlayingSnapshot: vi.fn(() => null),
        pause: vi.fn(),
        remove: vi.fn(),
        resume: vi.fn(),
        seek: vi.fn(),
        setPcmEnabled: vi.fn(),
        setPlaybackRate: vi.fn(),
      };
      vi.mocked(startMedia3Audio).mockResolvedValue(session as any);
      const scope = await persistenceScope.getActiveMobilePersistenceScope();
      const episode = {
        id: 42,
        guid: "startup-42",
        title: "Completed download",
        audio_url: "https://cdn.example.com/episode.mp3",
        transcript_status: "none",
        duration_seconds: savedDuration,
        position_seconds: savedPosition,
        is_finished: true,
      };
      const localPath = "file:///downloads/episode.mp3";
      useDownloadStore
        .getState()
        .addDownload(episode, localPath, 1024, scope.scopeId);
      vi.mocked(getInfoAsync).mockResolvedValue({ exists: true } as any);

      const visiblePositions: number[] = [];
      const unsubscribe = usePodcastStore.subscribe(
        ({ currentEpisode, position }) => {
          const seconds = position / 1000;
          if (
            currentEpisode?.id === episode.id &&
            visiblePositions.at(-1) !== seconds
          ) {
            visiblePositions.push(seconds);
          }
        },
      );
      try {
        const play = audioService.playEpisode(
          episode,
          undefined,
          "normal",
          undefined,
          {
            preferLocalDownloadProgress: true,
          },
        );
        await flushMicrotasksUntil(
          () => vi.mocked(startMedia3Audio).mock.calls.length > 0,
          100,
        );
        expect(startMedia3Audio).toHaveBeenCalledWith(
          expect.objectContaining({
            uri: localPath,
            isPlaying: false,
            startPositionSeconds: 0,
            startedFromFinished: true,
          }),
          expect.any(Object),
        );
        expect(session.resume).not.toHaveBeenCalled();
        if (intent === "pause") await audioService.pause();
        if (intent === "dismiss") await audioService.unload();
        const listeners = vi.mocked(startMedia3Audio).mock.calls[0]?.[1];
        const preparing = {
          ...createMedia3Status(),
          isLoaded: true as const,
          mediaId: String(episode.id),
          duration: 0,
          durationMillis: 0,
          isBuffering: true,
          playbackState: 2,
          playing: false,
        };
        listeners?.onStatus?.(preparing);
        await Promise.resolve();
        const readyAtZero = {
          ...preparing,
          duration: fileDuration,
          durationMillis: fileDuration * 1000,
          isBuffering: false,
          playbackState: 3,
        };
        listeners?.onStatus?.(readyAtZero);
        await play;

        expect(session.resume).toHaveBeenCalledTimes(intent === "play" ? 1 : 0);
        if (positions === null) {
          expect(session.seek).not.toHaveBeenCalled();
          expect(session.remove).toHaveBeenCalledOnce();
          expect(podcastApi.session.startV2).not.toHaveBeenCalled();
          return;
        }
        // A native tick sampled before the seek can reach JS after startup.
        listeners?.onStatus?.(readyAtZero);
        await Promise.resolve();
        expect(visiblePositions).toEqual(positions);
        const expectedStart = positions.at(-1)!;
        if (expectedStart > 0) {
          expect(session.seek).toHaveBeenCalledWith(expectedStart);
          if (intent === "play")
            expect(session.seek).toHaveBeenCalledBefore(session.resume);
        } else expect(session.seek).not.toHaveBeenCalled();
        expect(podcastApi.session.ingestV2).toHaveBeenCalledWith(
          expect.objectContaining({
            position_seconds: expectedStart,
            duration_seconds: fileDuration,
            is_playing: intent === "play",
            reason: "manual",
          }),
        );
        expect(usePodcastStore.getState().currentEpisode?.is_finished).toBe(
          true,
        );
        if (intent === "pause") {
          // A real lock-screen rewind before the next clock sample is not a probe tick.
          listeners?.onEvent?.({
            type: "position_discontinuity",
            reason: 1,
            timestampMs: 1,
            newMediaId: String(episode.id),
            newPositionMs: 0,
          });
        }
        const seconds = intent === "play" ? expectedStart + 1 : 0;
        listeners?.onStatus?.({
          ...readyAtZero,
          currentTime: seconds,
          positionMillis: seconds * 1000,
          playing: intent === "play",
        });
        await Promise.resolve();
        expect(usePodcastStore.getState().position).toBe(seconds * 1000);
      } finally {
        unsubscribe();
        await audioService.unload();
      }
    },
  );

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
          supportsLockScreenMetadataUpdates: true,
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

    // This private startup stage is entered only after claiming playback.
    (audioService as any).audioOwnershipLease = {
      isCurrent: () => true,
      release: vi.fn(),
    };
    (audioService as any).playerGeneration = 1;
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

    try {
      await flushMicrotasksUntil(() => remove.mock.calls.length > 0);
      expect(remove).toHaveBeenCalledOnce();
      expect(settled).toBe(false);

      resolveRemove?.();
      await expect(startPromise).resolves.toBe(false);
      expect(settled).toBe(true);
    } finally {
      resolveRemove?.();
      backendStart.mockRestore();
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
        expect.objectContaining({ updateInterval: 500 }),
      );
      expect(player.play).toHaveBeenCalledOnce();
      expect((audioService as any).media3PlaybackSession).toBeNull();
      expect((audioService as any).playbackHandle?.id).toBe("expo-audio");
      expect(warn).toHaveBeenCalledWith(
        "[client.action_failure:warning]",
        expect.objectContaining({
          event: "client.action_failure",
          operation: "podcast.media3_playback.start",
          severity: "warning",
        }),
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain(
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

  it.each([0, 12])(
    "publishes a recoverable native startup error at %s seconds",
    async (startPosition) => {
      vi.useFakeTimers();
      try {
        (audioService as any).player = null;
        (audioService as any).isLoaded = false;

        const playPromise = audioService.playEpisode(
          {
            id: 42,
            title: "Failed startup episode",
            audio_url: "https://example.com/startup-fail.mp3",
            duration_seconds: 60,
          } as any,
          startPosition,
        );

        await vi.runOnlyPendingTimersAsync();
        await playPromise;
        vi.mocked((podcastApi.session as any).ingestV2).mockClear();

        const statusListener = player.addListener.mock.calls.find(
          ([event]: [string]) => event === "playbackStatusUpdate",
        )?.[1];
        expect(statusListener).toBeTypeOf("function");
        statusListener({
          isLoaded: false,
          error: "Could not load stream",
        });

        expect(usePodcastStore.getState().isBuffering).toBe(false);
        expect(usePodcastStore.getState().isPlaying).toBe(false);
        expect((audioService as any).pendingInitialPlayback).toBe(false);
        expect((audioService as any).isLoaded).toBe(false);
        const playbackError = usePodcastStore.getState().playbackError;
        expect(playbackError).toEqual({
          category: "unknown",
          recoverable: true,
          positionMillis: startPosition * 1000,
        });
        statusListener({ isLoaded: false, error: "Could not load stream" });
        statusListener({ isLoaded: false });
        await vi.advanceTimersByTimeAsync(16_000);
        expect(usePodcastStore.getState().playbackError).toBe(playbackError);
        expect((podcastApi.session as any).ingestV2).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    },
  );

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
      vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(true);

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
        expect.objectContaining({ updateInterval: 500 }),
      );
      expect(createAudioPlayer).toHaveBeenNthCalledWith(
        2,
        { uri: "https://cdn.example.com/proxy-stall.mp3" },
        expect.objectContaining({ updateInterval: 500 }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects an HTTP enclosure without starting a player or an automatic retry", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;
      const playPromise = audioService.playEpisode({
        id: 42,
        title: "HTTP enclosure",
        audio_url: "http://cdn.example.com/episode.mp3",
        duration_seconds: 60,
      } as any);
      player.currentTime = 0;
      player.currentStatus.currentTime = 0;
      await vi.advanceTimersByTimeAsync(0);
      await playPromise;

      expect(createAudioPlayer).not.toHaveBeenCalled();
      expect(usePodcastStore.getState().isPlaying).toBe(false);
      expect(usePodcastStore.getState().playbackError).toMatchObject({
        category: "insecure_audio_source",
        recoverable: false,
      });
      await vi.advanceTimersByTimeAsync(15_000);
      await audioService.resume();
      expect(createAudioPlayer).not.toHaveBeenCalled();
      expect(useSettingsStore.getState().podcastProxyPlaybackEnabled).toBe(
        false,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets iOS finish buffering after switching from cache to regular streaming", async () => {
    vi.useFakeTimers();
    try {
      (audioService as any).player = null;
      const play = audioService.playEpisode({
        id: 43,
        title: "Slow iOS cache fallback",
        audio_url: "https://cdn.example.com/fallback.mp3",
        duration_seconds: 60,
        position_seconds: 22,
      } as any);
      await vi.advanceTimersByTimeAsync(0);
      await play;
      const emit = player.addListener.mock.calls[0][1];

      await vi.advanceTimersByTimeAsync(11_000);
      emit({
        ...player.currentStatus,
        isLoaded: false,
        isBuffering: true,
        playing: false,
        podcastCacheRecovering: true,
      });
      await vi.advanceTimersByTimeAsync(3_000);
      emit({
        ...player.currentStatus,
        currentTime: 22,
        isBuffering: true,
        playing: false,
      });
      await vi.advanceTimersByTimeAsync(13_000);

      expect(usePodcastStore.getState()).toMatchObject({
        position: 22_000,
        isPlaying: false,
        isBuffering: true,
        playbackError: null,
      });
      emit({ ...player.currentStatus, currentTime: 22.5, playing: true });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(usePodcastStore.getState()).toMatchObject({
        position: 22_500,
        isPlaying: true,
        isBuffering: false,
        playbackError: null,
      });
      expect(createAudioPlayer).toHaveBeenCalledOnce();
      expect(player.remove).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["ios", "android"])(
    "retires an exhausted Expo startup before showing Retry on %s",
    async (platform) => {
      vi.useFakeTimers();
      const retiredAtError = vi.fn();
      const unsubscribe = usePodcastStore.subscribe((state, previous) => {
        if (state.playbackError && !previous.playbackError) {
          retiredAtError(player.playing, player.remove.mock.calls.length);
        }
      });
      try {
        (Platform as any).OS = platform;
        vi.mocked(isMedia3AudioAvailable).mockReturnValue(false);
        (audioService as any).player = null;
        const episode = {
          id: 43,
          title: "Stalled episode",
          audio_url: "https://cdn.example.com/stall.mp3",
          duration_seconds: 60,
          position_seconds: 22,
        } as any;
        const play = audioService.playEpisode(episode);
        await vi.advanceTimersByTimeAsync(0);
        await play;
        const emitFromRetiredPlayer = player.addListener.mock.calls[0][1];
        const lateBuffered = {
          ...player.currentStatus,
          currentTime: 0,
          isBuffering: true,
          isLoaded: false,
          playing: false,
          podcastCacheRecovering: platform === "ios",
        };
        if (platform === "ios") {
          await vi.advanceTimersByTimeAsync(10_000);
          emitFromRetiredPlayer(lateBuffered);
          await vi.advanceTimersByTimeAsync(18_000);
          expect(usePodcastStore.getState().playbackError).toBeNull();
        }
        emitFromRetiredPlayer(lateBuffered);
        await vi.advanceTimersByTimeAsync(platform === "ios" ? 8_000 : 16_000);

        const failedState = {
          currentEpisode: { id: 43 },
          position: 22_000,
          isPlaying: false,
          isBuffering: false,
          playbackError: {
            category: "network_timeout",
            recoverable: true,
            positionMillis: 22_000,
          },
        };
        expect(usePodcastStore.getState()).toMatchObject(failedState);
        expect(retiredAtError).toHaveBeenCalledExactlyOnceWith(false, 1);
        expect(podcastApi.session.endV2).toHaveBeenCalledWith(
          expect.objectContaining({ position_seconds: 22, is_playing: false }),
        );

        emitFromRetiredPlayer(lateBuffered);
        emitFromRetiredPlayer({
          ...player.currentStatus,
          currentTime: 24,
          playing: true,
        });
        expect(usePodcastStore.getState()).toMatchObject(failedState);
        expect(createAudioPlayer).toHaveBeenCalledOnce();

        const retryPlayer = createMockPlayer();
        vi.mocked(createAudioPlayer).mockReturnValueOnce(retryPlayer as any);
        const retry = audioService.resume();
        await vi.advanceTimersByTimeAsync(0);
        await retry;
        expect(createAudioPlayer).toHaveBeenCalledTimes(2);
        expect(retryPlayer.seekTo).toHaveBeenCalledExactlyOnceWith(22);
        expect(player.play).toHaveBeenCalledOnce();
        const emitFromRetry = retryPlayer.addListener.mock.calls[0][1];
        emitFromRetry({ ...retryPlayer.currentStatus, currentTime: 22.5 });
        expect(usePodcastStore.getState()).toMatchObject({
          position: 22_500,
          isPlaying: true,
          isBuffering: false,
          playbackError: null,
        });
      } finally {
        unsubscribe();
        vi.useRealTimers();
      }
    },
  );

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
    expect(usePodcastStore.getState().playbackError).toBeNull();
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
      vi.mocked(InteractionManager.runAfterInteractions).mockImplementation(
        (work: () => void) => {
          const timer = setTimeout(work, 0);
          return { cancel: vi.fn(() => clearTimeout(timer)) } as any;
        },
      );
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
          vi.mocked(InteractionManager.runAfterInteractions).mock.calls
            .length >= 1,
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
          vi.mocked(InteractionManager.runAfterInteractions).mock.calls
            .length >= 1,
      );
      await vi.advanceTimersByTimeAsync(0);
      for (
        let i = 0;
        i < 5 && vi.mocked(createAudioPlayer).mock.calls.length === 0;
        i += 1
      ) {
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
          vi.mocked(InteractionManager.runAfterInteractions).mock.calls
            .length >= 2,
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
      vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValueOnce(
        [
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
        ] as any,
      );
    });
    (audioService as any).media3PlaybackSession = { remove };
    (audioService as any).playbackHandle = { id: "media3", remove };
    (audioService as any).sessionId = null;

    await audioService.unload();

    expect(remove).toHaveBeenCalledOnce();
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
        snapshotSeq: 21,
      },
    ]);
  });
});
