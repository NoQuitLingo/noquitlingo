import { ApiError, authService } from "@noquitlingo/api";
import type {
  AudiobookProgressOrigin,
  AudiobookProgressSnapshot,
  LocalAudiobookProgressRecord,
} from "@noquitlingo/shared";

import { getAudiobookProgress, saveAudiobookProgress } from "../api/audiobook";
import {
  acknowledgeAudiobookProgress,
  createAudiobookProgressEventId,
  getLocalAudiobookProgress,
  recordAudiobookProgressConflict,
  saveLocalAudiobookProgress,
  storeServerAudiobookProgress,
} from "./audiobookDownloads";

function finiteNonNegative(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

function normalizeMode(value: unknown): "listen" | "intensive" | null {
  if (value === "listen" || value === "casual") return "listen";
  if (value === "intensive" || value === "timeline") return "intensive";
  return null;
}

export function normalizeAudiobookProgressSnapshot(
  value: unknown,
  bookId: string,
  origin: AudiobookProgressOrigin,
): AudiobookProgressSnapshot {
  const progress =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  return {
    bookId,
    origin,
    trackIndex: Math.max(
      0,
      Math.floor(finiteNonNegative(progress.track_index)),
    ),
    trackId:
      typeof progress.track_id === "string" && progress.track_id
        ? progress.track_id
        : null,
    mediaRevision:
      typeof progress.media_revision === "string" && progress.media_revision
        ? progress.media_revision
        : null,
    positionSeconds: finiteNonNegative(progress.position_seconds),
    durationSeconds: finiteNonNegative(progress.duration_seconds),
    isFinished: progress.is_finished === true,
    lastMode: normalizeMode(progress.last_mode),
    updatedAt:
      typeof progress.updated_at === "string" && progress.updated_at
        ? progress.updated_at
        : null,
  };
}

function assertRuntime(ownerScope: string, isCurrent: () => boolean): boolean {
  return isCurrent() && authService.getSessionScope() === ownerScope;
}

const progressWrites = new Map<string, Promise<LocalAudiobookProgressRecord>>();

export async function syncLocalAudiobookProgress(
  record: LocalAudiobookProgressRecord,
  isCurrent = authService.captureRuntimeGuard(),
): Promise<LocalAudiobookProgressRecord> {
  const { ownerScope, bookId, origin } = record;
  if (
    !record.pending ||
    record.conflict ||
    !assertRuntime(ownerScope, isCurrent)
  )
    return record;
  const key = JSON.stringify([ownerScope, origin, bookId]);
  const write = (progressWrites.get(key) ?? Promise.resolve(record))
    .catch(() => record)
    .then(async () => {
      if (!assertRuntime(ownerScope, isCurrent)) return record;
      // A checkpoint, reconnect, and screen read can share the same outbox.
      // Read after the prior ACK so we send only the latest durable event/basis.
      const latest = await getLocalAudiobookProgress(
        bookId,
        origin,
        ownerScope,
      );
      return sendPendingProgress(latest ?? record, isCurrent);
    });
  progressWrites.set(key, write);
  try {
    return await write;
  } finally {
    if (progressWrites.get(key) === write) progressWrites.delete(key);
  }
}

async function sendPendingProgress(
  record: LocalAudiobookProgressRecord,
  isCurrent: () => boolean,
): Promise<LocalAudiobookProgressRecord> {
  const pending = record.pending;
  if (
    !pending ||
    record.conflict ||
    !assertRuntime(record.ownerScope, isCurrent)
  )
    return record;
  try {
    const response = await saveAudiobookProgress(
      record.bookId,
      {
        track_index: record.trackIndex,
        ...(record.trackId ? { track_id: record.trackId } : {}),
        ...(record.mediaRevision
          ? { media_revision: record.mediaRevision }
          : {}),
        position_seconds: record.positionSeconds,
        duration_seconds: record.durationSeconds,
        is_finished: record.isFinished,
        last_mode: record.lastMode ?? undefined,
        progress_event_id: pending.eventId,
        ...(pending.basisUpdatedAt
          ? { if_updated_at: pending.basisUpdatedAt }
          : {}),
      },
      record.origin,
    );
    if (!assertRuntime(record.ownerScope, isCurrent)) return record;
    return acknowledgeAudiobookProgress({
      ownerScope: record.ownerScope,
      eventId: pending.eventId,
      server: normalizeAudiobookProgressSnapshot(
        response,
        record.bookId,
        record.origin,
      ),
    });
  } catch (error) {
    if (
      !(error instanceof ApiError) ||
      error.status !== 409 ||
      !assertRuntime(record.ownerScope, isCurrent)
    ) {
      return record;
    }
    try {
      const current = await getAudiobookProgress(record.bookId, record.origin);
      if (!assertRuntime(record.ownerScope, isCurrent)) return record;
      return recordAudiobookProgressConflict({
        ownerScope: record.ownerScope,
        eventId: pending.eventId,
        server: normalizeAudiobookProgressSnapshot(
          current,
          record.bookId,
          record.origin,
        ),
      });
    } catch {
      return record;
    }
  }
}

export async function stageAudiobookProgress(input: {
  ownerScope: string;
  snapshot: Omit<AudiobookProgressSnapshot, "updatedAt">;
  resolveConflict?: "device";
}): Promise<LocalAudiobookProgressRecord> {
  if (authService.getSessionScope() !== input.ownerScope) {
    throw Object.assign(new Error("Audiobook progress account changed"), {
      name: "AbortError",
      code: "account_changed",
    });
  }
  return saveLocalAudiobookProgress({
    ownerScope: input.ownerScope,
    snapshot: input.snapshot,
    eventId: createAudiobookProgressEventId(),
    resolveConflict: input.resolveConflict,
  });
}

export async function persistAudiobookProgress(input: {
  ownerScope: string;
  snapshot: Omit<AudiobookProgressSnapshot, "updatedAt">;
  resolveConflict?: "device";
}): Promise<LocalAudiobookProgressRecord> {
  const isCurrent = authService.captureRuntimeGuard();
  const local = await stageAudiobookProgress(input);
  if (!assertRuntime(input.ownerScope, isCurrent)) return local;
  return syncLocalAudiobookProgress(local, isCurrent);
}

export async function loadAudiobookProgress(input: {
  ownerScope: string;
  bookId: string;
  origin: AudiobookProgressOrigin;
  signal?: AbortSignal;
  onPendingLocal?: (record: LocalAudiobookProgressRecord) => void;
}): Promise<LocalAudiobookProgressRecord | null> {
  const isCurrent = authService.captureRuntimeGuard();
  const local = await getLocalAudiobookProgress(
    input.bookId,
    input.origin,
    input.ownerScope,
  );
  input.signal?.throwIfAborted();
  if (local?.pending) {
    if (assertRuntime(input.ownerScope, isCurrent))
      input.onPendingLocal?.(local);
    return syncLocalAudiobookProgress(local, isCurrent);
  }
  if (local?.conflict) return local;

  try {
    const response = await getAudiobookProgress(input.bookId, input.origin, {
      signal: input.signal,
    });
    if (!assertRuntime(input.ownerScope, isCurrent)) return local;
    return storeServerAudiobookProgress({
      ownerScope: input.ownerScope,
      server: normalizeAudiobookProgressSnapshot(
        response,
        input.bookId,
        input.origin,
      ),
    });
  } catch (error) {
    if (input.signal?.aborted) throw error;
    return local;
  }
}

export async function resolveAudiobookProgressConflict(input: {
  record: LocalAudiobookProgressRecord;
  choice: "device" | "server";
}): Promise<LocalAudiobookProgressRecord> {
  if (!input.record.conflict) return input.record;
  const isCurrent = authService.captureRuntimeGuard();
  if (!assertRuntime(input.record.ownerScope, isCurrent)) return input.record;
  if (input.choice === "server") {
    return storeServerAudiobookProgress({
      ownerScope: input.record.ownerScope,
      server: input.record.conflict.server,
      force: true,
    });
  }
  return persistAudiobookProgress({
    ownerScope: input.record.ownerScope,
    resolveConflict: "device",
    snapshot: {
      bookId: input.record.bookId,
      origin: input.record.origin,
      trackIndex: input.record.trackIndex,
      trackId: input.record.trackId,
      mediaRevision: input.record.mediaRevision,
      positionSeconds: input.record.positionSeconds,
      durationSeconds: input.record.durationSeconds,
      isFinished: input.record.isFinished,
      lastMode: input.record.lastMode,
    },
  });
}
