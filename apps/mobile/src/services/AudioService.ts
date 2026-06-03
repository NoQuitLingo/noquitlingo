import {
  createAudioPlayer,
  setAudioModeAsync,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";
import {
  usePodcastStore,
  useDownloadStore,
  useSettingsStore,
} from "@lumoralingo/store";
import { notifyContentProgressChanged } from "@lumoralingo/shared";
import {
  authService,
  podcastApi,
  type ListeningMode,
  type ListeningSnapshotReason,
  type PodcastEpisode,
} from "@lumoralingo/api";
import { getInfoAsync } from "expo-file-system/legacy";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { InteractionManager, Platform } from "react-native";
import { getActiveMobilePersistenceScope } from "../lib/persistenceScope";
import { getScopedPodcastDownload } from "../features/podcast/downloadScope";
import {
  isMedia3AudioAvailable,
  startMedia3PcmTap,
  startMedia3Audio,
  type Media3PcmPlaybackStatus,
  type Media3AudioSession,
} from "../features/podcast/media3Audio";
import type {
  MobileLiveCaptionAudioInput,
  MobileLiveCaptionSampleSubscription,
} from "../features/podcast/mobileLiveCaptionController";
import { buildPodcastBackendProxyPlaybackUri } from "../utils/podcastProxyUrl";
import {
  buildLockScreenMetadata,
  buildMedia3PodcastMetadata,
  buildPodcastMetadataFingerprint,
  getDurationMillis,
  getPodcastPositionStorageKey,
  getStoredPositionSeconds,
  normalizePlaybackRate,
} from "./audioServiceHelpers";

const PODCAST_SESSION_HEARTBEAT_MS = 5000;
const RESUME_PROBE_SOFT_CHECK_MS = 4000;
const RESUME_PROBE_HARD_TIMEOUT_MS = 15000;
const RESUME_POSITION_ADVANCE_THRESHOLD_SECONDS = 0.3;
const LOCK_SCREEN_OPTIONS = {
  showSeekBackward: true,
  showSeekForward: true,
};
const IS_REACT_NATIVE_DEV = typeof __DEV__ !== "undefined" && __DEV__;
const ENABLE_ANDROID_MEDIA3_PODCAST_BACKEND = IS_REACT_NATIVE_DEV;
const ENABLE_ANDROID_MEDIA3_PCM_TAP_CC = true;
const PODCAST_PITCH_CORRECTION_QUALITY = "medium";
const PODCAST_REPLAY_END_EPSILON_SECONDS = 3;

type PodcastPlaybackContext =
  | { mode: "single" }
  | {
      mode: "playlist";
      playlistId: string;
      playlistName?: string;
      queue: PodcastEpisode[];
    };

interface EpisodeBatchItem {
  episode: PodcastEpisode;
}

class AudioService {
  private player: AudioPlayer | null = null;
  private playbackSubscription: { remove: () => void } | null = null;
  private isLoaded = false;
  private _statusUpdateInterval: NodeJS.Timeout | null = null;

  // Session Tracking
  private sessionId: number | null = null;
  private sessionToken: string | null = null;
  private sessionSeq = 0;
  private lastApiSyncTimestamp = 0; // For throttling API calls
  private lastLocalSaveTimestamp = 0; // For throttling local storage writes
  private deviceId: string | null = null;
  private playbackIntent: boolean | null = null;
  private pendingInitialPlayback = false;
  private playerGeneration = 0;
  private audioCommandId = 0;
  private pendingSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private resumeProbe: {
    commandId: number;
    player: AudioPlayer;
    initialPosition: number;
    sawAdvancement: boolean;
    sawBuffering: boolean;
    softTimer: ReturnType<typeof setTimeout> | null;
    hardTimer: ReturnType<typeof setTimeout> | null;
  } | null = null;
  private currentLocalAudioUri: string | null = null;
  private currentPlaybackAudioUri: string | null = null;
  private currentPlaybackScopeId: string | null = null;
  private hasMarkedCurrentEpisodeFinished = false;
  private media3PlaybackDurationSeconds = 0;
  private media3PlaybackGeneration = 0;
  private media3PlaybackPositionSeconds = 0;
  private media3PlaybackSession: Media3AudioSession | null = null;
  private media3TapLiveCaptionControls: Media3AudioSession | null = null;
  private media3TapLiveCaptionPlayer: AudioPlayer | null = null;
  private media3TapLiveCaptionPositionSeconds: number | null = null;
  private playbackContext: PodcastPlaybackContext = { mode: "single" };
  private lockScreenControlsUnavailable = false;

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
    } catch (e) {
      console.error("AudioService init failed:", e);
    }
  }

  isLiveCaptionSamplingAvailable(audioUri?: string | null) {
    if (Platform.OS === "android") {
      const androidAudioUri =
        this.currentLocalAudioUri || this.currentPlaybackAudioUri || audioUri;
      if (this.media3PlaybackSession) {
        return Boolean(this.isLoaded && androidAudioUri && isMedia3AudioAvailable());
      }
      if (ENABLE_ANDROID_MEDIA3_PCM_TAP_CC) {
        return Boolean(
          this.player &&
            this.isLoaded &&
            androidAudioUri &&
            isMedia3AudioAvailable(),
        );
      }
      return false;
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

    try {
      const playQueue = await podcastApi.appendEpisodeToPlayQueueForPlay(
        episode.id,
      );
      const queueEpisodeIds = playQueue.items.map((item) => item.episode_id);
      const batch = (await podcastApi.getEpisodesBatch(
        queueEpisodeIds,
      )) as EpisodeBatchItem[];
      const batchById = new Map(
        batch.map((item) => [item.episode.id, item.episode]),
      );
      const queue = queueEpisodeIds
        .map((episodeId) => batchById.get(episodeId))
        .filter((item): item is PodcastEpisode => Boolean(item));

      return {
        mode: "playlist",
        playlistId: playQueue.id,
        playlistName: playQueue.name,
        queue: queue.length > 0 ? queue : [episode],
      };
    } catch (error) {
      console.warn("[AudioService] Failed to update Play Queue:", error);
      return { mode: "single" };
    }
  }

  private toSessionPlaybackContext(context: PodcastPlaybackContext) {
    if (context.mode !== "playlist") {
      return undefined;
    }
    return { mode: "playlist" as const, playlistId: context.playlistId };
  }

  async startLiveCaptionSampleStream(
    listener: (sample: MobileLiveCaptionAudioInput) => void,
    audioUri?: string | null,
    _captionLookaheadSeconds?: number,
  ): Promise<MobileLiveCaptionSampleSubscription | null> {
    if (Platform.OS === "android" && this.media3PlaybackSession && this.isLoaded) {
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
      console.warn(
        "[AudioService] Failed to start Live CC audio sampling:",
        this.describeSyncError(error),
      );
      return null;
    }
  }

  private async startMedia3TapLiveCaptionSampleStream(
    listener: (sample: MobileLiveCaptionAudioInput) => void,
    uri: string,
    player: AudioPlayer,
  ): Promise<MobileLiveCaptionSampleSubscription | null> {
    if (!isMedia3AudioAvailable()) {
      return null;
    }

    const store = usePodcastStore.getState();
    const wasPlaying = store.isPlaying;
    const startPositionSeconds = this.getPlayerPositionSeconds(player);
    this.media3TapLiveCaptionControls?.remove();
    this.media3TapLiveCaptionControls = null;
    this.media3TapLiveCaptionPlayer = player;
    this.media3TapLiveCaptionPositionSeconds = startPositionSeconds;

    try {
      player.pause();
    } catch (error) {
      console.warn(
        "[AudioService] Failed to pause expo-audio for Media3 tap:",
        this.describeSyncError(error),
      );
    }
    store.setIsPlaying(wasPlaying);
    store.setBuffering(false);

    let media3TapChunkCount = 0;
    const tapSession = await startMedia3Audio(
      {
        isPlaying: wasPlaying,
        playbackRate: normalizePlaybackRate(store.playbackRate),
        startPositionSeconds,
        uri,
      },
      {
        onChunk: (chunk) => {
          media3TapChunkCount += 1;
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
            console.log("[AudioService] Media3 playback cache", {
              sourceGeneration: event.sourceGeneration,
              type: event.type,
            });
            return;
          }
          if (event.type === "tap_worker_error" || event.type === "player_error") {
            console.warn("[AudioService] Media3 PCM tap event:", event);
          }
        },
      },
    );

    if (!tapSession) {
      this.clearMedia3TapLiveCaptionState(tapSession);
      if (wasPlaying) {
        try {
          player.play();
        } catch (error) {
          console.warn(
            "[AudioService] Failed to restore expo-audio after Media3 tap startup error:",
            this.describeSyncError(error),
          );
        }
      }
      return null;
    }

    this.media3TapLiveCaptionControls = tapSession;
    let removed = false;
    return {
      pause: () => {
        tapSession.pause();
        usePodcastStore.getState().setIsPlaying(false);
        usePodcastStore.getState().setBuffering(false);
      },
      remove: () => {
        if (removed) return;
        removed = true;
        const restorePositionSeconds = this.media3TapLiveCaptionPositionSeconds;
        const shouldResumeExpoPlayer = usePodcastStore.getState().isPlaying;
        console.log("[AudioService] Media3 PCM tap final stats", {
          chunkCount: media3TapChunkCount,
          stats: tapSession.getStats(),
        });
        tapSession.remove();
        this.clearMedia3TapLiveCaptionState(tapSession);
        this.restoreExpoPlaybackAfterMedia3Tap(
          player,
          restorePositionSeconds,
          shouldResumeExpoPlayer,
        );
      },
      resume: () => {
        tapSession.resume();
        usePodcastStore.getState().setIsPlaying(true);
        usePodcastStore.getState().setBuffering(false);
      },
      seek: (seconds) => {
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

    const tapSubscription = await startMedia3PcmTap((chunk) => {
      listener({
        channelCount: 1,
        mediaEndTime: chunk.mediaEndTime,
        mediaStartTime: chunk.mediaStartTime,
        pcm16Base64: chunk.pcm16Base64,
        sampleRate: 16000,
      });
    });

    if (tapSubscription) {
      console.log("[AudioService] Live CC using Media3 PCM tap");
      return {
        pause: () => tapSubscription.pause?.(),
        remove: () => tapSubscription.remove(),
        resume: () => tapSubscription.resume?.(),
        seek: (seconds) => {
          const safeSeconds = Math.max(0, seconds);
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

  private clearMedia3TapLiveCaptionState(
    controls: Media3AudioSession | null,
  ) {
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
      if (typeof positionSeconds === "number" && Number.isFinite(positionSeconds)) {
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

  async playEpisode(
    episode: PodcastEpisode,
    startPosition?: number,
    listeningMode: ListeningMode = "normal",
    playbackContext?: PodcastPlaybackContext,
  ) {
    const store = usePodcastStore.getState();
    const playbackRate = this.getPreferredPlaybackRate();
    const savedPosition = Number(
      episode.position_seconds ?? (episode as any).current_position ?? 0,
    );
    const savedDuration = Number(episode.duration_seconds ?? 0);
    const hasExplicitStartPosition =
      typeof startPosition === "number" && Number.isFinite(startPosition);
    const shouldReplayFinishedFromBeginning =
      this.shouldReplayFinishedEpisodeFromBeginning(
        episode,
        startPosition,
        savedPosition,
        savedDuration,
      );
    const resolvedStartPosition =
      hasExplicitStartPosition
        ? Math.max(0, startPosition)
        : shouldReplayFinishedFromBeginning
          ? 0
        : Math.max(0, Number.isFinite(savedPosition) ? savedPosition : 0);

    // If playing same episode, just toggle or ensure playing
    if (
      store.currentEpisode?.id === episode.id &&
      (this.player || this.media3PlaybackSession) &&
      !hasExplicitStartPosition &&
      !shouldReplayFinishedFromBeginning
    ) {
      if (playbackContext) {
        this.playbackContext = playbackContext;
      }
      if (
        buildPodcastMetadataFingerprint(episode) !==
        buildPodcastMetadataFingerprint(store.currentEpisode)
      ) {
        store.setEpisode(episode);
        if (this.player) {
          this.updateEpisodeMetadata(episode);
        }
        // Media3 currently accepts metadata only at session start; keep store
        // metadata fresh, but do not imply native lock-screen metadata changed.
      }
      if (!store.isPlaying) {
        void this.resume();
      }
      return;
    }

    const playbackGeneration = ++this.playerGeneration;
    ++this.audioCommandId;
    this.clearPendingSessionSync();
    this.clearResumeProbe();
    this.currentPlaybackScopeId = null;
    this.hasMarkedCurrentEpisodeFinished = false;
    store.setRate(playbackRate);

    // Update Store
    store.setEpisode(episode);
    const initialDurationMillis = getDurationMillis(episode.duration_seconds);
    const initialPositionMillis = resolvedStartPosition * 1000;
    store.setProgress(
      initialDurationMillis > 0
        ? Math.min(initialPositionMillis, initialDurationMillis)
        : 0,
      initialDurationMillis > 0 ? initialDurationMillis : 1,
    );
    store.setBuffering(true);
    store.setIsPlaying(false);
    this.pendingInitialPlayback = true;
    this.playbackIntent = null;

    if (this.player || this.media3PlaybackSession) {
      await this.unload();
    }
    if (playbackGeneration !== this.playerGeneration) return;

    const effectivePlaybackContext = await this.resolvePlaybackContextForEpisode(
      episode,
      listeningMode,
      playbackContext,
    );
    if (playbackGeneration !== this.playerGeneration) return;
    this.playbackContext = effectivePlaybackContext;

    await this.deferNativeAudioWork();
    if (playbackGeneration !== this.playerGeneration) return;

    this.pendingInitialPlayback = true;

    // Determine URI (Local vs Network)
    let uri = episode.audio_url;
    let localAudioUri: string | null = null;
    const downloadState = useDownloadStore.getState();
    const downloadScope = await getActiveMobilePersistenceScope();
    if (playbackGeneration !== this.playerGeneration) return;
    this.currentPlaybackScopeId = downloadScope.scopeId;
    const download = getScopedPodcastDownload(
      downloadState.downloads,
      episode.id,
      downloadScope.scopeId,
    );

    if (download) {
      const fileInfo = await getInfoAsync(download.localPath);
      if (playbackGeneration !== this.playerGeneration) return;
      if (fileInfo.exists) {
        console.log("Playing from local cache:", download.localPath);
        uri = download.localPath;
        localAudioUri = download.localPath;
      }
    }

    if (
      !localAudioUri &&
      useSettingsStore.getState().podcastProxyPlaybackEnabled
    ) {
      uri = await buildPodcastBackendProxyPlaybackUri(episode.id);
      if (playbackGeneration !== this.playerGeneration) return;
    }

    // Guard against null/undefined URI
    if (!uri) {
      console.error("No playback URI available for episode:", episode.id);
      this.pendingInitialPlayback = false;
      this.playbackIntent = null;
      store.setBuffering(false);
      store.setIsPlaying(false);
      return;
    }

    // Reset Session State
    this.sessionId = null;
    this.sessionToken = null;
    this.sessionSeq = 0;
    this.lastApiSyncTimestamp = Date.now();

    if (this.shouldUseMedia3PodcastBackend()) {
      const startedMedia3 = await this.startMedia3PodcastPlayback({
        episode,
        listeningMode,
        localAudioUri,
        playbackGeneration,
        playbackRate,
        resolvedStartPosition,
        uri,
      });
      if (startedMedia3 || playbackGeneration !== this.playerGeneration) {
        return;
      }
    }

    let createdPlayer: AudioPlayer | null = null;

    try {
      const player = createAudioPlayer({ uri }, { updateInterval: 500 });
      createdPlayer = player;

      this.player = player;
      this.isLoaded = true;
      this.currentLocalAudioUri = localAudioUri;
      this.currentPlaybackAudioUri = uri;
      this.playbackSubscription = player.addListener(
        "playbackStatusUpdate",
        (status) => {
          void this.onPlaybackStatusUpdate(status, player, playbackGeneration);
        },
      );
      this.applyPlaybackRate(player, playbackRate);
      this.setActiveLockScreenControls(player, episode);
      if (resolvedStartPosition > 0) {
        await player.seekTo(resolvedStartPosition);
        if (playbackGeneration !== this.playerGeneration) {
          this.cleanupNativePlayer(player);
          return;
        }
      }
      player.play();

      // Start Session Backend
      try {
        const sessionPlaybackContext = this.toSessionPlaybackContext(
          effectivePlaybackContext,
        );
        const res = sessionPlaybackContext
          ? await podcastApi.session.startV2(
              episode.id,
              listeningMode,
              sessionPlaybackContext,
            )
          : await podcastApi.session.startV2(episode.id, listeningMode);
        if (playbackGeneration !== this.playerGeneration) return;
        if (res && res.session_id) {
          this.sessionId = res.session_id;
          this.sessionToken = res.session_token;
          this.sessionSeq = 0;
          const initialSnapshotPosition = Math.max(
            this.getPlayerPositionSeconds(player),
            resolvedStartPosition,
          );
          await this.commitListeningSnapshot(
            "manual",
            initialSnapshotPosition,
            true,
            false,
          ).catch((snapshotError) => {
            console.warn(
              "[AudioService] Failed to anchor v2 session:",
              this.describeSyncError(snapshotError),
            );
          });
          notifyContentProgressChanged({
            sourceType: "podcast",
            contentId: String(episode.id),
            status: "progress",
            origin: "mobile",
          });
        }
      } catch (e) {
        console.error("[AudioService] Failed to start v2 session:", e);
      }
    } catch (error) {
      console.error("Failed to load sound", error);
      if (createdPlayer) {
        this.cleanupNativePlayer(createdPlayer);
      }
      if (playbackGeneration !== this.playerGeneration) return;
      this.pendingInitialPlayback = false;
      this.playbackIntent = null;
      store.setBuffering(false);
      store.setIsPlaying(false);
    }
  }

  private async startMedia3PodcastPlayback({
    episode,
    listeningMode,
    localAudioUri,
    playbackGeneration,
    playbackRate,
    resolvedStartPosition,
    uri,
  }: {
    episode: PodcastEpisode;
    listeningMode: ListeningMode;
    localAudioUri: string | null;
    playbackGeneration: number;
    playbackRate: number;
    resolvedStartPosition: number;
    uri: string;
  }): Promise<boolean> {
    if (!isMedia3AudioAvailable()) {
      return false;
    }

    const media3Metadata = buildMedia3PodcastMetadata(episode);
    const session = await startMedia3Audio(
      {
        ...media3Metadata,
        emitPcm: false,
        isPlaying: true,
        playbackRate,
        startPositionSeconds: resolvedStartPosition,
        uri,
      },
      {
        onEvent: (event) => {
          if (this.isMedia3CacheProbeEvent(event.type)) {
            console.log("[AudioService] Media3 playback cache", {
              sourceGeneration: event.sourceGeneration,
              type: event.type,
            });
            return;
          }
          if (event.type === "tap_worker_error" || event.type === "player_error") {
            console.warn("[AudioService] Media3 playback event:", event);
          }
        },
        onStatus: (status) => {
          void this.onMedia3PlaybackStatusUpdate(status, playbackGeneration);
        },
      },
    );

    if (!session) {
      return false;
    }

    if (playbackGeneration !== this.playerGeneration) {
      session.remove();
      return true;
    }

    this.media3PlaybackSession = session;
    this.media3PlaybackGeneration = playbackGeneration;
    this.media3PlaybackPositionSeconds = resolvedStartPosition;
    this.media3PlaybackDurationSeconds = media3Metadata.durationSeconds ?? 0;
    this.currentLocalAudioUri = localAudioUri;
    this.currentPlaybackAudioUri = uri;
    this.isLoaded = true;
    this.player = null;

    try {
      const sessionPlaybackContext = this.toSessionPlaybackContext(
        this.playbackContext,
      );
      const res = sessionPlaybackContext
        ? await podcastApi.session.startV2(
            episode.id,
            listeningMode,
            sessionPlaybackContext,
          )
        : await podcastApi.session.startV2(episode.id, listeningMode);
      if (playbackGeneration !== this.playerGeneration) return true;
      if (res && res.session_id) {
        this.sessionId = res.session_id;
        this.sessionToken = res.session_token;
        this.sessionSeq = 0;
        const initialSnapshotPosition = Math.max(
          this.media3PlaybackPositionSeconds,
          resolvedStartPosition,
        );
        await this.commitListeningSnapshot(
          "manual",
          initialSnapshotPosition,
          true,
          false,
        ).catch((snapshotError) => {
          console.warn(
            "[AudioService] Failed to anchor v2 session:",
            this.describeSyncError(snapshotError),
          );
        });
        notifyContentProgressChanged({
          sourceType: "podcast",
          contentId: String(episode.id),
          status: "progress",
          origin: "mobile",
        });
      }
    } catch (e) {
      console.error("[AudioService] Failed to start v2 session:", e);
    }

    return true;
  }

  private shouldUseMedia3PodcastBackend() {
    return (
      Platform.OS === "android" &&
      ENABLE_ANDROID_MEDIA3_PODCAST_BACKEND &&
      isMedia3AudioAvailable()
    );
  }

  private isMedia3CacheProbeEvent(type: string) {
    return (
      type === "cache_enabled" ||
      type === "cache_bypassed" ||
      type === "cache_unavailable"
    );
  }

  updateEpisodeMetadata(episode: PodcastEpisode) {
    const currentEpisode = usePodcastStore.getState().currentEpisode;
    if (
      this.lockScreenControlsUnavailable ||
      !this.player ||
      currentEpisode?.id !== episode.id
    ) {
      return;
    }

    try {
      this.player.updateLockScreenMetadata(buildLockScreenMetadata(episode));
    } catch (error) {
      console.warn(
        "[AudioService] Failed to update lock screen metadata:",
        this.describeSyncError(error),
      );
      if (this.isLockScreenServiceBindingError(error)) {
        this.lockScreenControlsUnavailable = true;
      }
    }
  }

  async pause() {
    if (this.media3PlaybackSession) {
      const store = usePodcastStore.getState();
      this.pendingInitialPlayback = false;
      this.playbackIntent = false;
      this.clearResumeProbe();
      store.setIsPlaying(false);
      store.setBuffering(false);
      this.media3PlaybackSession.pause();
      this.scheduleSessionSync(this.media3PlaybackPositionSeconds, "pause", false);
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
        this.scheduleSessionSync(this.getPlayerPositionSeconds(player));
      });
    }
  }

  async resume() {
    const store = usePodcastStore.getState();
    const currentEpisode = store.currentEpisode;

    if (currentEpisode) {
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
        this.shouldReplayFinishedEpisodeFromBeginning(
          currentEpisode,
          undefined,
          playbackPositionSeconds,
          playbackDurationSeconds,
        )
      ) {
        await this.playEpisode(currentEpisode);
        return;
      }
    }

    if (this.media3PlaybackSession) {
      this.clearResumeProbe();
      this.pendingInitialPlayback = true;
      this.playbackIntent = true;
      store.setBuffering(true);
      store.setIsPlaying(false);
      this.media3PlaybackSession.resume();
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
          console.warn(
            "[AudioService] Resume failed, rebuilding player:",
            this.describeSyncError(error),
          );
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

  private shouldReplayFinishedEpisodeFromBeginning(
    episode: PodcastEpisode,
    startPosition?: number,
    playbackPositionSeconds?: number,
    playbackDurationSeconds?: number,
  ) {
    const hasExplicitStartPosition =
      typeof startPosition === "number" && Number.isFinite(startPosition);
    const savedPosition = Number(
      playbackPositionSeconds ??
        episode.position_seconds ??
        (episode as any).current_position ??
        0,
    );
    const savedDuration = Number(
      playbackDurationSeconds ?? episode.duration_seconds ?? 0,
    );

    return (
      !hasExplicitStartPosition &&
      Boolean(episode.is_finished) &&
      Number.isFinite(savedPosition) &&
      Number.isFinite(savedDuration) &&
      savedDuration > 0 &&
      savedPosition >= savedDuration - PODCAST_REPLAY_END_EPSILON_SECONDS
    );
  }

  async seek(millis: number) {
    if (this.media3PlaybackSession) {
      const currentStore = usePodcastStore.getState();
      const durationMillis =
        this.media3PlaybackDurationSeconds * 1000 ||
        (currentStore.duration > 1 ? currentStore.duration : 0);
      const safeMillis = durationMillis > 0
        ? Math.max(0, Math.min(millis, durationMillis))
        : Math.max(0, millis);
      const safeSeconds = safeMillis / 1000;
      this.media3PlaybackPositionSeconds = safeSeconds;
      this.media3PlaybackSession.seek(safeSeconds);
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
      currentStore.setProgress(safeMillis, Math.max(durationMillis, safeMillis, 1));
      return;
    }

    if (this.player && this.isLoaded) {
      const durationMillis =
        this.getPlayerDurationSeconds(this.player) * 1000 || millis;
      const safeMillis = Math.max(0, Math.min(millis, durationMillis));
      await this.player.seekTo(safeMillis / 1000);
      // Sync after seek? Maybe not strictly necessary, update interval will catch it
    }
  }

  async setRate(rate: number) {
    const safeRate = normalizePlaybackRate(rate);
    usePodcastStore.getState().setRate(safeRate);
    useSettingsStore.getState().setPodcastSpeed(safeRate);

    if (this.media3PlaybackSession) {
      this.media3PlaybackSession.setPlaybackRate(safeRate);
      return;
    }

    if (this.media3TapLiveCaptionControls) {
      this.media3TapLiveCaptionControls.setPlaybackRate(safeRate);
      return;
    }

    if (this.player && this.isLoaded) {
      this.applyPlaybackRate(this.player, safeRate);
    }
  }

  async unload() {
    if (this.media3PlaybackSession) {
      const shouldEndSession = Boolean(this.sessionId);
      const finalPosition = this.media3PlaybackPositionSeconds;
      this.clearPendingSessionSync();
      this.media3PlaybackSession.remove();
      this.media3PlaybackSession = null;
      this.media3PlaybackDurationSeconds = 0;
      this.media3PlaybackGeneration = 0;
      this.media3PlaybackPositionSeconds = 0;
      this.currentLocalAudioUri = null;
      this.currentPlaybackAudioUri = null;
      this.currentPlaybackScopeId = null;
      this.isLoaded = false;
      this.pendingInitialPlayback = false;
      this.playbackIntent = null;
      this.clearResumeProbe();

      if (shouldEndSession) {
        await this.endSession(finalPosition, false);
      }
      return;
    }

    if (this.player) {
      const player = this.player;
      this.clearPendingSessionSync();
      const isCurrentPlayer = player === this.player;
      const shouldEndSession = Boolean(this.sessionId);
      let finalPosition = 0;

      if (shouldEndSession) {
        try {
          finalPosition = this.getPlayerPositionSeconds(player);
        } catch (e) {
          console.warn("Error getting status on unload:", e);
        }
      }

      this.cleanupNativePlayer(player);
      if (isCurrentPlayer) {
        this.pendingInitialPlayback = false;
        this.playbackIntent = null;
        this.clearResumeProbe();
      }

      // End session if active
      if (shouldEndSession) {
        await this.endSession(finalPosition, false); // Unload = stop = not finished (unless already finished)
      }
    }
  }

  async checkpoint() {
    if (this.media3PlaybackSession && this.isLoaded && this.sessionId) {
      try {
        await this.syncSession(this.media3PlaybackPositionSeconds);
      } catch (e) {
        console.warn("[AudioService] Checkpoint failed:", e);
      }
      return;
    }

    if (this.player && this.isLoaded && this.sessionId) {
      try {
        await this.syncSession(this.getPlayerPositionSeconds(this.player));
      } catch (e) {
        console.warn("[AudioService] Checkpoint failed:", e);
      }
    }
  }

  private async getDeviceId(): Promise<string> {
    if (this.deviceId) return this.deviceId;
    let id = await AsyncStorage.getItem("device_unique_id");
    if (!id) {
      id =
        Math.random().toString(36).substring(2, 15) +
        Math.random().toString(36).substring(2, 15);
      await AsyncStorage.setItem("device_unique_id", id);
    }
    this.deviceId = id;
    return id;
  }

  private onPlaybackStatusUpdate = async (
    status: AudioStatus,
    player = this.player,
    playerGeneration = this.playerGeneration,
  ) => {
    if (player && player !== this.player) return;
    if (playerGeneration !== this.playerGeneration) return;
    if (player && player === this.media3TapLiveCaptionPlayer) {
      return;
    }

    if (player) {
      this.updateResumeProbe(status, player);
    }

    const store = usePodcastStore.getState();

    if (!status.isLoaded) {
      const wasPlaying = store.isPlaying;
      const hasPlaybackError = Boolean((status as { error?: unknown }).error);
      if (this.pendingInitialPlayback && !hasPlaybackError && !wasPlaying) {
        store.setIsPlaying(false);
        store.setBuffering(true);
        return;
      }
      const positionSeconds = getStoredPositionSeconds(store.position);
      this.pendingInitialPlayback = false;
      this.playbackIntent = null;
      this.isLoaded = false;
      this.clearResumeProbe();
      store.setIsPlaying(false);
      store.setBuffering(false);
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
      const knownDurationMillis = reportedDurationMillis || fallbackDurationMillis;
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
      }
      store.setProgress(positionMillis, durationMillis);
      store.setIsPlaying(effectiveIsPlaying);
      store.setBuffering(
        Boolean(
          (status.isBuffering || isWaitingForInitialPlayback) &&
            !effectiveIsPlaying,
        ),
      );

      // Track heartbeat timing
      if (effectiveIsPlaying) {
        const now = Date.now();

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
          this.saveLocalPodcastPosition(store.currentEpisode, status.currentTime);
          this.scheduleSessionSync(status.currentTime, "pause", false);
        }
      }

      // Mark as finished if very close to end (3-second buffer for playback rate edge cases)
      // This prevents 95% stuck issue when using 1.5x or 2x speed
      const positionSec = status.currentTime;
      const durationSec = knownDurationMillis > 0 ? knownDurationMillis / 1000 : 0;
      const isNearEnd = durationSec > 0 && positionSec >= durationSec - 3;
      const shouldFinishFromNearEnd = Boolean(
        isNearEnd && effectiveIsPlaying && status.playing && !status.isBuffering,
      );
      const finishedPositionSec = durationSec || positionSec;

      if (status.didJustFinish || shouldFinishFromNearEnd) {
        const alreadyMarkedFinished = this.hasMarkedCurrentEpisodeFinished;
        const finishedEpisodeId = store.currentEpisode?.id;
        if (!alreadyMarkedFinished) {
          store.setIsPlaying(false);
          this.clearResumeProbe();
          this.clearLockScreenControls();
          this.markCurrentEpisodeFinished(finishedPositionSec);
          if (this.sessionId) {
            await this.endSession(finishedPositionSec, true);
          }
          if (playerGeneration !== this.playerGeneration) return;
          if (usePodcastStore.getState().currentEpisode?.id !== finishedEpisodeId) {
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
    if (!this.media3PlaybackSession) return;
    if (playerGeneration !== this.media3PlaybackGeneration) return;

    const store = usePodcastStore.getState();
    const wasPlaying = store.isPlaying;
    const positionSeconds = Number.isFinite(status.currentTime)
      ? Math.max(0, status.currentTime)
      : 0;
    const reportedDurationSeconds = Number.isFinite(status.duration)
      ? Math.max(0, status.duration)
      : 0;
    const fallbackDurationSeconds =
      this.media3PlaybackDurationSeconds ||
      (store.duration > 1 ? store.duration / 1000 : 0);
    const durationSeconds = reportedDurationSeconds || fallbackDurationSeconds;
    const reportedPositionMillis = positionSeconds * 1000;
    const durationMillis = durationSeconds > 0 ? durationSeconds * 1000 : 1;
    const positionMillis = durationSeconds > 0
      ? Math.min(reportedPositionMillis, durationMillis)
      : 0;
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
    }

    this.media3PlaybackPositionSeconds = positionSeconds;
    if (durationSeconds > 0) {
      this.media3PlaybackDurationSeconds = durationSeconds;
    }
    store.setProgress(positionMillis, durationMillis);
    store.setIsPlaying(effectiveIsPlaying);
    store.setBuffering(
      Boolean((status.isBuffering || isWaitingForInitialPlayback) && !effectiveIsPlaying),
    );

    if (effectiveIsPlaying) {
      const now = Date.now();
      if (
        this.sessionId &&
        now - this.lastApiSyncTimestamp > PODCAST_SESSION_HEARTBEAT_MS
      ) {
        this.syncSession(positionSeconds, "heartbeat", true);
        this.lastApiSyncTimestamp = now;
      }

      if (now - this.lastLocalSaveTimestamp > 1000) {
        this.saveLocalPodcastPosition(store.currentEpisode, positionSeconds);
        this.lastLocalSaveTimestamp = now;
      }
    } else if (wasPlaying && !effectiveIsPlaying) {
      this.saveLocalPodcastPosition(store.currentEpisode, positionSeconds);
      this.scheduleSessionSync(positionSeconds, "pause", false);
    }

    const isNearEnd = durationSeconds > 0 && positionSeconds >= durationSeconds - 3;
    const shouldFinishFromNearEnd = Boolean(
      isNearEnd && effectiveIsPlaying && status.playing && !status.isBuffering,
    );
    if (status.didJustFinish || shouldFinishFromNearEnd) {
      const alreadyMarkedFinished = this.hasMarkedCurrentEpisodeFinished;
      const finishedEpisodeId = store.currentEpisode?.id;
      if (!alreadyMarkedFinished) {
        store.setIsPlaying(false);
        this.clearResumeProbe();
        this.markCurrentEpisodeFinished(durationSeconds || positionSeconds);
        if (this.sessionId) {
          await this.endSession(durationSeconds || positionSeconds, true);
        }
        if (playerGeneration !== this.media3PlaybackGeneration) return;
        if (usePodcastStore.getState().currentEpisode?.id !== finishedEpisodeId) {
          return;
        }
        if (finishedEpisodeId) {
          await this.playNextFromQueueIfAvailable(finishedEpisodeId);
        }
      }
    }
  };

  private async playNextFromQueueIfAvailable(finishedEpisodeId: number) {
    const context = this.playbackContext;
    if (context.mode !== "playlist") return;

    const currentIndex = context.queue.findIndex(
      (item) => item.id === finishedEpisodeId,
    );
    const nextEpisode = currentIndex >= 0 ? context.queue[currentIndex + 1] : null;
    if (!nextEpisode) {
      this.playbackContext = { mode: "single" };
      return;
    }

    await this.playEpisode(nextEpisode, 0, "normal", context);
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
        console.warn("[AudioService] Deferred audio command failed:", error);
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
    };
    probe.softTimer = setTimeout(() => {
      if (this.resumeProbe !== probe) return;
      this.handleResumeProbeSoftCheck(probe);
    }, RESUME_PROBE_SOFT_CHECK_MS);
    probe.hardTimer = setTimeout(() => {
      if (this.resumeProbe !== probe) return;
      this.handleResumeProbeHardTimeout(probe);
    }, RESUME_PROBE_HARD_TIMEOUT_MS);
    this.resumeProbe = probe;
  }

  private clearResumeProbe() {
    const probe = this.resumeProbe;
    if (!probe) return;
    if (probe.softTimer) clearTimeout(probe.softTimer);
    if (probe.hardTimer) clearTimeout(probe.hardTimer);
    this.resumeProbe = null;
  }

  private updateResumeProbe(status: AudioStatus, player: AudioPlayer) {
    const probe = this.resumeProbe;
    if (!probe || probe.player !== player) return;
    if (!status.isLoaded) return;
    if (status.isBuffering) {
      probe.sawBuffering = true;
    }
    const currentTime = status.currentTime;
    if (
      Number.isFinite(currentTime) &&
      currentTime > probe.initialPosition + RESUME_POSITION_ADVANCE_THRESHOLD_SECONDS
    ) {
      probe.sawAdvancement = true;
      this.clearResumeProbe();
    }
  }

  private handleResumeProbeSoftCheck(
    probe: NonNullable<typeof this.resumeProbe>,
  ) {
    if (probe.commandId !== this.audioCommandId || probe.player !== this.player) {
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
    if (status?.isBuffering || probe.sawBuffering) {
      return;
    }
    // Player is alive but producing nothing (no advance, never buffered) -
    // rebuild from a fresh native session.
    this.clearResumeProbe();
    void this.rebuildCurrentEpisodeAfterStaleResume(probe.commandId, probe.player);
  }

  private handleResumeProbeHardTimeout(
    probe: NonNullable<typeof this.resumeProbe>,
  ) {
    if (probe.commandId !== this.audioCommandId || probe.player !== this.player) {
      this.clearResumeProbe();
      return;
    }
    this.clearResumeProbe();
    if (probe.sawAdvancement) return;
    this.pendingInitialPlayback = false;
    this.playbackIntent = null;
    const store = usePodcastStore.getState();
    store.setBuffering(false);
    store.setIsPlaying(false);
    console.warn(
      "[AudioService] Resume probe timed out without confirmed playback - check network",
    );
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
      (playerPositionSeconds > 0 ? playerPositionSeconds : storedPositionSeconds);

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
  ) {
    if (!this.sessionId) return;
    this.clearPendingSessionSync();
    this.pendingSyncTimer = setTimeout(() => {
      this.pendingSyncTimer = null;
      void this.syncSession(position, reason, isPlaying);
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
    if (player === this.player) {
      this.playbackSubscription?.remove();
      this.playbackSubscription = null;
    }
    if (player) {
      try {
        player.pause();
      } catch (error) {
        console.warn(
          "[AudioService] Failed to pause player during cleanup:",
          this.describeSyncError(error),
        );
      }
      this.clearLockScreenControls(player);
      player.remove();
    }
    if (player === this.player) {
      this.player = null;
      this.isLoaded = false;
      this.currentLocalAudioUri = null;
      this.currentPlaybackAudioUri = null;
      this.currentPlaybackScopeId = null;
    }
  }

  private saveLocalPodcastPosition(
    episode: PodcastEpisode | null | undefined,
    positionSeconds: number,
  ) {
    if (!episode) return;
    getPodcastPositionStorageKey(episode.id)
      .then((storageKey) =>
        AsyncStorage.setItem(storageKey, positionSeconds.toString()),
      )
      .catch(() => {});
  }

  private setActiveLockScreenControls(
    player: AudioPlayer,
    episode: PodcastEpisode,
  ) {
    if (this.lockScreenControlsUnavailable) return;
    try {
      player.setActiveForLockScreen(
        true,
        buildLockScreenMetadata(episode),
        LOCK_SCREEN_OPTIONS,
      );
    } catch (error) {
      console.warn(
        "[AudioService] Failed to activate lock screen controls:",
        this.describeSyncError(error),
      );
      if (this.isLockScreenServiceBindingError(error)) {
        this.lockScreenControlsUnavailable = true;
      }
    }
  }

  private clearLockScreenControls(player = this.player) {
    if (!player || this.lockScreenControlsUnavailable) return;
    try {
      player.clearLockScreenControls();
    } catch (error) {
      console.warn(
        "[AudioService] Failed to clear lock screen controls:",
        this.describeSyncError(error),
      );
    }
  }

  private isLockScreenServiceBindingError(error: unknown) {
    const message = this.describeSyncError(error).toLowerCase();
    return (
      message.includes("service binding") ||
      message.includes("playback service") ||
      message.includes("enablebackgroundplayback")
    );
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
    options: { syncPosition?: boolean; isFinished?: boolean } = {},
  ) {
    if (!this.sessionId) return;
    try {
      const shouldSyncPosition = options.syncPosition !== false;
      await this.commitListeningSnapshot(
        reason,
        position,
        isPlaying,
        Boolean(options.isFinished),
      );

      if (!shouldSyncPosition) {
        return;
      }

      const store = usePodcastStore.getState();
      const episodeId = store.currentEpisode?.id;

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
    } catch (e) {
      console.warn("[AudioService] Sync failed:", this.describeSyncError(e));
    }
  }

  private describeSyncError(error: unknown) {
    if (error && typeof error === "object") {
      const maybeError = error as { message?: unknown; status?: unknown };
      if (
        typeof maybeError.message === "string" &&
        maybeError.message &&
        !maybeError.message.includes("[object Object]")
      ) {
        return maybeError.message;
      }
      if (maybeError.status !== undefined) {
        return `HTTP ${String(maybeError.status)}`;
      }
    }

    if (error instanceof Error && error.message) {
      return error.message;
    }

    if (typeof error === "string" && error) {
      return error;
    }

    return "Unknown error";
  }

  private async commitListeningSnapshot(
    reason: ListeningSnapshotReason,
    position: number,
    isPlaying: boolean,
    isFinished: boolean,
  ) {
    if (!this.sessionId || !this.sessionToken) return;
    this.sessionSeq += 1;
    const store = usePodcastStore.getState();
    const durationSeconds = store.duration > 1 ? store.duration / 1000 : undefined;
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

  private async endSession(position: number, isFinished: boolean) {
    const sessionId = this.sessionId;
    const sessionToken = this.sessionToken;
    if (!sessionId || !sessionToken) return;
    try {
      await this.commitListeningSnapshot("end", position, false, isFinished);
      if (this.sessionId === sessionId && this.sessionToken === sessionToken) {
        this.sessionId = null; // Clear session so we don't update again
        this.sessionToken = null;
        this.sessionSeq = 0;
      }
    } catch (e) {
      console.error("[AudioService] End session failed:", e);
    }
  }
}

export const audioService = new AudioService();
