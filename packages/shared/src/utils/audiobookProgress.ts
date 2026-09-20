export const AUDIOBOOK_LOCAL_PROGRESS_SCHEMA_VERSION = 1 as const;

export type AudiobookProgressMode = "listen" | "intensive";
export type AudiobookProgressOrigin = "local" | "remote";

export interface AudiobookProgressSnapshot {
  bookId: string;
  origin: AudiobookProgressOrigin;
  trackIndex: number;
  trackId: string | null;
  mediaRevision: string | null;
  positionSeconds: number;
  durationSeconds: number;
  isFinished: boolean;
  lastMode: AudiobookProgressMode | null;
  updatedAt: string | null;
}

export interface PendingAudiobookProgressMutation {
  eventId: string;
  sequence: number;
  basisUpdatedAt: string | null;
}

export interface AudiobookProgressConflict {
  server: AudiobookProgressSnapshot;
  detectedAt: number;
}

/**
 * Account-scoped durable cursor. This record is stored independently from audio
 * payloads so removing a download cannot remove progress or a pending rewind.
 */
export interface LocalAudiobookProgressRecord extends AudiobookProgressSnapshot {
  schema: typeof AUDIOBOOK_LOCAL_PROGRESS_SCHEMA_VERSION;
  ownerScope: string;
  localSequence: number;
  localUpdatedAt: number;
  pending: PendingAudiobookProgressMutation | null;
  conflict: AudiobookProgressConflict | null;
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

export function isAudiobookProgressSnapshot(
  value: unknown,
): value is AudiobookProgressSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const snapshot = value as Partial<AudiobookProgressSnapshot>;
  return (
    typeof snapshot.bookId === "string" &&
    snapshot.bookId.length > 0 &&
    (snapshot.origin === "local" || snapshot.origin === "remote") &&
    Number.isSafeInteger(snapshot.trackIndex) &&
    Number(snapshot.trackIndex) >= 0 &&
    nullableString(snapshot.trackId) &&
    nullableString(snapshot.mediaRevision) &&
    finiteNonNegative(snapshot.positionSeconds) &&
    finiteNonNegative(snapshot.durationSeconds) &&
    typeof snapshot.isFinished === "boolean" &&
    (snapshot.lastMode === null ||
      snapshot.lastMode === "listen" ||
      snapshot.lastMode === "intensive") &&
    nullableString(snapshot.updatedAt)
  );
}

export function isLocalAudiobookProgressRecord(
  value: unknown,
): value is LocalAudiobookProgressRecord {
  if (!isAudiobookProgressSnapshot(value)) return false;
  const record = value as Partial<LocalAudiobookProgressRecord>;
  const pending = record.pending;
  const conflict = record.conflict;
  return (
    record.schema === AUDIOBOOK_LOCAL_PROGRESS_SCHEMA_VERSION &&
    typeof record.ownerScope === "string" &&
    record.ownerScope.length > 0 &&
    Number.isSafeInteger(record.localSequence) &&
    Number(record.localSequence) >= 0 &&
    finiteNonNegative(record.localUpdatedAt) &&
    (pending === null ||
      (typeof pending === "object" &&
        typeof pending.eventId === "string" &&
        pending.eventId.length > 0 &&
        Number.isSafeInteger(pending.sequence) &&
        pending.sequence > 0 &&
        nullableString(pending.basisUpdatedAt))) &&
    (conflict === null ||
      (typeof conflict === "object" &&
        isAudiobookProgressSnapshot(conflict.server) &&
        finiteNonNegative(conflict.detectedAt)))
  );
}

export function createLocalAudiobookProgressMutation(input: {
  previous: LocalAudiobookProgressRecord | null;
  ownerScope: string;
  snapshot: Omit<AudiobookProgressSnapshot, "updatedAt">;
  eventId: string;
  resolveConflict?: "device";
  now?: number;
}): LocalAudiobookProgressRecord {
  const sequence = (input.previous?.localSequence ?? 0) + 1;
  const conflict =
    input.resolveConflict === "device"
      ? null
      : (input.previous?.conflict ?? null);
  const basisUpdatedAt =
    (input.resolveConflict === "device"
      ? input.previous?.conflict?.server.updatedAt
      : null) ??
    input.previous?.updatedAt ??
    null;
  return {
    schema: AUDIOBOOK_LOCAL_PROGRESS_SCHEMA_VERSION,
    ownerScope: input.ownerScope,
    ...input.snapshot,
    updatedAt: input.previous?.updatedAt ?? null,
    localSequence: sequence,
    localUpdatedAt: input.now ?? Date.now(),
    pending: conflict
      ? null
      : {
          eventId: input.eventId,
          sequence,
          basisUpdatedAt,
        },
    conflict,
  };
}

/** Apply an ACK without allowing an older request to replace newer local navigation. */
export function acknowledgeLocalAudiobookProgress(input: {
  record: LocalAudiobookProgressRecord;
  eventId: string;
  server: AudiobookProgressSnapshot;
  now?: number;
}): LocalAudiobookProgressRecord {
  if (input.record.conflict) return input.record;
  if (input.record.pending?.eventId === input.eventId) {
    return {
      ...input.record,
      ...input.server,
      ownerScope: input.record.ownerScope,
      schema: AUDIOBOOK_LOCAL_PROGRESS_SCHEMA_VERSION,
      localSequence: input.record.localSequence,
      localUpdatedAt: input.now ?? Date.now(),
      pending: null,
      conflict: null,
    };
  }
  if (input.record.pending) {
    return {
      ...input.record,
      updatedAt: input.server.updatedAt,
      pending: {
        ...input.record.pending,
        basisUpdatedAt: input.server.updatedAt,
      },
    };
  }
  return input.record;
}

export function conflictLocalAudiobookProgress(input: {
  record: LocalAudiobookProgressRecord;
  eventId: string;
  server: AudiobookProgressSnapshot;
  now?: number;
}): LocalAudiobookProgressRecord {
  if (input.record.pending?.eventId !== input.eventId) return input.record;
  return {
    ...input.record,
    pending: null,
    conflict: {
      server: input.server,
      detectedAt: input.now ?? Date.now(),
    },
  };
}

export function acceptServerAudiobookProgress(input: {
  ownerScope: string;
  server: AudiobookProgressSnapshot;
  previous?: LocalAudiobookProgressRecord | null;
  now?: number;
}): LocalAudiobookProgressRecord {
  return {
    schema: AUDIOBOOK_LOCAL_PROGRESS_SCHEMA_VERSION,
    ownerScope: input.ownerScope,
    ...input.server,
    localSequence: input.previous?.localSequence ?? 0,
    localUpdatedAt: input.now ?? Date.now(),
    pending: null,
    conflict: null,
  };
}
