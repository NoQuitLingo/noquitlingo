import { setAudioModeAsync, type AudioPlayer } from "expo-audio";
import {
  usePodcastStore,
  useDownloadStore,
  useSettingsStore,
  isPodcastPlaybackErrorCategory,
  type PodcastPlaybackErrorCategory,
} from "@noquitlingo/store";
import {
  isPodcastPlaybackNearCompletion,
  notifyContentProgressChanged,
  PODCAST_SESSION_HEARTBEAT_MS,
  type RecentPodcastAudioWindow,
} from "@noquitlingo/shared";
import { createCacheScope } from "@noquitlingo/shared/client-cache";
import { isInsecurePodcastAudioError } from "@noquitlingo/shared/podcast-media";
import {
  authService,
  podcastApi,
  type PodcastSessionIdentity,
  type ListeningMode,
  type ListeningSnapshotReason,
  type PodcastEpisode,
  type PodcastPlaybackContext,
  type PodcastPositionState,
  type PositionSyncResponse,
} from "@noquitlingo/api";
import {
  captureMobilePodcastPositionWriter,
  getLocalDataRuntime,
  readIosPodcastDownloadResumeEpisode,
  saveNativePodcastActivity,
} from "@noquitlingo/shared/local-data";
import * as Crypto from "expo-crypto";
import { message as describeMessage } from "@noquitlingo/i18n";
import { AppState, InteractionManager, Platform } from "react-native";
import {
  getActiveMobilePersistenceScope,
  getActiveNativePodcastSyncScopeIdSync,
  refreshActiveNativePodcastSyncScopeId,
} from "../lib/persistenceScope";
import { mobileStorageAsync } from "../lib/mmkvStorage";
import { showNativeNotice } from "../components/ui/nativeNotice";
import { reportMobileActionFailure } from "../utils/mobileActionFailure";
import { canUsePodcastAudioRelay } from "../utils/podcastAudioRelay";
import {
  observeMobileActualAudio,
  mobileUsageActivity,
  type MobileActiveAudio,
} from "../telemetry/invitationActivity";
import {
  mobileAudioOwnership,
  type MobileAudioOwnershipLease,
} from "./MobileAudioOwnership";
import { loadPodcastCurrentListWithRetry } from "../features/podcast/podcastCurrentListLoader";
import { publishPodcastPlaybackContextSnapshot } from "../features/podcast/podcastPlaybackContextSnapshot";
import {
  isMedia3AudioAvailable,
  hasMedia3LocalActivity,
  getPendingMedia3Activity,
  ackMedia3Activity,
  ackMedia3PodcastProgressSnapshots,
  getPendingMedia3PodcastProgressSnapshots,
  startMedia3Audio,
  startMedia3PcmTap,
  type Media3AudioEvent,
  type Media3PlaybackLedgerEvent,
  type Media3PcmPlaybackStatus,
  type Media3AudioSession,
  type NativePodcastCompletionFact,
  type NativePodcastProgressAck,
  type NativePodcastProgressFact,
  type NativePodcastProgressSnapshot,
} from "../features/podcast/media3Audio";
import { getScopedPodcastDownload } from "../features/podcast/downloadScope";
import {
  withPodcastPosition,
  writeLocalPodcastPosition,
} from "../features/podcast/localPodcastPosition";
import type {
  MobileLiveCaptionAudioInput,
  MobileLiveCaptionSampleSubscription,
} from "../features/podcast/mobileLiveCaptionController";
import {
  buildLockScreenMetadata,
  buildMedia3PodcastMetadata,
  buildPodcastMetadataFingerprint,
  cleanMetadataText,
  getDurationMillis,
  getPodcastPositionStorageKey,
  getStoredPositionSeconds,
  normalizePlaybackRate,
  withPodcastChannelTitle,
} from "./audioServiceHelpers";
import {
  ExpoAudioPodcastBackend,
  Media3PodcastBackend,
  resolvePodcastPlaybackBackendId,
  type PodcastPlaybackHandle,
  type PodcastPlaybackQueueItem,
  type PodcastPlaybackStatus,
} from "./podcastPlaybackBackend";
import {
  buildPodcastPlaybackPlan,
  repairMedia3AutoplayPlaybackPlan,
  type Media3AutoplayQueueUnderSeedReason,
  type Media3AutoplayQueueRepairResult,
  type PodcastPlaybackPlan,
} from "./podcastPlaybackPlan";
import {
  resolvePodcastPlaybackSource,
  resolvePodcastPlaybackSourceMap,
} from "./podcastPlaybackSourceResolver";
import {
  createPodcastResumeDurationProbe,
  isPodcastResumePositionAtEnd,
} from "./podcastResumePosition";
import { RecentPodcastPcm } from "./recentPodcastPcm";
import {
  getContiguousMedia3LedgerAckSeq,
  getMedia3LedgerEventEpisodeId,
  getMedia3LedgerEventPositionSeconds,
  getMedia3LedgerSeq,
  getMedia3StatusEpisodeId,
  isActionableMedia3LedgerEvent,
} from "./media3Ledger";

const RESUME_PROBE_SOFT_CHECK_MS = 4000;
const RESUME_PROBE_HARD_TIMEOUT_MS = 15000;
const INITIAL_PLAYBACK_HARD_TIMEOUT_MS = 15000;
// iOS can replace a failed cached item with a regular stream in the same player.
// Give that one replacement time to buffer without extending ordinary stalls.
const EXPO_CACHE_RECOVERY_GRACE_MS = 20_000;
const RESUME_POSITION_ADVANCE_THRESHOLD_SECONDS = 0.3;
const LOCK_SCREEN_OPTIONS = {
  showSeekBackward: true,
  showSeekForward: true,
};
const ENABLE_ANDROID_MEDIA3_PCM_TAP_CC = true;
const PODCAST_PITCH_CORRECTION_QUALITY = "medium";
const PODCAST_REPLAY_END_EPSILON_SECONDS = 3;
const MEDIA3_NATIVE_QUEUE_LOOKAHEAD_EPISODES = 10;
const MEDIA3_NATIVE_QUEUE_MAX_SEED_EPISODES =
  MEDIA3_NATIVE_QUEUE_LOOKAHEAD_EPISODES + 1;
// Keep two successors ready for system Next, even near the seeded queue tail.
const MEDIA3_QUEUE_MIN_SUCCESSORS = 2;
const MEDIA3_QUEUE_LOOKAHEAD_RETRY_MS = 30_000;
const MEDIA3_LEDGER_RECONCILE_INTERVAL_MS = 5000;
const MEDIA3_SEEK_CONFIRMATION_TOLERANCE_SECONDS = 2;

function normalizeMedia3PlaybackErrorCategory(
  value: unknown,
): PodcastPlaybackErrorCategory {
  return isPodcastPlaybackErrorCategory(value) ? value : "unknown";
}

type SessionSyncRequest = {
  episodeId: number | null;
  isPlaying: boolean;
  options: SessionSyncOptions;
  position: number;
  reason: ListeningSnapshotReason;
  sessionId: PodcastSessionIdentity;
  sessionToken: string | null;
};

type SessionSyncOptions = {
  durationSeconds?: number;
  episodeId?: number | null;
  isFinished?: boolean;
  syncPosition?: boolean;
};

type PlayEpisodeOptions = {
  allowProxyDirectFallback?: boolean;
  bypassProxy?: boolean;
  preferLocalDownloadProgress?: boolean;
  preservePlaybackErrorUntilSuccess?: boolean;
};

type ExpoPlaybackProbeTimer = {
  hardTimer: ReturnType<typeof setTimeout> | null;
  cacheRecovery: "none" | "observed" | "grace";
};

type InitialPlaybackProbe = ExpoPlaybackProbeTimer & {
  episode: PodcastEpisode;
  allowProxyDirectFallback: boolean;
  isProxyUri: boolean;
  listeningMode: ListeningMode;
  playbackContext?: PodcastPlaybackContext;
  playbackGeneration: number;
  startPosition: number;
  uri: string;
};

type InitialPlaybackProbeInput = Omit<
  InitialPlaybackProbe,
  keyof ExpoPlaybackProbeTimer
>;

function getInitialPlaybackQueueEpisodes(context: PodcastPlaybackContext) {
  if (context.mode !== "playlist" && context.mode !== "channel") return [];
  return context.queue ?? [];
}

function getPlaybackChannelTitle(context: PodcastPlaybackContext) {
  if (context.mode !== "channel") return undefined;
  return (
    cleanMetadataText(context.feedTitle) ||
    cleanMetadataText(context.sourceName)
  );
}

// Completion includes a matching EOF progress fact. Only a later explicit
// replay supersedes it, both when choosing a cursor and when acknowledging it.
function latestNativePodcastFact(snapshot: NativePodcastProgressSnapshot) {
  const { completion, progress } = snapshot;
  for (const fact of [completion, progress]) {
    if (
      fact &&
      (fact.syncScopeId !== snapshot.syncScopeId ||
        fact.episodeId !== snapshot.episodeId)
    )
      return null;
  }
  if (
    completion &&
    (!progress?.startedFromFinished ||
      completion.snapshotSeq >= progress.snapshotSeq)
  )
    return completion;
  return progress;
}

class AudioService {
  private player: AudioPlayer | null = null;
  private playbackSubscription: { remove: () => void } | null = null;
  private isLoaded = false;
  private _statusUpdateInterval: NodeJS.Timeout | null = null;

  // Session Tracking
  private sessionId: PodcastSessionIdentity | null = null;
  private sessionToken: string | null = null;
  private sessionEpisodeId: number | null = null;
  private sessionSeq = 0;
  private nativeActivityTracking = false;
  private lastApiSyncTimestamp = 0; // For throttling API calls
  private iosPositionWriter?: ReturnType<
    typeof captureMobilePodcastPositionWriter
  >;
  private lastLocalSaveTimestamp = 0; // For throttling local storage writes
  private deviceId: string | null = null;
  private playbackIntent: boolean | null = null;
  private pendingInitialPlayback = false;
  private pendingCompletedDownloadResume: {
    autoplay: boolean;
    cancel: () => void;
  } | null = null;
  private playerGeneration = 0;
  private audioCommandId = 0;
  private pendingSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private queuedSessionSync: SessionSyncRequest | null = null;
  private syncSessionInFlight: Promise<void> | null = null;
  private resumeProbe:
    | (ExpoPlaybackProbeTimer & {
        commandId: number;
        player: AudioPlayer;
        initialPosition: number;
        sawAdvancement: boolean;
        sawBuffering: boolean;
        softTimer: ReturnType<typeof setTimeout> | null;
      })
    | null = null;
  private media3ResumeProbe: {
    playbackGeneration: number;
    session: Media3AudioSession;
    initialPosition: number;
    sawAdvancement: boolean;
    sawBuffering: boolean;
    softTimer: ReturnType<typeof setTimeout> | null;
    hardTimer: ReturnType<typeof setTimeout> | null;
  } | null = null;
  private initialPlaybackProbe: InitialPlaybackProbe | null = null;
  private currentLocalAudioUri: string | null = null;
  private currentPlaybackAudioUri: string | null = null;
  private currentPlaybackScopeId: string | null = null;
  private hasMarkedCurrentEpisodeFinished = false;
  private media3PlaybackDurationSeconds = 0;
  private media3PlaybackGeneration = 0;
  private media3PlaybackPositionSeconds = 0;
  private media3PendingSeek: {
    episodeId: number | null;
    playbackGeneration: number;
    targetSeconds: number;
  } | null = null;
  private media3StatusUpdateSequence = 0;
  private downloadedPlaybackSample: {
    episodeId: number;
    positionSeconds: number;
    sequence: number;
    sampledAt: number;
  } | null = null;
  private media3PlaybackSession: Media3AudioSession | null = null;
  private readonly recentPcm = new RecentPodcastPcm();
  private media3PlaybackSyncScopeId: string | null = null;
  private media3NativeQueueEpisodesById = new Map<number, PodcastEpisode>();
  private media3NativeQueueEpisodeIds: number[] = [];
  private media3QueueLookaheadInFlight: Promise<void> | null = null;
  private media3QueueLookaheadAttempt: {
    generation: number;
    tailEpisodeId: number;
    retryAfter: number;
  } | null = null;
  private media3PlaybackSourceGeneration: number | null = null;
  private media3LedgerReconciliationInFlight: Promise<void> | null = null;
  private media3NativeProgressReconciliationInFlight: Promise<void> | null =
    null;
  private media3NativeProgressReconciliationQueued = false;
  private processedMedia3CompletionKeys = new Set<string>();
  private lastMedia3LedgerReconcileAtMs = 0;
  private media3TapLiveCaptionControls: Media3AudioSession | null = null;
  private media3TapLiveCaptionPlayer: AudioPlayer | null = null;
  private media3TapLiveCaptionPositionSeconds: number | null = null;
  private playbackHandle: PodcastPlaybackHandle | null = null;
  private invitationAudio: MobileActiveAudio | null = null;
  private learningAttempt: ReturnType<
    typeof mobileUsageActivity.beginAttempt
  > | null = null;
  private playbackContext: PodcastPlaybackContext = { mode: "single" };
  private lockScreenControlsUnavailable = false;
  private appStateSubscription: { remove: () => void } | null = null;
  private settingsStoreUnsubscribe: (() => void) | null = null;
  private audioOwnershipLease: MobileAudioOwnershipLease | null = null;

  async init() {
    try {
      await setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
        shouldPlayInBackground: true,
        interruptionMode: "doNotMix",
        interruptionModeAndroid: "doNotMix",
        shouldRouteThroughEarpiece: false,
      });
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.audio_service.initialize",
        severity: "warning",
      });
    }

    if (!this.appStateSubscription) {
      this.appStateSubscription = AppState.addEventListener(
        "change",
        (nextAppState) => {
          if (nextAppState === "active") {
            void this.checkpoint();
          }
        },
      );
    }

    if (!this.settingsStoreUnsubscribe) {
      this.settingsStoreUnsubscribe = useSettingsStore.subscribe(
        (state, previousState) => {
          if (state.podcastSpeed === previousState.podcastSpeed) {
            return;
          }
          this.syncPlaybackRateFromSettings(state.podcastSpeed);
        },
      );
      this.syncPlaybackRateFromSettings(
        useSettingsStore.getState().podcastSpeed,
      );
    }
  }

  captureDownloadedPlaybackForLocaleReload() {
    const sample = this.downloadedPlaybackSample;
    const scope = authService.getSessionScope();
    const scopeId = this.currentPlaybackScopeId;
    const store = usePodcastStore.getState();
    if (
      !scope ||
      !scopeId ||
      !sample ||
      sample.sequence !== this.media3StatusUpdateSequence ||
      Date.now() - sample.sampledAt > 2_000 ||
      !this.audioOwnershipLease?.isCurrent() ||
      !this.media3PlaybackSession ||
      this.playerGeneration !== this.media3PlaybackGeneration ||
      this.media3PendingSeek ||
      this.playbackIntent === false ||
      !store.isPlaying ||
      store.currentEpisode?.id !== sample.episodeId ||
      !this.currentLocalAudioUri ||
      getScopedPodcastDownload(
        useDownloadStore.getState().downloads,
        sample.episodeId,
        scopeId,
      )?.localPath !== this.currentLocalAudioUri
    ) {
      return null;
    }
    return {
      scope,
      scopeId,
      episodeId: sample.episodeId,
      positionSeconds: sample.positionSeconds,
    };
  }

  isLiveCaptionSamplingAvailable(audioUri?: string | null) {
    if (Platform.OS === "android") {
      const androidAudioUri =
        this.currentLocalAudioUri || this.currentPlaybackAudioUri || audioUri;
      // Eligibility is not player readiness. Home Resume paints before loading
      // finishes; the caption controller defers sampling until playback starts.
      // startLiveCaptionSampleStream still guards the actual player attachment.
      return Boolean(
        (this.media3PlaybackSession || ENABLE_ANDROID_MEDIA3_PCM_TAP_CC) &&
        androidAudioUri &&
        isMedia3AudioAvailable(),
      );
    }
    return Boolean(
      this.player && this.isLoaded && this.player.isAudioSamplingSupported,
    );
  }

  private async resolvePlaybackContextForEpisode(
    episode: PodcastEpisode,
    listeningMode: ListeningMode,
    playbackContext?: PodcastPlaybackContext,
  ): Promise<PodcastPlaybackContext> {
    if (playbackContext || listeningMode !== "normal") {
      return playbackContext ?? { mode: "single" };
    }

    return { mode: "single" };
  }

  private toSessionPlaybackContext(context: PodcastPlaybackContext) {
    if (context.mode === "playlist") {
      return {
        mode: "playlist" as const,
        playlistId: context.playlistId,
        playlistName: context.playlistName,
        orderMode: context.orderMode,
        sourceOrder: context.sourceOrder,
        sourceName: context.sourceName,
      };
    }
    if (context.mode === "channel") {
      return {
        mode: "channel" as const,
        feedId: context.feedId,
        feedTitle: context.feedTitle,
        orderMode: context.orderMode,
        sourceOrder: context.sourceOrder,
        sourceName: context.sourceName,
      };
    }
    return context;
  }

  observePlayback(episodeId: number) {
    const state = usePodcastStore.getState();
    const player = this.player;
    const media3 = this.media3PlaybackSession;
    return {
      ready:
        state.currentEpisode?.id === episodeId &&
        this.isLoaded &&
        !state.playbackError,
      playing: media3
        ? state.isPlaying
        : (player?.currentStatus?.playing ?? false),
      position: this.getActivePlaybackPositionSeconds(),
      duration: media3
        ? this.media3PlaybackDurationSeconds
        : player
          ? this.getPlayerDurationSeconds(player)
          : 0,
      speed: player?.playbackRate ?? state.playbackRate,
    };
  }

  async snapshotRecentAudio(
    seconds: 15 | 30,
  ): Promise<RecentPodcastAudioWindow | null> {
    if (!this.isLoaded || this.media3PendingSeek) return null;
    const generation = this.playerGeneration;
    const playbackRate = this.getPreferredPlaybackRate();
    if (this.media3PlaybackSession) {
      const session = this.media3PlaybackSession;
      const position = this.media3PlaybackPositionSeconds;
      const window = this.recentPcm.snapshot(seconds, position);
      if (!window) return null;
      const same = () =>
        this.media3PlaybackSession === session &&
        this.playerGeneration === generation;
      // The recognition window fixes the click-time interval. Native replay
      // crops its own decoded history at these same boundaries, not a later head.
      const replayAudio =
        seconds === 15
          ? await session
              .snapshotRecentReplayAudio?.({
                startSeconds: window.mediaStartSeconds,
                endSeconds: window.mediaEndSeconds,
                sourceGeneration: window.sourceGeneration,
                tapGeneration: window.tapGeneration,
              })
              .catch(() => null)
          : null;
      if (!same()) return null;
      return {
        ...window,
        ...(replayAudio ? { replayAudio } : {}),
        captureStage: "pre_speed",
        playbackRate,
        isCurrent: () => same() && window.isCurrent(),
        isSameSource: () =>
          same() && (window.isSameSource?.() ?? window.isCurrent()),
      };
    }
    const player = this.player;
    if (
      !player ||
      typeof player.snapshotRecentAudio !== "function" ||
      player.recentAudioEpoch < 0 ||
      this.media3TapLiveCaptionControls
    ) {
      throw new Error("capture_unavailable");
    }
    const window = await player.snapshotRecentAudio(seconds);
    if (!window || this.player !== player) return null;
    const same = () =>
      this.player === player && this.playerGeneration === generation;
    return {
      pcmBase64: window.pcmBase64,
      mediaStartSeconds: window.mediaStartSeconds,
      mediaEndSeconds: window.mediaEndSeconds,
      ...(window.replayAudio ? { replayAudio: window.replayAudio } : {}),
      captureStage: "pre_speed",
      playbackRate,
      isCurrent: () => same() && player.recentAudioEpoch === window.epoch,
      isSameSource: same,
    };
  }

  async startLiveCaptionSampleStream(
    listener: (sample: MobileLiveCaptionAudioInput) => void,
    audioUri?: string | null,
    _captionLookaheadSeconds?: number,
  ): Promise<MobileLiveCaptionSampleSubscription | null> {
    if (
      Platform.OS === "android" &&
      this.media3PlaybackSession &&
      this.isLoaded
    ) {
      return this.startMedia3PlaybackLiveCaptionSampleStream(listener);
    }

    const player = this.player;
    if (!player || !this.isLoaded) {
      return null;
    }

    if (Platform.OS === "android") {
      const uri = this.currentLocalAudioUri || audioUri;
      if (ENABLE_ANDROID_MEDIA3_PCM_TAP_CC && uri) {
        return this.startMedia3TapLiveCaptionSampleStream(
          listener,
          uri,
          player,
        );
      }
      return null;
    }

    if (!player.isAudioSamplingSupported) {
      return null;
    }

    try {
      player.setAudioSamplingEnabled(true);
      const subscription = player.addListener("audioSampleUpdate", listener);
      let removed = false;
      return {
        remove: () => {
          if (removed) return;
          removed = true;
          subscription.remove();
          player.setAudioSamplingEnabled(false);
        },
      };
    } catch (error) {
      try {
        player.setAudioSamplingEnabled(false);
      } catch {
        // Ignore cleanup failures after sampling setup errors.
      }
      reportMobileActionFailure(error, {
        operation: "podcast.live_captions.audio_sampling.start",
        severity: "warning",
      });
      return null;
    }
  }

  private async startMedia3TapLiveCaptionSampleStream(
    listener: (sample: MobileLiveCaptionAudioInput) => void,
    uri: string,
    player: AudioPlayer,
  ): Promise<MobileLiveCaptionSampleSubscription | null> {
    const runtimeCurrent = authService.captureRuntimeGuard();
    const cacheOwnerScope = authService.getSessionScope();
    const localIdentityCurrent = authService.captureLocalAdmissionGuard();
    if (!isMedia3AudioAvailable()) {
      return null;
    }

    const store = usePodcastStore.getState();
    const wasPlaying = store.isPlaying;
    const startPositionSeconds = this.getPlayerPositionSeconds(player);
    const lease = this.audioOwnershipLease;
    const expoHandle = this.playbackHandle;
    const ownsPlayer = () =>
      localIdentityCurrent() &&
      player === this.player &&
      lease?.isCurrent() === true;
    const restoreInvitationMeasurement = () => {
      if (
        ownsPlayer() &&
        !this.media3TapLiveCaptionControls &&
        expoHandle &&
        this.playbackHandle === expoHandle
      ) {
        this.observeInvitationAudio(expoHandle, ownsPlayer);
      }
    };
    if (ownsPlayer()) {
      this.invitationAudio?.dispose();
      this.invitationAudio = null;
    }
    let tapMeasurement: MobileActiveAudio | null = null;
    await this.media3TapLiveCaptionControls?.remove();
    if (!runtimeCurrent()) return null;
    this.media3TapLiveCaptionControls = null;
    this.media3TapLiveCaptionPlayer = player;
    this.media3TapLiveCaptionPositionSeconds = startPositionSeconds;

    try {
      player.pause();
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.live_captions.playback.pause",
        severity: "warning",
      });
    }
    store.setIsPlaying(wasPlaying);
    store.setBuffering(false);

    const tapSession = await startMedia3Audio(
      {
        cacheOwnerScope,
        isPlaying: wasPlaying,
        playbackRate: normalizePlaybackRate(store.playbackRate),
        startPositionSeconds,
        uri,
      },
      {
        onStatus: (status) =>
          tapMeasurement?.status(
            status.isLoaded && status.playing && !status.isBuffering,
            !status.isLoaded || status.playing || status.isBuffering,
          ),
        onChunk: (chunk) => {
          const chunkPositionSeconds = Math.max(0, chunk.mediaEndTime);
          this.media3TapLiveCaptionPositionSeconds = chunkPositionSeconds;
          const currentStore = usePodcastStore.getState();
          const nextPositionMillis = chunkPositionSeconds * 1000;
          const nextDurationMillis =
            currentStore.duration > 1
              ? currentStore.duration
              : Math.max(nextPositionMillis, 1);
          currentStore.setProgress(
            Math.min(nextPositionMillis, nextDurationMillis),
            nextDurationMillis,
          );
          listener({
            channelCount: 1,
            mediaEndTime: chunk.mediaEndTime,
            mediaStartTime: chunk.mediaStartTime,
            pcm16Base64: chunk.pcm16Base64,
            sampleRate: 16000,
          });
        },
        onEvent: (event) => {
          if (this.isMedia3CacheProbeEvent(event.type)) {
            return;
          }
          if (
            event.type === "tap_worker_error" ||
            event.type === "player_error"
          ) {
            reportMobileActionFailure(
              { code: event.category || event.type },
              { operation: "podcast.media3_pcm_tap" },
            );
          }
        },
      },
    );

    if (!runtimeCurrent()) {
      await tapSession?.remove();
      return null;
    }
    if (!tapSession) {
      this.clearMedia3TapLiveCaptionState(tapSession);
      restoreInvitationMeasurement();
      if (wasPlaying) {
        try {
          player.play();
        } catch (error) {
          reportMobileActionFailure(error, {
            operation: "podcast.live_captions.playback.restore",
            severity: "warning",
          });
        }
      }
      return null;
    }

    this.media3TapLiveCaptionControls = tapSession;
    if (ownsPlayer()) {
      tapMeasurement = observeMobileActualAudio(
        () => tapSession.getActualPlayingSnapshot(),
        () => ownsPlayer() && this.media3TapLiveCaptionControls === tapSession,
        "podcast",
      );
      this.invitationAudio = tapMeasurement;
    }
    let removed = false;
    return {
      pause: () => {
        if (!runtimeCurrent()) return;
        tapSession.pause();
        usePodcastStore.getState().setIsPlaying(false);
        usePodcastStore.getState().setBuffering(false);
      },
      remove: async () => {
        if (removed) return;
        tapMeasurement?.dispose();
        if (this.invitationAudio === tapMeasurement)
          this.invitationAudio = null;
        removed = true;
        const restorePositionSeconds = this.media3TapLiveCaptionPositionSeconds;
        const shouldResumeExpoPlayer = usePodcastStore.getState().isPlaying;
        await tapSession.remove();
        if (!runtimeCurrent()) return;
        this.clearMedia3TapLiveCaptionState(tapSession);
        restoreInvitationMeasurement();
        this.restoreExpoPlaybackAfterMedia3Tap(
          player,
          restorePositionSeconds,
          shouldResumeExpoPlayer,
        );
      },
      resume: () => {
        if (!runtimeCurrent()) return;
        tapSession.resume();
        usePodcastStore.getState().setIsPlaying(true);
        usePodcastStore.getState().setBuffering(false);
      },
      seek: (seconds) => {
        if (!runtimeCurrent()) return;
        const safeSeconds = Math.max(0, seconds);
        this.media3TapLiveCaptionPositionSeconds = safeSeconds;
        tapSession.seek(safeSeconds);
        const currentStore = usePodcastStore.getState();
        currentStore.setProgress(
          safeSeconds * 1000,
          Math.max(currentStore.duration, safeSeconds * 1000, 1),
        );
      },
      setPlaybackRate: (rate) => {
        if (!runtimeCurrent()) return;
        tapSession.setPlaybackRate(normalizePlaybackRate(rate));
      },
    };
  }

  private async startMedia3PlaybackLiveCaptionSampleStream(
    listener: (sample: MobileLiveCaptionAudioInput) => void,
  ): Promise<MobileLiveCaptionSampleSubscription | null> {
    const media3Session = this.media3PlaybackSession;
    if (!media3Session || !isMedia3AudioAvailable()) {
      return null;
    }

    const tapSubscription = await startMedia3PcmTap(
      (chunk) => {
        listener({
          channelCount: 1,
          mediaEndTime: chunk.mediaEndTime,
          mediaStartTime: chunk.mediaStartTime,
          pcm16Base64: chunk.pcm16Base64,
          sampleRate: 16000,
        });
      },
      { keepPcmEnabled: true },
    );

    if (tapSubscription) {
      return {
        pause: () => tapSubscription.pause?.(),
        remove: () => tapSubscription.remove(),
        resume: () => tapSubscription.resume?.(),
        seek: (seconds) => {
          const safeSeconds = Math.max(0, seconds);
          this.recentPcm.reset();
          this.media3PlaybackPositionSeconds = safeSeconds;
          tapSubscription.seek?.(safeSeconds);
        },
        setPlaybackRate: (rate) => {
          tapSubscription.setPlaybackRate?.(normalizePlaybackRate(rate));
        },
      };
    }
    return null;
  }

  private clearMedia3TapLiveCaptionState(controls: Media3AudioSession | null) {
    if (controls && this.media3TapLiveCaptionControls !== controls) {
      return;
    }
    this.media3TapLiveCaptionControls = null;
    this.media3TapLiveCaptionPlayer = null;
    this.media3TapLiveCaptionPositionSeconds = null;
  }

  private restoreExpoPlaybackAfterMedia3Tap(
    player: AudioPlayer,
    positionSeconds: number | null,
    shouldPlay: boolean,
  ) {
    this.runDeferredAudioCommand(async () => {
      if (player !== this.player || !this.isLoaded) return;
      if (
        typeof positionSeconds === "number" &&
        Number.isFinite(positionSeconds)
      ) {
        await player.seekTo(Math.max(0, positionSeconds));
      }
      if (shouldPlay) {
        this.pendingInitialPlayback = true;
        this.playbackIntent = true;
        usePodcastStore.getState().setBuffering(true);
        usePodcastStore.getState().setIsPlaying(false);
        player.play();
        this.startResumeProbe(++this.audioCommandId, player);
      } else {
        usePodcastStore.getState().setIsPlaying(false);
        usePodcastStore.getState().setBuffering(false);
      }
    });
  }

  private hasRetainedPlayer() {
    return Boolean(
      this.player ||
      this.media3PlaybackSession ||
      this.pendingCompletedDownloadResume,
    );
  }

  async playEpisode(
    requestedEpisode: PodcastEpisode,
    startPosition?: number,
    listeningMode: ListeningMode = "normal",
    playbackContext?: PodcastPlaybackContext,
    options: PlayEpisodeOptions = {},
  ) {
    let episode = requestedEpisode;
    const playbackRuntimeCurrent = authService.captureRuntimeGuard();
    const cacheOwnerScope = authService.getSessionScope();
    const store = usePodcastStore.getState();
    const playbackRate = this.getPreferredPlaybackRate();
    let savedPosition = Number(
      episode.position_seconds ?? (episode as any).current_position ?? 0,
    );
    let savedDuration = Number(episode.duration_seconds ?? 0);
    const hasExplicitStartPosition =
      typeof startPosition === "number" && Number.isFinite(startPosition);
    const shouldReplayFinishedFromBeginning =
      this.shouldReplayFinishedEpisodeFromSavedPosition(episode);
    let resolvedStartPosition = hasExplicitStartPosition
      ? Math.max(0, startPosition)
      : shouldReplayFinishedFromBeginning
        ? 0
        : Math.max(0, Number.isFinite(savedPosition) ? savedPosition : 0);

    // A retained player owns the live clock. Do not restart an active or
    // partially replayed episode based on the saved episode metadata.
    if (
      store.currentEpisode?.id === episode.id &&
      this.hasRetainedPlayer() &&
      !hasExplicitStartPosition
    ) {
      if (playbackContext) {
        this.playbackContext = playbackContext;
        publishPodcastPlaybackContextSnapshot(playbackContext);
      }
      if (
        buildPodcastMetadataFingerprint(episode) !==
        buildPodcastMetadataFingerprint(store.currentEpisode)
      ) {
        store.setEpisode(episode);
        this.updateEpisodeMetadata(episode);
      }
      if (!store.isPlaying) {
        void this.resume();
      }
      return;
    }

    const playbackGeneration = ++this.playerGeneration;
    ++this.audioCommandId;
    this.cancelCompletedDownloadResume();
    this.clearPendingSessionSync();
    this.clearResumeProbe();
    this.clearMedia3ResumeProbe();
    this.clearInitialPlaybackProbe();
    this.currentPlaybackScopeId = null;
    this.hasMarkedCurrentEpisodeFinished = false;
    this.sessionEpisodeId = null;
    this.processedMedia3CompletionKeys.clear();
    this.media3PlaybackSyncScopeId = null;
    store.setRate(playbackRate);

    // Publish the episode and its timing together so subscribers can never
    // render the new episode with progress left over from the previous one.
    const initialDurationMillis = getDurationMillis(episode.duration_seconds);
    const initialPositionMillis = resolvedStartPosition * 1000;
    store.setEpisodeProgress(
      episode,
      initialDurationMillis > 0
        ? Math.min(initialPositionMillis, initialDurationMillis)
        : 0,
      initialDurationMillis > 0 ? initialDurationMillis : 1,
    );
    if (!options.preservePlaybackErrorUntilSuccess) {
      store.setPlaybackError(null);
    }
    store.setBuffering(true);
    store.setIsPlaying(false);
    this.pendingInitialPlayback = true;
    this.playbackIntent = null;

    const channelSelection =
      Platform.OS === "android" &&
      listeningMode === "normal" &&
      playbackContext?.mode === "channel" &&
      playbackContext.feedId > 0 &&
      !playbackContext.queue?.length;
    if (this.player || this.media3PlaybackSession) {
      await this.unload(undefined, { deferProgress: channelSelection });
    }
    if (
      !playbackRuntimeCurrent() ||
      playbackGeneration !== this.playerGeneration
    )
      return;

    const ownershipLease = await mobileAudioOwnership.claim({
      kind: "podcast-normal",
      ownerId: "podcast-normal",
      pause: () => this.pause(),
      beforeRetire: () => this.invitationAudio?.dispose(),
      stop: async () => {
        await this.unload();
        usePodcastStore.getState().reset();
      },
    });
    if (
      !ownershipLease.isCurrent() ||
      !playbackRuntimeCurrent() ||
      playbackGeneration !== this.playerGeneration
    ) {
      ownershipLease.release();
      return;
    }
    this.audioOwnershipLease = ownershipLease;
    const isCurrentPlayback = () =>
      playbackRuntimeCurrent() &&
      ownershipLease.isCurrent() &&
      playbackGeneration === this.playerGeneration;
    const resolveProxyPlaybackEnabled = () =>
      canUsePodcastAudioRelay(isCurrentPlayback);

    this.learningAttempt?.dispose();
    this.learningAttempt = mobileUsageActivity.beginAttempt(
      "podcast",
      authService.captureLocalAdmissionGuard(),
    );

    const initialPlaybackContext = await this.resolvePlaybackContextForEpisode(
      episode,
      listeningMode,
      playbackContext,
    );
    if (!isCurrentPlayback()) return;

    // Resolve sources and queue metadata while navigation is in flight. Only
    // Expo Audio player creation needs to wait for React Native interactions;
    // Media3 starts in its Android service and must not be starved by a slow
    // player-route transition.
    this.pendingInitialPlayback = true;

    // Determine URI (Local vs Network)
    const downloadState = useDownloadStore.getState();
    const downloadScope = await getActiveMobilePersistenceScope();
    if (!isCurrentPlayback()) return;
    this.currentPlaybackScopeId = downloadScope.scopeId;
    const proxyPlaybackUriMap = new Map<number, string>();
    const playbackSource = await resolvePodcastPlaybackSource({
      downloadScopeId: downloadScope.scopeId,
      downloads: downloadState.downloads,
      episode,
      proxyPlaybackEnabled: options.bypassProxy
        ? false
        : resolveProxyPlaybackEnabled,
      proxyPlaybackUriMap,
      proxyPrefetchEpisodes: [
        episode,
        ...getInitialPlaybackQueueEpisodes(initialPlaybackContext),
      ],
    }).catch((error) => {
      if (isCurrentPlayback()) {
        reportMobileActionFailure(error, {
          operation: "podcast.audio.source.resolve",
        });
        this.pendingInitialPlayback = false;
        this.playbackIntent = null;
        store.setBuffering(false);
        store.setIsPlaying(false);
        const insecure = isInsecurePodcastAudioError(error);
        store.setPlaybackError({
          category: insecure ? "insecure_audio_source" : "source",
          recoverable: !insecure,
          positionMillis: resolvedStartPosition * 1000,
        });
      }
      return null;
    });
    if (!playbackSource || !isCurrentPlayback()) return;
    const { kind: playbackUriKind, localAudioUri, uri } = playbackSource;

    // Guard against null/undefined URI
    if (!uri) {
      reportMobileActionFailure(
        { code: "audio_source_missing" },
        { operation: "podcast.audio.source.resolve" },
      );
      this.pendingInitialPlayback = false;
      this.playbackIntent = null;
      store.setBuffering(false);
      store.setIsPlaying(false);
      store.setPlaybackError({
        category: "source",
        recoverable: true,
        positionMillis: resolvedStartPosition * 1000,
      });
      return;
    }

    const useMedia3 = this.shouldUseMedia3PodcastBackend();
    const startWithLocalDownload = Boolean(
      (useMedia3 || Platform.OS === "ios") &&
      localAudioUri &&
      options.preferLocalDownloadProgress &&
      !hasExplicitStartPosition,
    );
    if (
      startWithLocalDownload ||
      (useMedia3 && channelSelection && !hasExplicitStartPosition)
    ) {
      let withProgress: PodcastEpisode | null = null;
      if (useMedia3) {
        withProgress = await this.readMedia3ResumeEpisode(episode);
      } else if (
        cacheOwnerScope &&
        downloadScope.accountId &&
        downloadScope.backendBaseUrl
      ) {
        try {
          if (
            createCacheScope(
              downloadScope.backendBaseUrl,
              downloadScope.accountId,
            ) === cacheOwnerScope
          ) {
            withProgress = await readIosPodcastDownloadResumeEpisode(
              episode,
              cacheOwnerScope,
            );
          }
        } catch (error) {
          reportMobileActionFailure(error, {
            operation: "podcast.position.download_resume",
            severity: "warning",
          });
        }
      }
      if (!isCurrentPlayback()) return;
      if (withProgress) {
        episode = withProgress;
        savedPosition = Number(episode.position_seconds ?? 0);
        savedDuration = Number(episode.duration_seconds ?? 0);
        resolvedStartPosition =
          this.shouldReplayFinishedEpisodeFromSavedPosition(episode)
            ? 0
            : (episode.position_seconds ?? 0);
        const durationMillis = getDurationMillis(episode.duration_seconds);
        store.setEpisodeProgress(
          episode,
          durationMillis > 0
            ? Math.min(resolvedStartPosition * 1000, durationMillis)
            : 0,
          durationMillis > 0 ? durationMillis : 1,
        );
      }
    }

    const completedDownloadResumePosition =
      localAudioUri &&
      episode.is_finished &&
      !hasExplicitStartPosition &&
      Number.isFinite(savedPosition) &&
      savedPosition > 0
        ? savedPosition
        : undefined;

    const fetchCurrentList = (limit: number) => {
      if (!isCurrentPlayback()) {
        return Promise.reject(new Error("playback_request_retired"));
      }
      return podcastApi.session.getCurrentList(limit);
    };
    const directChannelStart = channelSelection && playbackUriKind === "direct";
    // A feed selection already supplies the source and filter. Let Media3's
    // post-start repair fill just the successors, not replace that context
    // with the server's previous source. Expo can use the channel as-is.
    const discoverCurrentList =
      listeningMode === "normal" &&
      !directChannelStart &&
      !(Platform.OS === "ios" && startWithLocalDownload);
    const preparePlaybackPlan = async (
      forMedia3: boolean,
    ): Promise<Media3AutoplayQueueRepairResult | null> => {
      const playbackPlan = await buildPodcastPlaybackPlan({
        currentEpisode: episode,
        currentUri: uri,
        desiredLookahead: MEDIA3_NATIVE_QUEUE_LOOKAHEAD_EPISODES,
        fetchCurrentList: discoverCurrentList
          ? (limit) => loadPodcastCurrentListWithRetry(fetchCurrentList, limit)
          : undefined,
        initialContext: initialPlaybackContext,
        resolveEpisodeUri: (queuedEpisode) =>
          isCurrentPlayback()
            ? this.resolveQueuedPodcastPlaybackUri(
                queuedEpisode,
                downloadState,
                downloadScope.scopeId,
                isCurrentPlayback,
                proxyPlaybackUriMap,
              )
            : Promise.resolve(null),
        resolveEpisodeUris: (queuedEpisodes) =>
          isCurrentPlayback()
            ? resolvePodcastPlaybackSourceMap({
                downloadScopeId: downloadScope.scopeId,
                downloads: downloadState.downloads,
                // Keep the selected source (including a direct retry) for the current episode.
                episodes: queuedEpisodes.filter(
                  (item) => item.id !== episode.id,
                ),
                proxyPlaybackEnabled: resolveProxyPlaybackEnabled,
                proxyPlaybackUriMap,
              })
            : Promise.resolve(new Map<number, string>()),
      });
      if (!isCurrentPlayback()) return null;
      if (!forMedia3) return { playbackPlan };

      const repaired = await repairMedia3AutoplayPlaybackPlan({
        currentEpisode: episode,
        fetchCurrentList: (limit) =>
          loadPodcastCurrentListWithRetry(fetchCurrentList, limit),
        fetchCurrentListNext: (episodeId) =>
          isCurrentPlayback()
            ? podcastApi.session.getCurrentListNext(episodeId)
            : Promise.resolve(null),
        maxSeedItems: MEDIA3_NATIVE_QUEUE_MAX_SEED_EPISODES,
        onRepairError: (stage, error) => {
          if (!isCurrentPlayback()) return;
          reportMobileActionFailure(error, {
            operation:
              stage === "current_list"
                ? "podcast.media3_queue.current_list.repair"
                : "podcast.media3_queue.next_item.repair",
            severity: "warning",
          });
        },
        playbackPlan,
        resolveEpisodeUri: (candidateEpisode) =>
          isCurrentPlayback()
            ? this.resolveQueuedPodcastPlaybackUri(
                candidateEpisode,
                downloadState,
                downloadScope.scopeId,
                isCurrentPlayback,
              )
            : Promise.resolve(null),
      });
      return isCurrentPlayback() ? repaired : null;
    };

    // Direct feed taps need only the selected URI and cursor. Keep the
    // existing pre-seeding rules for explicit queues and retained files.
    const deferDownloadedQueue = Boolean(
      useMedia3 &&
      localAudioUri &&
      listeningMode === "normal" &&
      getInitialPlaybackQueueEpisodes(initialPlaybackContext).length === 0 &&
      (startWithLocalDownload ||
        !isPodcastPlaybackNearCompletion(resolvedStartPosition, savedDuration)),
    );
    const deferUpcomingQueue = directChannelStart || deferDownloadedQueue;
    const prepared = deferUpcomingQueue
      ? null
      : await preparePlaybackPlan(useMedia3);
    if (!isCurrentPlayback() || (!deferUpcomingQueue && !prepared)) return;
    const playbackPlan = prepared?.playbackPlan;
    this.playbackContext =
      playbackPlan?.playbackContext ?? initialPlaybackContext;
    publishPodcastPlaybackContextSnapshot(this.playbackContext);
    let playbackEpisode = withPodcastChannelTitle(
      episode,
      getPlaybackChannelTitle(this.playbackContext),
    );
    if (
      playbackEpisode !== episode &&
      usePodcastStore.getState().currentEpisode?.id === playbackEpisode.id
    ) {
      store.setEpisode(playbackEpisode);
    }

    // Reset Session State
    this.nativeActivityTracking = false;
    this.sessionId = null;
    this.sessionToken = null;
    this.sessionSeq = 0;
    this.lastApiSyncTimestamp = Date.now();

    if (useMedia3) {
      const nativeQueue = playbackPlan
        ? this.buildMedia3NativeQueueFromPlan(playbackPlan)
        : undefined;
      if (playbackPlan) {
        this.warnIfMedia3AutoplayQueueUnderSeeded(
          playbackPlan,
          nativeQueue,
          prepared?.underSeedReason,
        );
      }
      const directAudioUri =
        typeof episode.audio_url === "string" ? episode.audio_url.trim() : "";
      const initialFallbackUri =
        options.allowProxyDirectFallback !== false &&
        playbackUriKind === "proxy" &&
        directAudioUri.length > 0 &&
        directAudioUri !== uri
          ? directAudioUri
          : undefined;

      const startedMedia3 = await this.startMedia3PodcastPlayback({
        cacheOwnerScope,
        completedDownloadResumePosition,
        directChannelStart,
        playbackRuntimeCurrent,
        episode: playbackEpisode,
        initialFallbackUri,
        listeningMode,
        localAudioUri,
        nativeQueue,
        prepareUpcomingQueue: deferUpcomingQueue
          ? () => preparePlaybackPlan(true)
          : undefined,
        playbackGeneration,
        playbackRate,
        resolvedStartPosition,
        uri,
      });
      if (startedMedia3 || !isCurrentPlayback()) return;
    }

    if (deferDownloadedQueue) {
      // A failed native start must not leave Expo with an unprepared context.
      const fallback = await preparePlaybackPlan(false);
      if (!fallback || !isCurrentPlayback()) return;
      this.playbackContext = fallback.playbackPlan.playbackContext;
      publishPodcastPlaybackContextSnapshot(this.playbackContext);
      playbackEpisode = withPodcastChannelTitle(
        episode,
        getPlaybackChannelTitle(this.playbackContext),
      );
      const current = usePodcastStore.getState().currentEpisode;
      if (current?.id === episode.id) {
        const metadata = withPodcastChannelTitle(
          current,
          getPlaybackChannelTitle(this.playbackContext),
        );
        if (metadata !== current) store.setEpisode(metadata);
      }
    }

    await this.deferNativeAudioWork();
    if (!isCurrentPlayback()) return;

    try {
      const expoStartPosition = await this.startExpoAudioPodcastPlayback({
        cacheOwnerScope,
        completedDownloadResumePosition,
        episode: playbackEpisode,
        localAudioUri,
        playbackGeneration,
        playbackRate,
        remoteSourceKind:
          playbackUriKind === "local" ? undefined : playbackUriKind,
        resolvedStartPosition,
        uri,
      });
      if (expoStartPosition === null || !isCurrentPlayback()) return;

      this.startInitialPlaybackProbe({
        episode: playbackEpisode,
        allowProxyDirectFallback: options.allowProxyDirectFallback !== false,
        isProxyUri: playbackUriKind === "proxy",
        listeningMode,
        playbackContext: this.playbackContext,
        playbackGeneration,
        startPosition: expoStartPosition,
        uri,
      });

      const listening = this.startPodcastListeningSession({
        episode: playbackEpisode,
        listeningMode,
        playbackGeneration,
        resolvedStartPosition: expoStartPosition,
      });
      if (!directChannelStart) await listening;
    } catch (error) {
      const diagnostics = reportMobileActionFailure(error, {
        operation: "podcast.audio.load",
      });
      if (
        !playbackRuntimeCurrent() ||
        playbackGeneration !== this.playerGeneration
      )
        return;
      this.pendingInitialPlayback = false;
      this.playbackIntent = null;
      store.setBuffering(false);
      store.setIsPlaying(false);
      store.setPlaybackError({
        category: isInsecurePodcastAudioError(error)
          ? "insecure_audio_source"
          : diagnostics.category === "connection"
            ? "network_unavailable"
            : diagnostics.status
              ? "http_status"
              : "unknown",
        recoverable: !isInsecurePodcastAudioError(error),
        positionMillis: resolvedStartPosition * 1000,
      });
    }
  }

  private buildMedia3NativeQueueFromPlan(
    plan: PodcastPlaybackPlan,
  ): PodcastPlaybackQueueItem[] | undefined {
    const channelTitle = getPlaybackChannelTitle(plan.playbackContext);
    const queueItems = plan.items
      .slice(0, MEDIA3_NATIVE_QUEUE_MAX_SEED_EPISODES)
      .map((item) => ({
        episode: withPodcastChannelTitle(item.episode, channelTitle),
        uri: item.uri,
      }));
    return queueItems.length > 1 ? queueItems : undefined;
  }

  private warnIfMedia3AutoplayQueueUnderSeeded(
    playbackPlan: PodcastPlaybackPlan,
    nativeQueue?: PodcastPlaybackQueueItem[],
    underSeedReason?: Media3AutoplayQueueUnderSeedReason,
  ) {
    if (playbackPlan.sourceType === "single_fallback") return;
    const nativeQueueLength = nativeQueue?.length ?? 0;
    if (nativeQueueLength >= 3) return;

    reportMobileActionFailure(
      { code: underSeedReason || "queue_under_seeded" },
      {
        operation: "podcast.media3_queue.under_seeded",
        severity: "warning",
      },
    );
  }

  private async resolveQueuedPodcastPlaybackUri(
    episode: PodcastEpisode,
    downloadState: ReturnType<typeof useDownloadStore.getState>,
    downloadScopeId: string,
    isCurrent: () => boolean,
    proxyPlaybackUriMap: Map<number, string> = new Map(),
  ) {
    return (
      await resolvePodcastPlaybackSource({
        downloadScopeId,
        downloads: downloadState.downloads,
        episode,
        proxyPlaybackEnabled: () => canUsePodcastAudioRelay(isCurrent),
        proxyPlaybackUriMap,
      }).catch((error) => {
        if (isInsecurePodcastAudioError(error)) return { uri: null };
        throw error;
      })
    ).uri;
  }

  private prepareCompletedDownloadResume(positionSeconds?: number) {
    if (!positionSeconds) return undefined;
    const durationProbe = createPodcastResumeDurationProbe();
    const pending = { autoplay: true, cancel: durationProbe.cancel };
    this.pendingCompletedDownloadResume = pending;
    return {
      positionSeconds,
      durationProbe,
      shouldAutoplay: () => pending.autoplay,
      finish: () => {
        if (this.pendingCompletedDownloadResume === pending) {
          this.pendingCompletedDownloadResume = null;
        }
      },
    };
  }

  private cancelCompletedDownloadResume() {
    this.pendingCompletedDownloadResume?.cancel();
    this.pendingCompletedDownloadResume = null;
  }

  private async startExpoAudioPodcastPlayback({
    cacheOwnerScope,
    completedDownloadResumePosition,
    episode,
    localAudioUri,
    playbackGeneration,
    playbackRate,
    remoteSourceKind,
    resolvedStartPosition,
    uri,
  }: {
    cacheOwnerScope: string | null;
    completedDownloadResumePosition?: number;
    episode: PodcastEpisode;
    localAudioUri: string | null;
    playbackGeneration: number;
    playbackRate: number;
    remoteSourceKind?: "direct" | "proxy";
    resolvedStartPosition: number;
    uri: string;
  }): Promise<number | null> {
    let player: AudioPlayer | null = null;
    const backend = new ExpoAudioPodcastBackend(Platform.OS);
    const localIdentityCurrent = authService.captureLocalAdmissionGuard();
    const lease = this.audioOwnershipLease;
    const isCurrent = () =>
      playbackGeneration === this.playerGeneration &&
      localIdentityCurrent() &&
      lease?.isCurrent() === true;
    const completedDownloadResume = this.prepareCompletedDownloadResume(
      completedDownloadResumePosition,
    );

    try {
      const handle = await backend.start({
        cacheOwnerScope,
        completedDownloadResume,
        episode,
        isStartCurrent: isCurrent,
        remoteSourceKind,
        onAudioPlayerCreated: (createdPlayer) => {
          player = createdPlayer;
          this.player = createdPlayer;
          this.iosPositionWriter =
            Platform.OS === "ios"
              ? captureMobilePodcastPositionWriter(episode.id, "ios", () =>
                  this.getDeviceId(),
                )
              : undefined;
          this.isLoaded = true;
          this.currentLocalAudioUri = localAudioUri;
          this.currentPlaybackAudioUri = uri;
          this.playbackSubscription = null;
          this.setActiveLockScreenControls(createdPlayer, episode);
        },
        onBeforeRemove: (createdPlayer) => {
          this.clearLockScreenControls(createdPlayer);
        },
        onStatus: (status) => {
          if (!player || !isCurrent()) return;
          void this.onPlaybackStatusUpdate(status, player, playbackGeneration);
        },
        playbackRate,
        startPositionSeconds: resolvedStartPosition,
        uri,
      });

      if (!isCurrent()) {
        handle.remove();
        if (player && player === this.player) {
          this.player = null;
          this.isLoaded = false;
          this.currentLocalAudioUri = null;
          this.currentPlaybackAudioUri = null;
          this.currentPlaybackScopeId = null;
        }
        return null;
      }

      this.playbackHandle = handle;
      this.observeInvitationAudio(
        handle,
        () => localIdentityCurrent() && lease?.isCurrent() === true,
      );
      if (completedDownloadResume && !usePodcastStore.getState().isPlaying) {
        const durationMillis = getDurationMillis(handle.getDurationSeconds());
        usePodcastStore
          .getState()
          .setProgress(
            durationMillis > 0
              ? Math.min(handle.initialPositionSeconds * 1000, durationMillis)
              : 0,
            durationMillis || 1,
          );
      }
      return handle.initialPositionSeconds;
    } catch (error) {
      if (player && player === this.player) {
        this.player = null;
        this.isLoaded = false;
        this.currentLocalAudioUri = null;
        this.currentPlaybackAudioUri = null;
        this.currentPlaybackScopeId = null;
      }
      if (!isCurrent()) return null;
      throw error;
    } finally {
      completedDownloadResume?.finish();
    }
  }

  private async startMedia3PodcastPlayback({
    cacheOwnerScope = authService.getSessionScope(),
    completedDownloadResumePosition,
    directChannelStart,
    playbackRuntimeCurrent = authService.captureRuntimeGuard(),
    episode,
    initialFallbackUri,
    listeningMode,
    localAudioUri,
    nativeQueue,
    prepareUpcomingQueue,
    playbackGeneration,
    playbackRate,
    resolvedStartPosition,
    uri,
  }: {
    cacheOwnerScope?: string | null;
    completedDownloadResumePosition?: number;
    directChannelStart: boolean;
    playbackRuntimeCurrent?: () => boolean;
    episode: PodcastEpisode;
    initialFallbackUri?: string;
    listeningMode: ListeningMode;
    localAudioUri: string | null;
    nativeQueue?: PodcastPlaybackQueueItem[];
    prepareUpcomingQueue?: () => Promise<Media3AutoplayQueueRepairResult | null>;
    playbackGeneration: number;
    playbackRate: number;
    resolvedStartPosition: number;
    uri: string;
  }): Promise<boolean> {
    if (!isMedia3AudioAvailable()) {
      return false;
    }

    const initialQueueContext = this.playbackContext;
    const playbackLease = this.audioOwnershipLease;
    const localIdentityCurrent = authService.captureLocalAdmissionGuard();
    const isCurrent = () =>
      playbackRuntimeCurrent() &&
      playbackLease?.isCurrent() === true &&
      playbackGeneration === this.playerGeneration;
    const backend = new Media3PodcastBackend();
    const syncScopeId = await this.resolveActiveNativePodcastSyncScopeId();
    if (!isCurrent()) return false;
    if (!syncScopeId) {
      reportMobileActionFailure(
        { code: "native_sync_scope_missing" },
        {
          operation: "podcast.media3_playback.start",
          severity: "warning",
        },
      );
      return false;
    }
    const startedFromFinished = Boolean(episode.is_finished);
    const replayRunId = startedFromFinished ? Crypto.randomUUID?.() : undefined;
    if (startedFromFinished && (!replayRunId || !replayRunId.trim())) {
      reportMobileActionFailure(
        { code: "secure_replay_id_missing" },
        {
          operation: "podcast.media3_playback.replay",
          severity: "warning",
        },
      );
      return false;
    }
    let handle: PodcastPlaybackHandle | null;
    const media3NativeQueueEpisodes = nativeQueue?.length
      ? nativeQueue.map((item) => item.episode)
      : [episode];
    this.media3PlaybackGeneration = playbackGeneration;
    this.media3QueueLookaheadInFlight = null;
    this.media3QueueLookaheadAttempt = null;
    this.media3PlaybackSyncScopeId = syncScopeId;
    this.media3PlaybackPositionSeconds = resolvedStartPosition;
    this.media3PlaybackDurationSeconds = Math.max(
      0,
      Number(episode.duration_seconds || 0),
    );
    this.media3NativeQueueEpisodeIds = media3NativeQueueEpisodes.map(
      (queuedEpisode) => queuedEpisode.id,
    );
    this.media3NativeQueueEpisodesById = new Map(
      media3NativeQueueEpisodes.map((queuedEpisode) => [
        queuedEpisode.id,
        queuedEpisode,
      ]),
    );
    this.media3PlaybackSourceGeneration = null;
    this.lastMedia3LedgerReconcileAtMs = 0;
    this.nativeActivityTracking =
      listeningMode === "normal" &&
      hasMedia3LocalActivity() &&
      Boolean(getLocalDataRuntime()?.getAdmission());
    const completedDownloadResume = this.prepareCompletedDownloadResume(
      completedDownloadResumePosition,
    );
    try {
      handle = await backend.start({
        cacheOwnerScope,
        completedDownloadResume,
        localActivityTracking: this.nativeActivityTracking,
        episode,
        initialFallbackUri,
        isStartCurrent: isCurrent,
        onChunk: (chunk) => {
          if (playbackGeneration !== this.playerGeneration) return;
          this.recentPcm.push(chunk);
        },
        onEvent: (event) => {
          if (!isCurrent()) return;
          // A native queue transition can reuse the same session and player.
          if (event.type === "media_item_transition")
            this.recentPcm.invalidateSource();
          this.onMedia3PlaybackEvent(event, playbackGeneration);
          if (this.isMedia3CacheProbeEvent(event.type)) {
            return;
          }
          if (
            event.type === "tap_worker_error" ||
            event.type === "player_error"
          ) {
            reportMobileActionFailure(
              { code: event.category || event.type },
              { operation: "podcast.media3_playback" },
            );
            return;
          }
        },
        onStatus: (status) => {
          if (!isCurrent()) return;
          void this.onMedia3PlaybackStatusUpdate(
            status as unknown as Media3PcmPlaybackStatus,
            playbackGeneration,
          );
        },
        playbackRate,
        playbackGeneration,
        queue: nativeQueue,
        replayRunId,
        startPositionSeconds: resolvedStartPosition,
        startedFromFinished,
        syncScopeId,
        uri,
      });
    } catch (error) {
      this.clearPendingMedia3PlaybackStartup(playbackGeneration);
      reportMobileActionFailure(error, {
        operation: "podcast.media3_playback.start",
        severity: "warning",
      });
      return false;
    } finally {
      completedDownloadResume?.finish();
    }

    if (!handle) {
      this.clearPendingMedia3PlaybackStartup(playbackGeneration);
      reportMobileActionFailure(
        { code: "native_playback_handle_missing" },
        {
          operation: "podcast.media3_playback.start",
          severity: "warning",
        },
      );
      return false;
    }

    const session = handle.getMedia3Session?.();
    if (!session) {
      await handle.remove();
      this.clearPendingMedia3PlaybackStartup(playbackGeneration);
      return false;
    }

    if (!isCurrent()) {
      this.clearPendingMedia3PlaybackStartup(playbackGeneration);
      await handle.remove();
      return true;
    }

    this.playbackHandle = handle;
    this.observeInvitationAudio(
      handle,
      () => localIdentityCurrent() && playbackLease?.isCurrent() === true,
    );
    this.media3PlaybackSession = session;
    this.media3PendingSeek = null;
    this.media3StatusUpdateSequence += 1;
    this.media3PlaybackPositionSeconds = handle.initialPositionSeconds;
    const initialDuration = handle.getDurationSeconds();
    this.media3PlaybackDurationSeconds = completedDownloadResume
      ? initialDuration
      : Math.max(this.media3PlaybackDurationSeconds, initialDuration);
    if (completedDownloadResume) {
      const durationMillis = getDurationMillis(initialDuration);
      usePodcastStore
        .getState()
        .setProgress(
          durationMillis > 0
            ? Math.min(handle.initialPositionSeconds * 1000, durationMillis)
            : 0,
          durationMillis || 1,
        );
    }
    this.currentLocalAudioUri = localAudioUri;
    this.currentPlaybackAudioUri = uri;
    this.isLoaded = true;
    this.player = null;
    const latestEpisode = usePodcastStore.getState().currentEpisode;
    if (latestEpisode?.id === episode.id) {
      this.updateEpisodeMetadata(latestEpisode);
    }

    if (prepareUpcomingQueue) {
      const upcoming = this.prepareMedia3UpcomingQueue(
        prepareUpcomingQueue,
        initialQueueContext,
      );
      // A download may still need to discover the session's source. A feed
      // tap already knows it, so neither lookup nor upload gates startup.
      if (!directChannelStart) await upcoming;
      if (
        !isCurrent() ||
        playbackGeneration !== this.media3PlaybackGeneration ||
        session !== this.media3PlaybackSession ||
        usePodcastStore.getState().currentEpisode?.id !== episode.id
      ) {
        return true;
      }
    }

    const listening = this.startPodcastListeningSession({
      episode,
      listeningMode,
      playbackGeneration,
      resolvedStartPosition: handle.initialPositionSeconds,
    });
    if (!directChannelStart) await listening;

    return true;
  }

  private prepareMedia3UpcomingQueue(
    prepare: () => Promise<Media3AutoplayQueueRepairResult | null>,
    initialContext: PodcastPlaybackContext,
  ) {
    const handle = this.playbackHandle;
    const session = this.media3PlaybackSession;
    const generation = this.media3PlaybackGeneration;
    const lease = this.audioOwnershipLease;
    const runtimeCurrent = authService.captureRuntimeGuard();
    let context = initialContext;
    const isCurrent = () =>
      runtimeCurrent() &&
      lease?.isCurrent() === true &&
      handle === this.playbackHandle &&
      session === this.media3PlaybackSession &&
      generation === this.media3PlaybackGeneration &&
      context === this.playbackContext;

    // Occupy the existing lookahead lane before yielding. Status ticks and
    // natural completion must join this append rather than start another one.
    const work = (async () => {
      if (!isCurrent()) return;
      const prepared = await prepare();
      if (!prepared || !isCurrent()) return;
      const plan = prepared.playbackPlan;
      context = plan.playbackContext;
      this.playbackContext = context;
      publishPodcastPlaybackContextSnapshot(context);
      const current = usePodcastStore.getState().currentEpisode;
      if (current?.id === plan.currentEpisodeId) {
        const metadata = withPodcastChannelTitle(
          current,
          getPlaybackChannelTitle(context),
        );
        if (metadata !== current) {
          usePodcastStore.getState().setEpisode(metadata);
          this.updateEpisodeMetadata(metadata);
        }
      }
      const queue = this.buildMedia3NativeQueueFromPlan(plan);
      const appended = await this.appendPreparedMedia3QueueItems(
        queue ?? [],
        isCurrent,
      );
      if (!isCurrent()) return;
      if (appended) {
        this.warnIfMedia3AutoplayQueueUnderSeeded(
          plan,
          queue,
          prepared.underSeedReason,
        );
      }
      this.media3QueueLookaheadAttempt = {
        generation,
        tailEpisodeId: this.media3NativeQueueEpisodeIds.at(-1)!,
        retryAfter: Date.now() + MEDIA3_QUEUE_LOOKAHEAD_RETRY_MS,
      };
    })()
      .catch((error) => {
        if (!isCurrent()) return;
        reportMobileActionFailure(error, {
          operation: "podcast.media3_queue.prepare",
          severity: "warning",
        });
      })
      .finally(() => {
        if (this.media3QueueLookaheadInFlight === work) {
          this.media3QueueLookaheadInFlight = null;
        }
      });
    this.media3QueueLookaheadInFlight = work;
    return work;
  }

  private clearPendingMedia3PlaybackStartup(playbackGeneration: number) {
    if (
      this.media3PlaybackGeneration !== playbackGeneration ||
      this.media3PlaybackSession
    ) {
      return;
    }
    this.media3PlaybackSyncScopeId = null;
    this.media3PlaybackDurationSeconds = 0;
    this.media3PlaybackGeneration = 0;
    this.media3NativeQueueEpisodeIds = [];
    this.media3NativeQueueEpisodesById.clear();
    this.media3PlaybackPositionSeconds = 0;
    this.media3PlaybackSourceGeneration = null;
    this.lastMedia3LedgerReconcileAtMs = 0;
  }

  private async startPodcastListeningSession({
    episode,
    listeningMode,
    playbackGeneration,
    resolvedStartPosition,
  }: {
    episode: PodcastEpisode;
    listeningMode: ListeningMode;
    playbackGeneration: number;
    resolvedStartPosition: number;
  }) {
    const lease = this.audioOwnershipLease;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const isCurrent = () =>
      runtimeCurrent() &&
      lease?.isCurrent() &&
      playbackGeneration === this.playerGeneration &&
      usePodcastStore.getState().currentEpisode?.id === episode.id;
    try {
      const sessionPlaybackContext = this.toSessionPlaybackContext(
        this.playbackContext,
      );
      const res = await podcastApi.session.startV2(
        episode.id,
        listeningMode,
        sessionPlaybackContext,
        undefined,
        this.nativeActivityTracking ? "native" : "client",
      );
      if (!isCurrent()) return;
      if (res && res.session_id) {
        this.sessionId = res.session_id;
        this.sessionToken = res.session_token;
        this.sessionEpisodeId = episode.id;
        this.sessionSeq = 0;
        // Media3's clock is initialized to the actual start position and also
        // tracks seeks while startV2 is in flight. A rewind must win here.
        const initialSnapshotPosition = this.media3PlaybackSession
          ? this.media3PlaybackPositionSeconds
          : Math.max(
              this.getActivePlaybackPositionSeconds(),
              resolvedStartPosition,
            );
        await this.commitListeningSnapshot(
          "manual",
          initialSnapshotPosition,
          this.pendingInitialPlayback || usePodcastStore.getState().isPlaying,
          false,
        ).catch((snapshotError) => {
          reportMobileActionFailure(snapshotError, {
            operation: "podcast.session.initial_snapshot",
            severity: "warning",
          });
        });
        if (!isCurrent()) return;
        notifyContentProgressChanged({
          sourceType: "podcast",
          contentId: String(episode.id),
          status: "progress",
          origin: "mobile",
        });
      }
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.session.start",
        severity: "warning",
      });
    }
  }

  private shouldUseMedia3PodcastBackend() {
    return (
      resolvePodcastPlaybackBackendId({
        isMedia3Available: isMedia3AudioAvailable,
        platformOS: Platform.OS,
      }) === "media3"
    );
  }

  private async resolveActiveNativePodcastSyncScopeId() {
    const cached = getActiveNativePodcastSyncScopeIdSync();
    if (cached) return cached;
    try {
      return await refreshActiveNativePodcastSyncScopeId();
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.native_sync_scope.resolve",
        severity: "warning",
      });
      return null;
    }
  }

  private async readMedia3ResumeEpisode(episode: PodcastEpisode) {
    try {
      const syncScopeId = await this.resolveActiveNativePodcastSyncScopeId();
      if (!syncScopeId) return null;
      const snapshots = await getPendingMedia3PodcastProgressSnapshots();
      if (!this.isActiveNativePodcastSyncScope(syncScopeId)) return null;
      const snapshot = snapshots.find(
        (item) =>
          item.syncScopeId === syncScopeId && item.episodeId === episode.id,
      );
      const latest = snapshot && latestNativePodcastFact(snapshot);
      if (!latest) return null;

      // Reading the native journal is local-only. Leave reconciliation and
      // acknowledgement to the existing guarded progress owner.
      const finished = latest.fact === "completion";
      const observedAt = finished ? latest.completedAtMs : latest.updatedAtMs;
      if (!Number.isFinite(observedAt) || observedAt <= 0) return null;
      const wasFinished = finished || latest.startedFromFinished;
      if (
        episode.position_updated_at_ms &&
        episode.position_updated_at_ms >= observedAt
      )
        return wasFinished && !episode.is_finished
          ? { ...episode, is_finished: true }
          : null;
      const seconds = finished
        ? latest.completedPositionSeconds
        : latest.positionSeconds;
      if (!Number.isFinite(seconds) || seconds < 0) return null;
      const durationSeconds = finished
        ? latest.completedDurationSeconds
        : latest.durationSeconds;
      const duration =
        typeof durationSeconds === "number" &&
        Number.isFinite(durationSeconds) &&
        durationSeconds > 0
          ? durationSeconds
          : finished && seconds > 0
            ? seconds
            : episode.duration_seconds;
      return withPodcastPosition(
        { ...episode, duration_seconds: duration },
        {
          position_seconds:
            duration && duration > 0 ? Math.min(seconds, duration) : seconds,
          position_updated_at_ms: observedAt,
          is_finished: wasFinished,
        },
      );
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.native_progress.resume",
        severity: "warning",
      });
      return null;
    }
  }

  private isActiveNativePodcastSyncScope(scopeId: string | null | undefined) {
    const activeScopeId = getActiveNativePodcastSyncScopeIdSync();
    return Boolean(scopeId && activeScopeId && scopeId === activeScopeId);
  }

  private isMedia3StatusScopeCurrent(status: Media3PcmPlaybackStatus) {
    return this.isActiveNativePodcastSyncScope(status.syncScopeId);
  }

  private isMedia3CacheProbeEvent(type: string) {
    return (
      type === "cache_enabled" ||
      type === "cache_bypassed" ||
      type === "cache_unavailable"
    );
  }

  private onMedia3PlaybackEvent(
    event: Media3AudioEvent,
    playbackGeneration: number,
  ) {
    if (playbackGeneration !== this.media3PlaybackGeneration) return;

    const store = usePodcastStore.getState();
    if (
      event.type === "player_recovery_scheduled" ||
      event.type === "player_recovery_started"
    ) {
      store.setIsPlaying(false);
      store.setBuffering(true);
      this.pendingInitialPlayback = true;
      this.playbackIntent = true;
      this.clearMedia3ResumeProbe();
      return;
    }

    if (event.type === "player_recovery_completed") {
      return;
    }

    if (event.type !== "playback_failed") return;

    const reportedPositionMillis =
      typeof event.positionMs === "number" && Number.isFinite(event.positionMs)
        ? Math.max(0, event.positionMs)
        : Math.max(0, this.media3PlaybackPositionSeconds * 1000);
    const knownDurationMillis =
      this.media3PlaybackDurationSeconds > 0
        ? this.media3PlaybackDurationSeconds * 1000
        : store.duration > 1
          ? store.duration
          : Math.max(reportedPositionMillis, 1);
    const positionMillis = Math.min(
      reportedPositionMillis,
      knownDurationMillis,
    );
    const category = isInsecurePodcastAudioError(event)
      ? "insecure_audio_source"
      : normalizeMedia3PlaybackErrorCategory(event.category);
    const recoverable =
      category === "insecure_audio_source"
        ? false
        : typeof event.recoverable === "boolean"
          ? event.recoverable
          : category === "network_timeout" ||
            category === "network_unavailable" ||
            category === "http_status";
    const mediaId =
      typeof event.mediaId === "string" && event.mediaId.trim()
        ? event.mediaId
        : undefined;
    const errorCodeName =
      typeof event.errorCodeName === "string" && event.errorCodeName.trim()
        ? event.errorCodeName
        : undefined;

    this.media3PlaybackPositionSeconds = positionMillis / 1000;
    this.media3PendingSeek = null;
    this.media3StatusUpdateSequence += 1;
    this.pendingInitialPlayback = false;
    this.playbackIntent = null;
    this.clearResumeProbe();
    this.clearMedia3ResumeProbe();
    this.clearInitialPlaybackProbe();
    store.setProgress(positionMillis, knownDurationMillis);
    store.setIsPlaying(false);
    store.setBuffering(false);
    store.setPlaybackError({
      category,
      recoverable,
      positionMillis,
      ...(mediaId ? { mediaId } : {}),
      ...(errorCodeName ? { errorCodeName } : {}),
    });
    this.saveLocalPodcastPosition(store.currentEpisode, positionMillis / 1000);
    this.scheduleSessionSync(positionMillis / 1000, "pause", false);
  }

  updateEpisodeMetadata(episode: PodcastEpisode) {
    const currentEpisode = usePodcastStore.getState().currentEpisode;
    if (currentEpisode?.id !== episode.id) {
      return;
    }

    if (this.media3PlaybackSession) {
      const session = this.media3PlaybackSession;
      const playbackGeneration = this.media3PlaybackGeneration;
      const updateMetadata =
        this.playbackHandle?.updateCurrentMetadata ??
        session.updateCurrentMetadata;
      if (!updateMetadata) {
        return;
      }

      const metadata = buildMedia3PodcastMetadata(episode);
      void (async () => {
        try {
          const result = await updateMetadata({
            ...metadata,
            episodeId: String(episode.id),
            ...(playbackGeneration > 0 ? { playbackGeneration } : {}),
          });
          if (
            this.media3PlaybackSession !== session ||
            this.media3PlaybackGeneration !== playbackGeneration ||
            usePodcastStore.getState().currentEpisode?.id !== episode.id
          ) {
            return;
          }
          if (
            !result.updated &&
            result.reason !== "not_current" &&
            result.reason !== "player_missing"
          ) {
            reportMobileActionFailure(
              { code: result.reason || "metadata_update_declined" },
              {
                operation: "podcast.lock_screen_metadata.update",
                severity: "warning",
              },
            );
          }
        } catch (error) {
          if (
            this.media3PlaybackSession !== session ||
            this.media3PlaybackGeneration !== playbackGeneration
          ) {
            return;
          }
          reportMobileActionFailure(error, {
            operation: "podcast.lock_screen_metadata.update",
            severity: "warning",
          });
        }
      })();
      return;
    }

    if (
      !this.shouldUseExpoLockScreenControls() ||
      this.lockScreenControlsUnavailable ||
      !this.player ||
      currentEpisode?.id !== episode.id
    ) {
      return;
    }

    try {
      this.player.updateLockScreenMetadata(buildLockScreenMetadata(episode));
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.lock_screen_metadata.update",
        severity: "warning",
      });
      if (this.isLockScreenServiceBindingError(error)) {
        this.lockScreenControlsUnavailable = true;
      }
    }
  }

  async pause() {
    if (this.pendingCompletedDownloadResume) {
      this.pendingCompletedDownloadResume.autoplay = false;
      this.pendingInitialPlayback = false;
      const store = usePodcastStore.getState();
      store.setIsPlaying(false);
      store.setBuffering(false);
      return;
    }

    if (this.media3PlaybackSession) {
      const store = usePodcastStore.getState();
      this.pendingInitialPlayback = false;
      this.playbackIntent = false;
      this.clearResumeProbe();
      this.clearMedia3ResumeProbe();
      this.clearInitialPlaybackProbe();
      store.setIsPlaying(false);
      store.setBuffering(false);
      this.media3PlaybackSession.pause();
      this.scheduleSessionSync(
        this.media3PlaybackPositionSeconds,
        "pause",
        false,
      );
      return;
    }

    if (this.media3TapLiveCaptionControls) {
      this.media3TapLiveCaptionControls.pause();
      const store = usePodcastStore.getState();
      store.setIsPlaying(false);
      store.setBuffering(false);
      if (this.media3TapLiveCaptionPositionSeconds !== null) {
        this.scheduleSessionSync(
          this.media3TapLiveCaptionPositionSeconds,
          "pause",
          false,
        );
      }
      return;
    }

    if (this.player && this.isLoaded) {
      const commandId = ++this.audioCommandId;
      const player = this.player;
      const store = usePodcastStore.getState();
      this.pendingInitialPlayback = false;
      this.playbackIntent = false;
      this.clearResumeProbe();
      this.clearInitialPlaybackProbe();
      store.setIsPlaying(false);
      store.setBuffering(false);

      this.runDeferredAudioCommand(async () => {
        if (commandId !== this.audioCommandId || player !== this.player) {
          return;
        }
        player.pause();
        if (commandId !== this.audioCommandId || player !== this.player) {
          return;
        }
        store.setIsPlaying(false);
        // Sync immediately on pause without keeping the UI press blocked.
        if (!player.playing) {
          this.playbackIntent = null;
        }
        const position = this.getPlayerPositionSeconds(player);
        this.checkpointIosPosition(position, "pause");
        this.scheduleSessionSync(position);
      });
    }
  }

  async resume({ restartFinishedEpisode = true } = {}) {
    const store = usePodcastStore.getState();
    const currentEpisode = store.currentEpisode;

    if (currentEpisode && store.playbackError) {
      if (!store.playbackError.recoverable) {
        return;
      }
      const failurePositionSeconds = Math.max(
        0,
        store.playbackError.positionMillis / 1000,
      );
      store.setBuffering(true);
      store.setIsPlaying(false);
      if (this.media3PlaybackSession) {
        this.media3PlaybackPositionSeconds = failurePositionSeconds;
        await this.rebuildMedia3PlaybackAfterStaleResume("terminal_failure");
      } else {
        await this.playEpisode(
          currentEpisode,
          failurePositionSeconds,
          "normal",
          this.playbackContext,
          {
            allowProxyDirectFallback: false,
            preservePlaybackErrorUntilSuccess: true,
          },
        );
      }
      return;
    }

    if (this.pendingCompletedDownloadResume) {
      this.pendingCompletedDownloadResume.autoplay = true;
      this.pendingInitialPlayback = true;
      store.setBuffering(true);
      return;
    }

    if (restartFinishedEpisode && currentEpisode) {
      const playbackPositionSeconds = this.media3PlaybackSession
        ? this.media3PlaybackPositionSeconds
        : this.player && this.isLoaded
          ? this.getPlayerPositionSeconds(this.player)
          : store.position / 1000;
      const playbackDurationSeconds = this.media3PlaybackSession
        ? this.media3PlaybackDurationSeconds ||
          (store.duration > 1 ? store.duration / 1000 : undefined)
        : this.player && this.isLoaded
          ? this.getPlayerDurationSeconds(this.player) ||
            (store.duration > 1 ? store.duration / 1000 : undefined)
          : store.duration > 1
            ? store.duration / 1000
            : undefined;

      if (
        currentEpisode.is_finished &&
        isPodcastResumePositionAtEnd(
          playbackPositionSeconds,
          playbackDurationSeconds ?? 0,
        )
      ) {
        // The live player confirmed EOF. Do not ask playEpisode to decide
        // again using potentially stale saved duration and position.
        await this.playEpisode(
          currentEpisode,
          0,
          "normal",
          this.playbackContext,
        );
        return;
      }
    }

    if (this.media3PlaybackSession) {
      if (this.isMedia3PlaybackSessionStaleForResume()) {
        await this.rebuildMedia3PlaybackAfterStaleResume();
        return;
      }
      const session = this.media3PlaybackSession;
      const playbackGeneration = this.media3PlaybackGeneration;
      this.clearResumeProbe();
      this.clearMedia3ResumeProbe();
      this.pendingInitialPlayback = true;
      this.playbackIntent = true;
      store.setBuffering(true);
      store.setIsPlaying(false);
      void this.reconcileMedia3PlaybackLedger(playbackGeneration, true);
      try {
        session.resume();
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "podcast.media3_playback.resume",
          severity: "warning",
        });
        await this.rebuildMedia3PlaybackAfterStaleResume();
        return;
      }
      const durationSeconds =
        this.media3PlaybackDurationSeconds ||
        (store.duration > 1 ? store.duration / 1000 : 0);
      const durationMillis = durationSeconds > 0 ? durationSeconds * 1000 : 1;
      const positionMillis =
        durationSeconds > 0
          ? Math.min(this.media3PlaybackPositionSeconds * 1000, durationMillis)
          : 0;
      store.setProgress(positionMillis, durationMillis);
      this.startMedia3ResumeProbe(playbackGeneration, session);
      return;
    }

    if (this.media3TapLiveCaptionControls) {
      this.media3TapLiveCaptionControls.resume();
      store.setBuffering(false);
      store.setIsPlaying(true);
      return;
    }

    if (!this.player || !this.isLoaded) {
      const currentEpisode = store.currentEpisode;
      if (currentEpisode) {
        if (!this.player) {
          void this.playEpisode(
            currentEpisode,
            getStoredPositionSeconds(store.position),
          );
        } else {
          const commandId = ++this.audioCommandId;
          const player = this.player;
          this.clearResumeProbe();
          this.pendingInitialPlayback = true;
          this.playbackIntent = true;
          store.setBuffering(true);
          store.setIsPlaying(false);
          void this.rebuildCurrentEpisodeAfterStaleResume(
            commandId,
            player,
            getStoredPositionSeconds(store.position),
          );
        }
      }
      return;
    }

    if (this.player && this.isLoaded) {
      const commandId = ++this.audioCommandId;
      const player = this.player;
      this.clearResumeProbe();
      this.pendingInitialPlayback = true;
      this.playbackIntent = true;
      store.setBuffering(true);
      store.setIsPlaying(false);

      this.runDeferredAudioCommand(async () => {
        if (commandId !== this.audioCommandId || player !== this.player) {
          return;
        }
        try {
          await this.init();
          if (commandId !== this.audioCommandId || player !== this.player) {
            return;
          }
          player.play();
        } catch (error) {
          reportMobileActionFailure(error, {
            operation: "podcast.audio.resume",
            severity: "warning",
          });
          void this.rebuildCurrentEpisodeAfterStaleResume(commandId, player);
          return;
        }
        if (commandId !== this.audioCommandId || player !== this.player) {
          return;
        }
        this.startResumeProbe(commandId, player);
      });
    }
  }

  private shouldReplayFinishedEpisodeFromSavedPosition(
    episode: PodcastEpisode,
  ) {
    const savedPosition = Number(
      episode.position_seconds ?? (episode as any).current_position ?? 0,
    );
    const savedDuration = Number(episode.duration_seconds ?? 0);

    return (
      Boolean(episode.is_finished) &&
      Number.isFinite(savedPosition) &&
      Number.isFinite(savedDuration) &&
      savedDuration > 0 &&
      savedPosition >= savedDuration - PODCAST_REPLAY_END_EPSILON_SECONDS
    );
  }

  private isMedia3PlaybackSessionStaleForResume() {
    const stats = this.media3PlaybackSession?.getStats?.();
    if (!stats) return false;
    return Number(stats.sourceGeneration || 0) <= 0;
  }

  private async rebuildMedia3PlaybackAfterStaleResume(
    reason: "stale_session" | "terminal_failure" = "stale_session",
  ) {
    const store = usePodcastStore.getState();
    const currentEpisode = store.currentEpisode;
    if (!currentEpisode) {
      this.pendingInitialPlayback = false;
      this.playbackIntent = null;
      store.setBuffering(false);
      store.setIsPlaying(false);
      return;
    }

    const startPosition =
      this.media3PlaybackPositionSeconds > 0
        ? this.media3PlaybackPositionSeconds
        : getStoredPositionSeconds(store.position);
    reportMobileActionFailure(
      { code: reason },
      {
        operation: "podcast.media3_playback.rebuild",
        severity: "warning",
      },
    );
    await this.unload();
    if (usePodcastStore.getState().currentEpisode?.id !== currentEpisode.id) {
      return;
    }
    await this.playEpisode(
      currentEpisode,
      startPosition,
      "normal",
      this.playbackContext,
      reason === "terminal_failure"
        ? {
            allowProxyDirectFallback: false,
            preservePlaybackErrorUntilSuccess: true,
          }
        : undefined,
    );
  }

  async seek(millis: number) {
    this.recentPcm.reset();
    if (this.media3PlaybackSession) {
      const currentStore = usePodcastStore.getState();
      const durationMillis =
        this.media3PlaybackDurationSeconds * 1000 ||
        (currentStore.duration > 1 ? currentStore.duration : 0);
      const safeMillis =
        durationMillis > 0
          ? Math.max(0, Math.min(millis, durationMillis))
          : Math.max(0, millis);
      const safeSeconds = safeMillis / 1000;
      this.media3StatusUpdateSequence += 1;
      this.media3PendingSeek = {
        episodeId: currentStore.currentEpisode?.id ?? null,
        playbackGeneration: this.media3PlaybackGeneration,
        targetSeconds: safeSeconds,
      };
      this.media3PlaybackPositionSeconds = safeSeconds;
      // Keep seek-aware UI pinned to the released target until Media3 emits
      // a status that confirms the requested position.
      currentStore.setBuffering(true);
      this.media3PlaybackSession.seek(safeSeconds);
      this.saveLocalPodcastPosition(currentStore.currentEpisode, safeSeconds);
      currentStore.setProgress(
        durationMillis > 0 ? safeMillis : 0,
        durationMillis || 1,
      );
      return;
    }

    if (this.media3TapLiveCaptionControls) {
      const currentStore = usePodcastStore.getState();
      const durationMillis = currentStore.duration || millis;
      const safeMillis = Math.max(0, Math.min(millis, durationMillis));
      const safeSeconds = safeMillis / 1000;
      this.media3TapLiveCaptionPositionSeconds = safeSeconds;
      this.media3TapLiveCaptionControls.seek(safeSeconds);
      currentStore.setProgress(
        safeMillis,
        Math.max(durationMillis, safeMillis, 1),
      );
      return;
    }

    if (this.player && this.isLoaded) {
      const durationMillis =
        this.getPlayerDurationSeconds(this.player) * 1000 || millis;
      const safeMillis = Math.max(0, Math.min(millis, durationMillis));
      const player = this.player;
      await player.seekTo(safeMillis / 1000);
      if (player === this.player)
        this.checkpointIosPosition(safeMillis / 1000, "seek");
    }
  }

  private applyPlaybackRateToActivePlayer(rate: number) {
    if (this.media3PlaybackSession) {
      this.media3PlaybackSession.setPlaybackRate(rate);
    } else if (this.media3TapLiveCaptionControls) {
      this.media3TapLiveCaptionControls.setPlaybackRate(rate);
    } else if (this.player && this.isLoaded) {
      this.applyPlaybackRate(this.player, rate);
    }
  }

  private syncPlaybackRateFromSettings(rate: number) {
    const safeRate = normalizePlaybackRate(rate);
    if (
      normalizePlaybackRate(usePodcastStore.getState().playbackRate) ===
      safeRate
    ) {
      return;
    }

    try {
      this.applyPlaybackRateToActivePlayer(safeRate);
      usePodcastStore.getState().setRate(safeRate);
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.playback_rate.apply_setting",
        severity: "warning",
      });
    }
  }

  async setRate(rate: number) {
    const safeRate = normalizePlaybackRate(rate);
    this.applyPlaybackRateToActivePlayer(safeRate);

    // Store state is the authoritative external-fact boundary consumed by the
    // Current Activity bridge. Publish it only after the active player accepts
    // the requested rate.
    usePodcastStore.getState().setRate(safeRate);
    if (useSettingsStore.getState().podcastSpeed !== safeRate) {
      useSettingsStore.getState().setPodcastSpeed(safeRate);
    }
  }

  private observeInvitationAudio(
    handle: PodcastPlaybackHandle,
    isCurrent: () => boolean,
  ) {
    this.invitationAudio?.dispose();
    this.invitationAudio = observeMobileActualAudio(
      () => handle.getActualPlayingSnapshot?.() ?? null,
      () => this.playbackHandle === handle && isCurrent(),
      "podcast",
    );
  }

  async unload(
    expoEndPositionSeconds?: number,
    { deferProgress = false } = {},
  ) {
    this.cancelCompletedDownloadResume();
    this.recentPcm.reset();
    this.learningAttempt?.dispose();
    this.learningAttempt = null;
    this.invitationAudio?.dispose();
    this.invitationAudio = null;
    const ownershipLease = this.audioOwnershipLease;
    this.audioOwnershipLease = null;
    ownershipLease?.release();
    const media3 = this.media3PlaybackSession;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const shouldEndSession = Boolean(this.sessionId);
    let finalPosition = expoEndPositionSeconds ?? 0;
    let finalDuration: number | undefined;
    if (media3) {
      finalPosition = this.media3PlaybackPositionSeconds;
      if (deferProgress) finalDuration = this.media3PlaybackDurationSeconds;
      this.clearPendingSessionSync();
      // Native removal is asynchronous and may emit one final status. Reject
      // that status before yielding so it cannot overwrite a new episode's
      // freshly published progress while playEpisode awaits this unload.
      this.media3PlaybackGeneration = 0;
      this.media3QueueLookaheadInFlight = null;
      this.media3QueueLookaheadAttempt = null;
      if (this.playbackHandle?.id === "media3") {
        await this.playbackHandle.remove();
      } else {
        await media3.remove();
      }
      if (media3 !== this.media3PlaybackSession) return;
      this.playbackHandle = null;
      this.media3PlaybackSession = null;
      this.media3PendingSeek = null;
      this.media3StatusUpdateSequence += 1;
      this.media3PlaybackSyncScopeId = null;
      this.media3PlaybackDurationSeconds = 0;
      this.media3PlaybackGeneration = 0;
      this.media3NativeQueueEpisodeIds = [];
      this.media3NativeQueueEpisodesById.clear();
      this.media3PlaybackPositionSeconds = 0;
      this.media3PlaybackSourceGeneration = null;
      this.lastMedia3LedgerReconcileAtMs = 0;
      this.processedMedia3CompletionKeys.clear();
      this.currentLocalAudioUri = null;
      this.currentPlaybackAudioUri = null;
      this.currentPlaybackScopeId = null;
      this.isLoaded = false;
      this.pendingInitialPlayback = false;
      this.playbackIntent = null;
      this.clearResumeProbe();
      this.clearMedia3ResumeProbe();
      this.clearInitialPlaybackProbe();
    } else if (this.player) {
      const player = this.player;
      this.clearPendingSessionSync();
      const isCurrentPlayer = player === this.player;

      if (shouldEndSession && expoEndPositionSeconds === undefined) {
        try {
          finalPosition = this.getPlayerPositionSeconds(player);
          if (deferProgress)
            finalDuration = this.getPlayerDurationSeconds(player);
        } catch (error) {
          reportMobileActionFailure(error, {
            operation: "podcast.audio.position_before_unload",
            severity: "warning",
          });
        }
      }

      this.cleanupNativePlayer(player);
      if (isCurrentPlayer) {
        this.pendingInitialPlayback = false;
        this.playbackIntent = null;
        this.clearResumeProbe();
        this.clearInitialPlaybackProbe();
      }
    } else return;

    // Native removal must finish before another player starts. Submit the
    // outgoing session's own clock now, then drain its durable facts in order.
    const syncProgress = async () => {
      if (!runtimeCurrent()) return;
      if (shouldEndSession)
        await this.endSession(finalPosition, false, finalDuration);
      if (media3 && runtimeCurrent()) {
        await this.reconcileMedia3NativeProgressSnapshots();
      }
    };
    if (!deferProgress) return syncProgress();
    void syncProgress().catch((error) => {
      reportMobileActionFailure(error, {
        operation: "podcast.playback.unload_progress",
        severity: "warning",
      });
    });
  }

  async checkpoint() {
    this.invitationAudio?.checkpoint();
    await this.reconcileMedia3NativeProgressSnapshots();

    if (this.media3PlaybackSession && this.isLoaded) {
      try {
        await this.reconcileMedia3PlaybackLedger(
          this.media3PlaybackGeneration,
          true,
        );
        if (this.sessionId) {
          await this.syncSession(this.media3PlaybackPositionSeconds);
        }
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "podcast.playback.checkpoint_media3",
          severity: "warning",
        });
      }
      return;
    }

    if (this.player && this.isLoaded && this.sessionId) {
      try {
        await this.syncSession(this.getPlayerPositionSeconds(this.player));
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "podcast.playback.checkpoint",
          severity: "warning",
        });
      }
    }
  }

  async getDeviceId(): Promise<string> {
    if (this.deviceId) return this.deviceId;
    let id = await mobileStorageAsync.getItem("device_unique_id");
    if (!id) {
      id =
        Math.random().toString(36).substring(2, 15) +
        Math.random().toString(36).substring(2, 15);
      await mobileStorageAsync.setItem("device_unique_id", id);
    }
    this.deviceId = id;
    return id;
  }

  private onPlaybackStatusUpdate = async (
    status: PodcastPlaybackStatus,
    player = this.player,
    playerGeneration = this.playerGeneration,
  ) => {
    if (player && player !== this.player) return;
    if (playerGeneration !== this.playerGeneration) return;
    if (player && player === this.media3TapLiveCaptionPlayer) {
      return;
    }
    this.invitationAudio?.status(
      status.isLoaded && status.playing && !status.isBuffering,
      !status.isLoaded || status.playing || status.isBuffering,
    );

    if (player) {
      this.updateResumeProbe(status, player);
    }

    const store = usePodcastStore.getState();

    if (status.podcastCacheRecovering) {
      this.noteExpoCacheRecovery(this.initialPlaybackProbe);
      this.noteExpoCacheRecovery(this.resumeProbe);
      store.setIsPlaying(false);
      store.setBuffering(this.playbackIntent ?? status.isBuffering);
      return;
    }

    if (!status.isLoaded) {
      const wasPlaying = store.isPlaying;
      const playbackError = status.error;
      const hasPlaybackError = Boolean(playbackError);
      if (this.pendingInitialPlayback && !hasPlaybackError && !wasPlaying) {
        store.setIsPlaying(false);
        store.setBuffering(true);
        return;
      }
      const positionSeconds = getStoredPositionSeconds(store.position) ?? 0;
      this.pendingInitialPlayback = false;
      this.playbackIntent = null;
      this.isLoaded = false;
      this.clearResumeProbe();
      this.clearInitialPlaybackProbe();
      store.setIsPlaying(false);
      store.setBuffering(false);
      if (hasPlaybackError && !store.playbackError) {
        const diagnostics = reportMobileActionFailure(playbackError, {
          operation: "podcast.audio.playback_status",
        });
        store.setPlaybackError({
          category: isInsecurePodcastAudioError(playbackError)
            ? "insecure_audio_source"
            : diagnostics.category === "connection"
              ? "network_unavailable"
              : diagnostics.status
                ? "http_status"
                : "unknown",
          recoverable: !isInsecurePodcastAudioError(playbackError),
          positionMillis: positionSeconds * 1000,
        });
      }
      if (wasPlaying) {
        this.saveLocalPodcastPosition(store.currentEpisode, positionSeconds);
        this.scheduleSessionSync(positionSeconds, "pause", false);
      }
      return;
    }

    if (status.isLoaded) {
      const wasPlaying = store.isPlaying;
      const reportedPositionMillis = status.currentTime * 1000;
      const reportedDurationMillis = getDurationMillis(status.duration);
      const fallbackDurationMillis = store.duration > 1 ? store.duration : 0;
      const knownDurationMillis =
        reportedDurationMillis || fallbackDurationMillis;
      const positionMillis = knownDurationMillis
        ? Math.min(reportedPositionMillis, knownDurationMillis)
        : 0;
      const durationMillis = knownDurationMillis || 1;
      const isInitialPlaybackPending =
        this.pendingInitialPlayback && !status.didJustFinish;
      const hasConfirmedInitialPlayback =
        this.pendingInitialPlayback &&
        (status.didJustFinish || (status.playing && !status.isBuffering));
      const effectiveIsPlaying =
        isInitialPlaybackPending && !hasConfirmedInitialPlayback
          ? false
          : this.getEffectiveIsPlaying(status.playing);
      const isWaitingForInitialPlayback =
        isInitialPlaybackPending && !hasConfirmedInitialPlayback;
      if (hasConfirmedInitialPlayback) {
        this.pendingInitialPlayback = false;
        this.clearResumeProbe();
        this.clearInitialPlaybackProbe();
      }
      store.setProgress(positionMillis, durationMillis);
      store.setIsPlaying(effectiveIsPlaying);
      if (effectiveIsPlaying || status.didJustFinish) {
        store.setPlaybackError(null);
      }
      store.setBuffering(
        Boolean(
          (status.isBuffering || isWaitingForInitialPlayback) &&
          !effectiveIsPlaying,
        ),
      );

      // Track heartbeat timing
      if (effectiveIsPlaying) {
        const now = Date.now();

        if (status.playing && !status.isBuffering)
          this.checkpointIosPosition(status.currentTime, "playing");

        // Periodic Sync (matches web's v2 podcast heartbeat cadence)
        if (
          this.sessionId &&
          now - this.lastApiSyncTimestamp > PODCAST_SESSION_HEARTBEAT_MS
        ) {
          this.syncSession(status.currentTime, "heartbeat", true);
          this.lastApiSyncTimestamp = now;
        }

        // Local Save (every 1s)
        if (now - this.lastLocalSaveTimestamp > 1000) {
          const currentEpisode = store.currentEpisode;
          if (currentEpisode) {
            this.saveLocalPodcastPosition(currentEpisode, status.currentTime);
            this.lastLocalSaveTimestamp = now;
          }
        }
      } else {
        if (wasPlaying && !effectiveIsPlaying) {
          this.checkpointIosPosition(status.currentTime, "pause");
          this.saveLocalPodcastPosition(
            store.currentEpisode,
            status.currentTime,
          );
          this.scheduleSessionSync(status.currentTime, "pause", false);
        }
      }

      // Mark actively playing audio complete once no more than five seconds remain.
      // Paused, buffering, and interrupted playback must not infer completion.
      const positionSec = status.currentTime;
      const durationSec =
        knownDurationMillis > 0 ? knownDurationMillis / 1000 : 0;
      const isNearEnd = isPodcastPlaybackNearCompletion(
        positionSec,
        durationSec,
      );
      const shouldFinishFromNearEnd = Boolean(
        isNearEnd &&
        effectiveIsPlaying &&
        status.playing &&
        !status.isBuffering,
      );
      const finishedPositionSec = durationSec || positionSec;

      if (status.didJustFinish || shouldFinishFromNearEnd) {
        const alreadyMarkedFinished = this.hasMarkedCurrentEpisodeFinished;
        const finishedEpisodeId = store.currentEpisode?.id;
        if (!alreadyMarkedFinished) {
          store.setIsPlaying(false);
          this.clearResumeProbe();
          this.clearLockScreenControls();
          this.checkpointIosPosition(finishedPositionSec, "finish");
          this.markCurrentEpisodeFinished(finishedPositionSec);
          if (this.sessionId) {
            await this.endSession(finishedPositionSec, true);
          }
          if (playerGeneration !== this.playerGeneration) return;
          if (
            usePodcastStore.getState().currentEpisode?.id !== finishedEpisodeId
          ) {
            return;
          }
          if (finishedEpisodeId) {
            await this.playNextFromQueueIfAvailable(finishedEpisodeId);
          }
        }
      }
    }
  };

  private onMedia3PlaybackStatusUpdate = async (
    status: Media3PcmPlaybackStatus,
    playerGeneration = this.media3PlaybackGeneration,
  ) => {
    if (playerGeneration !== this.media3PlaybackGeneration) return;
    if (!this.isMedia3StatusScopeCurrent(status)) {
      void this.reconcileMedia3NativeProgressSnapshots();
      return;
    }
    this.invitationAudio?.status(
      status.isLoaded && status.playing && !status.isBuffering,
      !status.isLoaded || status.playing || status.isBuffering,
    );
    const statusUpdateSequence = ++this.media3StatusUpdateSequence;
    if (typeof status.sourceGeneration === "number") {
      this.media3PlaybackSourceGeneration = status.sourceGeneration;
    }
    this.updateMedia3ResumeProbe(status);

    const store = usePodcastStore.getState();
    const nativeEpisodeId = getMedia3StatusEpisodeId(status);
    const wasPlaying = store.isPlaying;
    const reportedPositionSeconds = Number.isFinite(status.currentTime)
      ? Math.max(0, status.currentTime)
      : 0;
    const pendingSeek = this.media3PendingSeek;
    const pendingSeekMatchesPlayback = Boolean(
      pendingSeek &&
      pendingSeek.playbackGeneration === playerGeneration &&
      (pendingSeek.episodeId === null ||
        nativeEpisodeId === null ||
        pendingSeek.episodeId === nativeEpisodeId),
    );
    if (pendingSeek && !pendingSeekMatchesPlayback) {
      this.media3PendingSeek = null;
    }
    const hasConfirmedPendingSeek = Boolean(
      pendingSeekMatchesPlayback &&
      pendingSeek &&
      !status.isBuffering &&
      Math.abs(reportedPositionSeconds - pendingSeek.targetSeconds) <=
        MEDIA3_SEEK_CONFIRMATION_TOLERANCE_SECONDS,
    );
    if (hasConfirmedPendingSeek) {
      this.media3PendingSeek = null;
    }
    const isWaitingForSeekConfirmation = Boolean(
      pendingSeekMatchesPlayback && pendingSeek && !hasConfirmedPendingSeek,
    );
    const positionSeconds =
      isWaitingForSeekConfirmation && pendingSeek
        ? pendingSeek.targetSeconds
        : reportedPositionSeconds;
    const reportedDurationSeconds = Number.isFinite(status.duration)
      ? Math.max(0, status.duration)
      : 0;
    const fallbackDurationSeconds =
      this.media3PlaybackDurationSeconds ||
      (store.duration > 1 ? store.duration / 1000 : 0);
    const durationSeconds = reportedDurationSeconds || fallbackDurationSeconds;
    const reportedPositionMillis = positionSeconds * 1000;
    const durationMillis = durationSeconds > 0 ? durationSeconds * 1000 : 1;
    const positionMillis =
      durationSeconds > 0
        ? Math.min(reportedPositionMillis, durationMillis)
        : 0;
    const effectiveDidJustFinish =
      status.didJustFinish && !isWaitingForSeekConfirmation;
    const isInitialPlaybackPending =
      this.pendingInitialPlayback && !effectiveDidJustFinish;
    const hasConfirmedInitialPlayback =
      this.pendingInitialPlayback &&
      (effectiveDidJustFinish || (status.playing && !status.isBuffering));
    const effectiveIsPlaying = isWaitingForSeekConfirmation
      ? false
      : isInitialPlaybackPending && !hasConfirmedInitialPlayback
        ? false
        : this.getEffectiveIsPlaying(status.playing);
    const isWaitingForInitialPlayback =
      isInitialPlaybackPending && !hasConfirmedInitialPlayback;

    if (hasConfirmedInitialPlayback) {
      this.pendingInitialPlayback = false;
      this.playbackIntent = null;
      this.clearResumeProbe();
      this.clearInitialPlaybackProbe();
    }

    const previousMedia3PlaybackPositionSeconds =
      this.media3PlaybackPositionSeconds;
    this.media3PlaybackPositionSeconds = positionSeconds;
    const didReconcileNativeQueueTransition =
      await this.reconcileMedia3NativeQueueTransition(
        status,
        positionSeconds,
        playerGeneration,
        previousMedia3PlaybackPositionSeconds,
      );
    if (
      playerGeneration !== this.media3PlaybackGeneration ||
      statusUpdateSequence !== this.media3StatusUpdateSequence
    ) {
      return;
    }
    void this.reconcileMedia3PlaybackLedger(
      playerGeneration,
      (wasPlaying && !effectiveIsPlaying) || effectiveDidJustFinish,
    );

    if (durationSeconds > 0) {
      this.media3PlaybackDurationSeconds = durationSeconds;
    }
    const activeStore = usePodcastStore.getState();
    const activeStoreEpisodeId = activeStore.currentEpisode?.id;
    const isNativeEpisodeReconciled = Boolean(
      !nativeEpisodeId ||
      didReconcileNativeQueueTransition ||
      nativeEpisodeId === activeStoreEpisodeId ||
      nativeEpisodeId === this.sessionEpisodeId,
    );
    const trustedNativeEpisodeId = isNativeEpisodeReconciled
      ? nativeEpisodeId
      : null;
    // Only a confirmed native status for the current item can seed recovery.
    // In particular, don't save the optimistic target of a pending seek.
    this.downloadedPlaybackSample =
      this.currentLocalAudioUri &&
      status.playing &&
      !status.isBuffering &&
      !status.didJustFinish &&
      !isWaitingForSeekConfirmation &&
      nativeEpisodeId &&
      nativeEpisodeId === activeStoreEpisodeId &&
      Number.isFinite(status.currentTime)
        ? {
            episodeId: nativeEpisodeId,
            positionSeconds: reportedPositionSeconds,
            sequence: statusUpdateSequence,
            sampledAt: Date.now(),
          }
        : null;
    activeStore.setProgress(positionMillis, durationMillis);
    activeStore.setIsPlaying(effectiveIsPlaying);
    if (effectiveIsPlaying || effectiveDidJustFinish) {
      activeStore.setPlaybackError(null);
    }
    activeStore.setBuffering(
      Boolean(
        isWaitingForSeekConfirmation ||
        ((status.isBuffering || isWaitingForInitialPlayback) &&
          !effectiveIsPlaying),
      ),
    );
    const statusSessionSyncOptions: SessionSyncOptions = {
      ...(durationSeconds > 0 ? { durationSeconds } : {}),
      ...(trustedNativeEpisodeId ? { episodeId: trustedNativeEpisodeId } : {}),
    };

    if (effectiveIsPlaying) {
      const now = Date.now();
      if (
        this.sessionId &&
        isNativeEpisodeReconciled &&
        now - this.lastApiSyncTimestamp > PODCAST_SESSION_HEARTBEAT_MS
      ) {
        this.syncSession(
          positionSeconds,
          "heartbeat",
          true,
          statusSessionSyncOptions,
        );
        this.lastApiSyncTimestamp = now;
      }

      if (
        isNativeEpisodeReconciled &&
        now - this.lastLocalSaveTimestamp > 1000
      ) {
        this.saveLocalPodcastPosition(
          this.findPodcastEpisodeForMedia3EpisodeId(
            trustedNativeEpisodeId ??
              usePodcastStore.getState().currentEpisode?.id,
          ),
          positionSeconds,
        );
        this.lastLocalSaveTimestamp = now;
      }
    } else if (wasPlaying && !effectiveIsPlaying) {
      if (isNativeEpisodeReconciled) {
        this.saveLocalPodcastPosition(
          this.findPodcastEpisodeForMedia3EpisodeId(
            trustedNativeEpisodeId ??
              usePodcastStore.getState().currentEpisode?.id,
          ),
          positionSeconds,
        );
        this.scheduleSessionSync(
          positionSeconds,
          "pause",
          false,
          statusSessionSyncOptions,
        );
      }
    }

    const isNearEnd = isPodcastPlaybackNearCompletion(
      positionSeconds,
      durationSeconds,
    );
    const currentStoreEpisodeId = usePodcastStore.getState().currentEpisode?.id;
    const finishedEpisodeId = nativeEpisodeId ?? currentStoreEpisodeId;
    const isCurrentStoreEpisode = finishedEpisodeId === currentStoreEpisodeId;
    if (status.isLoaded && !effectiveDidJustFinish && trustedNativeEpisodeId) {
      this.maintainMedia3QueueLookahead(trustedNativeEpisodeId);
    }
    const shouldFinishFromNearEnd = Boolean(
      isNearEnd && effectiveIsPlaying && status.playing && !status.isBuffering,
    );
    const shouldKeepNativeQueuePlaying = Boolean(
      shouldFinishFromNearEnd &&
      !effectiveDidJustFinish &&
      this.hasMedia3QueuedSuccessor(finishedEpisodeId),
    );
    if (effectiveDidJustFinish || shouldFinishFromNearEnd) {
      const alreadyMarkedFinished =
        isCurrentStoreEpisode && this.hasMarkedCurrentEpisodeFinished;
      if (!alreadyMarkedFinished) {
        if (!shouldKeepNativeQueuePlaying) {
          store.setIsPlaying(false);
          this.clearResumeProbe();
          this.clearMedia3ResumeProbe();
        }
        if (finishedEpisodeId && !isCurrentStoreEpisode) {
          const completionKey = this.getMedia3StatusCompletionKey(
            status,
            finishedEpisodeId,
          );
          if (!this.processedMedia3CompletionKeys.has(completionKey)) {
            if (this.sessionId && this.sessionEpisodeId === finishedEpisodeId) {
              await this.endMedia3LedgerSessionCompletion(
                finishedEpisodeId,
                durationSeconds || positionSeconds,
                durationSeconds || positionSeconds,
              );
            }
            this.markPodcastEpisodeFinishedLocally(
              finishedEpisodeId,
              durationSeconds || positionSeconds,
              durationSeconds || positionSeconds,
            );
            this.processedMedia3CompletionKeys.add(completionKey);
          }
        } else {
          this.markCurrentEpisodeFinished(durationSeconds || positionSeconds);
          if (shouldKeepNativeQueuePlaying) {
            usePodcastStore.getState().setIsPlaying(true);
          }
        }
        if (this.sessionId && isCurrentStoreEpisode) {
          await this.endSession(durationSeconds || positionSeconds, true);
        }
        if (playerGeneration !== this.media3PlaybackGeneration) return;
        if (
          isCurrentStoreEpisode &&
          usePodcastStore.getState().currentEpisode?.id !== finishedEpisodeId
        ) {
          return;
        }
        if (finishedEpisodeId && !shouldKeepNativeQueuePlaying) {
          await this.playNextFromQueueIfAvailable(finishedEpisodeId);
        }
      }
    }
  };

  private async reconcileMedia3NativeQueueTransition(
    status: Media3PcmPlaybackStatus,
    positionSeconds: number,
    playerGeneration: number,
    previousPlaybackPositionSeconds = this.media3PlaybackPositionSeconds,
  ) {
    const nativeEpisodeId = getMedia3StatusEpisodeId(status);
    if (!nativeEpisodeId) return false;

    const store = usePodcastStore.getState();
    const currentEpisode = store.currentEpisode;
    if (!currentEpisode) return false;
    if (currentEpisode.id === nativeEpisodeId) return true;

    const nextEpisode = this.findPlaybackContextEpisode(nativeEpisodeId);
    if (!nextEpisode) return false;

    await this.reconcileMedia3NativeProgressSnapshots();
    if (playerGeneration !== this.media3PlaybackGeneration) return false;

    const shouldEndPreviousSession = Boolean(
      this.sessionId &&
      (this.sessionEpisodeId === null ||
        this.sessionEpisodeId === currentEpisode.id),
    );
    if (shouldEndPreviousSession) {
      const previousSessionPositionSeconds =
        this.getPreviousEpisodeTransitionPosition(
          currentEpisode,
          store,
          previousPlaybackPositionSeconds,
        );
      await this.endSession(previousSessionPositionSeconds, false);
      if (playerGeneration !== this.media3PlaybackGeneration) return false;
    }

    this.clearPendingSessionSync();
    this.sessionId = null;
    this.sessionToken = null;
    this.sessionEpisodeId = null;
    this.sessionSeq = 0;
    this.lastApiSyncTimestamp = Date.now();
    this.hasMarkedCurrentEpisodeFinished = false;
    const nextStore = usePodcastStore.getState();
    nextStore.setEpisode({
      ...nextEpisode,
      is_finished: false,
      position_seconds: positionSeconds,
    });
    nextStore.setIsPlaying(this.getEffectiveIsPlaying(status.playing));
    nextStore.setBuffering(false);
    await this.startPodcastListeningSession({
      episode: nextEpisode,
      listeningMode: "normal",
      playbackGeneration: playerGeneration,
      resolvedStartPosition: positionSeconds,
    });
    return true;
  }

  private getPreviousEpisodeTransitionPosition(
    episode: PodcastEpisode,
    store: ReturnType<typeof usePodcastStore.getState>,
    playbackPositionSeconds: number,
  ) {
    const storePositionSeconds = store.duration > 1 ? store.position / 1000 : 0;
    const episodePositionSeconds = Number(episode.position_seconds || 0);
    const candidates = [
      storePositionSeconds,
      episodePositionSeconds,
      playbackPositionSeconds,
    ].filter((value) => Number.isFinite(value) && value > 0);
    return Math.max(0, ...candidates);
  }

  private async reconcileMedia3PlaybackLedger(
    playerGeneration: number,
    force = false,
  ) {
    const now = Date.now();
    if (
      !force &&
      now - this.lastMedia3LedgerReconcileAtMs <
        MEDIA3_LEDGER_RECONCILE_INTERVAL_MS
    ) {
      return;
    }
    this.lastMedia3LedgerReconcileAtMs = now;

    if (this.media3LedgerReconciliationInFlight) {
      return this.media3LedgerReconciliationInFlight.then(async () => {
        if (force && hasMedia3LocalActivity()) {
          await this.reconcileMedia3NativeProgressSnapshots();
        }
      });
    }

    const reconciliation = (async () => {
      if (hasMedia3LocalActivity()) {
        await this.reconcileMedia3NativeProgressSnapshots();
      }
      await this.reconcileMedia3PlaybackLedgerOnce(playerGeneration);
    })()
      .catch((error) => {
        // Status notifications do not await this work. Leave failed events
        // unacknowledged for retry without leaking a rejected background task.
        reportMobileActionFailure(error, {
          operation: "podcast.media3_ledger.reconcile",
          severity: "warning",
        });
      })
      .finally(() => {
        if (this.media3LedgerReconciliationInFlight === reconciliation) {
          this.media3LedgerReconciliationInFlight = null;
        }
      });
    this.media3LedgerReconciliationInFlight = reconciliation;
    return reconciliation;
  }

  private async reconcileMedia3PlaybackLedgerOnce(playerGeneration: number) {
    const session = this.media3PlaybackSession;
    if (!session || playerGeneration !== this.media3PlaybackGeneration) return;
    if (
      typeof session.getPlaybackLedgerEventsSince !== "function" ||
      typeof session.ackPlaybackLedgerEvents !== "function"
    ) {
      return;
    }

    const events = await session.getPlaybackLedgerEventsSince(0);
    if (!events.length) return;
    if (session !== this.media3PlaybackSession) return;
    if (playerGeneration !== this.media3PlaybackGeneration) return;

    const sourceGeneration = this.media3PlaybackSourceGeneration;
    const isActiveLedgerEventSource = (event: Media3PlaybackLedgerEvent) =>
      sourceGeneration === null ||
      typeof event.sourceGeneration !== "number" ||
      event.sourceGeneration === sourceGeneration;
    const isActiveLedgerEventScope = (event: Media3PlaybackLedgerEvent) =>
      this.isActiveNativePodcastSyncScope(event.syncScopeId);
    const isActiveLedgerEvent = (event: Media3PlaybackLedgerEvent) =>
      isActiveLedgerEventScope(event) && isActiveLedgerEventSource(event);
    const activeEvents = events.filter(isActiveLedgerEvent);
    const processedSeqs = new Set<number>();
    const skippableSeqs = new Set<number>();
    const markProcessed = (event: Media3PlaybackLedgerEvent) => {
      const seq = getMedia3LedgerSeq(event);
      if (seq !== null) processedSeqs.add(seq);
    };
    const markSkippable = (event: Media3PlaybackLedgerEvent) => {
      const seq = getMedia3LedgerSeq(event);
      if (seq !== null) skippableSeqs.add(seq);
    };

    for (const event of events) {
      if (
        isActiveLedgerEventScope(event) &&
        !isActiveLedgerEventSource(event)
      ) {
        markSkippable(event);
      }
    }
    for (const event of activeEvents) {
      if (!isActionableMedia3LedgerEvent(event)) {
        markSkippable(event);
      }
    }

    let latestTransitionEvent: Media3PlaybackLedgerEvent | null = null;
    for (const event of activeEvents) {
      if (event.type !== "media_item_transition") continue;
      if (!getMedia3LedgerEventEpisodeId(event)) {
        markSkippable(event);
        continue;
      }
      if (latestTransitionEvent) {
        markSkippable(latestTransitionEvent);
      }
      latestTransitionEvent = event;
    }

    if (latestTransitionEvent) {
      const nextEpisodeId = getMedia3LedgerEventEpisodeId(
        latestTransitionEvent,
      );
      if (nextEpisodeId) {
        const didProcess = await this.reconcileMedia3NativeQueueTransition(
          this.toMedia3StatusFromLedgerEvent(
            latestTransitionEvent,
            nextEpisodeId,
          ),
          getMedia3LedgerEventPositionSeconds(latestTransitionEvent),
          playerGeneration,
        );
        if (session !== this.media3PlaybackSession) return;
        if (playerGeneration !== this.media3PlaybackGeneration) return;
        if (didProcess) {
          markProcessed(latestTransitionEvent);
        }
      }
    }

    for (const event of activeEvents) {
      if (event.type !== "item_completed") continue;
      const didProcess = await this.reconcileMedia3LedgerItemCompleted(event);
      if (session !== this.media3PlaybackSession) return;
      if (playerGeneration !== this.media3PlaybackGeneration) return;
      if (didProcess) {
        markProcessed(event);
      }
    }

    const latestProgressByEpisode = new Map<
      number,
      Media3PlaybackLedgerEvent
    >();
    for (const event of activeEvents) {
      if (event.type !== "progress_checkpoint") continue;
      const episodeId = getMedia3LedgerEventEpisodeId(event);
      if (!episodeId) continue;
      const previous = latestProgressByEpisode.get(episodeId);
      if (previous) {
        markSkippable(previous);
      }
      latestProgressByEpisode.set(episodeId, event);
    }
    for (const event of latestProgressByEpisode.values()) {
      const didProcess =
        await this.reconcileMedia3LedgerProgressCheckpoint(event);
      if (session !== this.media3PlaybackSession) return;
      if (playerGeneration !== this.media3PlaybackGeneration) return;
      if (didProcess) {
        markProcessed(event);
      }
    }

    let latestPlaybackFailure: Media3PlaybackLedgerEvent | null = null;
    for (const event of activeEvents) {
      if (event.type !== "playback_failed") continue;
      if (latestPlaybackFailure) {
        markSkippable(latestPlaybackFailure);
      }
      latestPlaybackFailure = event;
    }
    if (latestPlaybackFailure) {
      const failureSeq = getMedia3LedgerSeq(latestPlaybackFailure);
      const hasNewerPlayingEvent = activeEvents.some((event) => {
        const eventSeq = getMedia3LedgerSeq(event);
        return (
          event.isPlaying === true &&
          failureSeq !== null &&
          eventSeq !== null &&
          eventSeq > failureSeq
        );
      });
      if (hasNewerPlayingEvent) {
        usePodcastStore.getState().setPlaybackError(null);
        markSkippable(latestPlaybackFailure);
      } else {
        this.onMedia3PlaybackEvent(
          {
            type: latestPlaybackFailure.type,
            category: latestPlaybackFailure.category,
            recoverable: latestPlaybackFailure.recoverable,
            positionMs: latestPlaybackFailure.positionMs,
            mediaId:
              latestPlaybackFailure.mediaId ??
              latestPlaybackFailure.currentMediaId,
            errorCodeName: latestPlaybackFailure.errorCodeName,
            sourceGeneration: latestPlaybackFailure.sourceGeneration,
            timestampMs: latestPlaybackFailure.atWallClockMs ?? Date.now(),
          },
          playerGeneration,
        );
        markProcessed(latestPlaybackFailure);
      }
    }

    const ackSeq = getContiguousMedia3LedgerAckSeq(
      events,
      processedSeqs,
      skippableSeqs,
    );
    if (ackSeq > 0 && session === this.media3PlaybackSession) {
      await session.ackPlaybackLedgerEvents(ackSeq);
    }
  }

  private async reconcileMedia3LedgerItemCompleted(
    event: Media3PlaybackLedgerEvent,
  ) {
    const episodeId = getMedia3LedgerEventEpisodeId(event);
    if (!episodeId) return false;

    const completionKey = this.getMedia3CompletionKey(event, episodeId);
    if (this.processedMedia3CompletionKeys.has(completionKey)) return true;

    const positionSeconds = getMedia3LedgerEventPositionSeconds(event);
    const durationSeconds = Math.max(
      positionSeconds,
      this.getMedia3LedgerEventDurationSeconds(event),
    );

    if (this.sessionId && this.sessionEpisodeId === episodeId) {
      await this.endMedia3LedgerSessionCompletion(
        episodeId,
        positionSeconds,
        durationSeconds,
      );
    }

    this.markPodcastEpisodeFinishedLocally(
      episodeId,
      positionSeconds,
      durationSeconds,
    );
    if (event.reason === "playlist_ended" || event.isPlaying === false) {
      const store = usePodcastStore.getState();
      store.setIsPlaying(false);
      store.setBuffering(false);
    }
    this.processedMedia3CompletionKeys.add(completionKey);
    return true;
  }

  private getMedia3CompletionKey(
    event: Media3PlaybackLedgerEvent,
    episodeId: number,
  ) {
    const nativeRunId =
      typeof event.nativeRunId === "string" ? event.nativeRunId : "unknown-run";
    const sourceGeneration =
      typeof event.sourceGeneration === "number"
        ? event.sourceGeneration
        : "unknown-generation";
    const nativeSeq = Number.isFinite(event.nativeSeq)
      ? event.nativeSeq
      : "unknown-seq";
    return `${nativeRunId}:${sourceGeneration}:${nativeSeq}:${episodeId}`;
  }

  private getMedia3StatusCompletionKey(
    status: Media3PcmPlaybackStatus,
    episodeId: number,
  ) {
    const sourceGeneration =
      typeof status.sourceGeneration === "number"
        ? status.sourceGeneration
        : (this.media3PlaybackSourceGeneration ?? "unknown-generation");
    const mediaItemIndex =
      typeof status.mediaItemIndex === "number"
        ? status.mediaItemIndex
        : "unknown-index";
    return `status:${sourceGeneration}:${mediaItemIndex}:${episodeId}`;
  }

  private getMedia3LedgerEventDurationSeconds(
    event: Media3PlaybackLedgerEvent,
  ) {
    const durationMs = Number(event.durationMs ?? 0);
    return Number.isFinite(durationMs) ? Math.max(0, durationMs / 1000) : 0;
  }

  private async reconcileMedia3LedgerProgressCheckpoint(
    event: Media3PlaybackLedgerEvent,
  ) {
    const episodeId = getMedia3LedgerEventEpisodeId(event);
    if (!episodeId) return false;

    const positionSeconds = getMedia3LedgerEventPositionSeconds(event);
    const durationSeconds = this.getMedia3LedgerEventDurationSeconds(event);
    const episode = this.findPodcastEpisodeForMedia3EpisodeId(episodeId);
    this.saveLocalPodcastPosition(
      episode,
      positionSeconds,
      event.atWallClockMs,
    );

    const safeDurationSeconds = Math.max(
      durationSeconds,
      Number(episode?.duration_seconds || 0),
    );
    useDownloadStore.getState().updateDownloadEpisode(
      episodeId,
      {
        ...(safeDurationSeconds > 0
          ? { duration_seconds: safeDurationSeconds }
          : {}),
        position_seconds: positionSeconds,
        ...(safeDurationSeconds > 0
          ? {
              progress_percent: Math.max(
                0,
                Math.min(100, (positionSeconds / safeDurationSeconds) * 100),
              ),
            }
          : {}),
      },
      this.currentPlaybackScopeId || undefined,
    );

    if (!this.sessionId || this.sessionEpisodeId !== episodeId) return true;

    await this.commitListeningSnapshot(
      "heartbeat",
      positionSeconds,
      event.isPlaying !== false,
      false,
      durationSeconds || undefined,
    );

    // Local session snapshots and saved positions have durable replay owners.
    // Only legacy server sessions still need this additional position request.
    if (
      !this.sessionId ||
      this.sessionEpisodeId !== episodeId ||
      typeof this.sessionId === "string"
    )
      return true;
    const deviceId = await this.getDeviceId();
    await podcastApi.syncPosition(
      episodeId,
      positionSeconds,
      deviceId,
      Platform.OS === "ios" ? "ios" : "android",
    );
    return true;
  }

  private async reconcileMedia3NativeProgressSnapshots() {
    if (this.media3NativeProgressReconciliationInFlight) {
      this.media3NativeProgressReconciliationQueued = true;
      return this.media3NativeProgressReconciliationInFlight;
    }

    const reconciliation = this.drainMedia3NativeProgressSnapshots().finally(
      () => {
        if (
          this.media3NativeProgressReconciliationInFlight === reconciliation
        ) {
          this.media3NativeProgressReconciliationInFlight = null;
        }
      },
    );
    this.media3NativeProgressReconciliationInFlight = reconciliation;
    return reconciliation;
  }

  private async drainMedia3NativeProgressSnapshots() {
    do {
      this.media3NativeProgressReconciliationQueued = false;
      await this.reconcileMedia3NativeProgressSnapshotsOnce();
    } while (this.media3NativeProgressReconciliationQueued);
  }

  private async reconcileMedia3NativeProgressSnapshotsOnce() {
    const guard = authService.captureRuntimeGuard();
    const syncScopeId = await this.resolveActiveNativePodcastSyncScopeId();
    if (!syncScopeId || !guard()) return;
    if (hasMedia3LocalActivity()) {
      try {
        const intervals = await getPendingMedia3Activity(syncScopeId);
        const isCurrent = () =>
          guard() && this.isActiveNativePodcastSyncScope(syncScopeId);
        const accepted: string[] = [];
        for (const interval of intervals) {
          if (!isCurrent() || interval.scope !== syncScopeId) return;
          await saveNativePodcastActivity(interval, isCurrent);
          accepted.push(interval.eventId);
        }
        if (accepted.length && isCurrent()) {
          await ackMedia3Activity(syncScopeId, accepted);
          if (accepted.length === 100)
            this.media3NativeProgressReconciliationQueued = true;
        }
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "podcast.native_activity.save",
          severity: "warning",
        });
      }
    }

    let snapshots: NativePodcastProgressSnapshot[] = [];
    try {
      snapshots = await getPendingMedia3PodcastProgressSnapshots();
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.native_progress.read",
        severity: "warning",
      });
      return;
    }
    if (!snapshots.length) return;

    const owner = await getActiveMobilePersistenceScope();
    const current = () =>
      guard() && this.isActiveNativePodcastSyncScope(syncScopeId);
    const acks: NativePodcastProgressAck[] = [];
    for (const snapshot of snapshots) {
      if (!current()) return;
      if (snapshot.syncScopeId !== syncScopeId) {
        continue;
      }

      const latest = latestNativePodcastFact(snapshot);
      if (!latest) continue;
      const { completion, progress } = snapshot;
      if (completion) {
        const synced = await this.syncMedia3NativeCompletionSnapshot(
          completion,
          owner.scopeId,
          current,
        );
        if (!synced) continue;
        acks.push(this.toMedia3NativeProgressAck(completion));
      }
      if (!progress || !current()) continue;
      const synced =
        latest === completion ||
        (await this.syncMedia3NativeProgressSnapshot(
          progress,
          owner.scopeId,
          current,
        ));
      if (synced) acks.push(this.toMedia3NativeProgressAck(progress));
    }

    if (!acks.length || !current()) return;
    try {
      const results = await ackMedia3PodcastProgressSnapshots(acks);
      const failedResults = results.filter(
        (result) => result.status === "failed",
      );
      if (failedResults.length) {
        reportMobileActionFailure(
          { code: "native_progress_ack_declined" },
          {
            operation: "podcast.native_progress.acknowledge",
            severity: "warning",
          },
        );
      }
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.native_progress.acknowledge",
        severity: "warning",
      });
    }
  }

  private async syncMedia3NativeCompletionSnapshot(
    completion: NativePodcastCompletionFact,
    scopeId: string,
    current: () => boolean,
  ) {
    try {
      const positionSeconds = this.safeNativeFactPosition(
        completion.completedPositionSeconds,
      );
      const durationSeconds = this.safeNativeFactDuration(
        completion.completedDurationSeconds,
        positionSeconds,
        completion.episodeId,
      );
      const playbackRate = this.safeNativeFactPlaybackRate(
        completion.playbackRate,
      );
      const preflight = await podcastApi.getPositionPreflight(
        completion.episodeId,
      );
      if (!current()) return false;
      const catchupSynced = await this.recordNativeListeningCatchup(
        completion,
        preflight.position_seconds,
        positionSeconds,
        completion.completedAtMs,
        playbackRate,
        {
          durationSeconds,
          isFinished: true,
          isPlaying: false,
        },
      );
      if (!catchupSynced || !current()) return false;
      const deviceId = await this.getDeviceId();
      if (!current()) return false;
      const response = await podcastApi.syncCompletionPosition(
        completion.episodeId,
        {
          position_seconds: positionSeconds,
          duration_seconds: durationSeconds,
          timestamp: this.safeNativeFactTimestamp(
            completion.completedAtMs,
            completion.updatedAtMs,
          ),
          device_id: deviceId,
          device_type: "android",
          playback_rate: playbackRate,
        },
      );
      if (!current() || !this.isDurableCompletionSyncProof(response))
        return false;

      // Native status/ledger events own stopping playback. A delayed HTTP
      // acknowledgement may belong to an earlier play of this very episode.
      this.markPodcastEpisodeProgressLocally(
        completion.episodeId,
        response.state,
        scopeId,
        this.safeNativeFactTimestamp(
          response.state.server_timestamp,
          completion.completedAtMs,
        ),
      );
      notifyContentProgressChanged({
        sourceType: "podcast",
        contentId: String(completion.episodeId),
        status: "finished",
        origin: "mobile",
      });
      return true;
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.native_progress.completion_sync",
        severity: "warning",
      });
      return false;
    }
  }

  private async syncMedia3NativeProgressSnapshot(
    progress: NativePodcastProgressFact,
    scopeId: string,
    current: () => boolean,
  ) {
    try {
      const preflight = await podcastApi.getPositionPreflight(
        progress.episodeId,
      );
      if (!current()) return false;
      if (this.isNativeProgressSnapshotObsolete(progress, preflight)) {
        this.markPodcastEpisodeProgressLocally(
          progress.episodeId,
          preflight,
          scopeId,
          preflight.server_timestamp,
        );
        return true;
      }

      const expected = this.toProgressRepairExpectedState(preflight);
      if (!expected) return false;

      const positionSeconds = this.safeNativeFactPosition(
        progress.positionSeconds,
      );
      const durationSeconds = this.safeNativeFactDuration(
        progress.durationSeconds,
        positionSeconds,
        progress.episodeId,
      );
      const playbackRate = this.safeNativeFactPlaybackRate(
        progress.playbackRate,
      );
      const catchupSynced = await this.recordNativeListeningCatchup(
        progress,
        preflight.position_seconds,
        positionSeconds,
        progress.updatedAtMs,
        playbackRate,
        {
          durationSeconds,
          isFinished: false,
          isPlaying: progress.isPlaying,
        },
      );
      if (!catchupSynced || !current()) return false;
      const deviceId = await this.getDeviceId();
      if (!current()) return false;
      const response = await podcastApi.repairPositionConditional(
        progress.episodeId,
        {
          position_seconds: positionSeconds,
          duration_seconds: durationSeconds,
          device_id: deviceId,
          device_type: "android",
          playback_rate: playbackRate,
          expected,
        },
      );

      if (!current()) return false;
      const applied = this.isDurableProgressSyncProof(response);
      if (
        !applied &&
        !this.isNativeProgressSnapshotObsolete(progress, response.state)
      )
        return false;
      this.markPodcastEpisodeProgressLocally(
        progress.episodeId,
        response.state,
        scopeId,
        applied ? progress.updatedAtMs : response.state.server_timestamp,
      );
      return true;
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.native_progress.repair",
        severity: "warning",
      });
      return false;
    }
  }

  private async recordNativeListeningCatchup(
    fact: NativePodcastProgressFact | NativePodcastCompletionFact,
    fromPositionSeconds: number,
    toPositionSeconds: number,
    occurredAtMs: number,
    playbackRate: number,
    options: {
      durationSeconds?: number;
      isFinished?: boolean;
      isPlaying?: boolean;
    } = {},
  ) {
    // Native v3 already owns measured time, including when JS was suspended.
    // Its durable interval handoff is independent of position repair/ack.
    if (fact.activityVersion === 3) return true;
    const fromPosition = this.safeNativeFactPosition(fromPositionSeconds);
    const toPosition = this.safeNativeFactPosition(toPositionSeconds);
    if (this.sessionId && this.sessionEpisodeId === fact.episodeId) {
      try {
        if (options.isFinished) {
          await this.endMedia3LedgerSessionCompletion(
            fact.episodeId,
            toPosition,
            options.durationSeconds || toPosition,
          );
        } else {
          await this.commitListeningSnapshot(
            options.isPlaying === false ? "pause" : "heartbeat",
            toPosition,
            options.isPlaying !== false,
            false,
            options.durationSeconds,
          );
        }
        return true;
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "podcast.native_progress.active_session_sync",
          severity: "warning",
        });
        return false;
      }
    }

    if (toPosition <= fromPosition) return true;

    try {
      const response = await podcastApi.recordNativeListeningCatchup(
        fact.episodeId,
        {
          idempotency_key: this.buildNativeListeningCatchupKey(fact),
          from_position_seconds: fromPosition,
          to_position_seconds: toPosition,
          occurred_at: this.safeNativeFactTimestamp(occurredAtMs, occurredAtMs),
          playback_rate: playbackRate,
          listening_mode: "normal",
        },
      );
      return response.accepted !== false;
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.native_progress.catch_up",
        severity: "warning",
      });
      return false;
    }
  }

  private buildNativeListeningCatchupKey(
    fact: NativePodcastProgressFact | NativePodcastCompletionFact,
  ) {
    const sourceGeneration = Number.isFinite(fact.sourceGeneration)
      ? fact.sourceGeneration
      : "unknown-source";
    return [
      fact.syncScopeId,
      fact.nativeRunId,
      sourceGeneration,
      fact.fact,
      fact.snapshotSeq,
      fact.episodeId,
    ].join(":");
  }

  private toMedia3NativeProgressAck(
    fact: NativePodcastProgressFact | NativePodcastCompletionFact,
  ): NativePodcastProgressAck {
    return {
      episodeId: fact.episodeId,
      fact: fact.fact,
      snapshotSeq: fact.snapshotSeq,
      syncScopeId: fact.syncScopeId,
    };
  }

  private isDurableCompletionSyncProof(response: PositionSyncResponse) {
    return Boolean(
      response?.success &&
      response.state?.is_finished &&
      (response.applied || response.equivalent),
    );
  }

  private isDurableProgressSyncProof(response: PositionSyncResponse) {
    return Boolean(
      response?.success &&
      !response.conflict &&
      (response.applied || response.equivalent),
    );
  }

  private isNativeProgressSnapshotObsolete(
    progress: NativePodcastProgressFact,
    state: PodcastPositionState,
  ) {
    if (!state?.exists) return false;
    if (state.is_finished && !progress.startedFromFinished) return true;
    // Without an observation the API substitutes its response clock, which
    // does not prove that a newer cross-device seek occurred.
    if (state.last_synced_at === null) return false;
    const serverTimestamp = Number(state.server_timestamp);
    const factTimestamp = Number(progress.updatedAtMs);
    return Boolean(
      Number.isFinite(serverTimestamp) &&
      Number.isFinite(factTimestamp) &&
      serverTimestamp >= factTimestamp,
    );
  }

  private toProgressRepairExpectedState(state: PodcastPositionState) {
    if (!state.exists) {
      return { exists: false as const };
    }
    if (typeof state.progress_version !== "number") {
      return null;
    }
    return {
      exists: true as const,
      progress_version: state.progress_version,
      position_seconds: state.position_seconds,
      is_finished: state.is_finished,
    };
  }

  private safeNativeFactPosition(value: number | undefined) {
    return Number.isFinite(value) ? Math.max(0, Number(value)) : 0;
  }

  private safeNativeFactDuration(
    value: number | undefined,
    positionSeconds: number,
    episodeId: number,
  ) {
    const episodeDuration = Number(
      this.findPodcastEpisodeForMedia3EpisodeId(episodeId)?.duration_seconds ||
        0,
    );
    const duration = Number.isFinite(value) ? Number(value) : 0;
    return Math.max(0, duration, positionSeconds, episodeDuration);
  }

  private safeNativeFactTimestamp(...values: Array<number | undefined>) {
    const timestamp = values.find(
      (value) =>
        typeof value === "number" && Number.isFinite(value) && value > 0,
    );
    return timestamp ?? Date.now();
  }

  private safeNativeFactPlaybackRate(value: number | undefined) {
    return normalizePlaybackRate(Number.isFinite(value) ? Number(value) : 1);
  }

  private markPodcastEpisodeProgressLocally(
    episodeId: number,
    state: PodcastPositionState,
    scopeId: string,
    observedAt: number,
  ) {
    const serverPosition = this.safeNativeFactPosition(state.position_seconds);
    const episode = this.findPodcastEpisodeForMedia3EpisodeId(episodeId);
    const saved = this.saveLocalPodcastPosition(
      episode && { ...episode, is_finished: state.is_finished },
      serverPosition,
      observedAt,
      scopeId,
    );
    const positionSeconds = saved?.position_seconds ?? serverPosition;
    const durationSeconds = this.safeNativeFactDuration(
      state.duration_seconds,
      positionSeconds,
      episodeId,
    );
    const progressPercent =
      durationSeconds > 0
        ? Math.max(0, Math.min(100, (positionSeconds / durationSeconds) * 100))
        : undefined;
    const metadata = {
      ...(durationSeconds > 0 ? { duration_seconds: durationSeconds } : {}),
      position_updated_at_ms: saved?.position_updated_at_ms ?? observedAt,
      is_finished: saved?.is_finished ?? state.is_finished,
      position_seconds: positionSeconds,
      ...(progressPercent !== undefined
        ? { progress_percent: progressPercent }
        : {}),
    };
    const store = usePodcastStore.getState();
    const currentEpisode = store.currentEpisode;
    if (currentEpisode?.id === episodeId) {
      const updatedEpisode = { ...currentEpisode, ...metadata };
      // A checkpoint can lag playback and carry a longer catalog duration.
      // Keep it as resume metadata, not a new clock for a retained player.
      if (
        this.hasRetainedPlayer() ||
        this.pendingInitialPlayback ||
        store.isBuffering
      ) {
        store.setEpisode(updatedEpisode);
      } else {
        store.setEpisodeProgress(
          updatedEpisode,
          durationSeconds > 0
            ? Math.min(positionSeconds, durationSeconds) * 1000
            : 0,
          durationSeconds > 0 ? durationSeconds * 1000 : 1,
        );
      }
    }

    useDownloadStore
      .getState()
      .updateDownloadEpisode(
        episodeId,
        metadata,
        scopeId,
        metadata.position_updated_at_ms > observedAt ? "local" : "server",
      );
  }

  private async endMedia3LedgerSessionCompletion(
    episodeId: number,
    positionSeconds: number,
    durationSeconds: number,
  ) {
    const sessionId = this.sessionId;
    const sessionToken = this.sessionToken;
    if (
      !sessionId ||
      (typeof sessionId === "number" && !sessionToken) ||
      this.sessionEpisodeId !== episodeId
    )
      return;

    await this.commitListeningSnapshot(
      "end",
      positionSeconds,
      false,
      true,
      durationSeconds || undefined,
    );

    if (this.sessionId === sessionId && this.sessionToken === sessionToken) {
      this.sessionId = null;
      this.sessionToken = null;
      this.sessionEpisodeId = null;
      this.sessionSeq = 0;
    }
  }

  private markPodcastEpisodeFinishedLocally(
    episodeId: number,
    positionSeconds: number,
    durationSeconds: number,
  ) {
    const store = usePodcastStore.getState();
    const currentEpisode = store.currentEpisode;
    if (currentEpisode?.id === episodeId) {
      this.markCurrentEpisodeFinished(positionSeconds);
      return;
    }

    const contextEpisode = this.findPlaybackContextEpisode(episodeId);
    const safePositionSeconds = Math.max(
      0,
      Number.isFinite(positionSeconds) ? positionSeconds : 0,
    );
    const safeDurationSeconds = Math.max(
      safePositionSeconds,
      durationSeconds,
      Number(contextEpisode?.duration_seconds || 0),
    );
    const finishedEpisode = contextEpisode
      ? {
          ...contextEpisode,
          duration_seconds:
            safeDurationSeconds || contextEpisode.duration_seconds,
          position_seconds: safePositionSeconds,
          progress_percent: 100,
          is_finished: true,
        }
      : ({ id: episodeId, is_finished: true } as PodcastEpisode);

    this.saveLocalPodcastPosition(finishedEpisode, safePositionSeconds);
    useDownloadStore.getState().updateDownloadEpisode(
      episodeId,
      {
        duration_seconds: safeDurationSeconds,
        position_seconds: safePositionSeconds,
        progress_percent: 100,
        is_finished: true,
      },
      this.currentPlaybackScopeId || undefined,
    );
    notifyContentProgressChanged({
      sourceType: "podcast",
      contentId: String(episodeId),
      status: "finished",
      origin: "mobile",
    });
  }

  private toMedia3StatusFromLedgerEvent(
    event: Media3PlaybackLedgerEvent,
    episodeId: number,
  ): Media3PcmPlaybackStatus {
    const positionMillis = Math.max(0, Number(event.positionMs ?? 0));
    const durationMillis = Math.max(0, Number(event.durationMs ?? 0));
    return {
      currentTime: positionMillis / 1000,
      didJustFinish: false,
      duration: durationMillis / 1000,
      durationMillis,
      isBuffering: false,
      isLoaded: true,
      mediaId: String(episodeId),
      mediaItemIndex:
        typeof event.currentIndex === "number" ? event.currentIndex : undefined,
      playbackState:
        typeof event.playbackState === "number" ? event.playbackState : 3,
      playing: event.isPlaying !== false,
      positionMillis,
      reason: event.type,
      sourceGeneration:
        typeof event.sourceGeneration === "number" ? event.sourceGeneration : 0,
      syncScopeId: event.syncScopeId,
    };
  }

  private findPlaybackContextEpisode(episodeId: number) {
    const context = this.playbackContext;
    if (context.mode === "playlist" || context.mode === "channel") {
      const contextEpisode = context.queue?.find(
        (episode) => episode.id === episodeId,
      );
      if (contextEpisode) return contextEpisode;
    }
    return this.media3NativeQueueEpisodesById.get(episodeId) ?? null;
  }

  private findPodcastEpisodeForMedia3EpisodeId(
    episodeId: number | null | undefined,
  ): PodcastEpisode | null {
    if (!episodeId) return null;
    const currentEpisode = usePodcastStore.getState().currentEpisode;
    if (currentEpisode?.id === episodeId) return currentEpisode;
    return (
      this.findPlaybackContextEpisode(episodeId) ??
      ({ id: episodeId } as PodcastEpisode)
    );
  }

  private hasMedia3QueuedSuccessor(episodeId: number | null | undefined) {
    if (!episodeId || this.media3NativeQueueEpisodeIds.length <= 1)
      return false;
    const currentIndex = this.media3NativeQueueEpisodeIds.indexOf(episodeId);
    return (
      currentIndex >= 0 &&
      currentIndex < this.media3NativeQueueEpisodeIds.length - 1
    );
  }

  private maintainMedia3QueueLookahead(episodeId: number) {
    if (!this.media3PlaybackSession || !this.playbackHandle?.appendQueue)
      return;
    if (this.media3QueueLookaheadInFlight) return;
    const queue = this.media3NativeQueueEpisodeIds;
    const currentIndex = queue.indexOf(episodeId);
    const tailEpisodeId = queue.at(-1);
    if (
      currentIndex < 0 ||
      !tailEpisodeId ||
      queue.length - currentIndex - 1 >= MEDIA3_QUEUE_MIN_SUCCESSORS
    )
      return;

    const now = Date.now();
    const attempt = this.media3QueueLookaheadAttempt;
    if (
      attempt?.generation === this.media3PlaybackGeneration &&
      attempt.tailEpisodeId === tailEpisodeId &&
      now < attempt.retryAfter
    )
      return;
    // Empty sources and transient failures must not turn status ticks into API
    // polling. A successful append changes the tail and admits the next top-up.
    this.media3QueueLookaheadAttempt = {
      generation: this.media3PlaybackGeneration,
      tailEpisodeId,
      retryAfter: now + MEDIA3_QUEUE_LOOKAHEAD_RETRY_MS,
    };
    const work = this.playNextFromQueueIfAvailable(tailEpisodeId, true).finally(
      () => {
        if (this.media3QueueLookaheadInFlight === work) {
          this.media3QueueLookaheadInFlight = null;
        }
      },
    );
    this.media3QueueLookaheadInFlight = work;
  }

  private async appendEpisodeToActiveMedia3Queue(episode: PodcastEpisode) {
    const handle = this.playbackHandle;
    const session = this.media3PlaybackSession;
    const generation = this.media3PlaybackGeneration;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const isCurrent = () =>
      runtimeCurrent() &&
      session === this.media3PlaybackSession &&
      handle === this.playbackHandle &&
      generation === this.media3PlaybackGeneration;
    const appendQueue = handle?.appendQueue;
    if (!session || !appendQueue) return false;

    if (this.media3NativeQueueEpisodeIds.includes(episode.id)) {
      return true;
    }

    try {
      const downloadState = useDownloadStore.getState();
      const downloadScope = await getActiveMobilePersistenceScope();
      if (!isCurrent()) return false;
      const uri = await this.resolveQueuedPodcastPlaybackUri(
        episode,
        downloadState,
        downloadScope.scopeId,
        isCurrent,
      );
      if (!isCurrent() || !uri) return false;
      if (this.media3NativeQueueEpisodeIds.includes(episode.id)) return true;

      return await this.appendPreparedMedia3QueueItems(
        [{ episode, uri }],
        isCurrent,
      );
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.media3_queue.append",
        severity: "warning",
      });
      return false;
    }
  }

  private async appendPreparedMedia3QueueItems(
    items: PodcastPlaybackQueueItem[],
    isRequestCurrent: () => boolean,
  ) {
    const handle = this.playbackHandle;
    const session = this.media3PlaybackSession;
    const generation = this.media3PlaybackGeneration;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const isCurrent = () =>
      isRequestCurrent() &&
      runtimeCurrent() &&
      handle === this.playbackHandle &&
      session === this.media3PlaybackSession &&
      generation === this.media3PlaybackGeneration;
    if (!session || !handle?.appendQueue || !isCurrent()) return false;
    const seen = new Set(this.media3NativeQueueEpisodeIds);
    const additions = items.filter(({ episode }) => {
      if (seen.has(episode.id)) return false;
      seen.add(episode.id);
      return true;
    });
    if (additions.length === 0) return true;

    // Native may auto-advance before append's promise settles. Make candidate
    // metadata available for that event, but publish queue IDs only on success.
    const metadata = this.media3NativeQueueEpisodesById;
    const previous = new Map(
      additions.map(({ episode }) => [episode.id, metadata.get(episode.id)]),
    );
    for (const { episode } of additions) metadata.set(episode.id, episode);
    let committed = false;
    try {
      const result = await handle.appendQueue(additions);
      if (!isCurrent()) return false;
      if (!result.appended) {
        reportMobileActionFailure(
          { code: result.reason || "queue_append_declined" },
          { operation: "podcast.media3_queue.append", severity: "warning" },
        );
        return false;
      }
      this.media3NativeQueueEpisodeIds = [
        ...new Set([
          ...this.media3NativeQueueEpisodeIds,
          ...additions.map(({ episode }) => episode.id),
        ]),
      ];
      committed = true;
      return true;
    } catch (error) {
      if (isCurrent()) {
        reportMobileActionFailure(error, {
          operation: "podcast.media3_queue.append",
          severity: "warning",
        });
      }
      return false;
    } finally {
      if (!committed) {
        for (const { episode } of additions) {
          if (metadata.get(episode.id) !== episode) continue;
          const old = previous.get(episode.id);
          if (old) metadata.set(episode.id, old);
          else metadata.delete(episode.id);
        }
      }
    }
  }

  private async playNextFromQueueIfAvailable(
    finishedEpisodeId: number,
    quiet = false,
  ) {
    const session = this.media3PlaybackSession;
    const generation = this.media3PlaybackGeneration;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const isCurrent = () =>
      runtimeCurrent() &&
      session === this.media3PlaybackSession &&
      generation === this.media3PlaybackGeneration;
    if (session && !quiet) {
      // Natural completion can race a lookahead request. Reuse its append;
      // never resolve/restart the same successor a second time.
      await this.media3QueueLookaheadInFlight;
      if (!isCurrent() || this.hasMedia3QueuedSuccessor(finishedEpisodeId))
        return;
    }

    // Deferred bootstrap can discover a channel/playlist while completion is
    // waiting. Read its admitted context only after joining the pending append.
    const context = this.playbackContext;
    if (context.mode !== "playlist" && context.mode !== "channel") return;
    const queue = context.queue ?? [];
    const currentIndex = queue.findIndex(
      (item) => item.id === finishedEpisodeId,
    );
    const nextEpisode = currentIndex >= 0 ? queue[currentIndex + 1] : null;
    if (nextEpisode) {
      if (this.media3PlaybackSession) {
        const appended =
          await this.appendEpisodeToActiveMedia3Queue(nextEpisode);
        if (!appended && !quiet && isCurrent())
          this.showNextEpisodeUnavailable();
        return;
      }
      await this.playEpisode(nextEpisode, 0, "normal", context);
      return;
    }

    try {
      const nextItem =
        await podcastApi.session.getCurrentListNext(finishedEpisodeId);
      if (!isCurrent() || !nextItem?.episode) {
        return;
      }
      if (this.media3PlaybackSession) {
        const appended = await this.appendEpisodeToActiveMedia3Queue(
          nextItem.episode,
        );
        if (!appended && !quiet && isCurrent())
          this.showNextEpisodeUnavailable();
        return;
      }
      await this.playEpisode(nextItem.episode, 0, "normal", context);
    } catch (error) {
      if (!isCurrent()) return;
      reportMobileActionFailure(error, {
        operation: "podcast.queue.next_item.load",
        severity: "warning",
      });
      if (!quiet) this.showNextEpisodeUnavailable();
    }
  }

  private showNextEpisodeUnavailable() {
    showNativeNotice({
      message: describeMessage("podcast:player.nextUnavailableNotice"),
      tone: "warning",
      dedupeKey: "podcast-next-episode-unavailable",
    });
  }

  private deferNativeAudioWork() {
    return new Promise<void>((resolve) => {
      InteractionManager.runAfterInteractions(() => {
        resolve();
      });
    });
  }

  private runDeferredAudioCommand(work: () => Promise<void>) {
    setTimeout(() => {
      work().catch((error) => {
        reportMobileActionFailure(error, {
          operation: "podcast.audio.deferred_command",
          severity: "warning",
        });
      });
    }, 0);
  }

  private getPreferredPlaybackRate() {
    const storeRate = normalizePlaybackRate(
      usePodcastStore.getState().playbackRate,
    );
    if (storeRate !== 1) {
      return storeRate;
    }

    return normalizePlaybackRate(useSettingsStore.getState().podcastSpeed);
  }

  private applyPlaybackRate(player: AudioPlayer, rate: number) {
    player.shouldCorrectPitch = true;
    player.setPlaybackRate(rate, PODCAST_PITCH_CORRECTION_QUALITY);
  }

  private startInitialPlaybackProbe({
    episode,
    allowProxyDirectFallback,
    isProxyUri,
    listeningMode,
    playbackContext,
    playbackGeneration,
    startPosition,
    uri,
  }: InitialPlaybackProbeInput) {
    this.clearInitialPlaybackProbe();
    if (!this.pendingInitialPlayback) return;
    if (playbackGeneration !== this.playerGeneration) return;

    const probe: InitialPlaybackProbe = {
      episode,
      allowProxyDirectFallback,
      hardTimer: null,
      cacheRecovery: this.isExpoCacheRecovering() ? "observed" : "none",
      isProxyUri,
      listeningMode,
      playbackContext,
      playbackGeneration,
      startPosition,
      uri,
    };
    this.armExpoHardTimeout(probe, INITIAL_PLAYBACK_HARD_TIMEOUT_MS, () => {
      void this.handleInitialPlaybackProbeHardTimeout(probe);
    });
    this.initialPlaybackProbe = probe;
  }

  private isExpoCacheRecovering(status = this.player?.currentStatus) {
    return (
      (status as { podcastCacheRecovering?: boolean } | undefined)
        ?.podcastCacheRecovering === true
    );
  }

  private noteExpoCacheRecovery(probe: ExpoPlaybackProbeTimer | null) {
    if (probe?.cacheRecovery === "none") probe.cacheRecovery = "observed";
  }

  private armExpoHardTimeout(
    probe: ExpoPlaybackProbeTimer,
    timeoutMs: number,
    onTimeout: () => void,
  ) {
    const check = () => {
      if (probe !== this.initialPlaybackProbe && probe !== this.resumeProbe) {
        return;
      }
      // The flag can clear when the replacement item is ready, before audio
      // actually plays. Remember that transition for this attempt only.
      if (this.isExpoCacheRecovering()) this.noteExpoCacheRecovery(probe);
      if (probe.cacheRecovery === "observed") {
        probe.cacheRecovery = "grace";
        probe.hardTimer = setTimeout(check, EXPO_CACHE_RECOVERY_GRACE_MS);
        return;
      }
      onTimeout();
    };
    probe.hardTimer = setTimeout(check, timeoutMs);
  }

  private clearInitialPlaybackProbe() {
    const probe = this.initialPlaybackProbe;
    if (!probe) return;
    if (probe.hardTimer) clearTimeout(probe.hardTimer);
    this.initialPlaybackProbe = null;
  }

  private getExpoPlaybackRetryPosition(fallbackStartPosition: number) {
    const store = usePodcastStore.getState();
    const playerPosition = this.player
      ? this.getPlayerPositionSeconds(this.player)
      : 0;
    return Math.max(
      getStoredPositionSeconds(store.position) ?? 0,
      playerPosition,
      fallbackStartPosition,
    );
  }

  private async handleInitialPlaybackProbeHardTimeout(
    probe: InitialPlaybackProbe,
  ) {
    if (probe.playbackGeneration !== this.playerGeneration) {
      this.clearInitialPlaybackProbe();
      return;
    }

    this.clearInitialPlaybackProbe();
    if (!this.pendingInitialPlayback || !this.player) return;

    const store = usePodcastStore.getState();
    if (store.currentEpisode?.id !== probe.episode.id) return;
    const retryStartPosition = this.getExpoPlaybackRetryPosition(
      probe.startPosition,
    );

    const directUri =
      typeof probe.episode.audio_url === "string"
        ? probe.episode.audio_url.trim()
        : "";
    if (
      probe.allowProxyDirectFallback &&
      probe.isProxyUri &&
      directUri &&
      directUri !== probe.uri
    ) {
      reportMobileActionFailure(
        { code: "proxy_playback_unconfirmed" },
        {
          operation: "podcast.audio.proxy_fallback",
          severity: "warning",
        },
      );
      await this.unload(retryStartPosition);
      if (this.playerGeneration !== probe.playbackGeneration) return;
      if (usePodcastStore.getState().currentEpisode?.id !== probe.episode.id) {
        return;
      }
      await this.playEpisode(
        probe.episode,
        retryStartPosition,
        probe.listeningMode,
        probe.playbackContext,
        { bypassProxy: true },
      );
      return;
    }

    this.failTimedOutExpoPlayback(retryStartPosition);
    reportMobileActionFailure(
      { code: "initial_playback_timeout" },
      { operation: "podcast.audio.initial_playback" },
    );
  }

  private startMedia3ResumeProbe(
    playbackGeneration: number,
    session: Media3AudioSession,
  ) {
    this.clearMedia3ResumeProbe();
    const probe: NonNullable<typeof this.media3ResumeProbe> = {
      playbackGeneration,
      session,
      initialPosition: this.media3PlaybackPositionSeconds,
      sawAdvancement: false,
      sawBuffering: false,
      softTimer: null,
      hardTimer: null,
    };
    probe.softTimer = setTimeout(() => {
      if (this.media3ResumeProbe !== probe) return;
      this.handleMedia3ResumeProbeSoftCheck(probe);
    }, RESUME_PROBE_SOFT_CHECK_MS);
    probe.hardTimer = setTimeout(() => {
      if (this.media3ResumeProbe !== probe) return;
      this.handleMedia3ResumeProbeHardTimeout(probe);
    }, RESUME_PROBE_HARD_TIMEOUT_MS);
    this.media3ResumeProbe = probe;
  }

  private clearMedia3ResumeProbe() {
    const probe = this.media3ResumeProbe;
    if (!probe) return;
    if (probe.softTimer) clearTimeout(probe.softTimer);
    if (probe.hardTimer) clearTimeout(probe.hardTimer);
    this.media3ResumeProbe = null;
  }

  private updateMedia3ResumeProbe(status: Media3PcmPlaybackStatus) {
    const probe = this.media3ResumeProbe;
    if (!probe || probe.session !== this.media3PlaybackSession) return;
    if (probe.playbackGeneration !== this.media3PlaybackGeneration) return;
    if (status.isBuffering) {
      probe.sawBuffering = true;
    }
    const currentTime = status.currentTime;
    if (
      Number.isFinite(currentTime) &&
      currentTime >
        probe.initialPosition + RESUME_POSITION_ADVANCE_THRESHOLD_SECONDS
    ) {
      probe.sawAdvancement = true;
      this.clearMedia3ResumeProbe();
    }
  }

  private handleMedia3ResumeProbeSoftCheck(
    probe: NonNullable<typeof this.media3ResumeProbe>,
  ) {
    if (
      probe.playbackGeneration !== this.media3PlaybackGeneration ||
      probe.session !== this.media3PlaybackSession
    ) {
      this.clearMedia3ResumeProbe();
      return;
    }
    if (probe.sawAdvancement) {
      this.clearMedia3ResumeProbe();
      return;
    }
    if (probe.sawBuffering) {
      return;
    }
    this.clearMedia3ResumeProbe();
    void this.rebuildMedia3PlaybackAfterStaleResume();
  }

  private handleMedia3ResumeProbeHardTimeout(
    probe: NonNullable<typeof this.media3ResumeProbe>,
  ) {
    if (
      probe.playbackGeneration !== this.media3PlaybackGeneration ||
      probe.session !== this.media3PlaybackSession
    ) {
      this.clearMedia3ResumeProbe();
      return;
    }
    this.clearMedia3ResumeProbe();
    if (probe.sawAdvancement) return;
    reportMobileActionFailure(
      { code: "resume_playback_timeout" },
      {
        operation: "podcast.media3_playback.resume_probe",
        severity: "warning",
      },
    );
    void this.rebuildMedia3PlaybackAfterStaleResume();
  }

  private startResumeProbe(commandId: number, player: AudioPlayer) {
    this.clearResumeProbe();
    const initialPosition = this.getPlayerPositionSeconds(player);
    const probe: NonNullable<typeof this.resumeProbe> = {
      commandId,
      player,
      initialPosition,
      sawAdvancement: false,
      sawBuffering: false,
      softTimer: null,
      hardTimer: null,
      cacheRecovery: this.isExpoCacheRecovering() ? "observed" : "none",
    };
    probe.softTimer = setTimeout(() => {
      if (this.resumeProbe !== probe) return;
      this.handleResumeProbeSoftCheck(probe);
    }, RESUME_PROBE_SOFT_CHECK_MS);
    this.armExpoHardTimeout(probe, RESUME_PROBE_HARD_TIMEOUT_MS, () => {
      this.handleResumeProbeHardTimeout(probe);
    });
    this.resumeProbe = probe;
  }

  private clearResumeProbe() {
    const probe = this.resumeProbe;
    if (!probe) return;
    if (probe.softTimer) clearTimeout(probe.softTimer);
    if (probe.hardTimer) clearTimeout(probe.hardTimer);
    this.resumeProbe = null;
  }

  private updateResumeProbe(
    status: PodcastPlaybackStatus,
    player: AudioPlayer,
  ) {
    const probe = this.resumeProbe;
    if (!probe || probe.player !== player) return;
    if (status.isBuffering) {
      probe.sawBuffering = true;
    }
    if (!status.isLoaded) return;
    const currentTime = status.currentTime;
    if (
      Number.isFinite(currentTime) &&
      currentTime >
        probe.initialPosition + RESUME_POSITION_ADVANCE_THRESHOLD_SECONDS
    ) {
      probe.sawAdvancement = true;
      this.clearResumeProbe();
    }
  }

  private handleResumeProbeSoftCheck(
    probe: NonNullable<typeof this.resumeProbe>,
  ) {
    if (
      probe.commandId !== this.audioCommandId ||
      probe.player !== this.player
    ) {
      this.clearResumeProbe();
      return;
    }
    if (probe.sawAdvancement) {
      this.clearResumeProbe();
      return;
    }
    const status = probe.player.currentStatus;
    // Native is actively loading - defer to the hard timeout safety net so that
    // legitimate slow CDN/redirect/buffering windows aren't cut short.
    if (probe.cacheRecovery !== "none" || this.isExpoCacheRecovering(status)) {
      this.noteExpoCacheRecovery(probe);
      return;
    }
    if (status?.isBuffering || probe.sawBuffering) {
      return;
    }
    // Player is alive but producing nothing (no advance, never buffered) -
    // rebuild from a fresh native session.
    this.clearResumeProbe();
    void this.rebuildCurrentEpisodeAfterStaleResume(
      probe.commandId,
      probe.player,
    );
  }

  private handleResumeProbeHardTimeout(
    probe: NonNullable<typeof this.resumeProbe>,
  ) {
    if (
      probe.commandId !== this.audioCommandId ||
      probe.player !== this.player
    ) {
      this.clearResumeProbe();
      return;
    }
    this.clearResumeProbe();
    if (probe.sawAdvancement) return;
    this.failTimedOutExpoPlayback(
      this.getExpoPlaybackRetryPosition(probe.initialPosition),
    );
    reportMobileActionFailure(
      { code: "resume_playback_timeout" },
      { operation: "podcast.audio.resume_probe" },
    );
  }

  private failTimedOutExpoPlayback(positionSeconds: number) {
    // Fence queued status/commands before pause can emit another native update.
    ++this.playerGeneration;
    ++this.audioCommandId;
    // Expo teardown is synchronous. Do not wait on the listening session's
    // network request to publish Retry, and never save the replacement item's
    // temporary zero position in place of the saved cursor.
    void this.unload(positionSeconds);
    const store = usePodcastStore.getState();
    const positionMillis = positionSeconds * 1000;
    store.setProgress(positionMillis, store.duration);
    store.setIsPlaying(false);
    store.setBuffering(false);
    store.setPlaybackError({
      category: "network_timeout",
      recoverable: true,
      positionMillis,
    });
  }

  private async rebuildCurrentEpisodeAfterStaleResume(
    commandId: number,
    player: AudioPlayer,
    preferredStartPosition?: number,
  ) {
    if (commandId !== this.audioCommandId || player !== this.player) {
      return;
    }

    const store = usePodcastStore.getState();
    const currentEpisode = store.currentEpisode;
    if (!currentEpisode) {
      this.pendingInitialPlayback = false;
      this.playbackIntent = null;
      store.setBuffering(false);
      store.setIsPlaying(false);
      return;
    }

    const playerPositionSeconds = this.getPlayerPositionSeconds(player);
    const storedPositionSeconds = getStoredPositionSeconds(store.position);
    const startPosition =
      preferredStartPosition ??
      (playerPositionSeconds > 0
        ? playerPositionSeconds
        : storedPositionSeconds);

    await this.unload();
    if (commandId !== this.audioCommandId) {
      return;
    }
    if (usePodcastStore.getState().currentEpisode?.id !== currentEpisode.id) {
      return;
    }

    await this.playEpisode(currentEpisode, startPosition);
  }

  private scheduleSessionSync(
    position: number,
    reason: ListeningSnapshotReason = "pause",
    isPlaying = false,
    options: SessionSyncOptions = {},
  ) {
    if (!this.sessionId) return;
    this.clearPendingSessionSync();
    this.pendingSyncTimer = setTimeout(() => {
      this.pendingSyncTimer = null;
      void this.syncSession(position, reason, isPlaying, options);
    }, 1000);
  }

  private clearPendingSessionSync() {
    if (!this.pendingSyncTimer) return;
    clearTimeout(this.pendingSyncTimer);
    this.pendingSyncTimer = null;
  }

  private getEffectiveIsPlaying(statusIsPlaying: boolean) {
    if (this.playbackIntent === null) {
      return statusIsPlaying;
    }

    if (statusIsPlaying === this.playbackIntent) {
      this.playbackIntent = null;
      return statusIsPlaying;
    }

    return this.playbackIntent;
  }

  private cleanupNativePlayer(player = this.player) {
    const activeHandle =
      player === this.player &&
      this.playbackHandle?.id === "expo-audio" &&
      this.playbackHandle.getExpoAudioPlayer?.() === player
        ? this.playbackHandle
        : null;
    if (player === this.player) {
      this.invitationAudio?.dispose();
      this.invitationAudio = null;
      this.playbackSubscription?.remove();
      this.playbackSubscription = null;
      this.clearInitialPlaybackProbe();
    }
    if (player) {
      try {
        player.pause();
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "podcast.audio.cleanup_pause",
          severity: "warning",
        });
      }
      try {
        if (activeHandle) {
          activeHandle.remove();
        } else {
          this.clearLockScreenControls(player);
          player.remove();
        }
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "podcast.audio.cleanup_remove",
          severity: "warning",
        });
      }
    }
    if (player === this.player) {
      this.player = null;
      this.iosPositionWriter = undefined;
      this.playbackHandle = null;
      this.isLoaded = false;
      this.currentLocalAudioUri = null;
      this.currentPlaybackAudioUri = null;
      this.currentPlaybackScopeId = null;
    }
  }

  private checkpointIosPosition(
    seconds: number,
    reason: "playing" | "pause" | "seek" | "finish",
  ) {
    if (!this.iosPositionWriter) return;
    const store = usePodcastStore.getState();
    void this.iosPositionWriter(
      seconds,
      store.duration / 1000,
      store.playbackRate,
      reason,
    )?.catch((error) => {
      reportMobileActionFailure(error, {
        operation: "podcast.position.checkpoint",
        severity: "warning",
      });
    });
  }

  private saveLocalPodcastPosition(
    episode: PodcastEpisode | null | undefined,
    positionSeconds: number,
    observedAt = Date.now(),
    scopeId = this.currentPlaybackScopeId,
  ) {
    if (!episode || !Number.isFinite(positionSeconds) || positionSeconds < 0)
      return;
    const report = (error: unknown) => {
      reportMobileActionFailure(error, {
        operation: "podcast.playback_position.device_save",
        severity: "warning",
      });
    };
    if (Platform.OS === "android") {
      // Capture the owner with the observation, not when a later async lookup
      // happens to finish. Never adopt an unscoped cursor for this account.
      if (!scopeId) return;
      try {
        return writeLocalPodcastPosition(scopeId, episode.id, {
          position_seconds: positionSeconds,
          position_updated_at_ms: observedAt,
          is_finished: episode.is_finished,
        });
      } catch (error) {
        report(error);
        return;
      }
    }
    getPodcastPositionStorageKey(episode.id)
      .then((key) =>
        mobileStorageAsync.setItem(key, positionSeconds.toString()),
      )
      .catch(report);
  }

  private setActiveLockScreenControls(
    player: AudioPlayer,
    episode: PodcastEpisode,
  ) {
    if (
      !this.shouldUseExpoLockScreenControls() ||
      this.lockScreenControlsUnavailable
    ) {
      return;
    }
    try {
      player.setActiveForLockScreen(
        true,
        buildLockScreenMetadata(episode),
        LOCK_SCREEN_OPTIONS,
      );
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.lock_screen_controls.activate",
        severity: "warning",
      });
      if (this.isLockScreenServiceBindingError(error)) {
        this.lockScreenControlsUnavailable = true;
      }
    }
  }

  private clearLockScreenControls(player = this.player) {
    if (
      !this.shouldUseExpoLockScreenControls() ||
      !player ||
      this.lockScreenControlsUnavailable
    ) {
      return;
    }
    try {
      player.clearLockScreenControls();
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.lock_screen_controls.clear",
        severity: "warning",
      });
    }
  }

  private isLockScreenServiceBindingError(error: unknown) {
    const message = (
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : ""
    ).toLowerCase();
    return (
      message.includes("service binding") ||
      message.includes("playback service") ||
      message.includes("enablebackgroundplayback")
    );
  }

  private shouldUseExpoLockScreenControls() {
    return Platform.OS !== "android";
  }

  private getActivePlaybackPositionSeconds() {
    if (this.media3PlaybackSession) {
      return this.media3PlaybackPositionSeconds;
    }

    if (this.player && this.isLoaded) {
      return this.getPlayerPositionSeconds(this.player);
    }

    return 0;
  }

  private getPlayerPositionSeconds(player: AudioPlayer) {
    const position = player.currentStatus?.currentTime ?? player.currentTime;
    return Number.isFinite(position) ? Math.max(0, position) : 0;
  }

  private getPlayerDurationSeconds(player: AudioPlayer) {
    const duration = player.currentStatus?.duration ?? player.duration;
    return Number.isFinite(duration) ? Math.max(0, duration) : 0;
  }

  private markCurrentEpisodeFinished(positionSeconds: number) {
    if (this.hasMarkedCurrentEpisodeFinished) return;

    const store = usePodcastStore.getState();
    const episode = store.currentEpisode;
    if (!episode?.id) return;

    this.hasMarkedCurrentEpisodeFinished = true;
    const safePositionSeconds = Math.max(
      0,
      Number.isFinite(positionSeconds) ? positionSeconds : 0,
    );
    const safeDurationSeconds = Math.max(
      safePositionSeconds,
      Number(episode.duration_seconds || 0),
    );
    const finishedEpisode = {
      ...episode,
      duration_seconds: safeDurationSeconds || episode.duration_seconds,
      position_seconds: safePositionSeconds,
      progress_percent: 100,
      is_finished: true,
    };

    store.setIsPlaying(false);
    store.setBuffering(false);
    store.setEpisode(finishedEpisode);
    this.saveLocalPodcastPosition(finishedEpisode, safePositionSeconds);
    useDownloadStore.getState().updateDownloadEpisode(
      episode.id,
      {
        duration_seconds: finishedEpisode.duration_seconds,
        position_seconds: safePositionSeconds,
        progress_percent: 100,
        is_finished: true,
      },
      this.currentPlaybackScopeId || undefined,
    );
    notifyContentProgressChanged({
      sourceType: "podcast",
      contentId: String(episode.id),
      status: "finished",
      origin: "mobile",
    });
  }

  private async syncSession(
    position: number,
    reason: ListeningSnapshotReason = "heartbeat",
    isPlaying = true,
    options: SessionSyncOptions = {},
  ) {
    const sessionId = this.sessionId;
    if (!sessionId) return;

    const request: SessionSyncRequest = {
      episodeId:
        options.episodeId ??
        usePodcastStore.getState().currentEpisode?.id ??
        null,
      isPlaying,
      options,
      position,
      reason,
      sessionId,
      sessionToken: this.sessionToken,
    };

    if (this.syncSessionInFlight) {
      this.queuedSessionSync = request;
      return this.syncSessionInFlight;
    }

    const syncPromise = this.drainSessionSyncQueue(request);
    this.syncSessionInFlight = syncPromise;
    try {
      await syncPromise;
    } finally {
      if (this.syncSessionInFlight === syncPromise) {
        this.syncSessionInFlight = null;
      }
    }
  }

  private async drainSessionSyncQueue(initialRequest: SessionSyncRequest) {
    let request: SessionSyncRequest | null = initialRequest;
    while (request) {
      await this.performSessionSync(request);
      request = this.queuedSessionSync;
      this.queuedSessionSync = null;
    }
  }

  private async performSessionSync({
    episodeId,
    isPlaying,
    options,
    position,
    reason,
    sessionId,
    sessionToken,
  }: SessionSyncRequest) {
    const requestSession = { sessionId, sessionToken };
    if (!this.isSessionSyncRequestCurrent(requestSession)) return;
    try {
      const shouldSyncPosition = options.syncPosition !== false;
      await this.commitListeningSnapshot(
        reason,
        position,
        isPlaying,
        Boolean(options.isFinished),
        options.durationSeconds,
      );

      // Local activity/progress owners replay their own durable writes. A
      // redundant legacy HTTP sync breaks retained playback without credentials.
      if (!shouldSyncPosition || typeof sessionId === "string") {
        return;
      }

      if (!this.isSessionSyncRequestCurrent(requestSession)) return;

      if (!episodeId) {
        return;
      }

      const deviceId = await this.getDeviceId();
      await podcastApi.syncPosition(
        episodeId,
        position,
        deviceId,
        Platform.OS === "ios" ? "ios" : "android",
      );
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.position.sync",
        severity: "warning",
      });
    }
  }

  private isSessionSyncRequestCurrent({
    sessionId,
    sessionToken,
  }: {
    sessionId: PodcastSessionIdentity;
    sessionToken: string | null;
  }) {
    return this.sessionId === sessionId && this.sessionToken === sessionToken;
  }

  private async commitListeningSnapshot(
    reason: ListeningSnapshotReason,
    position: number,
    isPlaying: boolean,
    isFinished: boolean,
    durationSecondsOverride?: number,
  ) {
    if (
      !this.sessionId ||
      (typeof this.sessionId === "number" && !this.sessionToken)
    )
      return;
    this.sessionSeq += 1;
    const store = usePodcastStore.getState();
    const durationSeconds =
      durationSecondsOverride !== undefined
        ? durationSecondsOverride
        : store.duration > 1
          ? store.duration / 1000
          : undefined;
    const payload = {
      session_id: this.sessionId,
      session_token: this.sessionToken,
      seq: this.sessionSeq,
      client_ts_ms: Date.now(),
      position_seconds: Math.max(0, position),
      ...(durationSeconds !== undefined && Number.isFinite(durationSeconds)
        ? { duration_seconds: durationSeconds }
        : {}),
      playback_rate: normalizePlaybackRate(store.playbackRate),
      is_playing: isPlaying,
      is_interacting: false,
      reason,
      is_finished: isFinished,
    };

    if (reason === "end") {
      await podcastApi.session.endV2(payload);
      return;
    }

    await podcastApi.session.ingestV2(payload);
  }

  private async endSession(
    position: number,
    isFinished: boolean,
    durationSeconds?: number,
  ) {
    const sessionId = this.sessionId;
    const sessionToken = this.sessionToken;
    const sessionEpisodeId = this.sessionEpisodeId;
    if (!sessionId || (typeof sessionId === "number" && !sessionToken)) return;
    try {
      await this.commitListeningSnapshot(
        "end",
        position,
        false,
        isFinished,
        durationSeconds,
      );
      if (
        this.sessionId === sessionId &&
        this.sessionToken === sessionToken &&
        this.sessionEpisodeId === sessionEpisodeId
      ) {
        this.sessionId = null; // Clear session so we don't update again
        this.sessionToken = null;
        this.sessionEpisodeId = null;
        this.sessionSeq = 0;
      }
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "podcast.session.end",
        severity: "warning",
      });
    }
  }
}

export const audioService = new AudioService();
