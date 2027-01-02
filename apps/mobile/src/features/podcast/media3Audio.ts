import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";
import { authService } from "@noquitlingo/api";
import {
  parseActualPlayingSnapshot,
  type ActualPlayingSnapshot,
} from "@noquitlingo/shared/telemetry";
import type { PodcastPlaybackErrorCategory } from "@noquitlingo/store";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import type {
  NoQuitLingoMedia3AudioAppendQueueResult,
  NoQuitLingoMedia3AudiobookProgressAck,
  NoQuitLingoMedia3AudiobookProgressAckResult,
  NoQuitLingoMedia3AudiobookProgressSnapshot,
  NoQuitLingoMedia3AudioChunkEvent,
  NoQuitLingoMedia3AudioNativeModuleContract,
  NoQuitLingoMedia3AudioPlaybackCacheInfo,
  NoQuitLingoMedia3AudioPlaybackStatusEvent,
  NoQuitLingoMedia3AudioProbeEvent,
  NoQuitLingoMedia3AudioQueueItem,
  NoQuitLingoMedia3RecentReplayAudio,
  NoQuitLingoMedia3RecentReplayWindow,
  NoQuitLingoMedia3AudioStartOptions,
  NoQuitLingoMedia3AudioStats,
  NoQuitLingoMedia3CurrentMetadata,
  NoQuitLingoMedia3CurrentMetadataUpdateResult,
  NoQuitLingoMedia3PlaybackLedgerEvent,
  NoQuitLingoMedia3PodcastCompletionFact,
  NoQuitLingoMedia3PodcastActivity,
  NoQuitLingoMedia3PodcastProgressAck,
  NoQuitLingoMedia3PodcastProgressAckResult,
  NoQuitLingoMedia3PodcastProgressFact,
  NoQuitLingoMedia3PodcastProgressSnapshot,
  NoQuitLingoPodcastClipExportOptions,
  NoQuitLingoPodcastClipExportResult,
} from "../../../modules/noquitlingo-media3-audio";

const NATIVE_MODULE_NAME = "NoQuitLingoMedia3Audio";
const PCM_CHUNK_EVENT = "onPcmChunk";
const PLAYBACK_STATUS_EVENT = "onPlaybackStatus";
const PROBE_EVENT = "onProbeEvent";

export type Media3PcmChunk = NoQuitLingoMedia3AudioChunkEvent;

export type Media3AudioEvent = NoQuitLingoMedia3AudioProbeEvent & {
  [key: string]: unknown;
  category?: PodcastPlaybackErrorCategory;
  errorCode?: number;
  errorCodeName?: string;
  mediaId?: string;
  recoverable?: boolean;
};

export type Media3AudioStats = NoQuitLingoMedia3AudioStats;

export type Media3PcmPlaybackStatus = NoQuitLingoMedia3AudioPlaybackStatusEvent;

export type Media3AudioQueueItem = NoQuitLingoMedia3AudioQueueItem;

export type Media3AppendQueueResult = NoQuitLingoMedia3AudioAppendQueueResult;
export type Media3CurrentMetadata = NoQuitLingoMedia3CurrentMetadata;
export type Media3CurrentMetadataUpdateResult =
  NoQuitLingoMedia3CurrentMetadataUpdateResult;

export type Media3PlaybackLedgerEvent = NoQuitLingoMedia3PlaybackLedgerEvent;

export type NativeAudiobookProgressSnapshot =
  NoQuitLingoMedia3AudiobookProgressSnapshot;
export type NativeAudiobookProgressAck = NoQuitLingoMedia3AudiobookProgressAck;
export type NativeAudiobookProgressAckResult =
  NoQuitLingoMedia3AudiobookProgressAckResult;

export type NativePodcastProgressFact = NoQuitLingoMedia3PodcastProgressFact;

export type NativePodcastCompletionFact =
  NoQuitLingoMedia3PodcastCompletionFact;

export type NativePodcastProgressSnapshot =
  NoQuitLingoMedia3PodcastProgressSnapshot;

export type NativePodcastProgressAck = NoQuitLingoMedia3PodcastProgressAck;

export type NativePodcastProgressAckResult =
  NoQuitLingoMedia3PodcastProgressAckResult;

export type Media3PodcastPlaybackCacheInfo =
  NoQuitLingoMedia3AudioPlaybackCacheInfo;

export type Media3AudioOptions = NoQuitLingoMedia3AudioStartOptions;
export type PodcastClipExportOptions = NoQuitLingoPodcastClipExportOptions;
export type PodcastClipExportResult = NoQuitLingoPodcastClipExportResult;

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
  snapshotRecentReplayAudio?: (
    window: NoQuitLingoMedia3RecentReplayWindow,
  ) => Promise<NoQuitLingoMedia3RecentReplayAudio | null>;
  getActualPlayingSnapshot: () => ActualPlayingSnapshot | null;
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
  NoQuitLingoMedia3AudioNativeModuleContract,
  "start" | "stop"
>;

type NoQuitLingoMedia3AudioNativeModule = RequiredMedia3NativeMethods &
  Partial<
    Omit<
      NoQuitLingoMedia3AudioNativeModuleContract,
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
    ? requireOptionalNativeModule<NoQuitLingoMedia3AudioNativeModule>(
        NATIVE_MODULE_NAME,
      )
    : null;

let nativeCacheOwnerScope: string | null = null;
let nativeCacheOwnerGeneration: number | null = null;
let nativeCacheOwnerGuard: (() => boolean) | null = null;
let nativeSessionSequence = 0;

/** Called synchronously at the auth binding/suspension boundary. The native
 * generation fences queued starts across A→B→A but is not a persistence key. */
export function bindMedia3PlaybackCacheOwner(scope: string | null): void {
  if (!nativeModule?.bindCacheOwner) return;
  if (
    nativeCacheOwnerGeneration !== null &&
    nativeCacheOwnerScope === scope &&
    nativeCacheOwnerGuard?.()
  )
    return;
  nativeSessionSequence++;
  nativeCacheOwnerGeneration = null;
  nativeCacheOwnerScope = scope;
  nativeCacheOwnerGuard = authService.captureRuntimeGuard();
  try {
    const generation = nativeModule.bindCacheOwner({ scope });
    if (Number.isSafeInteger(generation) && generation > 0) {
      nativeCacheOwnerGeneration = generation;
    }
  } catch {
    // Fail closed: a missing owner fence cannot enable the old global cache.
  }
}

export function getMedia3PlaybackCacheGeneration(scope: string) {
  return nativeCacheOwnerScope === scope && nativeCacheOwnerGuard?.()
    ? nativeCacheOwnerGeneration
    : null;
}

const unavailablePlaybackCacheInfo: Media3PodcastPlaybackCacheInfo = {
  available: false,
  error: "Playback cache controls aren't available on this device.",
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

export function hasMedia3LocalActivity(): boolean {
  return Boolean(
    nativeModule?.getPendingPodcastActivity && nativeModule?.ackPodcastActivity,
  );
}
export async function getPendingMedia3Activity(
  scope: string,
): Promise<NoQuitLingoMedia3PodcastActivity[]> {
  if (!nativeModule?.getPendingPodcastActivity) return [];
  return nativeModule.getPendingPodcastActivity(scope);
}
export async function ackMedia3Activity(
  scope: string,
  ids: string[],
): Promise<void> {
  if (!nativeModule?.ackPodcastActivity)
    throw new Error("Native activity storage unavailable");
  await nativeModule.ackPodcastActivity(scope, ids);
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
    reportMobileActionFailure(error, {
      operation: "podcast.playback_cache.read",
      severity: "warning",
    });
    return {
      ...unavailablePlaybackCacheInfo,
      error: "Playback cache details are unavailable.",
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
    reportMobileActionFailure(error, {
      operation: "podcast.playback_cache.clear",
    });
    return {
      ...unavailablePlaybackCacheInfo,
      cleared: false,
      error: "Playback cache could not be cleared.",
    };
  }
}

// iOS implements only the file exporter, not the Media3 playback service.
const clipExporter =
  Platform.OS === "ios"
    ? requireOptionalNativeModule<
        Pick<NoQuitLingoMedia3AudioNativeModuleContract, "exportPodcastClip">
      >("NoQuitLingoPodcastClipExport")
    : nativeModule;

export function isPodcastClipExportAvailable(): boolean {
  return typeof clipExporter?.exportPodcastClip === "function";
}

export async function exportDownloadedPodcastClip(
  options: PodcastClipExportOptions,
): Promise<PodcastClipExportResult> {
  if (!clipExporter?.exportPodcastClip) {
    throw new Error(
      "Downloaded Podcast Clip export is unavailable in this build.",
    );
  }
  return clipExporter.exportPodcastClip(options);
}

export async function getPendingMedia3AudiobookProgressSnapshots(): Promise<
  NativeAudiobookProgressSnapshot[]
> {
  if (
    Platform.OS !== "android" ||
    !nativeModule?.getPendingMedia3AudiobookProgressSnapshots
  ) {
    return [];
  }
  return nativeModule.getPendingMedia3AudiobookProgressSnapshots();
}

export async function ackMedia3AudiobookProgressSnapshots(
  acks: NativeAudiobookProgressAck[],
): Promise<NativeAudiobookProgressAckResult[]> {
  if (
    Platform.OS !== "android" ||
    !nativeModule?.ackMedia3AudiobookProgressSnapshots
  ) {
    return acks.map((ack) => ({
      ...ack,
      status: "failed" as const,
      error: "Audiobook progress recovery isn't available on this device.",
    }));
  }
  return nativeModule.ackMedia3AudiobookProgressSnapshots({ acks });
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
      error: "Podcast progress recovery isn't available on this device.",
    }));
  }
  return nativeModule.ackMedia3PodcastProgressSnapshots({ acks });
}

export async function startMedia3Audio(
  options: Media3AudioOptions,
  listeners: Media3AudioListeners = {},
): Promise<Media3AudioSession | null> {
  if (!isMedia3AudioAvailable() || !nativeModule) return null;
  const ownerScope =
    options.cacheOwnerScope === undefined
      ? authService.getSessionScope()
      : options.cacheOwnerScope;
  const runtimeCurrent = authService.captureRuntimeGuard();
  const localIdentityCurrent = authService.captureLocalAdmissionGuard();
  if (ownerScope !== authService.getSessionScope()) return null;
  bindMedia3PlaybackCacheOwner(ownerScope);
  const ownerGeneration = nativeCacheOwnerGeneration;
  if (ownerGeneration === null) return null;
  const sessionSequence = ++nativeSessionSequence;
  let removed = false;
  const ownsSession = () =>
    !removed &&
    sessionSequence === nativeSessionSequence &&
    ownerGeneration === nativeCacheOwnerGeneration &&
    ownerScope === authService.getSessionScope();
  const isCurrent = () => ownsSession() && runtimeCurrent();
  // A process-local scalar is not HTTP/PCM/functional-ledger authority. Keep
  // screen-off elapsed time across credential expiry, not identity retirement.
  const canReadMeasurement = () => ownsSession() && localIdentityCurrent();

  let measurementEpoch: string | null = null;
  const readSnapshot = (value: unknown): ActualPlayingSnapshot | null => {
    if (!canReadMeasurement() || measurementEpoch === null) return null;
    const snapshot = parseActualPlayingSnapshot(value);
    return snapshot?.epoch === measurementEpoch ? snapshot : null;
  };

  const chunkSubscription = nativeModule.addListener(
    PCM_CHUNK_EVENT,
    (event) => {
      if (isCurrent()) listeners.onChunk?.(event as Media3PcmChunk);
    },
  );
  const probeSubscription = nativeModule.addListener(PROBE_EVENT, (event) => {
    if (isCurrent()) listeners.onEvent?.(event as Media3AudioEvent);
  });
  const statusSubscription = nativeModule.addListener(
    PLAYBACK_STATUS_EVENT,
    (event) => {
      if (!isCurrent()) return;
      const status = event as Media3PcmPlaybackStatus;
      listeners.onStatus?.({
        ...status,
        actualPlayingSnapshot: readSnapshot(status.actualPlayingSnapshot),
      });
    },
  );

  try {
    const receipt = await nativeModule.start({
      ...options,
      cacheOwnerScope: ownerScope,
      cacheOwnerGeneration: ownerGeneration,
    });
    if (
      receipt &&
      typeof receipt.epoch === "string" &&
      /^[A-Za-z0-9_-]{1,64}$/.test(receipt.epoch) &&
      Number.isSafeInteger(receipt.sourceGeneration) &&
      receipt.sourceGeneration > 0
    ) {
      measurementEpoch = receipt.epoch;
    }
    if (!isCurrent()) {
      chunkSubscription.remove();
      probeSubscription.remove();
      statusSubscription.remove();
      return null;
    }
  } catch (error) {
    if (isCurrent()) {
      reportMobileActionFailure(error, {
        operation: "podcast.media3_playback.start",
      });
      listeners.onEvent?.({
        message: "start_failed",
        timestampMs: Date.now(),
        type: "start_failed",
      });
    }
    chunkSubscription.remove();
    probeSubscription.remove();
    statusSubscription.remove();
    try {
      if (isCurrent()) await nativeModule.stop();
    } catch {
      // Ignore native cleanup failures after startup errors.
    }
    return null;
  }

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
    getStats: () => (isCurrent() ? (nativeModule.getStats?.() ?? null) : null),
    snapshotRecentReplayAudio: async (window) => {
      if (!isCurrent() || !nativeModule.snapshotRecentReplayAudio) return null;
      const replay = await nativeModule.snapshotRecentReplayAudio({
        ...window,
        cacheOwnerScope: ownerScope,
        cacheOwnerGeneration: ownerGeneration,
      });
      return isCurrent() ? replay : null;
    },
    getActualPlayingSnapshot: () => {
      if (!canReadMeasurement() || measurementEpoch === null) return null;
      try {
        return readSnapshot(nativeModule.getActualPlayingSnapshot?.());
      } catch {
        // Unsupported/blocked native reads must not affect playback.
        return null;
      }
    },
    appendQueue: async (queue: Media3AudioQueueItem[]) => {
      if (!isCurrent() || !nativeModule.appendQueue) {
        return { appended: false, reason: "service_missing" };
      }
      return nativeModule.appendQueue({
        queue,
        cacheOwnerScope: ownerScope,
        cacheOwnerGeneration: ownerGeneration,
      });
    },
    pause: () => {
      if (isCurrent()) nativeModule.pause?.();
    },
    remove: async () => {
      if (removed) return;
      const shouldStop = isCurrent();
      removed = true;
      chunkSubscription.remove();
      probeSubscription.remove();
      statusSubscription.remove();
      if (shouldStop) await nativeModule.stop();
    },
    resume: () => {
      if (isCurrent()) nativeModule.resume?.();
    },
    seek: (seconds) => {
      if (isCurrent()) nativeModule.seekTo?.(seconds);
    },
    setPcmEnabled: (enabled) => {
      if (isCurrent()) nativeModule.setPcmEnabled?.(enabled);
    },
    setPlaybackRate: (rate: number) => {
      if (isCurrent()) nativeModule.setPlaybackRate?.(rate);
    },
    updateCurrentMetadata: async (metadata: Media3CurrentMetadata) => {
      if (!isCurrent() || !nativeModule.updateCurrentMetadata) {
        return { updated: false, reason: "player_missing" };
      }
      try {
        return normalizeCurrentMetadataUpdateResult(
          await nativeModule.updateCurrentMetadata(metadata),
        );
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "podcast.media3_playback.metadata.update",
          severity: "warning",
        });
        return { updated: false, reason: "player_missing" };
      }
    },
  };
}

export async function startMedia3PcmTap(
  listener: (chunk: Media3PcmChunk) => void,
  options: { keepPcmEnabled?: boolean } = {},
): Promise<MobilePcmTapSubscription | null> {
  if (!isMedia3AudioAvailable() || !nativeModule) return null;
  const runtimeCurrent = authService.captureRuntimeGuard();
  const sequence = nativeSessionSequence;
  let removed = false;
  let paused = false;
  const current = () =>
    !removed && sequence === nativeSessionSequence && runtimeCurrent();

  const chunkSubscription = nativeModule.addListener(
    PCM_CHUNK_EVENT,
    (event) => {
      if (current() && !paused) listener(event as Media3PcmChunk);
    },
  );
  nativeModule.setPcmEnabled?.(true);

  return {
    pause: () => {
      paused = true;
      if (current() && !options.keepPcmEnabled)
        nativeModule.setPcmEnabled?.(false);
    },
    remove: () => {
      if (removed) return;
      const shouldDisable = current() && !options.keepPcmEnabled;
      removed = true;
      chunkSubscription.remove();
      if (shouldDisable) nativeModule.setPcmEnabled?.(false);
    },
    resume: () => {
      paused = false;
      if (current() && !options.keepPcmEnabled)
        nativeModule.setPcmEnabled?.(true);
    },
    seek: (seconds) => {
      if (current()) nativeModule.seekTo?.(seconds);
    },
    setPlaybackRate: (rate) => {
      if (current()) nativeModule.setPlaybackRate?.(rate);
    },
  };
}

export type MobilePcmTapSubscription = {
  pause?: () => void;
  remove: () => void;
  resume?: () => void;
  seek?: (seconds: number) => void;
  setPlaybackRate?: (rate: number) => void;
};
