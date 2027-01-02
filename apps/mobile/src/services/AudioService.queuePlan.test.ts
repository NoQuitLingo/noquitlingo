import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useDownloadStore,
  usePodcastStore,
  useSettingsStore,
} from "@noquitlingo/store";
import { createAudioPlayer } from "expo-audio";
import { authService, podcastApi } from "@noquitlingo/api";
import { notifyContentProgressChanged } from "@noquitlingo/shared";
import { ensurePodcastAudioRelayAllowed } from "@noquitlingo/shared/client-policy";
import { getInfoAsync } from "expo-file-system/legacy";
import { Platform } from "react-native";
import {
  ackMedia3PodcastProgressSnapshots,
  getPendingMedia3PodcastProgressSnapshots,
  isMedia3AudioAvailable,
  startMedia3Audio,
} from "../features/podcast/media3Audio";
import {
  getActiveMobilePersistenceScope,
  invalidateMobilePersistenceScopeCache,
  refreshActiveNativePodcastSyncScopeId,
} from "../lib/persistenceScope";
import { mobileMMKV } from "../lib/mmkvStorage";
import { getPodcastPlaybackContextSnapshot } from "../features/podcast/podcastPlaybackContextSnapshot";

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
  runWithRequestDeadline: (work: (signal: AbortSignal) => unknown) =>
    work(new AbortController().signal),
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

describe("AudioService queue planning", () => {
  let player: Record<string, any>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(ensurePodcastAudioRelayAllowed)
      .mockReset()
      .mockResolvedValue(false);
    vi.mocked(authService.captureRuntimeGuard).mockImplementation(
      () => () => true,
    );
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
    (audioService as any).media3QueueLookaheadInFlight = null;
    (audioService as any).media3QueueLookaheadAttempt = null;
    appStateListeners.clear();
  });

  function media3StartupFixture() {
    const current = {
      id: 42,
      guid: "current-42",
      title: "Current episode",
      audio_url: "https://cdn.example.com/current.mp3",
      transcript_status: "none",
      duration_seconds: 600,
      position_seconds: 25,
    };
    const next = {
      ...current,
      id: 43,
      guid: "next-43",
      position_seconds: 37.5,
    };
    const third = { ...current, id: 44, guid: "third-44", position_seconds: 0 };
    const list = {
      current_episode: { episode: current, feed: { id: 7, title: "Feed" } },
      current_episode_id: 42,
      is_complete: false,
      items: [current, next, third].map((episode) => ({
        episode,
        feed: { id: 7, title: "Feed" },
      })),
      order_mode: "ordered",
      source_id: "7",
      source_name: "Feed",
      source_type: "channel",
      upcoming: [],
    };
    const session = {
      getStats: vi.fn(() => null),
      appendQueue: vi.fn().mockResolvedValue({ appended: true }),
      pause: vi.fn(),
      remove: vi.fn(),
      resume: vi.fn(),
      seek: vi.fn(),
      setPcmEnabled: vi.fn(),
      setPlaybackRate: vi.fn(),
    };
    (Platform as any).OS = "android";
    vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
    vi.mocked(startMedia3Audio).mockResolvedValue(session as any);
    vi.mocked(podcastApi.session.getCurrentList).mockResolvedValue(list as any);
    (audioService as any).player = null;
    (audioService as any).isLoaded = false;
    return { current, list, session };
  }

  async function downloadedStartupFixture() {
    const fixture = media3StartupFixture();
    const { current } = fixture;
    const scope = await getActiveMobilePersistenceScope();
    useDownloadStore.setState({
      downloads: {
        "42": {
          episode: current,
          localPath: "file:///downloads/current.mp3",
          scopeId: scope.scopeId,
          downloadedAt: 1,
          size: 1200,
        },
      },
    });
    vi.mocked(getInfoAsync).mockResolvedValue({ exists: true } as any);
    return fixture;
  }

  const channel = {
    mode: "channel" as const,
    feedId: 7,
    feedTitle: "Feed",
    sourceName: "Feed",
    sourceOrder: { progress_filter: "unfinished" as const, query: "focus" },
  };

  it("starts a direct channel stream and its session before the current list responds", async () => {
    const { current, list, session } = media3StartupFixture();
    const gateway = Promise.withResolvers<void>();
    vi.mocked(podcastApi.session.getCurrentList).mockReturnValueOnce(
      gateway.promise.then(() => list as any),
    );
    await audioService.playEpisode(current, undefined, "normal", channel);
    expect(startMedia3Audio).toHaveBeenCalledWith(
      expect.objectContaining({
        uri: current.audio_url,
        startPositionSeconds: 25,
        queue: undefined,
      }),
      expect.any(Object),
    );
    expect(startMedia3Audio).toHaveBeenCalledBefore(
      vi.mocked(podcastApi.session.getCurrentList),
    );
    expect(podcastApi.session.startV2).toHaveBeenCalledWith(
      42,
      "normal",
      expect.objectContaining(channel),
      undefined,
      expect.any(String),
    );
    expect(session.appendQueue).not.toHaveBeenCalled();
    gateway.resolve();
    await (audioService as any).media3QueueLookaheadInFlight;
    expect(getPodcastPlaybackContextSnapshot()).toMatchObject(channel);
    expect(session.appendQueue).toHaveBeenCalledWith([
      expect.objectContaining({ episodeId: "43", startPositionSeconds: 37.5 }),
      expect.objectContaining({ episodeId: "44" }),
    ]);
    expect(startMedia3Audio).toHaveBeenCalledOnce();
    await audioService.unload();
  });

  it("resumes an unacknowledged Media3 replay and syncs a subsequent rewind when the session opens late", async () => {
    const { current, session } = media3StartupFixture();
    const scope = { syncScopeId: "test-native-scope", episodeId: current.id };
    vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValueOnce([
      {
        ...scope,
        progress: {
          ...scope,
          fact: "progress",
          reason: "seek",
          isPlaying: false,
          startedFromFinished: true,
          positionSeconds: 12,
          updatedAtMs: 2000,
          nativeRunId: "earlier-play",
          snapshotSeq: 8,
          sourceGeneration: 1,
        },
      },
    ]);
    const gateway = Promise.withResolvers<void>();
    const start = vi
      .mocked(podcastApi.session.startV2)
      .getMockImplementation()!;
    vi.mocked(podcastApi.session.startV2).mockImplementationOnce((...args) =>
      gateway.promise.then(() => start(...args)),
    );
    await audioService.playEpisode(
      { ...current, position_updated_at_ms: 1000 },
      undefined,
      "normal",
      channel,
    );
    expect(startMedia3Audio).toHaveBeenCalledWith(
      expect.objectContaining({
        startPositionSeconds: 12,
        startedFromFinished: true,
      }),
      expect.any(Object),
    );
    await audioService.seek(4000);
    gateway.resolve();
    await flushMicrotasksUntil(
      () => vi.mocked(podcastApi.session.ingestV2).mock.calls.length > 0,
      30,
    );
    expect(podcastApi.session.ingestV2).toHaveBeenCalledWith(
      expect.objectContaining({ position_seconds: 4 }),
    );
    expect(session.seek).toHaveBeenCalledOnce();
    expect(usePodcastStore.getState().position).toBe(4000);
    await audioService.unload();
  });

  it("discards a direct feed's pending queue and session after dismissal", async () => {
    const { current, list, session } = media3StartupFixture();
    const gateway = Promise.withResolvers<void>();
    vi.mocked(podcastApi.session.getCurrentList).mockReturnValueOnce(
      gateway.promise.then(() => list as any),
    );
    vi.mocked(podcastApi.session.startV2).mockReturnValueOnce(
      gateway.promise.then(() => ({
        session_id: 987,
        session_token: "retired",
        tracking_version: 2 as const,
        started_at: "2026-01-01T00:00:00Z",
      })),
    );
    await audioService.playEpisode(current, undefined, "normal", channel);
    expect(podcastApi.session.startV2).toHaveBeenCalledOnce();
    const upcoming = (audioService as any).media3QueueLookaheadInFlight;
    await audioService.unload();
    gateway.resolve();
    await upcoming;
    expect(session.appendQueue).not.toHaveBeenCalled();
    expect(podcastApi.session.ingestV2).not.toHaveBeenCalled();
  });

  it.each(["failed", "unavailable", "ios"])(
    "starts a direct channel stream with Expo while the gateway stalls (%s)",
    async (backend) => {
      const { current } = media3StartupFixture();
      if (backend === "ios") Object.assign(Platform, { OS: "ios" });
      vi.mocked(isMedia3AudioAvailable).mockReturnValue(backend === "failed");
      vi.mocked(startMedia3Audio).mockResolvedValue(null);
      vi.mocked(podcastApi.session.getCurrentList).mockReturnValue(
        new Promise(() => {}),
      );
      vi.mocked(podcastApi.session.startV2).mockReturnValueOnce(
        new Promise(() => {}),
      );
      await audioService.playEpisode(current, undefined, "normal", channel);
      expect(createAudioPlayer).toHaveBeenCalledWith(
        { uri: current.audio_url },
        expect.any(Object),
      );
      expect(player.seekTo).toHaveBeenCalledWith(25);
      expect(player.play).toHaveBeenCalledOnce();
      await audioService.unload();
    },
  );

  it.each(["session end", "position preflight"])(
    "waits for native removal but not the previous Media3 %s when switching channels",
    async (stall) => {
      const { current, session } = media3StartupFixture();
      await audioService.playEpisode({
        ...current,
        id: 41,
        duration_seconds: 95,
      });
      await flushMicrotasksUntil(
        () => vi.mocked(podcastApi.session.ingestV2).mock.calls.length > 0,
        80,
      );
      await (audioService as any).onMedia3PlaybackStatusUpdate(
        createMedia3Status({
          mediaId: "41",
          currentTime: 27,
          positionMillis: 27_000,
          duration: 95,
          durationMillis: 95_000,
        }),
      );
      const removal = Promise.withResolvers<void>();
      session.remove.mockReturnValueOnce(removal.promise);
      const owner = { syncScopeId: "test-native-scope", episodeId: 41 };
      vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValue([
        {
          ...owner,
          progress: {
            ...owner,
            fact: "progress",
            reason: "release",
            isPlaying: false,
            positionSeconds: 27,
            durationSeconds: 95,
            updatedAtMs: Date.now(),
            nativeRunId: "previous",
            snapshotSeq: 21,
            sourceGeneration: 1,
            activityVersion: 3,
          },
        },
      ]);
      const gateway = Promise.withResolvers<void>();
      if (stall === "session end") {
        const end = vi
          .mocked(podcastApi.session.endV2)
          .getMockImplementation()!;
        vi.mocked(podcastApi.session.endV2).mockImplementationOnce((input) =>
          gateway.promise.then(() => end(input)),
        );
      } else {
        const read = vi
          .mocked(podcastApi.getPositionPreflight)
          .getMockImplementation()!;
        vi.mocked(podcastApi.getPositionPreflight).mockImplementationOnce(
          (id) => gateway.promise.then(() => read(id)),
        );
      }
      const playing = audioService.playEpisode(
        current,
        undefined,
        "normal",
        channel,
      );
      expect(session.remove).toHaveBeenCalledOnce();
      expect(startMedia3Audio).toHaveBeenCalledOnce();
      removal.resolve();
      await playing;
      expect(podcastApi.session.endV2).toHaveBeenCalledWith(
        expect.objectContaining({ position_seconds: 27, duration_seconds: 95 }),
      );
      expect(startMedia3Audio).toHaveBeenLastCalledWith(
        expect.objectContaining({ episodeId: "42", startPositionSeconds: 25 }),
        expect.any(Object),
      );
      expect(ackMedia3PodcastProgressSnapshots).not.toHaveBeenCalled();
      gateway.resolve();
      await flushMicrotasksUntil(
        () =>
          vi.mocked(ackMedia3PodcastProgressSnapshots).mock.calls.length > 0,
        60,
      );
      expect(podcastApi.repairPositionConditional).toHaveBeenCalledWith(
        41,
        expect.objectContaining({ position_seconds: 27 }),
      );
      expect(ackMedia3PodcastProgressSnapshots).toHaveBeenCalledWith([
        { ...owner, fact: "progress", snapshotSeq: 21 },
      ]);
      expect(usePodcastStore.getState().position).toBe(25_000);
      vi.mocked(getPendingMedia3PodcastProgressSnapshots).mockResolvedValue([]);
      await audioService.unload();
    },
  );

  it("starts downloaded audio before queue reads and serializes bootstrap with status/completion", async () => {
    const { current, list, session } = await downloadedStartupFixture();
    let resolveList!: (value: any) => void;
    vi.mocked(podcastApi.session.getCurrentList).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    const playing = audioService.playEpisode(current);
    await flushMicrotasksUntil(
      () => vi.mocked(podcastApi.session.getCurrentList).mock.calls.length > 0,
      60,
    );
    expect(startMedia3Audio).toHaveBeenCalledOnce();
    expect(startMedia3Audio).toHaveBeenCalledWith(
      expect.objectContaining({
        uri: "file:///downloads/current.mp3",
        startPositionSeconds: 25,
        queue: undefined,
      }),
      expect.any(Object),
    );
    expect(podcastApi.session.startV2).not.toHaveBeenCalled();

    await (audioService as any).onMedia3PlaybackStatusUpdate(
      createMedia3Status({
        mediaId: "42",
        currentTime: 26,
        positionMillis: 26000,
        duration: 600,
        durationMillis: 600000,
      }),
      (audioService as any).media3PlaybackGeneration,
    );
    expect(usePodcastStore.getState().isPlaying).toBe(true);
    const completion = (audioService as any).playNextFromQueueIfAvailable(42);
    expect(podcastApi.session.getCurrentList).toHaveBeenCalledOnce();
    resolveList(list);
    await Promise.all([playing, completion]);
    await flushMicrotasksUntil(
      () => vi.mocked(podcastApi.session.startV2).mock.calls.length > 0,
    );

    expect(session.appendQueue).toHaveBeenCalledOnce();
    expect(session.appendQueue).toHaveBeenCalledWith([
      expect.objectContaining({ episodeId: "43", startPositionSeconds: 37.5 }),
      expect.objectContaining({ episodeId: "44" }),
    ]);
    expect(startMedia3Audio).toHaveBeenCalledOnce();
    expect(podcastApi.session.startV2).toHaveBeenCalledWith(
      42,
      "normal",
      expect.objectContaining({ mode: "channel", feedId: 7 }),
      undefined,
      expect.any(String),
    );
    expect(usePodcastStore.getState().position).toBe(26000);
    await audioService.unload();
  });

  it.each(["unload", "account retirement"])(
    "does not append or publish a deferred queue after %s",
    async (retirement) => {
      let currentRuntime = true;
      vi.mocked(authService.captureRuntimeGuard).mockImplementation(
        () => () => currentRuntime,
      );
      const { current, list, session } = await downloadedStartupFixture();
      let resolveList!: (value: any) => void;
      vi.mocked(podcastApi.session.getCurrentList).mockReturnValueOnce(
        new Promise((resolve) => {
          resolveList = resolve;
        }),
      );
      const playing = audioService.playEpisode(current);
      await flushMicrotasksUntil(
        () =>
          vi.mocked(podcastApi.session.getCurrentList).mock.calls.length > 0,
        60,
      );
      expect(startMedia3Audio).toHaveBeenCalledOnce();
      let releaseRemoval = () => {};
      let unloading: Promise<void> | undefined;
      if (retirement === "unload") {
        session.remove.mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              releaseRemoval = resolve;
            }),
        );
        unloading = audioService.unload();
        expect(session.remove).toHaveBeenCalledOnce();
      } else currentRuntime = false;
      try {
        resolveList(list);
        await playing;
        expect(session.appendQueue).not.toHaveBeenCalled();
        expect(podcastApi.session.startV2).not.toHaveBeenCalled();
      } finally {
        releaseRemoval();
        await unloading;
        await audioService.unload();
      }
    },
  );

  it("removes a late native handle when unloaded before startup settles", async () => {
    const { current, session } = await downloadedStartupFixture();
    let resolveNative!: () => void;
    vi.mocked(startMedia3Audio).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveNative = () => resolve(session as any);
      }),
    );
    const playing = audioService.playEpisode(current);
    await flushMicrotasksUntil(
      () => vi.mocked(startMedia3Audio).mock.calls.length > 0,
      60,
    );
    await audioService.unload();
    resolveNative();
    await playing;
    expect(session.remove).toHaveBeenCalledOnce();
    expect(podcastApi.session.getCurrentList).not.toHaveBeenCalled();
    expect(podcastApi.session.startV2).not.toHaveBeenCalled();
    expect(createAudioPlayer).not.toHaveBeenCalled();
  });

  it("does not replace a newer same-episode context with deferred discovery", async () => {
    const { current, list, session } = await downloadedStartupFixture();
    let resolveList!: (value: any) => void;
    vi.mocked(podcastApi.session.getCurrentList).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    const playing = audioService.playEpisode(current);
    await flushMicrotasksUntil(
      () => vi.mocked(podcastApi.session.getCurrentList).mock.calls.length > 0,
      60,
    );
    usePodcastStore.getState().setIsPlaying(true);
    await audioService.playEpisode(current, undefined, "normal", {
      mode: "playlist",
      playlistId: "replacement",
    });
    resolveList(list);
    await playing;
    await flushMicrotasksUntil(
      () => vi.mocked(podcastApi.session.startV2).mock.calls.length > 0,
      60,
    );
    expect(session.appendQueue).not.toHaveBeenCalled();
    expect(podcastApi.session.startV2).toHaveBeenCalledWith(
      42,
      "normal",
      expect.objectContaining({ mode: "playlist", playlistId: "replacement" }),
      undefined,
      expect.any(String),
    );
    await audioService.unload();
  });

  it("does not gate even a near-end download on successor discovery", async () => {
    const { current, list, session } = await downloadedStartupFixture();
    const pending = Promise.withResolvers<typeof list>();
    vi.mocked(podcastApi.session.getCurrentList).mockReturnValueOnce(
      pending.promise as never,
    );
    await audioService.playEpisode(current, 598);
    expect(startMedia3Audio).toHaveBeenCalledWith(
      expect.objectContaining({ startPositionSeconds: 598, queue: undefined }),
      expect.any(Object),
    );
    pending.resolve(list);
    await flushMicrotasksUntil(
      () => session.appendQueue.mock.calls.length > 0,
      60,
    );
    expect(session.appendQueue).toHaveBeenCalledWith([
      expect.objectContaining({ episodeId: "43" }),
      expect.objectContaining({ episodeId: "44" }),
    ]);
    await audioService.unload();
  });

  it("keeps downloaded audio running when upcoming-queue discovery fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { current, session } = await downloadedStartupFixture();
      vi.mocked(podcastApi.session.getCurrentList).mockRejectedValue(
        new Error("permanent unavailable source"),
      );
      await audioService.playEpisode(current);
      expect(startMedia3Audio).toHaveBeenCalledOnce();
      expect(session.remove).not.toHaveBeenCalled();
      expect(createAudioPlayer).not.toHaveBeenCalled();
      await flushMicrotasksUntil(
        () => vi.mocked(podcastApi.session.startV2).mock.calls.length > 0,
        60,
      );
      expect(podcastApi.session.startV2).toHaveBeenCalledOnce();
      const requests = vi.mocked(podcastApi.session.getCurrentList).mock.calls
        .length;
      (audioService as any).maintainMedia3QueueLookahead(42);
      (audioService as any).maintainMedia3QueueLookahead(42);
      expect(podcastApi.session.getCurrentList).toHaveBeenCalledTimes(requests);
      await audioService.unload();
    } finally {
      warn.mockRestore();
    }
  });

  it("enriches downloaded context on Expo fallback after a failed native start", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { current } = await downloadedStartupFixture();
      vi.mocked(startMedia3Audio).mockResolvedValue(null);
      const playing = audioService.playEpisode(current);
      await vi.runOnlyPendingTimersAsync();
      await playing;
      expect(createAudioPlayer).toHaveBeenCalledWith(
        { uri: "file:///downloads/current.mp3" },
        expect.objectContaining({ updateInterval: 500 }),
      );
      expect(podcastApi.session.getCurrentList).toHaveBeenCalledOnce();
      expect(usePodcastStore.getState().currentEpisode).toMatchObject({
        feed_title: "Feed",
      });
      expect(podcastApi.session.startV2).toHaveBeenCalledWith(
        42,
        "normal",
        expect.objectContaining({ mode: "channel", feedId: 7 }),
        undefined,
        expect.any(String),
      );
      await audioService.unload();
    } finally {
      warn.mockRestore();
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

  it("starts Media3 before refreshing stripped URLs and appends successors in playlist order", async () => {
    const { current, session } = media3StartupFixture();
    const missing = { ...current, id: 43, audio_url: "" };
    const stable = {
      ...current,
      id: 44,
      audio_url: "https://cdn.example.com/44.mp3",
    };
    const gateway = Promise.withResolvers<void>();
    vi.mocked(podcastApi.getEpisodesBatch).mockImplementationOnce(async () => {
      await gateway.promise;
      return [45, 43].map((id) => ({
        episode: {
          ...current,
          id,
          audio_url: `https://cdn.example.com/${id}?token=fresh`,
        },
      })) as any;
    });
    await audioService.playEpisode(current, undefined, "normal", {
      mode: "playlist",
      playlistId: "saved",
      queue: [current, missing, stable, { ...missing, id: 45 }],
    } as any);
    await flushMicrotasksUntil(
      () => vi.mocked(podcastApi.getEpisodesBatch).mock.calls.length > 0,
    );
    expect(startMedia3Audio).toHaveBeenCalledBefore(
      vi.mocked(podcastApi.getEpisodesBatch),
    );
    expect(podcastApi.getEpisodesBatch).toHaveBeenCalledWith(
      [43, 45],
      expect.any(Object),
    );
    expect(session.appendQueue).not.toHaveBeenCalled();
    gateway.resolve();
    await (audioService as any).media3QueueLookaheadInFlight;
    expect(session.appendQueue).toHaveBeenCalledWith([
      expect.objectContaining({
        episodeId: "43",
        uri: "https://cdn.example.com/43?token=fresh",
      }),
      expect.objectContaining({ episodeId: "44", uri: stable.audio_url }),
      expect.objectContaining({
        episodeId: "45",
        uri: "https://cdn.example.com/45?token=fresh",
      }),
    ]);
    expect(podcastApi.getEpisodesBatch).toHaveBeenCalledOnce();
    await audioService.unload();
  });

  it("refreshes the next saved playlist item on Expo when its publisher URL was stripped", async () => {
    (audioService as any).playbackContext = {
      mode: "playlist",
      playlistId: "saved",
      queue: [
        { id: 42 },
        { id: 43, audio_url: "", title: "Next", duration_seconds: 60 },
      ],
    };
    await (audioService as any).playNextFromQueueIfAvailable(42);
    expect(createAudioPlayer).toHaveBeenCalledWith(
      { uri: "https://example.com/43.mp3" },
      expect.any(Object),
    );
    expect(player.play).toHaveBeenCalledOnce();
    await audioService.unload();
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
      vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(true);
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

  it("reports a bounded warning when the Media3 autoplay queue is under-seeded", async () => {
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
        "[client.action_failure:warning]",
        expect.objectContaining({
          event: "client.action_failure",
          operation: "podcast.media3_queue.under_seeded",
          severity: "warning",
        }),
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain(
        "under-seeded-current.mp3",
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
        appendQueue: vi.fn().mockResolvedValue({ appended: true }),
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
        current_episode: {
          episode: currentEpisode,
          feed: { id: 7, title: "Feed" },
        },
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
      expect(request.queue?.map((item: any) => item.episodeId)).toEqual([
        "42",
        "43",
      ]);
      expect(media3Session.appendQueue).toHaveBeenCalledWith(
        ["44", "45"].map((episodeId) => expect.objectContaining({ episodeId })),
      );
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
        appendQueue: vi.fn().mockResolvedValue({ appended: true }),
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
        .mockResolvedValueOnce({
          episode: thirdEpisode,
          feed: { id: 7, title: "Feed" },
        })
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
      expect(request.queue?.map((item: any) => item.episodeId)).toEqual([
        "42",
        "43",
      ]);
      expect(media3Session.appendQueue).toHaveBeenCalledWith(
        ["44"].map((episodeId) => expect.objectContaining({ episodeId })),
      );
      expect(
        (podcastApi.session as any).getCurrentListNext,
      ).toHaveBeenCalledWith(43);
      expect(warn).not.toHaveBeenCalledWith(
        "[AudioService] Media3 autoplay queue under-seeded",
        expect.anything(),
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("appends current-list successors via the relay after starting Media3", async () => {
    vi.useFakeTimers();
    try {
      const media3Session = {
        appendQueue: vi.fn().mockResolvedValue({ appended: true }),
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
      vi.mocked(ensurePodcastAudioRelayAllowed).mockResolvedValue(true);
      vi.mocked((podcastApi.session as any).getCurrentList).mockResolvedValue({
        current_episode: {
          episode: currentEpisode,
          feed: { id: 7, title: "Feed" },
        },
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
      expect(request.episodeId).toBe("42");
      expect(request.queue).toBeUndefined();
      const appended = media3Session.appendQueue.mock.calls[0][0];
      expect(appended.map((item: any) => item.episodeId)).toEqual(["43", "44"]);
      expect(podcastApi.getPlaybackTokens).toHaveBeenNthCalledWith(1, [42]);
      expect(podcastApi.getPlaybackTokens).toHaveBeenNthCalledWith(2, [43, 44]);
      expect(authService.authFetch).not.toHaveBeenCalledWith(
        "/api/podcast/episode/43/playback-token",
      );
      expect(authService.authFetch).not.toHaveBeenCalledWith(
        "/api/podcast/episode/44/playback-token",
      );
      expect([request.uri, ...appended.map((item: any) => item.uri)]).toEqual([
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
        appendQueue: vi.fn().mockResolvedValue({ appended: true }),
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
        .mockResolvedValueOnce({
          episode: nextEpisode,
          feed: { id: 7, title: "Feed" },
        })
        .mockResolvedValueOnce({
          episode: thirdEpisode,
          feed: { id: 7, title: "Feed" },
        })
        .mockResolvedValue(null);
      (audioService as any).player = null;
      (audioService as any).isLoaded = false;

      const playPromise = audioService.playEpisode(currentEpisode);

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      const request = vi.mocked(startMedia3Audio).mock.calls[0]?.[0] as any;
      expect(request.queue?.map((item: any) => item.episodeId)).toEqual(
        undefined,
      );
      expect(media3Session.appendQueue).toHaveBeenCalledWith(
        ["43", "44"].map((episodeId) => expect.objectContaining({ episodeId })),
      );
      expect(
        (podcastApi.session as any).getCurrentListNext,
      ).toHaveBeenCalledWith(42);
      expect(
        (podcastApi.session as any).getCurrentListNext,
      ).toHaveBeenCalledWith(43);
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
        appendQueue: vi.fn().mockResolvedValue({ appended: true }),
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
        .mockResolvedValueOnce({
          episode: nextEpisode,
          feed: { id: 7, title: "Feed" },
        })
        .mockResolvedValueOnce({
          episode: thirdEpisode,
          feed: { id: 7, title: "Feed" },
        })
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
      expect(
        vi
          .mocked((podcastApi.session as any).startV2)
          .mock.calls.map((call) => call[0]),
      ).toEqual([42, 43]);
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
        appendQueue: vi.fn().mockResolvedValue({ appended: true }),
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
        current_episode: {
          episode: currentEpisode,
          feed: { id: 7, title: "Feed" },
        },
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

      const playPromise = audioService.playEpisode(
        currentEpisode,
        0,
        "normal",
        {
          mode: "channel",
          feedId: 7,
          feedTitle: "Channel Repair Feed",
          queue: [currentEpisode, nextEpisode],
        },
      );

      await vi.runOnlyPendingTimersAsync();
      await playPromise;

      const request = vi.mocked(startMedia3Audio).mock.calls[0]?.[0] as any;
      expect(request.queue?.map((item: any) => item.episodeId)).toEqual([
        "42",
        "43",
      ]);
      expect(media3Session.appendQueue).toHaveBeenCalledWith(
        ["44"].map((episodeId) => expect.objectContaining({ episodeId })),
      );
      expect(warn).not.toHaveBeenCalledWith(
        "[AudioService] Media3 autoplay queue under-seeded",
        expect.anything(),
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("reports bounded source exhaustion instead of fabricating queue items", async () => {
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
        current_episode: {
          episode: currentEpisode,
          feed: { id: 7, title: "Feed" },
        },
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
      vi.mocked(
        (podcastApi.session as any).getCurrentListNext,
      ).mockResolvedValue(null);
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
        "[client.action_failure:warning]",
        expect.objectContaining({
          event: "client.action_failure",
          operation: "podcast.media3_queue.under_seeded",
          severity: "warning",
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
      vi.mocked(
        (podcastApi.session as any).getCurrentListNext,
      ).mockRejectedValue(new Error("next lookup failed"));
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
        "[client.action_failure:warning]",
        expect.objectContaining({
          event: "client.action_failure",
          operation: "podcast.media3_queue.next_item.repair",
          severity: "warning",
        }),
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain(
        "next lookup failed",
      );
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("does not finish paused Media3 playback at the five-second boundary", async () => {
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
          currentTime: 95,
          duration: 100,
          durationMillis: 100_000,
          isBuffering: false,
          playing: false,
          positionMillis: 95_000,
        }),
        1,
      );

      expect(usePodcastStore.getState().isPlaying).toBe(false);
      expect(usePodcastStore.getState().currentEpisode?.is_finished).toBe(
        false,
      );
      expect((podcastApi.session as any).endV2).not.toHaveBeenCalled();
      expect(notifyContentProgressChanged).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1000);
      expect((podcastApi.session as any).ingestV2).toHaveBeenCalledWith(
        expect.objectContaining({
          session_id: 123,
          session_token: "token-123",
          position_seconds: 95,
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

  it("finishes active Media3 playback at the five-second boundary", async () => {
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
        currentTime: 95,
        duration: 100,
        durationMillis: 100_000,
        isBuffering: false,
        playing: true,
        positionMillis: 95_000,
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

  it("marks the current Media3 queue item complete without rebuilding the native queue", async () => {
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
          currentTime: 95,
          duration: 100,
          durationMillis: 100_000,
          isBuffering: false,
          mediaId: "43",
          mediaItemIndex: 1,
          playing: true,
          positionMillis: 95_000,
        }),
        1,
      );

      expect(playNextSpy).not.toHaveBeenCalled();
      expect(usePodcastStore.getState().currentEpisode?.id).toBe(43);
      expect(usePodcastStore.getState().currentEpisode?.is_finished).toBe(true);
      expect(usePodcastStore.getState().isPlaying).toBe(true);
      expect((podcastApi.session as any).endV2).toHaveBeenCalledWith(
        expect.objectContaining({
          position_seconds: 100,
          is_finished: true,
          reason: "end",
        }),
      );
      expect(notifyContentProgressChanged).toHaveBeenCalledWith({
        sourceType: "podcast",
        contentId: "43",
        status: "finished",
        origin: "mobile",
      });
    } finally {
      playNextSpy.mockRestore();
    }
  });

  describe("Media3 system Next availability", () => {
    const episode = (id: number) =>
      ({
        id,
        title: `Episode ${id}`,
        audio_url: `https://example.com/${id}.mp3`,
        duration_seconds: 100,
      }) as any;

    function setupQueue() {
      const appendQueue = vi.fn().mockResolvedValue({ appended: true });
      (audioService as any).media3PlaybackSession = { remove: vi.fn() };
      (audioService as any).media3PlaybackGeneration = 1;
      (audioService as any).playerGeneration = 1;
      (audioService as any).playbackHandle = { id: "media3", appendQueue };
      (audioService as any).media3NativeQueueEpisodeIds = [42, 43];
      (audioService as any).playbackContext = {
        mode: "channel",
        feedId: 7,
        queue: [episode(42), episode(43)],
      };
      usePodcastStore.getState().setEpisode(episode(43));
      return appendQueue;
    }

    async function reportStatus(playing = true, currentTime = 14) {
      await (audioService as any).onMedia3PlaybackStatusUpdate(
        createMedia3Status({
          mediaId: "43",
          mediaItemIndex: 1,
          currentTime,
          positionMillis: currentTime * 1000,
          duration: 100,
          durationMillis: 100_000,
          playing,
          isBuffering: false,
        }),
        1,
      );
      await (audioService as any).media3QueueLookaheadInFlight;
    }

    it.each([true, false])(
      "queues the next episode before completion when playing=%s",
      async (playing) => {
        const appendQueue = setupQueue();
        vi.mocked(podcastApi.session.getCurrentListNext).mockResolvedValue({
          episode: episode(44),
        } as any);

        await reportStatus(playing);

        expect(appendQueue).toHaveBeenCalledWith([
          { episode: episode(44), uri: "https://example.com/44.mp3" },
        ]);
        expect((audioService as any).media3NativeQueueEpisodeIds).toEqual([
          42, 43, 44,
        ]);
        expect(usePodcastStore.getState().currentEpisode?.id).toBe(43);
        expect(usePodcastStore.getState().currentEpisode?.is_finished).not.toBe(
          true,
        );
        expect(usePodcastStore.getState().isPlaying).toBe(playing);
        expect(startMedia3Audio).not.toHaveBeenCalled();
        expect(podcastApi.session.endV2).not.toHaveBeenCalled();
      },
    );

    it("replenishes before reaching the native tail and coalesces status ticks", async () => {
      const appendQueue = setupQueue();
      (audioService as any).media3NativeQueueEpisodeIds = [42, 43, 44];
      let resolveNext!: (value: any) => void;
      vi.mocked(podcastApi.session.getCurrentListNext).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveNext = resolve;
          }),
      );
      const first = reportStatus();
      await flushMicrotasksUntil(() => Boolean(resolveNext));
      const second = reportStatus();
      resolveNext({ episode: episode(45) });
      await Promise.all([first, second]);

      expect(
        podcastApi.session.getCurrentListNext,
      ).toHaveBeenCalledExactlyOnceWith(44);
      expect(appendQueue).toHaveBeenCalledOnce();
      await reportStatus();
      expect(podcastApi.session.getCurrentListNext).toHaveBeenCalledOnce();
    });

    it("replenishes after an actual native episode transition", async () => {
      const appendQueue = setupQueue();
      usePodcastStore.getState().setEpisode(episode(42));
      vi.mocked(podcastApi.session.getCurrentListNext).mockResolvedValue({
        episode: episode(44),
      } as any);
      await reportStatus();
      expect(usePodcastStore.getState().currentEpisode?.id).toBe(43);
      expect(podcastApi.session.startV2).toHaveBeenCalledWith(
        43,
        "normal",
        expect.objectContaining({ mode: "channel" }),
        undefined,
        "client",
      );
      expect(appendQueue).toHaveBeenCalledOnce();
    });

    it("shares pending lookahead with natural completion", async () => {
      const appendQueue = setupQueue();
      let resolveNext!: (value: any) => void;
      vi.mocked(podcastApi.session.getCurrentListNext).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveNext = resolve;
          }),
      );
      const pending = reportStatus();
      await flushMicrotasksUntil(() => Boolean(resolveNext));
      expect(resolveNext).toBeTypeOf("function");
      const completion = reportStatus(true, 99);
      resolveNext({ episode: episode(44) });
      await Promise.all([pending, completion]);
      expect(podcastApi.session.getCurrentListNext).toHaveBeenCalledOnce();
      expect(appendQueue).toHaveBeenCalledOnce();
    });

    it("backs off failed lookahead and retries without stopping playback", async () => {
      const appendQueue = setupQueue();
      const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
      try {
        vi.mocked(podcastApi.session.getCurrentListNext)
          .mockRejectedValueOnce(new Error("offline"))
          .mockResolvedValue({ episode: episode(44) } as any);
        await reportStatus();
        await reportStatus();
        expect(podcastApi.session.getCurrentListNext).toHaveBeenCalledOnce();
        expect(usePodcastStore.getState().isPlaying).toBe(true);
        now.mockReturnValue(130_001);
        await reportStatus();
        expect(appendQueue).toHaveBeenCalledOnce();
        expect(podcastApi.session.getCurrentListNext).toHaveBeenCalledTimes(2);
      } finally {
        now.mockRestore();
      }
    });

    it("does not invent a successor or repeatedly query a true list end", async () => {
      const appendQueue = setupQueue();
      vi.mocked(podcastApi.session.getCurrentListNext).mockResolvedValue(null);
      await reportStatus();
      await reportStatus();
      expect(
        podcastApi.session.getCurrentListNext,
      ).toHaveBeenCalledExactlyOnceWith(43);
      expect(appendQueue).not.toHaveBeenCalled();
    });

    it.each(["playback", "account"])(
      "discards a next lookup after %s changes",
      async (change) => {
        const appendQueue = setupQueue();
        let runtimeCurrent = true;
        vi.mocked(authService.captureRuntimeGuard).mockReturnValue(
          () => runtimeCurrent,
        );
        let resolveNext!: (value: any) => void;
        vi.mocked(podcastApi.session.getCurrentListNext).mockImplementation(
          () =>
            new Promise((resolve) => {
              resolveNext = resolve;
            }),
        );
        const pending = reportStatus();
        await flushMicrotasksUntil(() => Boolean(resolveNext));
        if (change === "playback") {
          (audioService as any).media3PlaybackGeneration = 2;
        } else {
          runtimeCurrent = false;
        }
        resolveNext({ episode: episode(44) });
        await pending;

        expect(appendQueue).not.toHaveBeenCalled();
        expect((audioService as any).media3NativeQueueEpisodeIds).toEqual([
          42, 43,
        ]);
        vi.mocked(authService.captureRuntimeGuard).mockReturnValue(() => true);
      },
    );

    it.each(["source", "append"])(
      "does not publish stale queue state after a pending %s operation",
      async (stage) => {
        const appendQueue = setupQueue();
        vi.mocked(podcastApi.session.getCurrentListNext).mockResolvedValue({
          episode: episode(44),
        } as any);
        let release!: (value: any) => void;
        const wait = new Promise<any>((resolve) => {
          release = resolve;
        });
        const resolveUri = vi.spyOn(
          audioService as any,
          "resolveQueuedPodcastPlaybackUri",
        );
        if (stage === "source") resolveUri.mockReturnValueOnce(wait);
        else appendQueue.mockReturnValueOnce(wait);
        try {
          const pending = reportStatus();
          await flushMicrotasksUntil(() =>
            stage === "source"
              ? resolveUri.mock.calls.length > 0
              : appendQueue.mock.calls.length > 0,
          );
          (audioService as any).media3PlaybackGeneration = 2;
          (audioService as any).media3NativeQueueEpisodeIds = [99];
          release(
            stage === "source"
              ? "https://example.com/44.mp3"
              : { appended: true },
          );
          await pending;
          expect((audioService as any).media3NativeQueueEpisodeIds).toEqual([
            99,
          ]);
          if (stage === "source") expect(appendQueue).not.toHaveBeenCalled();
        } finally {
          resolveUri.mockRestore();
        }
      },
    );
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
      expect((audioService as any).media3NativeQueueEpisodeIds).toEqual([
        42, 43,
      ]);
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
    vi.mocked(
      (podcastApi.session as any).getCurrentListNext,
    ).mockResolvedValueOnce({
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
});
