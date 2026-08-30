import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";
import type { PodcastPlaybackErrorCategory } from "@lumoralingo/store";
import type {
  LumoraMedia3AudioAppendQueueResult,
  LumoraMedia3AudioChunkEvent,
  LumoraMedia3AudioNativeModuleContract,
  LumoraMedia3AudioPlaybackCacheInfo,
  LumoraMedia3AudioPlaybackStatusEvent,
  LumoraMedia3AudioProbeEvent,
  LumoraMedia3AudioQueueItem,
  LumoraMedia3AudioStartOptions,
  LumoraMedia3AudioStats,
  LumoraMedia3CurrentMetadata,
  LumoraMedia3CurrentMetadataUpdateResult,
  LumoraMedia3PlaybackLedgerEvent,
  LumoraMedia3PodcastCompletionFact,
  LumoraMedia3PodcastProgressAck,
  LumoraMedia3PodcastProgressAckResult,
  LumoraMedia3PodcastProgressFact,
  LumoraMedia3PodcastProgressSnapshot,
  LumoraPodcastClipExportOptions,
  LumoraPodcastClipExportResult,
} from "../../../modules/lumora-media3-audio";

const NATIVE_MODULE_NAME = "LumoraMedia3Audio";
const PCM_CHUNK_EVENT = "onPcmChunk";
const PLAYBACK_STATUS_EVENT = "onPlaybackStatus";
const PROBE_EVENT = "onProbeEvent";

export type Media3PcmChunk = LumoraMedia3AudioChunkEvent;

export type Media3AudioEvent = LumoraMedia3AudioProbeEvent & {
  [key: string]: unknown;
  category?: PodcastPlaybackErrorCategory;
  errorCode?: number;
  errorCodeName?: string;
  mediaId?: string;
  recoverable?: boolean;
};

export type Media3AudioStats = LumoraMedia3AudioStats;

export type Media3PcmPlaybackStatus = LumoraMedia3AudioPlaybackStatusEvent;

export type Media3AudioQueueItem = LumoraMedia3AudioQueueItem;

export type Media3AppendQueueResult = LumoraMedia3AudioAppendQueueResult;
export type Media3CurrentMetadata = LumoraMedia3CurrentMetadata;
export type Media3CurrentMetadataUpdateResult =
  LumoraMedia3CurrentMetadataUpdateResult;

export type Media3PlaybackLedgerEvent = LumoraMedia3PlaybackLedgerEvent;

export type NativePodcastProgressFact = LumoraMedia3PodcastProgressFact;

export type NativePodcastCompletionFact = LumoraMedia3PodcastCompletionFact;

export type NativePodcastProgressSnapshot = LumoraMedia3PodcastProgressSnapshot;

export type NativePodcastProgressAck = LumoraMedia3PodcastProgressAck;

export type NativePodcastProgressAckResult =
  LumoraMedia3PodcastProgressAckResult;

export type Media3PodcastPlaybackCacheInfo = LumoraMedia3AudioPlaybackCacheInfo;

export type Media3AudioOptions = LumoraMedia3AudioStartOptions;
export type PodcastClipExportOptions = LumoraPodcastClipExportOptions;
export type PodcastClipExportResult = LumoraPodcastClipExportResult;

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
  updateCurrentMetadata: (
    metadata: Media3CurrentMetadata,
  ) => Promise<Media3CurrentMetadataUpdateResult>;
};

type EventSubscription = { remove: () => void };

type RequiredMedia3NativeMethods = Pick<
  LumoraMedia3AudioNativeModuleContract,
  "start" | "stop"
>;

type LumoraMedia3AudioNativeModule = RequiredMedia3NativeMethods &
  Partial<
    Omit<
      LumoraMedia3AudioNativeModuleContract,
      keyof RequiredMedia3NativeMethods
    >
  > & {
    addListener: (
      eventName:
        | typeof PCM_CHUNK_EVENT
        | typeof PLAYBACK_STATUS_EVENT
        | typeof PROBE_EVENT,
      listener: (event: unknown) => void,
    ) => EventSubscription;
  };

const nativeModule =
  Platform.OS === "android"
    ? requireOptionalNativeModule<LumoraMedia3AudioNativeModule>(
        NATIVE_MODULE_NAME,
      )
    : null;

const unavailablePlaybackCacheInfo: Media3PodcastPlaybackCacheInfo = {
  available: false,
  error:
    "Android Media3 playback cache controls are unavailable in this build.",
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
    cleared: typeof payload.cleared === "boolean" ? payload.cleared : undefined,
    directoryName:
      typeof payload.directoryName === "string"
        ? payload.directoryName
        : undefined,
    error: typeof payload.error === "string" ? payload.error : undefined,
    maxSizeBytes: normalizeCacheBytes(payload.maxSizeBytes),
    sizeBytes: normalizeCacheBytes(payload.sizeBytes),
  };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function normalizeCurrentMetadataUpdateResult(
  value: unknown,
): Media3CurrentMetadataUpdateResult {
  if (!value || typeof value !== "object") {
    return { updated: false, reason: "player_missing" };
  }
  const payload = value as Record<string, unknown>;
  const reason =
    payload.reason === "updated" ||
    payload.reason === "not_current" ||
    payload.reason === "player_missing"
      ? payload.reason
      : undefined;
  return {
    updated: payload.updated === true,
    ...(reason ? { reason } : {}),
  };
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

export async function exportDownloadedPodcastClip(
  options: PodcastClipExportOptions,
): Promise<PodcastClipExportResult> {
  if (Platform.OS !== "android" || !nativeModule?.exportPodcastClip) {
    throw new Error(
      "Downloaded Podcast Clip export is unavailable in this build.",
    );
  }
  return nativeModule.exportPodcastClip(options);
}

export async function getPendingMedia3PodcastProgressSnapshots(): Promise<
  NativePodcastProgressSnapshot[]
> {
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

  const chunkSubscription = nativeModule.addListener(
    PCM_CHUNK_EVENT,
    (event) => {
      listeners.onChunk?.(event as Media3PcmChunk);
    },
  );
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
    const message = errorMessage(
      error,
      "Failed to start Android Media3 playback.",
    );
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
    setPlaybackRate: (rate: number) => nativeModule.setPlaybackRate?.(rate),
    updateCurrentMetadata: async (metadata: Media3CurrentMetadata) => {
      if (!nativeModule.updateCurrentMetadata) {
        return { updated: false, reason: "player_missing" };
      }
      try {
        return normalizeCurrentMetadataUpdateResult(
          await nativeModule.updateCurrentMetadata(metadata),
        );
      } catch (error) {
        console.warn("[Media3Audio] Native metadata update failed", {
          episodeId: metadata.episodeId,
          message: errorMessage(error, "Unknown metadata update error."),
        });
        return { updated: false, reason: "player_missing" };
      }
    },
  };
}

export async function startMedia3PcmTap(
  listener: (chunk: Media3PcmChunk) => void,
): Promise<MobilePcmTapSubscription | null> {
  if (!isMedia3AudioAvailable() || !nativeModule) return null;

  const chunkSubscription = nativeModule.addListener(
    PCM_CHUNK_EVENT,
    (event) => {
      listener(event as Media3PcmChunk);
    },
  );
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
