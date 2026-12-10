import {
  ApiError,
  authService,
  AuthRuntimeChangedError,
  podcastReviewApi,
  type PodcastRecentClipRequest,
  type PodcastReviewClipResponse,
} from "@lumoralingo/api";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { createStore, del, entries, get, set } from "idb-keyval";
import type {
  PreparedRecentPodcastClip,
  RecentPodcastClipSaveResult,
} from "@lumoralingo/shared";

import { buildScopedStorageKey } from "./podcastOfflineScope";
import { reportWebActionFailure } from "./actionFailureReporting";
import {
  createPodcastClipCutter,
  PodcastClipAudioError,
  PODCAST_CLIP_UPLOAD_EXTENSION,
  sha256PodcastClip,
} from "./podcastClipAudio";

const pendingStore = createStore(
  "lumoralingo-podcast-clip-v1",
  "pending-clip-uploads",
);
const OUTBOX_KEY_BASE = "podcast-clip-upload";
const outboxEvents = new EventTarget();

export type PodcastClipUploadPauseReason =
  | "offline"
  | "network"
  | "authentication"
  | "rate_limited"
  | "server"
  | "scope_changed"
  | "encoder_init_failed"
  | "source_unreadable"
  | "local_storage";

export type PodcastClipUploadPhase =
  | "recovering"
  | "encoding"
  | "hashing"
  | "persisting"
  | "uploading"
  | "paused"
  | "complete";

export interface PodcastClipUploadProgress {
  phase: PodcastClipUploadPhase;
  total: number;
  encoded: number;
  uploaded: number;
  failed: number;
  pending: number;
  currentClipId: number | null;
  pauseReason: PodcastClipUploadPauseReason | null;
  message: MessageDescriptor | null;
}

export interface FlushPodcastClipUploadsResult {
  uploaded: number;
  failed: number;
  pending: number;
  paused: boolean;
  pauseReason: PodcastClipUploadPauseReason | null;
  lastError: MessageDescriptor | null;
}

export interface MaterializePodcastClipUploadsResult extends FlushPodcastClipUploadsResult {
  created: number;
  encoded: number;
  total: number;
}

export interface PendingPodcastClipUpload {
  key: string;
  clipId: number | null;
  recentRequest?: PodcastRecentClipRequest;
  episodeId: number;
  candidateKey: string;
  sourceSha256: string;
  audio: Blob;
  createdAt: string;
  attemptCount: number;
  lastError: MessageDescriptor | null;
}

interface UploadAttemptResult {
  outcome: "uploaded" | "clip_failed" | "paused";
  pauseReason: PodcastClipUploadPauseReason | null;
  message: MessageDescriptor | null;
}

let flushInFlight: Readonly<{
  scopePrefix: string;
  promise: Promise<FlushPodcastClipUploadsResult>;
  uploading: boolean;
}> | null = null;
let materializeTail: Promise<void> = Promise.resolve();

function currentOutboxPrefix(): string {
  return `${buildScopedStorageKey(OUTBOX_KEY_BASE)}:`;
}

function pendingKey(scopePrefix: string, clipId: number): string {
  return `${scopePrefix}${clipId}`;
}

function errorMessage(error: unknown): MessageDescriptor {
  reportWebActionFailure(error, { operation: "podcast.clip_sync" });
  if (error instanceof PodcastClipAudioError) {
    return describeMessage(
      error.code === "encoder_init_failed"
        ? "podcast:clip.materialization.processorFailed"
        : error.code === "source_unreadable"
          ? "podcast:clip.materialization.sourceUnreadable"
          : "podcast:clip.materialization.preparationFailed",
    );
  }
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) {
      return describeMessage("podcast:clip.materialization.signIn");
    }
    if (error.status === 429 || error.status >= 500) {
      return describeMessage("podcast:clip.materialization.serverUnavailable");
    }
  }
  if (error instanceof Error && error.name === "QuotaExceededError") {
    return describeMessage("podcast:clip.materialization.storageUnavailable");
  }
  return describeMessage("podcast:clip.materialization.reconnect");
}

function isOffline(): boolean {
  return typeof navigator !== "undefined" && !navigator.onLine;
}

function notifyOutboxChanged() {
  outboxEvents.dispatchEvent(new Event("change"));
}

async function listPendingForScope(
  scopePrefix: string,
): Promise<PendingPodcastClipUpload[]> {
  const rows = await entries<string, PendingPodcastClipUpload>(pendingStore);
  return rows
    .filter(([key]) => key.startsWith(scopePrefix))
    .map(([, value]) => value)
    .sort((left, right) =>
      left.createdAt < right.createdAt
        ? -1
        : left.createdAt > right.createdAt
          ? 1
          : 0,
    );
}

export function listPendingPodcastClipUploads(): Promise<
  PendingPodcastClipUpload[]
> {
  return listPendingForScope(currentOutboxPrefix());
}

export function getActivePodcastClipUpload() {
  if (!flushInFlight || !authService.getSessionScope()) return null;
  return flushInFlight.scopePrefix === currentOutboxPrefix()
    ? flushInFlight
    : null;
}

export function subscribePendingPodcastClipUploads(
  listener: () => void,
): () => void {
  outboxEvents.addEventListener("change", listener);
  return () => outboxEvents.removeEventListener("change", listener);
}

async function persistPendingUpload(
  scopePrefix: string,
  value: Omit<PendingPodcastClipUpload, "key">,
): Promise<PendingPodcastClipUpload> {
  const record = {
    ...value,
    key: value.recentRequest
      ? `${scopePrefix}recent:${value.recentRequest.capture_id}`
      : pendingKey(scopePrefix, value.clipId!),
  };
  await set(record.key, record, pendingStore);
  notifyOutboxChanged();
  return record;
}

function classifyUploadPause(error: unknown): PodcastClipUploadPauseReason {
  if (isOffline()) return "offline";
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) return "authentication";
    if (error.status === 429) return "rate_limited";
    if (error.status >= 500) return "server";
  }
  return "network";
}

function isClipLocalUploadFailure(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![401, 403, 408, 425, 429].includes(error.status)
  );
}

async function removePendingRecord(
  record: PendingPodcastClipUpload,
): Promise<UploadAttemptResult | null> {
  try {
    await del(record.key, pendingStore);
    notifyOutboxChanged();
    return null;
  } catch (error) {
    return {
      outcome: "paused",
      pauseReason: "local_storage",
      message: errorMessage(error),
    };
  }
}

async function uploadPendingRecord(
  record: PendingPodcastClipUpload,
  scopePrefix: string,
): Promise<UploadAttemptResult> {
  if (currentOutboxPrefix() !== scopePrefix) {
    return {
      outcome: "paused",
      pauseReason: "scope_changed",
      message: describeMessage("podcast:clip.materialization.returnToScope"),
    };
  }
  if (isOffline()) {
    return {
      outcome: "paused",
      pauseReason: "offline",
      message: describeMessage("podcast:clip.materialization.reconnect"),
    };
  }

  const runtimeCurrent = authService.captureRuntimeGuard();
  try {
    if (record.recentRequest && record.clipId == null) {
      const clip = await podcastReviewApi.createRecentClip(
        record.episodeId,
        record.recentRequest,
      );
      if (!runtimeCurrent()) throw new AuthRuntimeChangedError();
      record = { ...record, clipId: clip.id };
      await set(record.key, record, pendingStore);
      if (!runtimeCurrent()) throw new AuthRuntimeChangedError();
    }
    if (record.clipId == null) throw new Error("Missing Clip identity");
    await podcastReviewApi.uploadClipAsset(
      record.clipId,
      record.audio,
      record.sourceSha256,
      `podcast-clip-${record.clipId}.${record.recentRequest ? "wav" : PODCAST_CLIP_UPLOAD_EXTENSION}`,
    );
    if (!runtimeCurrent()) throw new AuthRuntimeChangedError();
  } catch (error) {
    if (!runtimeCurrent())
      return {
        outcome: "paused",
        pauseReason: "scope_changed",
        message: describeMessage("podcast:clip.materialization.returnToScope"),
      };
    const message = errorMessage(error);
    if (isClipLocalUploadFailure(error) && !record.recentRequest) {
      const removalFailure = await removePendingRecord(record);
      return (
        removalFailure ?? {
          outcome: "clip_failed",
          pauseReason: null,
          message,
        }
      );
    }
    try {
      await set(
        record.key,
        {
          ...record,
          attemptCount: record.attemptCount + 1,
          lastError: message,
        } satisfies PendingPodcastClipUpload,
        pendingStore,
      );
      notifyOutboxChanged();
    } catch (storageError) {
      return {
        outcome: "paused",
        pauseReason: "local_storage",
        message: errorMessage(storageError),
      };
    }
    return {
      outcome: "paused",
      pauseReason: classifyUploadPause(error),
      message,
    };
  }

  const removalFailure = await removePendingRecord(record);
  return (
    removalFailure ?? {
      outcome: "uploaded",
      pauseReason: null,
      message: null,
    }
  );
}

function emitProgress(
  callback: ((progress: PodcastClipUploadProgress) => void) | undefined,
  progress: PodcastClipUploadProgress,
): void {
  callback?.({ ...progress });
}

async function flushPendingPodcastClipUploadsNow(
  scopePrefix: string,
  {
    onProgress,
  }: {
    onProgress?: (progress: PodcastClipUploadProgress) => void;
  } = {},
): Promise<FlushPodcastClipUploadsResult> {
  const initialPending = await listPendingForScope(scopePrefix);
  const progress: PodcastClipUploadProgress = {
    phase: "recovering",
    total: initialPending.length,
    encoded: 0,
    uploaded: 0,
    failed: 0,
    pending: initialPending.length,
    currentClipId: null,
    pauseReason: null,
    message: null,
  };
  emitProgress(onProgress, progress);

  if (currentOutboxPrefix() !== scopePrefix) {
    progress.phase = "paused";
    progress.pauseReason = "scope_changed";
    progress.message = describeMessage(
      "podcast:clip.materialization.returnToScope",
    );
    emitProgress(onProgress, progress);
    return {
      uploaded: 0,
      failed: 0,
      pending: initialPending.length,
      paused: true,
      pauseReason: progress.pauseReason,
      lastError: progress.message,
    };
  }

  if (isOffline() && initialPending.length > 0) {
    progress.phase = "paused";
    progress.pauseReason = "offline";
    progress.message = describeMessage(
      "podcast:clip.materialization.reconnect",
    );
    emitProgress(onProgress, progress);
    return {
      uploaded: 0,
      failed: 0,
      pending: initialPending.length,
      paused: true,
      pauseReason: progress.pauseReason,
      lastError: progress.message,
    };
  }

  for (const record of initialPending) {
    progress.phase = "uploading";
    progress.currentClipId = record.clipId;
    emitProgress(onProgress, progress);
    const attempt = await uploadPendingRecord(record, scopePrefix);
    if (attempt.outcome === "uploaded") {
      progress.uploaded += 1;
      progress.pending -= 1;
      continue;
    }
    if (attempt.outcome === "clip_failed") {
      progress.failed += 1;
      progress.pending -= 1;
      progress.message = attempt.message;
      continue;
    }
    progress.phase = "paused";
    progress.pauseReason = attempt.pauseReason;
    progress.message = attempt.message;
    progress.pending = (await listPendingForScope(scopePrefix)).length;
    emitProgress(onProgress, progress);
    return {
      uploaded: progress.uploaded,
      failed: progress.failed,
      pending: progress.pending,
      paused: true,
      pauseReason: progress.pauseReason,
      lastError: progress.message,
    };
  }

  progress.phase = "complete";
  progress.currentClipId = null;
  progress.pending = (await listPendingForScope(scopePrefix)).length;
  emitProgress(onProgress, progress);
  return {
    uploaded: progress.uploaded,
    failed: progress.failed,
    pending: progress.pending,
    paused: false,
    pauseReason: null,
    lastError: progress.message,
  };
}

export function flushPendingPodcastClipUploads(options?: {
  onProgress?: (progress: PodcastClipUploadProgress) => void;
}): Promise<FlushPodcastClipUploadsResult> {
  const scopePrefix = currentOutboxPrefix();
  if (flushInFlight?.scopePrefix === scopePrefix) {
    return flushInFlight.promise;
  }
  const run = (): Promise<FlushPodcastClipUploadsResult> =>
    flushPendingPodcastClipUploadsNow(scopePrefix, {
      onProgress: (progress) => {
        if (
          progress.phase === "uploading" &&
          flushInFlight?.promise === operation &&
          !flushInFlight.uploading
        ) {
          flushInFlight = { ...flushInFlight, uploading: true };
          notifyOutboxChanged();
        }
        options?.onProgress?.(progress);
      },
    });
  const previous = flushInFlight?.promise;
  const operation = previous
    ? previous.then(run, run)
    : Promise.resolve().then(run);
  flushInFlight = { scopePrefix, promise: operation, uploading: false };
  notifyOutboxChanged();
  const clear = () => {
    if (flushInFlight?.promise !== operation) return;
    flushInFlight = null;
    notifyOutboxChanged();
  };
  void operation.then(clear, clear);
  return operation;
}

function audioPauseReason(
  error: PodcastClipAudioError,
): PodcastClipUploadPauseReason | null {
  if (error.code === "encoder_init_failed") return "encoder_init_failed";
  if (error.code === "source_unreadable") return "source_unreadable";
  return null;
}

async function materializePodcastClipUploadsNow({
  audioUrl,
  clips,
  onProgress,
}: {
  audioUrl: string;
  clips: PodcastReviewClipResponse[];
  onProgress?: (progress: PodcastClipUploadProgress) => void;
}): Promise<MaterializePodcastClipUploadsResult> {
  const scopePrefix = currentOutboxPrefix();
  const existingPending = await listPendingForScope(scopePrefix);
  const recoveredClipIds = new Set(
    existingPending.map((record) => record.clipId),
  );
  const clipsToEncode = clips
    .filter(
      (clip) => clip.status !== "ready_new" && clip.status !== "scheduled",
    )
    .sort(
      (left, right) =>
        left.start_seconds - right.start_seconds || left.id - right.id,
    );
  const total = new Set([
    ...existingPending.map(
      (record) => record.clipId ?? `recent:${record.recentRequest?.capture_id}`,
    ),
    ...clipsToEncode.map((clip) => clip.id),
  ]).size;
  const progress: PodcastClipUploadProgress = {
    phase: "recovering",
    total,
    encoded: 0,
    uploaded: 0,
    failed: 0,
    pending: existingPending.length,
    currentClipId: null,
    pauseReason: null,
    message: null,
  };
  emitProgress(onProgress, progress);

  const recovered = await flushPendingPodcastClipUploads();
  progress.uploaded += recovered.uploaded;
  progress.failed += recovered.failed;
  progress.pending = recovered.pending;
  if (recovered.paused) {
    progress.phase = "paused";
    progress.pauseReason = recovered.pauseReason;
    progress.message = recovered.lastError;
    emitProgress(onProgress, progress);
    return {
      created: 0,
      encoded: 0,
      total,
      ...recovered,
    };
  }

  let cutter: Awaited<ReturnType<typeof createPodcastClipCutter>> | null = null;
  try {
    for (const clip of clipsToEncode) {
      if (recoveredClipIds.has(clip.id)) continue;
      if (currentOutboxPrefix() !== scopePrefix) {
        progress.phase = "paused";
        progress.pauseReason = "scope_changed";
        progress.message = describeMessage(
          "podcast:clip.materialization.returnToScope",
        );
        break;
      }
      if (isOffline()) {
        progress.phase = "paused";
        progress.pauseReason = "offline";
        progress.message = describeMessage(
          "podcast:clip.materialization.reconnect",
        );
        break;
      }

      progress.phase = "encoding";
      progress.currentClipId = clip.id;
      progress.message = null;
      emitProgress(onProgress, progress);
      let audio: Blob;
      try {
        cutter ??= await createPodcastClipCutter(audioUrl);
        audio = await cutter.cut({
          startSeconds: clip.start_seconds,
          endSeconds: clip.end_seconds,
        });
      } catch (error) {
        if (error instanceof PodcastClipAudioError) {
          const pauseReason = audioPauseReason(error);
          if (pauseReason) {
            progress.phase = "paused";
            progress.pauseReason = pauseReason;
            progress.message = errorMessage(error);
            break;
          }
        }
        progress.failed += 1;
        progress.message = errorMessage(error);
        emitProgress(onProgress, progress);
        continue;
      }

      try {
        progress.phase = "hashing";
        emitProgress(onProgress, progress);
        const sourceSha256 = await sha256PodcastClip(audio);
        if (currentOutboxPrefix() !== scopePrefix) {
          progress.phase = "paused";
          progress.pauseReason = "scope_changed";
          progress.message = describeMessage(
            "podcast:clip.materialization.returnToScope",
          );
          break;
        }
        progress.phase = "persisting";
        emitProgress(onProgress, progress);
        await persistPendingUpload(scopePrefix, {
          clipId: clip.id,
          episodeId: clip.episode_id,
          candidateKey: clip.candidate_key,
          sourceSha256,
          audio,
          createdAt: new Date().toISOString(),
          attemptCount: 0,
          lastError: null,
        });
        progress.encoded += 1;
        progress.pending += 1;
      } catch (error) {
        progress.phase = "paused";
        progress.pauseReason = "local_storage";
        progress.message = errorMessage(error);
        break;
      }

      progress.phase = "uploading";
      emitProgress(onProgress, progress);
      const synced = await flushPendingPodcastClipUploads();
      progress.uploaded += synced.uploaded;
      progress.failed += synced.failed;
      progress.pending = synced.pending;
      progress.message = synced.lastError;
      if (synced.paused) {
        progress.phase = "paused";
        progress.pauseReason = synced.pauseReason;
        break;
      }
    }
  } finally {
    cutter?.dispose();
  }

  const paused = progress.phase === "paused";
  progress.pending = (await listPendingForScope(scopePrefix)).length;
  progress.currentClipId = null;
  if (!paused) {
    progress.phase = "complete";
    progress.pauseReason = null;
  }
  emitProgress(onProgress, progress);
  return {
    created: progress.encoded,
    encoded: progress.encoded,
    total,
    uploaded: progress.uploaded,
    failed: progress.failed,
    pending: progress.pending,
    paused,
    pauseReason: progress.pauseReason,
    lastError: progress.message,
  };
}

export function saveRecentPodcastClip(
  clip: PreparedRecentPodcastClip,
): Promise<RecentPodcastClipSaveResult> {
  const scopePrefix = currentOutboxPrefix();
  const runtimeCurrent = authService.captureRuntimeGuard();
  const save = async (): Promise<RecentPodcastClipSaveResult> => {
    if (!runtimeCurrent()) throw new AuthRuntimeChangedError();
    const key = `${scopePrefix}recent:${clip.request.capture_id}`;
    const existing = await get<PendingPodcastClipUpload>(key, pendingStore);
    if (!runtimeCurrent()) throw new AuthRuntimeChangedError();
    if (
      existing &&
      JSON.stringify(existing.recentRequest) !== JSON.stringify(clip.request)
    )
      throw new Error("Capture already queued with different content");
    if (!existing)
      await persistPendingUpload(scopePrefix, {
        clipId: null,
        episodeId: clip.episodeId,
        candidateKey: `recent-capture:${clip.request.capture_id}`,
        recentRequest: clip.request,
        sourceSha256: clip.request.source_sha256,
        audio: new Blob([clip.wav], { type: "audio/wav" }),
        createdAt: new Date().toISOString(),
        attemptCount: 0,
        lastError: null,
      });
    if (!runtimeCurrent()) throw new AuthRuntimeChangedError();
    await flushPendingPodcastClipUploads();
    if (!runtimeCurrent()) throw new AuthRuntimeChangedError();
    return { status: (await get(key, pendingStore)) ? "pending" : "saved" };
  };
  const operation = materializeTail.then(save, save);
  materializeTail = operation.then(
    () => undefined,
    () => undefined,
  );
  return operation;
}

export function materializePodcastClipUploads(args: {
  audioUrl: string;
  clips: PodcastReviewClipResponse[];
  onProgress?: (progress: PodcastClipUploadProgress) => void;
}): Promise<MaterializePodcastClipUploadsResult> {
  const operation = materializeTail.then(
    () => materializePodcastClipUploadsNow(args),
    () => materializePodcastClipUploadsNow(args),
  );
  materializeTail = operation.then(
    () => undefined,
    () => undefined,
  );
  return operation;
}
