import { vi } from "vitest";

export function createMockPlayer(overrides: Record<string, any> = {}) {
  const { currentStatus: currentStatusOverride, ...playerOverrides } =
    overrides;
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

export function createMedia3Status(overrides: Record<string, any> = {}) {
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

export async function flushMicrotasksUntil(
  predicate: () => boolean,
  maxIterations = 10,
) {
  for (let i = 0; i < maxIterations && !predicate(); i += 1) {
    await Promise.resolve();
  }
}

/** Install only boundary replies. Scenario-specific overrides stay in each suite. */
export function configureAudioApiDefaults({
  podcastApi,
  authService,
  getPendingMedia3PodcastProgressSnapshots,
  ackMedia3PodcastProgressSnapshots,
}: {
  podcastApi: typeof import("@lumoralingo/api").podcastApi;
  authService: typeof import("@lumoralingo/api").authService;
  getPendingMedia3PodcastProgressSnapshots: typeof import("../features/podcast/media3Audio").getPendingMedia3PodcastProgressSnapshots;
  ackMedia3PodcastProgressSnapshots: typeof import("../features/podcast/media3Audio").ackMedia3PodcastProgressSnapshots;
}) {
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
  vi.mocked((podcastApi as any).recordNativeListeningCatchup).mockResolvedValue(
    {
      accepted: true,
      applied_delta_seconds: 10,
      equivalent: false,
    },
  );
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
}

/** A test-only singleton seam; cancels outstanding probe timers before replacing owners. */
export function resetAudioServiceForTest(
  service: object,
  player: Record<string, any>,
) {
  const state = service as Record<string, any>;
  state.player = player;
  state.isLoaded = true;
  state.playbackSubscription = null;
  state.sessionId = null;
  state.sessionToken = null;
  state.sessionEpisodeId = null;
  state.sessionSeq = 0;
  state.playbackIntent = null;
  state.pendingInitialPlayback = false;
  state.currentLocalAudioUri = null;
  state.currentPlaybackAudioUri = null;
  state.currentPlaybackScopeId = null;
  state.hasMarkedCurrentEpisodeFinished = false;
  state.playbackContext = { mode: "single" };
  state.lockScreenControlsUnavailable = false;
  const initialPlaybackProbe = state.initialPlaybackProbe;
  if (initialPlaybackProbe?.hardTimer) {
    clearTimeout(initialPlaybackProbe.hardTimer);
  }
  state.initialPlaybackProbe = null;
  state.media3PlaybackDurationSeconds = 0;
  state.media3PlaybackGeneration = 0;
  state.media3NativeQueueEpisodeIds = [];
  state.media3NativeQueueEpisodesById = new Map();
  state.media3PlaybackPositionSeconds = 0;
  state.media3PlaybackSession = null;
  state.media3PlaybackSourceGeneration = null;
  const media3ResumeProbe = state.media3ResumeProbe;
  if (media3ResumeProbe) {
    if (media3ResumeProbe.softTimer) clearTimeout(media3ResumeProbe.softTimer);
    if (media3ResumeProbe.hardTimer) clearTimeout(media3ResumeProbe.hardTimer);
  }
  state.media3ResumeProbe = null;
  state.media3LedgerReconciliationInFlight = null;
  state.processedMedia3CompletionKeys = new Set();
  state.lastMedia3LedgerReconcileAtMs = 0;
  state.lastLoggedMedia3LedgerSeq = 0;
  state.media3TapLiveCaptionControls = null;
  state.media3TapLiveCaptionPlayer = null;
  state.media3TapLiveCaptionPositionSeconds = null;
  state.playbackHandle = null;
  state.queuedSessionSync = null;
  state.syncSessionInFlight = null;
  state.appStateSubscription = null;
  state.playerGeneration = 0;
  state.audioCommandId = 0;
  const resumeProbe = state.resumeProbe;
  if (resumeProbe) {
    if (resumeProbe.softTimer) clearTimeout(resumeProbe.softTimer);
    if (resumeProbe.hardTimer) clearTimeout(resumeProbe.hardTimer);
  }
  state.resumeProbe = null;
}
