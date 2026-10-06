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

import { createMockPlayer } from "./audioServiceTestHelpers";

describe("AudioService lock screen", () => {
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
      updateCurrentMetadata: vi
        .fn()
        .mockResolvedValue({ updated: true, reason: "updated" }),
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
    expect(media3Session.updateCurrentMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        artist: "Feed title",
        artworkUrl: "https://example.com/feed.jpg",
        episodeId: "44",
        title: "Status bar episode",
      }),
    );
    expect(player.updateLockScreenMetadata).not.toHaveBeenCalled();
  });
  it("ignores a late Media3 metadata result after playback generation changes", async () => {
    let resolveUpdate:
      ((result: { updated: boolean; reason?: string }) => void) | undefined;
    const updateCurrentMetadata = vi.fn(
      () =>
        new Promise<{ updated: boolean; reason?: string }>((resolve) => {
          resolveUpdate = resolve;
        }),
    );
    const media3Session = {
      getStats: vi.fn(() => null),
      pause: vi.fn(),
      remove: vi.fn(),
      resume: vi.fn(),
      seek: vi.fn(),
      setPcmEnabled: vi.fn(),
      setPlaybackRate: vi.fn(),
      updateCurrentMetadata,
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      (audioService as any).player = null;
      (audioService as any).media3PlaybackSession = media3Session;
      (audioService as any).media3PlaybackGeneration = 7;
      usePodcastStore.getState().setEpisode({
        id: 44,
        title: "Old episode",
        audio_url: "https://example.com/old.mp3",
      } as any);
      audioService.updateEpisodeMetadata({
        id: 44,
        title: "Old episode",
        audio_url: "https://example.com/old.mp3",
        feed: { title: "Old feed", image_url: "https://example.com/old.jpg" },
      } as any);
      expect(updateCurrentMetadata).toHaveBeenCalledWith(
        expect.objectContaining({
          episodeId: "44",
          playbackGeneration: 7,
        }),
      );
      (audioService as any).media3PlaybackGeneration = 8;
      usePodcastStore.getState().setEpisode({
        id: 45,
        title: "New episode",
        audio_url: "https://example.com/new.mp3",
      } as any);
      resolveUpdate?.({ updated: false, reason: "player_missing" });
      await Promise.resolve();
      await Promise.resolve();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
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
