import {
  createAudioPlayer,
  setAudioModeAsync,
  type AudioSample,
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

const DEFAULT_PODCAST_ARTIST = "LumoraLingo Podcast";
const PODCAST_SESSION_HEARTBEAT_MS = 5000;
const RESUME_PLAYBACK_CONFIRMATION_MS = 2000;
const LOCK_SCREEN_OPTIONS = {
  showSeekBackward: true,
  showSeekForward: true,
};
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
      const androidAudioUri = this.currentLocalAudioUri || audioUri;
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
    listener: (sample: AudioSample) => void,
    audioUri?: string | null,
  ): Promise<{ remove: () => void } | null> {
    const player = this.player;
    if (!player || !this.isLoaded) {
      return null;
    }

    if (Platform.OS === "android") {
      const uri = this.currentLocalAudioUri || audioUri;
      if (!uri || !isAndroidLiveCaptionPcmStreamAvailable()) {
        return null;
      }
      return startAndroidLiveCaptionPcmStream(
        {
          isPlaying: usePodcastStore.getState().isPlaying,
          playbackRate: this.normalizePlaybackRate(
            usePodcastStore.getState().playbackRate,
          ),
          startPositionSeconds: this.getPlayerPositionSeconds(player),
          uri,
        },
        listener,
      );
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
    if (store.currentEpisode?.id === episode.id && this.player) {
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
    const metadataDurationSeconds = Number(episode.duration_seconds ?? 0);
    const initialDurationMillis =
      Number.isFinite(metadataDurationSeconds) && metadataDurationSeconds > 0
        ? metadataDurationSeconds * 1000
        : Math.max(1, resolvedStartPosition * 1000 || 1);
    store.setProgress(
      Math.min(resolvedStartPosition * 1000, initialDurationMillis),
      initialDurationMillis,
    );
    store.setBuffering(true);
    store.setIsPlaying(false);
    this.pendingInitialPlayback = true;
    this.playbackIntent = null;

    await this.deferNativeAudioWork();
    if (playbackGeneration !== this.playerGeneration) return;

    // Unload existing after yielding so route transitions and taps stay responsive.
    if (this.player) {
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

    let createdPlayer: AudioPlayer | null = null;

    try {
      const player = createAudioPlayer({ uri }, { updateInterval: 500 });
      createdPlayer = player;

      this.player = player;
      this.isLoaded = true;
      this.currentLocalAudioUri = localAudioUri;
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

    if (this.player && this.isLoaded) {
      this.applyPlaybackRate(this.player, safeRate);
    }
  }

  async unload() {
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

    const store = usePodcastStore.getState();

    if (status.isLoaded) {
      const wasPlaying = store.isPlaying;
      const positionMillis = status.currentTime * 1000;
      const durationMillis = Math.max(1, status.duration * 1000 || 1);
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
