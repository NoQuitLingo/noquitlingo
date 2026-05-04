import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";

const NATIVE_MODULE_NAME = "LumoraMedia3PcmSpike";
const PCM_CHUNK_EVENT = "onPcmChunk";
const PLAYBACK_STATUS_EVENT = "onPlaybackStatus";
const PROBE_EVENT = "onProbeEvent";

export type Media3PcmSpikeChunk = {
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

export type Media3PcmSpikeEvent = {
  [key: string]: unknown;
  message?: string;
  playbackState?: number;
  positionMs?: number;
  reason?: number | string;
  sourceGeneration?: number;
  tapGeneration?: number;
  timestampMs: number;
  type: string;
};

export type Media3PcmSpikeStats = {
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
  playbackState: number;
  playing: boolean;
  positionMillis: number;
  reason: string;
  sourceGeneration: number;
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

export type Media3PcmSpikeOptions = {
  artist?: string;
  artworkUrl?: string;
  durationSeconds?: number;
  emitPcm?: boolean;
  isPlaying?: boolean;
  playbackRate?: number;
  startPositionSeconds?: number;
  title?: string;
  uri: string;
};

export type Media3PcmSpikeListeners = {
  onChunk?: (chunk: Media3PcmSpikeChunk) => void;
  onEvent?: (event: Media3PcmSpikeEvent) => void;
  onStatus?: (status: Media3PcmPlaybackStatus) => void;
};

export type Media3PcmSpikeSession = {
  getStats: () => Media3PcmSpikeStats | null;
  pause: () => void;
  remove: () => void;
  resume: () => void;
  seek: (seconds: number) => void;
  setPcmEnabled: (enabled: boolean) => void;
  setPlaybackRate: (rate: number) => void;
};

type EventSubscription = { remove: () => void };

type LumoraMedia3PcmSpikeNativeModule = {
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
  getPlaybackCacheInfo?: () =>
    | Promise<Media3PodcastPlaybackCacheInfo>
    | Media3PodcastPlaybackCacheInfo;
  getStats?: () => Media3PcmSpikeStats;
  isAvailable?: () => boolean;
  pause?: () => void;
  resume?: () => void;
  seekTo?: (seconds: number) => void;
  setPcmEnabled?: (enabled: boolean) => void;
  setPlaybackRate?: (rate: number) => void;
  start: (options: Media3PcmSpikeOptions) => Promise<void> | void;
  stop: () => Promise<void> | void;
};

const nativeModule =
  Platform.OS === "android"
    ? requireOptionalNativeModule<LumoraMedia3PcmSpikeNativeModule>(NATIVE_MODULE_NAME)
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

export function isMedia3PcmSpikeAvailable(): boolean {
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

export async function startMedia3PcmSpike(
  options: Media3PcmSpikeOptions,
  listeners: Media3PcmSpikeListeners = {},
): Promise<Media3PcmSpikeSession | null> {
  if (!isMedia3PcmSpikeAvailable() || !nativeModule) return null;

  const chunkSubscription = nativeModule.addListener(PCM_CHUNK_EVENT, (event) => {
    listeners.onChunk?.(event as Media3PcmSpikeChunk);
  });
  const probeSubscription = nativeModule.addListener(PROBE_EVENT, (event) => {
    listeners.onEvent?.(event as Media3PcmSpikeEvent);
  });
  const statusSubscription = nativeModule.addListener(
    PLAYBACK_STATUS_EVENT,
    (event) => {
      listeners.onStatus?.(event as Media3PcmPlaybackStatus);
    },
  );

  try {
    await nativeModule.start(options);
  } catch {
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
    getStats: () => nativeModule.getStats?.() ?? null,
    pause: () => nativeModule.pause?.(),
    remove: () => {
      if (removed) return;
      removed = true;
      chunkSubscription.remove();
      probeSubscription.remove();
      statusSubscription.remove();
      void nativeModule.stop();
    },
    resume: () => nativeModule.resume?.(),
    seek: (seconds) => nativeModule.seekTo?.(seconds),
    setPcmEnabled: (enabled) => nativeModule.setPcmEnabled?.(enabled),
    setPlaybackRate: (rate) => nativeModule.setPlaybackRate?.(rate),
  };
}

export async function startMedia3PcmTap(
  listener: (chunk: Media3PcmSpikeChunk) => void,
): Promise<MobilePcmTapSubscription | null> {
  if (!isMedia3PcmSpikeAvailable() || !nativeModule) return null;

  const chunkSubscription = nativeModule.addListener(PCM_CHUNK_EVENT, (event) => {
    listener(event as Media3PcmSpikeChunk);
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
