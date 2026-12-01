import { randomUUID } from "expo-crypto";
import { onlineManager } from "@tanstack/react-query";
import { ApiError, audiobookApi, authService } from "@lumoralingo/api";
import type {
  AudiobookProgressOrigin,
  AudiobookProgressSnapshot,
  LocalAudiobookProgressRecord,
} from "@lumoralingo/shared";

import { getActiveMobilePersistenceScope } from "../lib/persistenceScope";
import {
  ackMedia3AudiobookProgressSnapshots,
  getPendingMedia3AudiobookProgressSnapshots,
  type NativeAudiobookProgressSnapshot,
} from "../features/podcast/media3Audio";
async function getProgressStore() {
  const { audiobookDownloadService } =
    await import("./AudiobookDownloadService");
  return audiobookDownloadService;
}

function finiteNonNegative(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

export function normalizeMobileAudiobookProgress(
  value: unknown,
  bookId: string,
  origin: AudiobookProgressOrigin,
): AudiobookProgressSnapshot {
  const progress =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const rawMode = progress.last_mode;
  const lastMode =
    rawMode === "listen" || rawMode === "casual"
      ? "listen"
      : rawMode === "intensive" || rawMode === "timeline"
        ? "intensive"
        : null;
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
    lastMode,
    updatedAt:
      typeof progress.updated_at === "string" && progress.updated_at
        ? progress.updated_at
        : null,
  };
}

async function runtimeMatches(scopeId: string, isCurrent: () => boolean) {
  if (!isCurrent()) return false;
  const active = await getActiveMobilePersistenceScope();
  return isCurrent() && active.scopeId === scopeId;
}

function nativeSnapshotProgress(
  snapshot: NativeAudiobookProgressSnapshot,
): Omit<AudiobookProgressSnapshot, "updatedAt"> {
  return {
    bookId: snapshot.bookId,
    origin: snapshot.origin,
    trackIndex: Math.max(0, Math.floor(snapshot.trackIndex)),
    trackId: snapshot.trackId,
    mediaRevision: snapshot.mediaRevision ?? null,
    positionSeconds: finiteNonNegative(snapshot.positionSeconds),
    durationSeconds: finiteNonNegative(snapshot.durationSeconds),
    isFinished: snapshot.isFinished,
    lastMode: "listen",
  };
}

function nativeSnapshotAck(snapshot: NativeAudiobookProgressSnapshot) {
  return {
    syncScopeId: snapshot.syncScopeId,
    bookId: snapshot.bookId,
    snapshotSeq: snapshot.snapshotSeq,
  };
}

class AudiobookProgressService {
  private nativeReconciliation = Promise.resolve(0);
  private syncWrites = new Map<string, Promise<LocalAudiobookProgressRecord>>();

  async stage(input: {
    snapshot: Omit<AudiobookProgressSnapshot, "updatedAt">;
    scopeId?: string;
    eventId?: string;
    resolveConflict?: "device";
  }): Promise<LocalAudiobookProgressRecord> {
    const active = await getActiveMobilePersistenceScope();
    if (input.scopeId && input.scopeId !== active.scopeId) {
      throw Object.assign(new Error("Audiobook progress account changed"), {
        name: "AbortError",
        code: "account_changed",
      });
    }
    const scope = input.scopeId ? { scopeId: input.scopeId } : active;
    return (await getProgressStore()).stageProgress({
      scopeId: scope.scopeId,
      snapshot: input.snapshot,
      eventId: input.eventId ?? randomUUID(),
      resolveConflict: input.resolveConflict,
    });
  }

  async sync(
    record: LocalAudiobookProgressRecord,
    isCurrent = authService.captureRuntimeGuard(),
  ): Promise<LocalAudiobookProgressRecord> {
    if (!onlineManager.isOnline() || !record.pending || record.conflict)
      return record;

    const key = JSON.stringify([
      record.ownerScope,
      record.origin,
      record.bookId,
    ]);
    const write = (this.syncWrites.get(key) ?? Promise.resolve(record))
      .catch(() => record)
      .then(async () => {
        if (!(await runtimeMatches(record.ownerScope, isCurrent)))
          return record;
        // A native checkpoint, a reconnect, and a screen read can all reach
        // the same outbox. Send its latest event only after the previous ACK.
        const stored = await (
          await getProgressStore()
        ).getProgress(record.bookId, record.origin, record.ownerScope);
        return this.sendPendingProgress(stored ?? record, isCurrent);
      });
    this.syncWrites.set(key, write);
    try {
      return await write;
    } finally {
      if (this.syncWrites.get(key) === write) this.syncWrites.delete(key);
    }
  }

  private async sendPendingProgress(
    record: LocalAudiobookProgressRecord,
    isCurrent: () => boolean,
  ) {
    if (
      !onlineManager.isOnline() ||
      !record.pending ||
      record.conflict ||
      !(await runtimeMatches(record.ownerScope, isCurrent))
    ) {
      return record;
    }
    const eventId = record.pending.eventId;
    try {
      const response = await audiobookApi.putProgress(
        record.bookId,
        {
          track_index: record.trackIndex,
          track_id: record.trackId,
          media_revision: record.mediaRevision,
          position_seconds: record.positionSeconds,
          duration_seconds: record.durationSeconds,
          is_finished: record.isFinished,
          last_mode: record.lastMode,
          progress_event_id: eventId,
          if_updated_at: record.pending.basisUpdatedAt,
        },
        record.origin,
      );
      if (!(await runtimeMatches(record.ownerScope, isCurrent))) return record;
      return (await getProgressStore()).acknowledgeProgress({
        scopeId: record.ownerScope,
        eventId,
        server: normalizeMobileAudiobookProgress(
          response,
          record.bookId,
          record.origin,
        ),
      });
    } catch (error) {
      if (
        !(error instanceof ApiError) ||
        error.status !== 409 ||
        !(await runtimeMatches(record.ownerScope, isCurrent))
      ) {
        return record;
      }
      try {
        const response = await audiobookApi.getProgress(
          record.bookId,
          record.origin,
        );
        if (!(await runtimeMatches(record.ownerScope, isCurrent)))
          return record;
        return (await getProgressStore()).recordProgressConflict({
          scopeId: record.ownerScope,
          eventId,
          server: normalizeMobileAudiobookProgress(
            response,
            record.bookId,
            record.origin,
          ),
        });
      } catch {
        return record;
      }
    }
  }

  async load(input: {
    bookId: string;
    origin?: AudiobookProgressOrigin;
    signal?: AbortSignal;
  }): Promise<LocalAudiobookProgressRecord | null> {
    const origin = input.origin ?? "remote";
    const scope = await getActiveMobilePersistenceScope();
    const local = await (
      await getProgressStore()
    ).getProgress(input.bookId, origin, scope.scopeId);
    const isCurrent = authService.captureRuntimeGuard();
    if (!onlineManager.isOnline()) return local;
    if (local?.pending) return this.sync(local, isCurrent);
    if (local?.conflict) return local;
    try {
      const response = await audiobookApi.getProgress(input.bookId, origin, {
        signal: input.signal,
      });
      if (!(await runtimeMatches(scope.scopeId, isCurrent))) return local;
      return (await getProgressStore()).storeServerProgress({
        scopeId: scope.scopeId,
        server: normalizeMobileAudiobookProgress(
          response,
          input.bookId,
          origin,
        ),
      });
    } catch (error) {
      if (input.signal?.aborted) throw error;
      return local;
    }
  }

  reconcileNativeSnapshots(
    isCurrent = authService.captureRuntimeGuard(),
    reconnect?: Pick<
      LocalAudiobookProgressRecord,
      "ownerScope" | "bookId" | "origin"
    >,
  ): Promise<number> {
    const next = this.nativeReconciliation
      .catch(() => 0)
      .then(() => this.drainNativeSnapshots(isCurrent, reconnect));
    this.nativeReconciliation = next;
    return next;
  }

  private async drainNativeSnapshots(
    isCurrent: () => boolean,
    reconnect?: Pick<
      LocalAudiobookProgressRecord,
      "ownerScope" | "bookId" | "origin"
    >,
  ) {
    if (!isCurrent()) return 0;
    const active = await getActiveMobilePersistenceScope();
    if (!(await runtimeMatches(active.scopeId, isCurrent))) return 0;
    const snapshots = (await getPendingMedia3AudiobookProgressSnapshots()).sort(
      (left, right) => left.snapshotSeq - right.snapshotSeq,
    );
    let reconciled = 0;
    for (const snapshot of snapshots) {
      if (
        snapshot.syncScopeId !== active.scopeId ||
        !(await runtimeMatches(active.scopeId, isCurrent))
      ) {
        continue;
      }
      const existing = await (
        await getProgressStore()
      ).getProgress(snapshot.bookId, snapshot.origin, active.scopeId);
      if (existing && existing.localUpdatedAt > snapshot.updatedAtMs) {
        await ackMedia3AudiobookProgressSnapshots([
          nativeSnapshotAck(snapshot),
        ]);
        reconciled += 1;
        continue;
      }
      const staged = await this.stage({
        scopeId: active.scopeId,
        eventId: snapshot.eventId,
        snapshot: nativeSnapshotProgress(snapshot),
      });
      if (!(await runtimeMatches(active.scopeId, isCurrent))) break;
      const [ack] = await ackMedia3AudiobookProgressSnapshots([
        nativeSnapshotAck(snapshot),
      ]);
      if (!ack || ack.status === "failed") continue;
      reconciled += 1;
      await this.sync(staged, isCurrent);
      if (
        snapshot.bookId === reconnect?.bookId &&
        snapshot.origin === reconnect.origin
      ) {
        reconnect = undefined;
      }
    }
    // Native ACK means staged locally, not sent. A quiet native ledger can
    // still have a pending mutation when this audiobook's network returns.
    if (
      reconnect?.ownerScope === active.scopeId &&
      onlineManager.isOnline() &&
      isCurrent()
    ) {
      const stored = await (
        await getProgressStore()
      ).getProgress(reconnect.bookId, reconnect.origin, reconnect.ownerScope);
      if (stored) await this.sync(stored, isCurrent);
    }
    return reconciled;
  }

  async resolveConflict(input: {
    record: LocalAudiobookProgressRecord;
    choice: "device" | "server";
    scopeId?: string;
  }): Promise<LocalAudiobookProgressRecord> {
    if (!input.record.conflict) return input.record;
    const active = await getActiveMobilePersistenceScope();
    if (
      active.scopeId !== input.record.ownerScope ||
      (input.scopeId && input.scopeId !== input.record.ownerScope)
    ) {
      return input.record;
    }
    if (input.choice === "server") {
      return (await getProgressStore()).storeServerProgress({
        scopeId: input.record.ownerScope,
        server: input.record.conflict.server,
        force: true,
      });
    }
    const staged = await this.stage({
      scopeId: input.record.ownerScope,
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
    return this.sync(staged);
  }
}

export const audiobookProgressService = new AudiobookProgressService();
