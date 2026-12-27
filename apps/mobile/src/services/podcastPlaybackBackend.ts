import {
  createAudioPlayer,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";
import type { PodcastEpisode } from "@noquitlingo/api";
import {
  parseActualPlayingSnapshot,
  type ActualPlayingSnapshot,
} from "@noquitlingo/shared/telemetry";
import { readExpoActualPlaying } from "../telemetry/nativePlayingTime";
import type {
  AudioBackendCapabilities,
  AudioBackendId,
  AudioLiveCaptionSource,
} from "@noquitlingo/shared";
import type { Platform } from "react-native";

import {
  startMedia3Audio,
  type Media3AppendQueueResult,
  type Media3AudioEvent,
  type Media3AudioSession,
  type Media3CurrentMetadata,
  type Media3CurrentMetadataUpdateResult,
  type Media3PcmPlaybackStatus,
  type Media3PcmChunk,
} from "../features/podcast/media3Audio";
import {
  getIosPodcastCacheSource,
  supportsIosPodcastPlaybackCache,
} from "../features/podcast/podcastPlaybackCache";
import {
  buildMedia3PodcastMetadata,
  getDurationMillis,
  normalizePlaybackRate,
} from "./audioServiceHelpers";
import {
  createPodcastResumeDurationProbe,
  resolvePodcastResumePosition,
} from "./podcastResumePosition";

export type PodcastPlaybackBackendId = Extract<
  AudioBackendId,
  "expo-audio" | "media3"
>;

export type PodcastLiveCaptionSource =
  "expo-audio-sample" | "media3-pcm-tap" | null;

export type PodcastPlaybackBackendCapabilities = AudioBackendCapabilities & {
  podcastLiveCaptionSource: PodcastLiveCaptionSource;
  supportsLockScreenMetadataUpdates: boolean;
  supportsNativeQueue: boolean;
  supportsRemotePlaybackCache: boolean;
};

type PlatformOS = typeof Platform.OS;

const PODCAST_AUDIO_UPDATE_INTERVAL_MS = 500;
const PODCAST_PITCH_CORRECTION_QUALITY = "medium";
const PODCAST_REPLAY_END_EPSILON_SECONDS = 3;
const MEDIA3_STATE_READY = 3;
const MEDIA3_DISCONTINUITY_REASON_SEEK = 1;

export type PodcastPlaybackStatus = {
  actualPlayingSnapshot?: ActualPlayingSnapshot | null;
  backendId: PodcastPlaybackBackendId;
  currentTime: number;
  didJustFinish: boolean;
  duration: number;
  durationMillis: number;
  error?: unknown;
  isBuffering: boolean;
  isLoaded: boolean;
  mediaId?: string;
  mediaItemIndex?: number;
  podcastCacheRecovering?: boolean;
  playbackState?: number;
  playing: boolean;
  positionMillis: number;
  reason?: string;
  sourceGeneration?: number;
  syncScopeId?: string;
};

export type PodcastPlaybackQueueItem = {
  episode: PodcastEpisode;
  uri: string;
};

export type StartPodcastPlaybackOptions = {
  cacheOwnerScope?: string | null;
  completedDownloadResume?: {
    positionSeconds: number;
    durationProbe: ReturnType<typeof createPodcastResumeDurationProbe>;
    shouldAutoplay: () => boolean;
  };
  localActivityTracking?: boolean;
  episode: PodcastEpisode;
  initialFallbackUri?: string;
  isStartCurrent?: () => boolean;
  onAudioPlayerCreated?: (player: AudioPlayer) => void;
  onBeforeRemove?: (player: AudioPlayer) => void;
  onEvent?: (event: Media3AudioEvent) => void;
  onChunk?: (chunk: Media3PcmChunk) => void;
  onStatus: (status: PodcastPlaybackStatus) => void;
  playbackRate: number;
  playbackGeneration?: number;
  queue?: PodcastPlaybackQueueItem[];
  replayRunId?: string;
  remoteSourceKind?: "direct" | "proxy";
  startPositionSeconds: number;
  startedFromFinished?: boolean;
  syncScopeId?: string;
  uri: string;
};

export type PodcastPlaybackHandle = {
  appendQueue?: (
    queue: PodcastPlaybackQueueItem[],
  ) => Promise<Media3AppendQueueResult>;
  capabilities: PodcastPlaybackBackendCapabilities;
  /** Fresh elapsed scalars; optional for legacy/test backends. */
  getActualPlayingSnapshot?: () => ActualPlayingSnapshot | null;
  getDurationSeconds: () => number;
  getExpoAudioPlayer?: () => AudioPlayer | null;
  getMedia3Session?: () => Media3AudioSession | null;
  getPositionSeconds: () => number;
  id: PodcastPlaybackBackendId;
  initialPositionSeconds: number;
  pause: () => void;
  remove: () => Promise<void> | void;
  resume: () => void;
  seek: (seconds: number) => Promise<void> | void;
  setPlaybackRate: (rate: number) => void;
  updateCurrentMetadata?: (
    metadata: Media3CurrentMetadata,
  ) => Promise<Media3CurrentMetadataUpdateResult>;
};

export function getExpoAudioPodcastBackendCapabilities(
  platformOS: PlatformOS,
): PodcastPlaybackBackendCapabilities {
  const isIOS = platformOS === "ios";
  const remoteCache = isIOS && supportsIosPodcastPlaybackCache();
  const liveCaptionSource: AudioLiveCaptionSource = isIOS
    ? "playback-sample-stream"
    : "none";
  return {
    analyserNode: false,
    audioGraph: false,
    backgroundPlayback: false,
    durableNativeProgress: false,
    hlsPlayback: false,
    liveCaptionSource,
    localFilePlayback: true,
    lockScreenControls: isIOS,
    microphoneRecording: false,
    nativeAutoNext: false,
    nativeQueue: false,
    pitchCorrection: true,
    playbackRate: true,
    podcastLiveCaptionSource: isIOS ? "expo-audio-sample" : null,
    remoteCache,
    remoteUrlPlayback: true,
    supportsLockScreenMetadataUpdates: true,
    supportsNativeQueue: false,
    supportsRemotePlaybackCache: remoteCache,
  };
}

export function getMedia3PodcastBackendCapabilities(): PodcastPlaybackBackendCapabilities {
  return {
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
  };
}

export function resolvePodcastPlaybackBackendId({
  isMedia3Available,
  platformOS,
}: {
  isMedia3Available: () => boolean;
  platformOS: PlatformOS;
}): PodcastPlaybackBackendId {
  if (platformOS === "android" && isMedia3Available()) {
    return "media3";
  }

  return "expo-audio";
}

function positiveFiniteSeconds(value: unknown) {
  const seconds = Number(value ?? 0);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

function positiveFiniteMillis(value: unknown) {
  const millis = Number(value ?? 0);
  return Number.isFinite(millis) && millis > 0 ? millis : 0;
}

function getPlayerPositionSeconds(player: AudioPlayer) {
  const position = player.currentStatus?.currentTime ?? player.currentTime;
  return Number.isFinite(position) ? Math.max(0, Number(position)) : 0;
}

function getPlayerDurationSeconds(player: AudioPlayer) {
  const duration = player.currentStatus?.duration ?? player.duration;
  return Number.isFinite(duration) ? Math.max(0, Number(duration)) : 0;
}

function getQueuedEpisodeStartPositionSeconds(episode: PodcastEpisode) {
  const positionSeconds = Number(
    episode.position_seconds ?? (episode as any).current_position ?? 0,
  );
  if (!Number.isFinite(positionSeconds) || positionSeconds <= 0) {
    return undefined;
  }

  const durationSeconds = Number(episode.duration_seconds ?? 0);
  const shouldReplayFinishedFromBeginning =
    Boolean(episode.is_finished) &&
    Number.isFinite(durationSeconds) &&
    durationSeconds > 0 &&
    positionSeconds >= durationSeconds - PODCAST_REPLAY_END_EPSILON_SECONDS;
  return shouldReplayFinishedFromBeginning
    ? undefined
    : Math.max(0, positionSeconds);
}

export function normalizeExpoAudioPlaybackStatus(
  status: AudioStatus,
): PodcastPlaybackStatus {
  const actualPlayingSnapshot = parseActualPlayingSnapshot(
    (status as AudioStatus & { actualPlayingSnapshot?: unknown })
      .actualPlayingSnapshot,
  );
  if (!status.isLoaded) {
    return {
      ...(actualPlayingSnapshot ? { actualPlayingSnapshot } : {}),
      backendId: "expo-audio",
      currentTime: 0,
      didJustFinish: false,
      duration: 0,
      durationMillis: 0,
      error: (status as { error?: unknown }).error,
      podcastCacheRecovering: (
        status as AudioStatus & { podcastCacheRecovering?: boolean }
      ).podcastCacheRecovering,
      isBuffering: status.isBuffering,
      isLoaded: false,
      playing: false,
      positionMillis: 0,
    };
  }

  const currentTime = positiveFiniteSeconds(status.currentTime);
  const duration = positiveFiniteSeconds(status.duration);
  return {
    ...(actualPlayingSnapshot ? { actualPlayingSnapshot } : {}),
    backendId: "expo-audio",
    currentTime,
    didJustFinish: Boolean(status.didJustFinish),
    duration,
    durationMillis: getDurationMillis(duration),
    isBuffering: Boolean(status.isBuffering),
    isLoaded: true,
    playing: Boolean(status.playing),
    positionMillis: currentTime * 1000,
  };
}

export function normalizeMedia3PlaybackStatus(
  status: Media3PcmPlaybackStatus,
): PodcastPlaybackStatus {
  const currentTime = positiveFiniteSeconds(status.currentTime);
  const duration = positiveFiniteSeconds(status.duration);
  const actualPlayingSnapshot = parseActualPlayingSnapshot(
    status.actualPlayingSnapshot,
  );
  return {
    ...(actualPlayingSnapshot ? { actualPlayingSnapshot } : {}),
    backendId: "media3",
    currentTime,
    didJustFinish: Boolean(status.didJustFinish),
    duration,
    durationMillis: positiveFiniteMillis(status.durationMillis),
    isBuffering: Boolean(status.isBuffering),
    isLoaded: true,
    ...(status.mediaId ? { mediaId: status.mediaId } : {}),
    ...(typeof status.mediaItemIndex === "number"
      ? { mediaItemIndex: status.mediaItemIndex }
      : {}),
    playbackState: status.playbackState,
    playing: Boolean(status.playing),
    positionMillis: positiveFiniteMillis(status.positionMillis),
    reason: status.reason,
    sourceGeneration: status.sourceGeneration,
    syncScopeId: status.syncScopeId,
  };
}

export class ExpoAudioPodcastBackend {
  readonly capabilities: PodcastPlaybackBackendCapabilities;
  readonly id = "expo-audio" as const;

  constructor(platformOS: PlatformOS = "ios") {
    this.capabilities = getExpoAudioPodcastBackendCapabilities(platformOS);
  }

  async start({
    cacheOwnerScope,
    completedDownloadResume,
    episode,
    isStartCurrent,
    onAudioPlayerCreated,
    onBeforeRemove,
    onStatus,
    playbackRate,
    remoteSourceKind,
    startPositionSeconds,
    uri,
  }: StartPodcastPlaybackOptions): Promise<PodcastPlaybackHandle> {
    const podcastCache = this.capabilities.supportsRemotePlaybackCache
      ? getIosPodcastCacheSource(cacheOwnerScope, episode.id, remoteSourceKind)
      : undefined;
    const source = podcastCache ? { uri, podcastCache } : { uri };
    const player = createAudioPlayer(source, {
      updateInterval: PODCAST_AUDIO_UPDATE_INTERVAL_MS,
      enableRecentAudioWithSampling: true,
    });
    let resumeDuration = completedDownloadResume?.durationProbe;
    let initialPositionSeconds = startPositionSeconds;
    let nativeResumeDuration = 0;
    onAudioPlayerCreated?.(player);
    const subscription = player.addListener(
      "playbackStatusUpdate",
      (status) => {
        if (status.error) resumeDuration?.cancel();
        else if (resumeDuration) {
          if (status.isLoaded) resumeDuration.observe(status.duration);
          // The paused probe clock is not the listener's resume position.
          return;
        }
        onStatus(normalizeExpoAudioPlaybackStatus(status));
      },
    );

    try {
      player.shouldCorrectPitch = true;
      player.setPlaybackRate(
        normalizePlaybackRate(playbackRate),
        PODCAST_PITCH_CORRECTION_QUALITY,
      );
      if (completedDownloadResume) {
        const { durationProbe, positionSeconds } = completedDownloadResume;
        if (player.isLoaded) durationProbe.observe(player.duration);
        const duration = await durationProbe.wait();
        if (duration === null) throw new Error("Could not load podcast audio");
        if (duration > 0) {
          nativeResumeDuration = duration;
          initialPositionSeconds = resolvePodcastResumePosition(
            positionSeconds,
            duration,
          );
        }
      }
      if (isStartCurrent?.() !== false && initialPositionSeconds > 0) {
        await player.seekTo(initialPositionSeconds);
      }
      resumeDuration = undefined;
      if (
        isStartCurrent?.() !== false &&
        completedDownloadResume?.shouldAutoplay() !== false
      ) {
        player.play();
      }
    } catch (error) {
      subscription.remove();
      try {
        onBeforeRemove?.(player);
        player.remove();
      } catch {
        // Ignore cleanup failures after startup errors.
      }
      throw error;
    }

    let removed = false;
    return {
      capabilities: this.capabilities,
      getActualPlayingSnapshot: () =>
        removed ? null : readExpoActualPlaying(player),
      getDurationSeconds: () =>
        getPlayerDurationSeconds(player) || nativeResumeDuration,
      getExpoAudioPlayer: () => player,
      getPositionSeconds: () => getPlayerPositionSeconds(player),
      id: this.id,
      initialPositionSeconds,
      pause: () => player.pause(),
      remove: () => {
        if (removed) return;
        removed = true;
        subscription.remove();
        onBeforeRemove?.(player);
        player.remove();
      },
      resume: () => player.play(),
      seek: (seconds) => player.seekTo(Math.max(0, seconds)),
      setPlaybackRate: (rate) => {
        player.shouldCorrectPitch = true;
        player.setPlaybackRate(
          normalizePlaybackRate(rate),
          PODCAST_PITCH_CORRECTION_QUALITY,
        );
      },
    };
  }
}

export class Media3PodcastBackend {
  readonly capabilities = getMedia3PodcastBackendCapabilities();
  readonly id = "media3" as const;

  async start({
    cacheOwnerScope,
    completedDownloadResume,
    localActivityTracking,
    episode,
    initialFallbackUri,
    isStartCurrent,
    onEvent,
    onChunk,
    onStatus,
    playbackRate,
    playbackGeneration,
    queue,
    replayRunId,
    startPositionSeconds,
    startedFromFinished,
    syncScopeId,
    uri,
  }: StartPodcastPlaybackOptions): Promise<PodcastPlaybackHandle | null> {
    // Prepare at zero without playing. Seeking to an unvalidated saved cursor
    // can hit EOF (or advance the native queue) before JS gets a duration.
    let resumeDuration = completedDownloadResume?.durationProbe;
    let awaitingResumeClock = false;
    const episodeId = String(episode.id);
    let positionSeconds = Math.max(0, startPositionSeconds);
    let durationSeconds = positiveFiniteSeconds(episode.duration_seconds);
    const session = await startMedia3Audio(
      {
        ...buildMedia3PodcastMetadata(episode),
        cacheOwnerScope,
        emitPcm: Boolean(onChunk),
        localActivityTracking,
        episodeId,
        initialFallbackUri,
        isPlaying: !resumeDuration,
        playbackRate: normalizePlaybackRate(playbackRate),
        playbackGeneration,
        queue: queue?.map((item) => ({
          ...buildMedia3PodcastMetadata(item.episode),
          episodeId: String(item.episode.id),
          startPositionSeconds: getQueuedEpisodeStartPositionSeconds(
            item.episode,
          ),
          uri: item.uri,
        })),
        replayRunId,
        startPositionSeconds: resumeDuration ? 0 : positionSeconds,
        startedFromFinished,
        syncScopeId,
        uri,
      },
      {
        onEvent: (event) => {
          if (event.type === "playback_failed") resumeDuration?.cancel();
          if (
            awaitingResumeClock &&
            event.type === "position_discontinuity" &&
            event.reason === MEDIA3_DISCONTINUITY_REASON_SEEK &&
            event.newMediaId === episodeId &&
            event.newPositionMs === 0
          ) {
            // An explicit rewind (including from the lock screen) is real zero.
            awaitingResumeClock = false;
          }
          onEvent?.(event);
        },
        onChunk,
        onStatus: (status) => {
          if (resumeDuration) {
            if (
              status.playbackState === MEDIA3_STATE_READY &&
              status.mediaId === episodeId
            ) {
              resumeDuration.observe(status.duration);
            }
            return;
          }
          // seek() posts to Android's main thread. A last paused tick from the
          // duration probe may already be on its way to JS when seek() returns.
          if (
            awaitingResumeClock &&
            (!status.mediaId || status.mediaId === episodeId) &&
            status.currentTime === 0 &&
            !status.playing &&
            !status.didJustFinish
          ) {
            return;
          }
          awaitingResumeClock = false;
          onStatus(normalizeMedia3PlaybackStatus(status));
        },
      },
    );

    if (!session) {
      return null;
    }

    if (completedDownloadResume) {
      const duration = await completedDownloadResume.durationProbe.wait();
      if (duration !== null && isStartCurrent?.() !== false) {
        if (duration > 0) {
          durationSeconds = duration;
          positionSeconds = resolvePodcastResumePosition(
            completedDownloadResume.positionSeconds,
            duration,
          );
        }
        resumeDuration = undefined;
        awaitingResumeClock = positionSeconds > 0;
        try {
          if (positionSeconds > 0) session.seek(positionSeconds);
          if (completedDownloadResume.shouldAutoplay()) session.resume();
        } catch (error) {
          await session.remove();
          throw error;
        }
      }
    }
    return {
      appendQueue: (items) =>
        session.appendQueue(
          items.map((item) => ({
            ...buildMedia3PodcastMetadata(item.episode),
            episodeId: String(item.episode.id),
            startPositionSeconds: getQueuedEpisodeStartPositionSeconds(
              item.episode,
            ),
            uri: item.uri,
          })),
        ),
      capabilities: this.capabilities,
      getActualPlayingSnapshot: () => session.getActualPlayingSnapshot(),
      getDurationSeconds: () => durationSeconds,
      getMedia3Session: () => session,
      getPositionSeconds: () => positionSeconds,
      id: this.id,
      initialPositionSeconds: positionSeconds,
      pause: () => session.pause(),
      remove: () => session.remove(),
      resume: () => session.resume(),
      seek: (seconds) => {
        positionSeconds = Math.max(0, seconds);
        session.seek(positionSeconds);
      },
      setPlaybackRate: (rate) => {
        session.setPlaybackRate(normalizePlaybackRate(rate));
      },
      ...(typeof session.updateCurrentMetadata === "function"
        ? {
            updateCurrentMetadata: (metadata) =>
              session.updateCurrentMetadata(metadata),
          }
        : {}),
    };
  }
}
