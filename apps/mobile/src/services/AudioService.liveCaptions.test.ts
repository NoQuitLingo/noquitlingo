import { beforeEach, describe, expect, it, vi } from "vitest";
import { Buffer } from "buffer";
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
import { ActiveUseClock } from "@lumoralingo/shared/telemetry";
import {
  bindMobileActiveUse,
  observeMobileActualAudio,
} from "../telemetry/invitationActivity";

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
    captureLocalAdmissionGuard: vi.fn(() => () => true),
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
  configureAudioApiDefaults,
  resetAudioServiceForTest,
} from "../test/audioServiceTestHelpers";

describe("AudioService Live captions", () => {
  let player: Record<string, any>;

  beforeEach(async () => {
    vi.clearAllMocks();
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
    vi.mocked(isMedia3AudioAvailable).mockReturnValue(false);
    usePodcastStore.getState().reset();
    usePodcastStore.getState().setRate(1);
    useSettingsStore.setState({ podcastProxyPlaybackEnabled: false });
    useDownloadStore.setState({ downloads: {}, activeDownloads: {} });
    resetAudioServiceForTest(audioService, player);
    appStateListeners.clear();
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

  it("measures the audible Live CC replacement, then baselines the restored Expo player", async () => {
    (Platform as any).OS = "android";
    vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
    let now = 100_000;
    let expoPlayed = 0;
    let tapPlayed = 0;
    const observeInterval = vi.fn();
    const clock = new ActiveUseClock(
      { counting: true, observeInterval, checkpoint() {} },
      () => true,
      () => now,
    );
    const unbind = bindMobileActiveUse(clock);
    const expoHandle = {
      getActualPlayingSnapshot: () => ({
        epoch: "expo",
        sampledAtMs: now,
        actualPlayingMs: expoPlayed,
      }),
    };
    const tap = {
      getActualPlayingSnapshot: () => ({
        epoch: "tap",
        sampledAtMs: now,
        actualPlayingMs: tapPlayed,
      }),
      getStats: () => null,
      pause() {},
      resume() {},
      remove: vi.fn(),
      seek() {},
      setPlaybackRate() {},
    };
    vi.mocked(startMedia3Audio).mockResolvedValue(tap as any);
    (audioService as any).audioOwnershipLease = { isCurrent: () => true };
    (audioService as any).playbackHandle = expoHandle;
    (audioService as any).invitationAudio = observeMobileActualAudio(
      expoHandle.getActualPlayingSnapshot,
      () => true,
    );
    try {
      now += 1_000;
      expoPlayed += 1_000;
      clock.checkpoint();
      const subscription = await audioService.startLiveCaptionSampleStream(
        vi.fn(),
        "https://cdn.example.test/podcast.mp3",
      );
      expect(subscription).not.toBeNull();
      subscription?.resume?.();
      now += 5_000;
      tapPlayed += 5_000; // Expo remains paused and its counter stays flat.
      clock.checkpoint();
      subscription?.pause?.();
      await subscription?.remove();
      player.play();
      now += 2_000;
      expoPlayed += 2_000;
      clock.checkpoint();
      expect(
        observeInterval.mock.calls.reduce(
          (total, [window]) => total + window.audioPlayingMs,
          0,
        ),
      ).toBe(8_000);
      expect(tap.remove).toHaveBeenCalledOnce();
    } finally {
      (audioService as any).invitationAudio?.dispose();
      (audioService as any).invitationAudio = null;
      (audioService as any).audioOwnershipLease = null;
      unbind();
    }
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

  it("captures the recent normal-playback window at the latest native position alongside CC", async () => {
    (Platform as any).OS = "android";
    vi.mocked(isMedia3AudioAvailable).mockReturnValue(true);
    vi.mocked(startMedia3PcmTap).mockResolvedValue({ remove: vi.fn() });
    const replayAudio = {
      pcm16Base64: "decoded-original",
      sampleRate: 44100,
      channelCount: 2,
    };
    const snapshotRecentReplayAudio = vi.fn().mockResolvedValue(replayAudio);
    (audioService as any).media3PlaybackSession = {
      remove: vi.fn(),
      snapshotRecentReplayAudio,
    };
    (audioService as any).media3PlaybackPositionSeconds = 30.5;
    // The backend handle can still hold its startup position.
    (audioService as any).playbackHandle = { getPositionSeconds: () => 0 };
    const pcm = Buffer.alloc(32000, 1).toString("base64");
    for (let second = 0; second < 40; second++) {
      (audioService as any).recentPcm.push({
        channelCount: 1,
        sampleRate: 16000,
        pcm16Base64: pcm,
        mediaStartTime: second,
        mediaEndTime: second + 1,
        sequence: second,
        sourceGeneration: 1,
        tapGeneration: 1,
      });
    }
    const cc = await audioService.startLiveCaptionSampleStream(vi.fn());
    expect(startMedia3PcmTap).toHaveBeenCalledWith(expect.any(Function), {
      keepPcmEnabled: true,
    });
    cc?.remove();
    const window = await audioService.snapshotRecentAudio(15);
    expect(snapshotRecentReplayAudio).toHaveBeenCalledWith({
      startSeconds: 15.5,
      endSeconds: 30.5,
      sourceGeneration: 1,
      tapGeneration: 1,
    });
    expect(window).toMatchObject({
      mediaStartSeconds: 15.5,
      mediaEndSeconds: 30.5,
      replayAudio,
    });
    expect(Buffer.from(window!.pcmBase64, "base64").length).toBe(480000);
    snapshotRecentReplayAudio.mockRejectedValueOnce(new Error("older module"));
    const fallback = await audioService.snapshotRecentAudio(15);
    expect(fallback?.pcmBase64).toBe(window?.pcmBase64);
    expect(fallback?.replayAudio).toBeUndefined();
    expect(window!.isCurrent()).toBe(true);
    (audioService as any).recentPcm.reset();
    expect(window!.isCurrent()).toBe(false);
    expect(window!.isSameSource?.()).toBe(true);
    (audioService as any).media3PlaybackSession = { remove: vi.fn() };
    expect(window!.isSameSource?.()).toBe(false);
  });

  it("uses a compatible Expo snapshot without replacing the active player", async () => {
    const replayAudio = {
      pcm16Base64: "AQAAAA==",
      sampleRate: 48000,
      channelCount: 2,
    };
    player.recentAudioEpoch = 4;
    player.snapshotRecentAudio = vi.fn().mockResolvedValue({
      pcmBase64: "AQABAA==",
      mediaStartSeconds: 10,
      mediaEndSeconds: 25,
      epoch: 4,
      replayAudio,
    });
    const window = await audioService.snapshotRecentAudio(15);
    expect(player.snapshotRecentAudio).toHaveBeenCalledWith(15);
    expect(window?.replayAudio).toEqual(replayAudio);
    expect(window!.isCurrent()).toBe(true);
    player.recentAudioEpoch = 5;
    expect(window!.isCurrent()).toBe(false);
    expect(createAudioPlayer).not.toHaveBeenCalled();
    player.recentAudioEpoch = -1;
    await expect(audioService.snapshotRecentAudio(15)).rejects.toThrow(
      "capture_unavailable",
    );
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
