import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";
import type { PodcastPlaybackErrorCategory } from "@lumoralingo/store";

const NATIVE_MODULE_NAME = "LumoraMedia3Audio";
const PCM_CHUNK_EVENT = "onPcmChunk";
const PLAYBACK_STATUS_EVENT = "onPlaybackStatus";
const PROBE_EVENT = "onProbeEvent";

export type Media3PcmChunk = {
  byteLength: number;
  channelCount: 1;
  droppedPacketCount: number;
  frameCount: number;
  mediaEndTime: number;
  mediaStartTime: number;
  pcm16Base64: string;
  sampleRate: 16000;
  sequence: number;
  sourceGeneration: number;
  tapGeneration: number;
};

export type Media3AudioEvent = {
  [key: string]: unknown;
  category?: PodcastPlaybackErrorCategory;
  errorCode?: number;
  errorCodeName?: string;
  mediaId?: string;
  message?: string;
  playbackState?: number;
  positionMs?: number;
  recoverable?: boolean;
  reason?: number | string;
  sourceGeneration?: number;
  tapGeneration?: number;
  timestampMs: number;
  type: string;
};

export type Media3AudioStats = {
  copiedByteCount: number;
  droppedPacketCount: number;
  emittedChunkCount: number;
  emittedFrameCount: number;
  queuedPacketCount: number;
  sourceGeneration: number;
  tapGeneration: number;
  unsupportedPacketCount: number;
};

export type Media3PcmPlaybackStatus = {
  currentTime: number;
  didJustFinish: boolean;
  duration: number;
  durationMillis: number;
  isBuffering: boolean;
  isLoaded: true;
  mediaId?: string;
  mediaItemIndex?: number;
  playbackState: number;
  playing: boolean;
  positionMillis: number;
  reason: string;
  sourceGeneration: number;
  syncScopeId?: string;
};

export type Media3AudioQueueItem = {
  artist?: string;
  artworkUrl?: string;
  durationSeconds?: number;
  episodeId: string;
  startPositionSeconds?: number;
  title?: string;
  uri: string;
};

export type Media3AppendQueueResult = {
  appended: boolean;
  mediaItemCount?: number;
  reason?: "service_missing" | "player_missing" | "empty" | "error";
};

export type Media3PlaybackLedgerEvent = {
  atElapsedRealtimeMs?: number;
  atWallClockMs?: number;
  category?: PodcastPlaybackErrorCategory;
  currentIndex?: number;
  currentMediaId?: string;
  durationMs?: number;
  errorClass?: string;
  errorCode?: string | number;
  errorCodeName?: string;
  errorMessage?: string;
  isPlaying?: boolean;
  mediaId?: string;
  mediaItemCount?: number;
  nativeRunId?: string;
  nativeSeq: number;
  playbackState?: number;
  playWhenReady?: boolean;
  positionMs?: number;
  previousMediaId?: string;
  reason?: number | string;
  recoverable?: boolean;
  sourceGeneration?: number;
  syncScopeId?: string;
  type: string;
};

export type NativePodcastProgressFact = {
  fact: "progress";
  syncScopeId: string;
  episodeId: number;
  reason: "playing_checkpoint" | "pause" | "seek" | "release";
  isPlaying: boolean;
  replayRunId?: string;
  startedFromFinished?: boolean;
  positionSeconds: number;
  durationSeconds?: number;
  updatedAtMs: number;
  nativeRunId: string;
  snapshotSeq: number;
  playbackRate?: number;
  sourceGeneration: number;
};

export type NativePodcastCompletionFact = {
  fact: "completion";
  syncScopeId: string;
  episodeId: number;
  reason: "auto_transition" | "item_completed" | "playlist_ended";
  isPlaying: false;
  completedAtMs: number;
  updatedAtMs: number;
  completedPositionSeconds: number;
  completedDurationSeconds?: number;
  nativeRunId: string;
  snapshotSeq: number;
  playbackRate?: number;
  sourceGeneration: number;
};

export type NativePodcastProgressSnapshot = {
  syncScopeId: string;
  episodeId: number;
  progress?: NativePodcastProgressFact;
  completion?: NativePodcastCompletionFact;
};

export type NativePodcastProgressAck = {
  syncScopeId: string;
  episodeId: number;
  fact: "progress" | "completion";
  snapshotSeq: number;
};

export type NativePodcastProgressAckResult = NativePodcastProgressAck & {
  status: "acked" | "already_absent" | "kept_newer" | "failed";
  currentSnapshotSeq?: number;
  error?: string;
};

export type Media3PodcastPlaybackCacheInfo = {
  available: boolean;
  cacheInitialized?: boolean;
  cleared?: boolean;
  directoryName?: string;
  error?: string;
  maxSizeBytes: number;
  sizeBytes: number;
};

export type Media3AudioOptions = {
  artist?: string;
  artworkUrl?: string;
  durationSeconds?: number;
  emitPcm?: boolean;
  episodeId?: string;
  isPlaying?: boolean;
  playbackRate?: number;
  queue?: Media3AudioQueueItem[];
  replayRunId?: string;
  startPositionSeconds?: number;
  startedFromFinished?: boolean;
  syncScopeId?: string;
  title?: string;
  uri: string;
};

export type Media3AudioListeners = {
  onChunk?: (chunk: Media3PcmChunk) => void;
  onEvent?: (event: Media3AudioEvent) => void;
  onStatus?: (status: Media3PcmPlaybackStatus) => void;
};

export type Media3AudioSession = {
  ackPlaybackLedgerEvents: (maxSeq: number) => Promise<void>;
  appendQueue: (
    queue: Media3AudioQueueItem[],
  ) => Promise<Media3AppendQueueResult>;
  getPlaybackLedgerEventsSince: (
    lastSeq: number,
  ) => Promise<Media3PlaybackLedgerEvent[]>;
  getStats: () => Media3AudioStats | null;
  pause: () => void;
  remove: () => Promise<void>;
  resume: () => void;
  seek: (seconds: number) => void;
  setPcmEnabled: (enabled: boolean) => void;
  setPlaybackRate: (rate: number) => void;
};

type EventSubscription = { remove: () => void };

type LumoraMedia3AudioNativeModule = {
  addListener: (
    eventName:
      | typeof PCM_CHUNK_EVENT
      | typeof PLAYBACK_STATUS_EVENT
      | typeof PROBE_EVENT,
    listener: (event: unknown) => void,
  ) => EventSubscription;
  clearPlaybackCache?: () =>
    | Promise<Media3PodcastPlaybackCacheInfo>
    | Media3PodcastPlaybackCacheInfo;
  ackPlaybackLedgerEvents?: (maxSeq: number) => Promise<unknown> | unknown;
  getPlaybackCacheInfo?: () =>
    | Promise<Media3PodcastPlaybackCacheInfo>
    | Media3PodcastPlaybackCacheInfo;
  getPlaybackLedgerEventsSince?: (
    lastSeq: number,
  ) => Promise<Media3PlaybackLedgerEvent[]> | Media3PlaybackLedgerEvent[];
  getPendingMedia3PodcastProgressSnapshots?: () =>
    | Promise<NativePodcastProgressSnapshot[]>
    | NativePodcastProgressSnapshot[];
  ackMedia3PodcastProgressSnapshots?: (options: {
    acks: NativePodcastProgressAck[];
  }) => Promise<NativePodcastProgressAckResult[]> | NativePodcastProgressAckResult[];
  getStats?: () => Media3AudioStats;
  appendQueue?: (
    options: { queue: Media3AudioQueueItem[] },
  ) => Promise<Media3AppendQueueResult> | Media3AppendQueueResult;
  isAvailable?: () => boolean;
  pause?: () => void;
  resume?: () => void;
  seekTo?: (seconds: number) => void;
  setPcmEnabled?: (enabled: boolean) => void;
  setPlaybackRate?: (rate: number) => void;
  start: (options: Media3AudioOptions) => Promise<void> | void;
  stop: () => Promise<void> | void;
};

const nativeModule =
  Platform.OS === "android"
    ? requireOptionalNativeModule<LumoraMedia3AudioNativeModule>(NATIVE_MODULE_NAME)
    : null;

const unavailablePlaybackCacheInfo: Media3PodcastPlaybackCacheInfo = {
  available: false,
  error: "Android Media3 playback cache controls are unavailable in this build.",
  maxSizeBytes: 0,
  sizeBytes: 0,
};

function normalizeCacheBytes(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, value)
    : 0;
}

function normalizePlaybackCacheInfo(
  value: unknown,
  fallback: Media3PodcastPlaybackCacheInfo,
): Media3PodcastPlaybackCacheInfo {
  if (!value || typeof value !== "object") {
    return fallback;
  }

  const payload = value as Record<string, unknown>;
  return {
    available: payload.available !== false,
    cacheInitialized:
      typeof payload.cacheInitialized === "boolean"
        ? payload.cacheInitialized
        : undefined,
    cleared:
      typeof payload.cleared === "boolean" ? payload.cleared : undefined,
    directoryName:
      typeof payload.directoryName === "string" ? payload.directoryName : undefined,
    error: typeof payload.error === "string" ? payload.error : undefined,
    maxSizeBytes: normalizeCacheBytes(payload.maxSizeBytes),
    sizeBytes: normalizeCacheBytes(payload.sizeBytes),
  };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function isMedia3AudioAvailable(): boolean {
  if (Platform.OS !== "android" || !nativeModule) return false;
  try {
    return nativeModule.isAvailable?.() !== false;
  } catch {
    return false;
  }
}

export async function getMedia3PodcastPlaybackCacheInfo(): Promise<Media3PodcastPlaybackCacheInfo> {
  if (Platform.OS !== "android" || !nativeModule?.getPlaybackCacheInfo) {
    return unavailablePlaybackCacheInfo;
  }

  try {
    const info = await nativeModule.getPlaybackCacheInfo();
    return normalizePlaybackCacheInfo(info, unavailablePlaybackCacheInfo);
  } catch (error) {
    return {
      ...unavailablePlaybackCacheInfo,
      error: errorMessage(error, "Failed to read playback cache info."),
    };
  }
}

export async function clearMedia3PodcastPlaybackCache(): Promise<Media3PodcastPlaybackCacheInfo> {
  if (Platform.OS !== "android" || !nativeModule?.clearPlaybackCache) {
    return {
      ...unavailablePlaybackCacheInfo,
      cleared: false,
    };
  }

  try {
    const info = await nativeModule.clearPlaybackCache();
    return normalizePlaybackCacheInfo(info, {
      ...unavailablePlaybackCacheInfo,
      cleared: false,
    });
  } catch (error) {
    return {
      ...unavailablePlaybackCacheInfo,
      cleared: false,
      error: errorMessage(error, "Failed to clear playback cache."),
    };
  }
}

export async function getPendingMedia3PodcastProgressSnapshots(): Promise<NativePodcastProgressSnapshot[]> {
  if (
    Platform.OS !== "android" ||
    !nativeModule?.getPendingMedia3PodcastProgressSnapshots
  ) {
    return [];
  }
  return nativeModule.getPendingMedia3PodcastProgressSnapshots();
}

export async function ackMedia3PodcastProgressSnapshots(
  acks: NativePodcastProgressAck[],
): Promise<NativePodcastProgressAckResult[]> {
  if (
    Platform.OS !== "android" ||
    !nativeModule?.ackMedia3PodcastProgressSnapshots
  ) {
    return acks.map((ack) => ({
      ...ack,
      status: "failed" as const,
      error: "Android Media3 podcast progress snapshots are unavailable.",
    }));
  }
  return nativeModule.ackMedia3PodcastProgressSnapshots({ acks });
}

export async function startMedia3Audio(
  options: Media3AudioOptions,
  listeners: Media3AudioListeners = {},
): Promise<Media3AudioSession | null> {
  if (!isMedia3AudioAvailable() || !nativeModule) return null;

  const chunkSubscription = nativeModule.addListener(PCM_CHUNK_EVENT, (event) => {
    listeners.onChunk?.(event as Media3PcmChunk);
  });
  const probeSubscription = nativeModule.addListener(PROBE_EVENT, (event) => {
    listeners.onEvent?.(event as Media3AudioEvent);
  });
  const statusSubscription = nativeModule.addListener(
    PLAYBACK_STATUS_EVENT,
    (event) => {
      listeners.onStatus?.(event as Media3PcmPlaybackStatus);
    },
  );

  try {
    await nativeModule.start(options);
  } catch (error) {
    const message = errorMessage(error, "Failed to start Android Media3 playback.");
    console.error("[Media3Audio] Native start failed", {
      episodeId: options.queue?.[0]?.episodeId,
      message,
      queueLength: options.queue?.length ?? 0,
    });
    listeners.onEvent?.({
      message,
      timestampMs: Date.now(),
      type: "start_failed",
    });
    chunkSubscription.remove();
    probeSubscription.remove();
    statusSubscription.remove();
    try {
      await nativeModule.stop();
    } catch {
      // Ignore native cleanup failures after startup errors.
    }
    return null;
  }

  let removed = false;
  return {
    ackPlaybackLedgerEvents: async (maxSeq: number) => {
      if (nativeModule.ackPlaybackLedgerEvents) {
        await nativeModule.ackPlaybackLedgerEvents(Math.max(0, maxSeq));
      }
    },
    getPlaybackLedgerEventsSince: async (lastSeq: number) => {
      if (!nativeModule.getPlaybackLedgerEventsSince) return [];
      return nativeModule.getPlaybackLedgerEventsSince(Math.max(0, lastSeq));
    },
    getStats: () => nativeModule.getStats?.() ?? null,
    appendQueue: async (queue: Media3AudioQueueItem[]) => {
      if (!nativeModule.appendQueue) {
        return { appended: false, reason: "service_missing" };
      }
      return nativeModule.appendQueue({ queue });
    },
    pause: () => nativeModule.pause?.(),
    remove: async () => {
      if (removed) return;
      removed = true;
      chunkSubscription.remove();
      probeSubscription.remove();
      statusSubscription.remove();
      await nativeModule.stop();
    },
    resume: () => nativeModule.resume?.(),
    seek: (seconds) => nativeModule.seekTo?.(seconds),
    setPcmEnabled: (enabled) => nativeModule.setPcmEnabled?.(enabled),
    setPlaybackRate: (rate) => nativeModule.setPlaybackRate?.(rate),
  };
}

export async function startMedia3PcmTap(
  listener: (chunk: Media3PcmChunk) => void,
): Promise<MobilePcmTapSubscription | null> {
  if (!isMedia3AudioAvailable() || !nativeModule) return null;

  const chunkSubscription = nativeModule.addListener(PCM_CHUNK_EVENT, (event) => {
    listener(event as Media3PcmChunk);
  });
  nativeModule.setPcmEnabled?.(true);

  let removed = false;
  return {
    pause: () => nativeModule.setPcmEnabled?.(false),
    remove: () => {
      if (removed) return;
      removed = true;
      chunkSubscription.remove();
      nativeModule.setPcmEnabled?.(false);
    },
    resume: () => nativeModule.setPcmEnabled?.(true),
    seek: (seconds) => nativeModule.seekTo?.(seconds),
    setPlaybackRate: (rate) => nativeModule.setPlaybackRate?.(rate),
  };
}

export type MobilePcmTapSubscription = {
  pause?: () => void;
  remove: () => void;
  resume?: () => void;
  seek?: (seconds: number) => void;
  setPlaybackRate?: (rate: number) => void;
};
