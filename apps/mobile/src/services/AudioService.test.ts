import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePodcastStore } from "@lumoralingo/store";
import { createAudioPlayer } from "expo-audio";
import { podcastApi } from "@lumoralingo/api";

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
  podcastApi: {
    session: {
      start: vi.fn(),
      update: vi.fn(),
      end: vi.fn(),
      startV2: vi.fn(),
      ingestV2: vi.fn(),
      endV2: vi.fn(),
    },
    syncPosition: vi.fn(),
  },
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
    setPlaybackRate: vi.fn(),
    updateLockScreenMetadata: vi.fn(),
    ...playerOverrides,
    currentStatus,
  };
  return player;
}

describe("AudioService playback state", () => {
  let player: Record<string, any>;

  beforeEach(() => {
    vi.clearAllMocks();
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
    player = createMockPlayer();
    vi.mocked(createAudioPlayer).mockReturnValue(player as any);
    usePodcastStore.getState().reset();
    (audioService as any).player = player;
    (audioService as any).isLoaded = true;
    (audioService as any).playbackSubscription = null;
    (audioService as any).sessionId = null;
    (audioService as any).sessionToken = null;
    (audioService as any).sessionSeq = 0;
    (audioService as any).playbackIntent = null;
    (audioService as any).audioCommandId = 0;
  });

  it("marks playback as paused immediately after pausing", async () => {
    usePodcastStore.getState().setIsPlaying(true);

    await audioService.pause();

    expect(usePodcastStore.getState().isPlaying).toBe(false);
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
          is_playing: true,
          reason: "heartbeat",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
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

  it("marks playback as playing immediately after resuming", async () => {
    usePodcastStore.getState().setIsPlaying(false);

    await audioService.resume();

    expect(usePodcastStore.getState().isPlaying).toBe(true);
  });

  it("applies playback rate to the loaded native sound", async () => {
    await (audioService as any).setRate(1.5);

    expect(usePodcastStore.getState().playbackRate).toBe(1.5);
    expect(player.setPlaybackRate).toHaveBeenCalledWith(1.5, "high");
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
      expect(player.setPlaybackRate).toHaveBeenCalledWith(1.25, "high");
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
