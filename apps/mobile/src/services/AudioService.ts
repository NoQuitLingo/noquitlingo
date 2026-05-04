import {
  createAudioPlayer,
  setAudioModeAsync,
  type AudioMetadata,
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
  podcastApi,
  type ListeningMode,
  type ListeningSnapshotReason,
  type PodcastEpisode,
} from "@lumoralingo/api";
import { getInfoAsync } from "expo-file-system/legacy";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { InteractionManager, Platform } from "react-native";
import {
  getActiveMobilePersistenceScope,
  migrateLegacyStorageKey,
  resolveScopedPersistenceKey,
} from "../lib/persistenceScope";
import { getScopedPodcastDownload } from "../features/podcast/downloadScope";
import {
  isAndroidLiveCaptionPcmStreamAvailable,
  startAndroidLiveCaptionPcmStream,
} from "../features/podcast/androidLiveCaptionPcmStream";
import {
  isMedia3PcmSpikeAvailable,
  startMedia3PcmTap,
  startMedia3PcmSpike,
  type Media3PcmPlaybackStatus,
  type Media3PcmSpikeSession,
} from "../features/podcast/media3PcmSpike";
import type {
  MobileLiveCaptionAudioInput,
  MobileLiveCaptionSampleSubscription,
} from "../features/podcast/mobileLiveCaptionController";

const DEFAULT_PODCAST_ARTIST = "LumoraLingo Podcast";
const PODCAST_SESSION_HEARTBEAT_MS = 5000;
const RESUME_PLAYBACK_CONFIRMATION_MS = 2000;
const ANDROID_LIVE_CAPTION_ASR_LOOKAHEAD_SECONDS = 4.0;
const ANDROID_LIVE_CAPTION_LOOKAHEAD_MIN_SECONDS = -3.0;
const ANDROID_LIVE_CAPTION_LOOKAHEAD_MAX_SECONDS = 8.0;
const LOCK_SCREEN_OPTIONS = {
  showSeekBackward: true,
  showSeekForward: true,
};
const IS_REACT_NATIVE_DEV = typeof __DEV__ !== "undefined" && __DEV__;
const ENABLE_ANDROID_MEDIA3_PODCAST_BACKEND = IS_REACT_NATIVE_DEV;
const ENABLE_ANDROID_MEDIA3_PCM_SPIKE_CC = IS_REACT_NATIVE_DEV;
const PODCAST_PITCH_CORRECTION_QUALITY = "medium";

type PodcastEpisodeMetadata = PodcastEpisode & {
  author?: string | null;
  feed?: {
    image_url?: string | null;
    title?: string | null;
  } | null;
  feed_title?: string | null;
  podcast_title?: string | null;
};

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
  private resumeConfirmationTimer: ReturnType<typeof setTimeout> | null = null;
  private currentLocalAudioUri: string | null = null;
  private currentPlaybackAudioUri: string | null = null;
  private media3PlaybackDurationSeconds = 0;
  private media3PlaybackGeneration = 0;
  private media3PlaybackPositionSeconds = 0;
  private media3PlaybackSession: Media3PcmSpikeSession | null = null;
  private media3SpikeLiveCaptionControls: Media3PcmSpikeSession | null = null;
  private media3SpikeLiveCaptionPlayer: AudioPlayer | null = null;
  private media3SpikeLiveCaptionPositionSeconds: number | null = null;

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
        return Boolean(this.isLoaded && androidAudioUri && isMedia3PcmSpikeAvailable());
      }
      if (ENABLE_ANDROID_MEDIA3_PCM_SPIKE_CC) {
        return Boolean(
          this.player &&
            this.isLoaded &&
            androidAudioUri &&
            isMedia3PcmSpikeAvailable(),
        );
      }
      return Boolean(
        this.player &&
          this.isLoaded &&
          androidAudioUri &&
          isAndroidLiveCaptionPcmStreamAvailable(),
      );
    }
    return Boolean(
      this.player && this.isLoaded && this.player.isAudioSamplingSupported,
    );
  }

  async startLiveCaptionSampleStream(
    listener: (sample: MobileLiveCaptionAudioInput) => void,
    audioUri?: string | null,
    captionLookaheadSeconds = ANDROID_LIVE_CAPTION_ASR_LOOKAHEAD_SECONDS,
  ): Promise<MobileLiveCaptionSampleSubscription | null> {
    if (Platform.OS === "android" && this.media3PlaybackSession && this.isLoaded) {
      return this.startMedia3PlaybackLiveCaptionSampleStream(
        listener,
        audioUri,
        captionLookaheadSeconds,
      );
    }

    const player = this.player;
    if (!player || !this.isLoaded) {
      return null;
    }

    if (Platform.OS === "android") {
      const uri = this.currentLocalAudioUri || audioUri;
      if (ENABLE_ANDROID_MEDIA3_PCM_SPIKE_CC && uri) {
        return this.startMedia3SpikeLiveCaptionSampleStream(
          listener,
          uri,
          player,
        );
      }
      if (!uri || !isAndroidLiveCaptionPcmStreamAvailable()) {
        return null;
      }
      let lookaheadSeconds = this.normalizeLiveCaptionLookaheadSeconds(
        captionLookaheadSeconds,
      );
      const sideDecoderSubscription = await startAndroidLiveCaptionPcmStream(
        {
          isPlaying: usePodcastStore.getState().isPlaying,
          playbackRate: this.normalizePlaybackRate(
            usePodcastStore.getState().playbackRate,
          ),
          startPositionSeconds: this.getLiveCaptionLookaheadPositionSeconds(
            this.getPlayerPositionSeconds(player),
            lookaheadSeconds,
          ),
          uri,
        },
        listener,
      );
      if (!sideDecoderSubscription) {
        return null;
      }

      return {
        pause: () => sideDecoderSubscription.pause?.(),
        remove: () => sideDecoderSubscription.remove(),
        resume: () => sideDecoderSubscription.resume?.(),
        seek: (seconds) => {
          sideDecoderSubscription.seek?.(
            this.getLiveCaptionLookaheadPositionSeconds(seconds, lookaheadSeconds),
          );
        },
        setCaptionLookaheadSeconds: (seconds) => {
          lookaheadSeconds = this.normalizeLiveCaptionLookaheadSeconds(seconds);
          sideDecoderSubscription.seek?.(
            this.getLiveCaptionLookaheadPositionSeconds(
              this.getPlayerPositionSeconds(player),
              lookaheadSeconds,
            ),
          );
        },
        setPlaybackRate: (rate) => {
          sideDecoderSubscription.setPlaybackRate?.(
            this.normalizePlaybackRate(rate),
          );
        },
      };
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

  private async startMedia3SpikeLiveCaptionSampleStream(
    listener: (sample: MobileLiveCaptionAudioInput) => void,
    uri: string,
    player: AudioPlayer,
  ): Promise<MobileLiveCaptionSampleSubscription | null> {
    if (!isMedia3PcmSpikeAvailable()) {
      return null;
    }

    const store = usePodcastStore.getState();
    const wasPlaying = store.isPlaying;
    const startPositionSeconds = this.getPlayerPositionSeconds(player);
    this.media3SpikeLiveCaptionControls?.remove();
    this.media3SpikeLiveCaptionControls = null;
    this.media3SpikeLiveCaptionPlayer = player;
    this.media3SpikeLiveCaptionPositionSeconds = startPositionSeconds;

    try {
      player.pause();
    } catch (error) {
      console.warn(
        "[AudioService] Failed to pause expo-audio for Media3 spike:",
        this.describeSyncError(error),
      );
    }
    store.setIsPlaying(wasPlaying);
    store.setBuffering(false);

    let media3SpikeChunkCount = 0;
    const spikeSession = await startMedia3PcmSpike(
      {
        isPlaying: wasPlaying,
        playbackRate: this.normalizePlaybackRate(store.playbackRate),
        startPositionSeconds,
        uri,
      },
      {
        onChunk: (chunk) => {
          media3SpikeChunkCount += 1;
          const chunkPositionSeconds = Math.max(0, chunk.mediaEndTime);
          this.media3SpikeLiveCaptionPositionSeconds = chunkPositionSeconds;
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
            console.warn("[AudioService] Media3 PCM spike event:", event);
          }
        },
      },
    );

    if (!spikeSession) {
      this.clearMedia3SpikeLiveCaptionState(spikeSession);
      if (wasPlaying) {
        try {
          player.play();
        } catch (error) {
          console.warn(
            "[AudioService] Failed to restore expo-audio after Media3 spike startup error:",
            this.describeSyncError(error),
          );
        }
      }
      return null;
    }

    this.media3SpikeLiveCaptionControls = spikeSession;
    let removed = false;
    return {
      pause: () => {
        spikeSession.pause();
        usePodcastStore.getState().setIsPlaying(false);
        usePodcastStore.getState().setBuffering(false);
      },
      remove: () => {
        if (removed) return;
        removed = true;
        const restorePositionSeconds = this.media3SpikeLiveCaptionPositionSeconds;
        const shouldResumeExpoPlayer = usePodcastStore.getState().isPlaying;
        console.log("[AudioService] Media3 PCM spike final stats", {
          chunkCount: media3SpikeChunkCount,
          stats: spikeSession.getStats(),
        });
        spikeSession.remove();
        this.clearMedia3SpikeLiveCaptionState(spikeSession);
        this.restoreExpoPlaybackAfterMedia3Spike(
          player,
          restorePositionSeconds,
          shouldResumeExpoPlayer,
        );
      },
      resume: () => {
        spikeSession.resume();
        usePodcastStore.getState().setIsPlaying(true);
        usePodcastStore.getState().setBuffering(false);
      },
      seek: (seconds) => {
        const safeSeconds = Math.max(0, seconds);
        this.media3SpikeLiveCaptionPositionSeconds = safeSeconds;
        spikeSession.seek(safeSeconds);
        const currentStore = usePodcastStore.getState();
        currentStore.setProgress(
          safeSeconds * 1000,
          Math.max(currentStore.duration, safeSeconds * 1000, 1),
        );
      },
      setPlaybackRate: (rate) => {
        spikeSession.setPlaybackRate(this.normalizePlaybackRate(rate));
      },
    };
  }

  private async startMedia3PlaybackLiveCaptionSampleStream(
    listener: (sample: MobileLiveCaptionAudioInput) => void,
    audioUri?: string | null,
    captionLookaheadSeconds = ANDROID_LIVE_CAPTION_ASR_LOOKAHEAD_SECONDS,
  ): Promise<MobileLiveCaptionSampleSubscription | null> {
    const media3Session = this.media3PlaybackSession;
    if (!media3Session || !isMedia3PcmSpikeAvailable()) {
      return null;
    }

    const uri = this.currentLocalAudioUri || this.currentPlaybackAudioUri || audioUri;
    if (uri && isAndroidLiveCaptionPcmStreamAvailable()) {
      let lookaheadSeconds = this.getAndroidLiveCaptionLookaheadSeconds(
        captionLookaheadSeconds,
      );
      const startPositionSeconds = this.getLiveCaptionLookaheadPositionSeconds(
        this.media3PlaybackPositionSeconds,
        lookaheadSeconds,
      );
      const sideDecoderSubscription = await startAndroidLiveCaptionPcmStream(
        {
          isPlaying: usePodcastStore.getState().isPlaying,
          playbackRate: this.normalizePlaybackRate(
            usePodcastStore.getState().playbackRate,
          ),
          startPositionSeconds,
          uri,
        },
        listener,
      );

      if (sideDecoderSubscription) {
        console.log("[AudioService] Live CC using Android side decoder", {
          lookaheadSeconds,
          startPositionSeconds,
        });
        return {
          pause: () => sideDecoderSubscription.pause?.(),
          remove: () => sideDecoderSubscription.remove(),
          resume: () => sideDecoderSubscription.resume?.(),
          seek: (seconds) => {
            sideDecoderSubscription.seek?.(
              this.getLiveCaptionLookaheadPositionSeconds(
                seconds,
                lookaheadSeconds,
              ),
            );
          },
          setCaptionLookaheadSeconds: (seconds) => {
            lookaheadSeconds = this.getAndroidLiveCaptionLookaheadSeconds(seconds);
            sideDecoderSubscription.seek?.(
              this.getLiveCaptionLookaheadPositionSeconds(
                this.media3PlaybackPositionSeconds,
                lookaheadSeconds,
              ),
            );
          },
          setPlaybackRate: (rate) => {
            sideDecoderSubscription.setPlaybackRate?.(
              this.normalizePlaybackRate(rate),
            );
          },
        };
      }

      console.warn(
        "[AudioService] Android side decoder unavailable; falling back to Media3 PCM tap",
      );
    }

    console.log("[AudioService] Live CC using Media3 PCM tap");
    const tapSubscription = await startMedia3PcmTap((chunk) => {
      listener({
        channelCount: 1,
        mediaEndTime: chunk.mediaEndTime,
        mediaStartTime: chunk.mediaStartTime,
        pcm16Base64: chunk.pcm16Base64,
        sampleRate: 16000,
      });
    });

    if (!tapSubscription) return null;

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
        tapSubscription.setPlaybackRate?.(this.normalizePlaybackRate(rate));
      },
    };
  }

  private clearMedia3SpikeLiveCaptionState(
    controls: Media3PcmSpikeSession | null,
  ) {
    if (controls && this.media3SpikeLiveCaptionControls !== controls) {
      return;
    }
    this.media3SpikeLiveCaptionControls = null;
    this.media3SpikeLiveCaptionPlayer = null;
    this.media3SpikeLiveCaptionPositionSeconds = null;
  }

  private restoreExpoPlaybackAfterMedia3Spike(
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
        this.scheduleResumeConfirmation(++this.audioCommandId, player);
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
  ) {
    const store = usePodcastStore.getState();
    const playbackRate = this.getPreferredPlaybackRate();
    const savedPosition = Number(
      episode.position_seconds ?? (episode as any).current_position ?? 0,
    );
    const resolvedStartPosition =
      typeof startPosition === "number" && Number.isFinite(startPosition)
        ? Math.max(0, startPosition)
        : Math.max(0, Number.isFinite(savedPosition) ? savedPosition : 0);

    // If playing same episode, just toggle or ensure playing
    if (
      store.currentEpisode?.id === episode.id &&
      (this.player || this.media3PlaybackSession)
    ) {
      if (
        episode.image_url &&
        episode.image_url !== store.currentEpisode.image_url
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
    this.clearPendingSessionSync();
    this.clearResumeConfirmationTimer();
    store.setRate(playbackRate);

    // Update Store
    store.setEpisode(episode);
    const initialDurationMillis = this.getDurationMillis(episode.duration_seconds);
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

    await this.deferNativeAudioWork();
    if (playbackGeneration !== this.playerGeneration) return;

    // Unload existing after yielding so route transitions and taps stay responsive.
    if (this.player || this.media3PlaybackSession) {
      await this.unload();
    }
    if (playbackGeneration !== this.playerGeneration) return;
    this.pendingInitialPlayback = true;

    // Determine URI (Local vs Network)
    let uri = episode.audio_url;
    let localAudioUri: string | null = null;
    const downloadState = useDownloadStore.getState();
    const downloadScope = await getActiveMobilePersistenceScope();
    if (playbackGeneration !== this.playerGeneration) return;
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
        const res = await podcastApi.session.startV2(episode.id, listeningMode);
        if (playbackGeneration !== this.playerGeneration) return;
        if (res && res.session_id) {
          this.sessionId = res.session_id;
          this.sessionToken = res.session_token;
          this.sessionSeq = 0;
          await this.commitListeningSnapshot(
            "manual",
            this.getPlayerPositionSeconds(player),
            true,
            false,
          ).catch((snapshotError) => {
            console.warn(
              "[AudioService] Failed to anchor v2 session:",
              this.describeSyncError(snapshotError),
            );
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
    if (!isMedia3PcmSpikeAvailable()) {
      return false;
    }

    const richEpisode = episode as PodcastEpisodeMetadata;
    const session = await startMedia3PcmSpike(
      {
        artist:
          this.cleanMetadataText(richEpisode.feed_title) ||
          this.cleanMetadataText(richEpisode.podcast_title) ||
          this.cleanMetadataText(richEpisode.feed?.title) ||
          this.cleanMetadataText(richEpisode.author) ||
          DEFAULT_PODCAST_ARTIST,
        artworkUrl: this.normalizeLockScreenArtworkUrl(
          this.cleanMetadataText(richEpisode.image_url) ||
            this.cleanMetadataText(richEpisode.feed?.image_url),
        ),
        durationSeconds: Number(episode.duration_seconds ?? 0) || undefined,
        emitPcm: false,
        isPlaying: true,
        playbackRate,
        startPositionSeconds: resolvedStartPosition,
        title: this.cleanMetadataText(richEpisode.title) || "Podcast Episode",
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
    this.media3PlaybackDurationSeconds = Number(episode.duration_seconds ?? 0) || 0;
    this.currentLocalAudioUri = localAudioUri;
    this.currentPlaybackAudioUri = uri;
    this.isLoaded = true;
    this.player = null;

    try {
      const res = await podcastApi.session.startV2(episode.id, listeningMode);
      if (playbackGeneration !== this.playerGeneration) return true;
      if (res && res.session_id) {
        this.sessionId = res.session_id;
        this.sessionToken = res.session_token;
        this.sessionSeq = 0;
        await this.commitListeningSnapshot(
          "manual",
          this.media3PlaybackPositionSeconds,
          true,
          false,
        ).catch((snapshotError) => {
          console.warn(
            "[AudioService] Failed to anchor v2 session:",
            this.describeSyncError(snapshotError),
          );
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
      isMedia3PcmSpikeAvailable()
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
    if (!this.player || currentEpisode?.id !== episode.id) {
      return;
    }

    try {
      this.player.updateLockScreenMetadata(this.buildLockScreenMetadata(episode));
    } catch (error) {
      console.warn(
        "[AudioService] Failed to update lock screen metadata:",
        this.describeSyncError(error),
      );
    }
  }

  async pause() {
    if (this.media3PlaybackSession) {
      const store = usePodcastStore.getState();
      this.pendingInitialPlayback = false;
      this.playbackIntent = false;
      this.clearResumeConfirmationTimer();
      store.setIsPlaying(false);
      store.setBuffering(false);
      this.media3PlaybackSession.pause();
      this.scheduleSessionSync(this.media3PlaybackPositionSeconds, "pause", false);
      return;
    }

    if (this.media3SpikeLiveCaptionControls) {
      this.media3SpikeLiveCaptionControls.pause();
      const store = usePodcastStore.getState();
      store.setIsPlaying(false);
      store.setBuffering(false);
      if (this.media3SpikeLiveCaptionPositionSeconds !== null) {
        this.scheduleSessionSync(
          this.media3SpikeLiveCaptionPositionSeconds,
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
      this.clearResumeConfirmationTimer();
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

    if (this.media3PlaybackSession) {
      this.clearResumeConfirmationTimer();
      this.pendingInitialPlayback = true;
      this.playbackIntent = true;
      store.setBuffering(true);
      store.setIsPlaying(false);
      this.media3PlaybackSession.resume();
      return;
    }

    if (this.media3SpikeLiveCaptionControls) {
      this.media3SpikeLiveCaptionControls.resume();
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
            this.getStoredPositionSeconds(store.position),
          );
        } else {
          const commandId = ++this.audioCommandId;
          const player = this.player;
          this.clearResumeConfirmationTimer();
          this.pendingInitialPlayback = true;
          this.playbackIntent = true;
          store.setBuffering(true);
          store.setIsPlaying(false);
          void this.rebuildCurrentEpisodeAfterStaleResume(
            commandId,
            player,
            this.getStoredPositionSeconds(store.position),
          );
        }
      }
      return;
    }

    if (this.player && this.isLoaded) {
      const commandId = ++this.audioCommandId;
      const player = this.player;
      this.clearResumeConfirmationTimer();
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
        this.scheduleResumeConfirmation(commandId, player);
      });
    }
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

    if (this.media3SpikeLiveCaptionControls) {
      const currentStore = usePodcastStore.getState();
      const durationMillis = currentStore.duration || millis;
      const safeMillis = Math.max(0, Math.min(millis, durationMillis));
      const safeSeconds = safeMillis / 1000;
      this.media3SpikeLiveCaptionPositionSeconds = safeSeconds;
      this.media3SpikeLiveCaptionControls.seek(safeSeconds);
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
    const safeRate = this.normalizePlaybackRate(rate);
    usePodcastStore.getState().setRate(safeRate);
    useSettingsStore.getState().setPodcastSpeed(safeRate);

    if (this.media3PlaybackSession) {
      this.media3PlaybackSession.setPlaybackRate(safeRate);
      return;
    }

    if (this.media3SpikeLiveCaptionControls) {
      this.media3SpikeLiveCaptionControls.setPlaybackRate(safeRate);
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
      this.isLoaded = false;
      this.pendingInitialPlayback = false;
      this.playbackIntent = null;
      this.clearResumeConfirmationTimer();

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
        this.clearResumeConfirmationTimer();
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

  private async getPodcastPositionStorageKey(episodeId: number) {
    const legacyKey = `podcast_position_${episodeId}`;
    const scopedKey = await resolveScopedPersistenceKey(
      "mobile:podcast:position",
      episodeId,
    );
    await migrateLegacyStorageKey(scopedKey, legacyKey);
    return scopedKey;
  }

  private onPlaybackStatusUpdate = async (
    status: AudioStatus,
    player = this.player,
    playerGeneration = this.playerGeneration,
  ) => {
    if (player && player !== this.player) return;
    if (playerGeneration !== this.playerGeneration) return;
    if (player && player === this.media3SpikeLiveCaptionPlayer) {
      return;
    }

    const store = usePodcastStore.getState();

    if (status.isLoaded) {
      const wasPlaying = store.isPlaying;
      const reportedPositionMillis = status.currentTime * 1000;
      const reportedDurationMillis = this.getDurationMillis(status.duration);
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
        this.clearResumeConfirmationTimer();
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
      const durationSec = status.duration || 1;
      const isNearEnd = positionSec >= durationSec - 3;

      if (status.didJustFinish || isNearEnd) {
        store.setIsPlaying(false);
        this.clearResumeConfirmationTimer();
        this.clearLockScreenControls();
        // End session if not already handled
        if (this.sessionId) {
          await this.endSession(durationSec, true); // Use full duration when finished
        }
        // Here we could auto-play next logic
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
      this.clearResumeConfirmationTimer();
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
    if (status.didJustFinish || isNearEnd) {
      store.setIsPlaying(false);
      this.clearResumeConfirmationTimer();
      if (this.sessionId) {
        await this.endSession(durationSeconds || positionSeconds, true);
      }
    }
  };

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
    const storeRate = this.normalizePlaybackRate(
      usePodcastStore.getState().playbackRate,
    );
    if (storeRate !== 1) {
      return storeRate;
    }

    return this.normalizePlaybackRate(useSettingsStore.getState().podcastSpeed);
  }

  private normalizePlaybackRate(rate: number) {
    if (!Number.isFinite(rate)) return 1;
    return Math.min(2, Math.max(0.5, rate));
  }

  private getStoredPositionSeconds(positionMillis: number) {
    return Number.isFinite(positionMillis) && positionMillis > 0
      ? positionMillis / 1000
      : undefined;
  }

  private getAndroidLiveCaptionLookaheadSeconds(requestedSeconds: number) {
    const requestedLookaheadSeconds = this.normalizeLiveCaptionLookaheadSeconds(
      requestedSeconds,
    );
    if (requestedLookaheadSeconds <= 0) {
      return requestedLookaheadSeconds;
    }
    if (this.media3PlaybackDurationSeconds <= 0) {
      return requestedLookaheadSeconds;
    }

    const remainingSeconds =
      this.media3PlaybackDurationSeconds - this.media3PlaybackPositionSeconds;
    return Math.max(
      0,
      Math.min(requestedLookaheadSeconds, remainingSeconds),
    );
  }

  private normalizeLiveCaptionLookaheadSeconds(seconds: number) {
    if (!Number.isFinite(seconds)) {
      return ANDROID_LIVE_CAPTION_ASR_LOOKAHEAD_SECONDS;
    }
    return Math.min(
      ANDROID_LIVE_CAPTION_LOOKAHEAD_MAX_SECONDS,
      Math.max(
        ANDROID_LIVE_CAPTION_LOOKAHEAD_MIN_SECONDS,
        Math.round(seconds * 2) / 2,
      ),
    );
  }

  private getLiveCaptionLookaheadPositionSeconds(
    positionSeconds: number,
    lookaheadSeconds: number,
  ) {
    const targetPosition = Math.max(0, positionSeconds + lookaheadSeconds);
    if (this.media3PlaybackDurationSeconds <= 0) {
      return targetPosition;
    }

    return Math.min(targetPosition, this.media3PlaybackDurationSeconds);
  }

  private applyPlaybackRate(player: AudioPlayer, rate: number) {
    player.shouldCorrectPitch = true;
    player.setPlaybackRate(rate, PODCAST_PITCH_CORRECTION_QUALITY);
  }

  private scheduleResumeConfirmation(commandId: number, player: AudioPlayer) {
    this.clearResumeConfirmationTimer();
    this.resumeConfirmationTimer = setTimeout(() => {
      this.resumeConfirmationTimer = null;
      if (commandId !== this.audioCommandId || player !== this.player) {
        return;
      }
      if (!this.pendingInitialPlayback || this.playbackIntent !== true) {
        return;
      }

      const status = player.currentStatus;
      if (status?.playing || status?.isBuffering) {
        return;
      }

      void this.rebuildCurrentEpisodeAfterStaleResume(commandId, player);
    }, RESUME_PLAYBACK_CONFIRMATION_MS);
  }

  private clearResumeConfirmationTimer() {
    if (!this.resumeConfirmationTimer) return;
    clearTimeout(this.resumeConfirmationTimer);
    this.resumeConfirmationTimer = null;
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
    const storedPositionSeconds = this.getStoredPositionSeconds(store.position);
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

  private getDurationMillis(durationSeconds: unknown) {
    const seconds = Number(durationSeconds ?? 0);
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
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
    }
  }

  private saveLocalPodcastPosition(
    episode: PodcastEpisode | null | undefined,
    positionSeconds: number,
  ) {
    if (!episode) return;
    this.getPodcastPositionStorageKey(episode.id)
      .then((storageKey) =>
        AsyncStorage.setItem(storageKey, positionSeconds.toString()),
      )
      .catch(() => {});
  }

  private setActiveLockScreenControls(
    player: AudioPlayer,
    episode: PodcastEpisode,
  ) {
    try {
      player.setActiveForLockScreen(
        true,
        this.buildLockScreenMetadata(episode),
        LOCK_SCREEN_OPTIONS,
      );
    } catch (error) {
      console.warn(
        "[AudioService] Failed to activate lock screen controls:",
        this.describeSyncError(error),
      );
    }
  }

  private clearLockScreenControls(player = this.player) {
    if (!player) return;
    try {
      player.clearLockScreenControls();
    } catch (error) {
      console.warn(
        "[AudioService] Failed to clear lock screen controls:",
        this.describeSyncError(error),
      );
    }
  }

  private getPlayerPositionSeconds(player: AudioPlayer) {
    const position = player.currentStatus?.currentTime ?? player.currentTime;
    return Number.isFinite(position) ? Math.max(0, position) : 0;
  }

  private getPlayerDurationSeconds(player: AudioPlayer) {
    const duration = player.currentStatus?.duration ?? player.duration;
    return Number.isFinite(duration) ? Math.max(0, duration) : 0;
  }

  private buildLockScreenMetadata(episode: PodcastEpisode): AudioMetadata {
    const richEpisode = episode as PodcastEpisodeMetadata;
    const artworkUrl = this.normalizeLockScreenArtworkUrl(
      this.cleanMetadataText(richEpisode.image_url) ||
        this.cleanMetadataText(richEpisode.feed?.image_url),
    );
    const metadata: AudioMetadata = {
      albumTitle: "Podcast",
      artist:
        this.cleanMetadataText(richEpisode.feed_title) ||
        this.cleanMetadataText(richEpisode.podcast_title) ||
        this.cleanMetadataText(richEpisode.feed?.title) ||
        this.cleanMetadataText(richEpisode.author) ||
        DEFAULT_PODCAST_ARTIST,
      title: this.cleanMetadataText(richEpisode.title) || "Podcast Episode",
    };

    if (artworkUrl) {
      metadata.artworkUrl = artworkUrl;
    }

    return metadata;
  }

  private cleanMetadataText(value?: string | null) {
    const trimmed = value?.trim();
    return trimmed || undefined;
  }

  private normalizeLockScreenArtworkUrl(value?: string | null) {
    const trimmed = value?.trim();
    if (!trimmed || !/^https?:\/\//i.test(trimmed)) {
      return undefined;
    }
    return trimmed;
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
    const payload = {
      session_id: this.sessionId,
      session_token: this.sessionToken,
      seq: this.sessionSeq,
      client_ts_ms: Date.now(),
      position_seconds: Math.max(0, position),
      playback_rate: this.normalizePlaybackRate(
        usePodcastStore.getState().playbackRate,
      ),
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
    const episodeId = usePodcastStore.getState().currentEpisode?.id;
    if (!sessionId || !sessionToken) return;
    try {
      await this.commitListeningSnapshot("end", position, false, isFinished);
      if (this.sessionId === sessionId && this.sessionToken === sessionToken) {
        this.sessionId = null; // Clear session so we don't update again
        this.sessionToken = null;
        this.sessionSeq = 0;
      }
      if (isFinished && episodeId != null) {
        notifyContentProgressChanged({
          sourceType: "podcast",
          contentId: String(episodeId),
          status: "finished",
          origin: "mobile",
        });
      }
    } catch (e) {
      console.error("[AudioService] End session failed:", e);
    }
  }
}

export const audioService = new AudioService();
