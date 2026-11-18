import type {
  ContentProgressRequest,
  ReadingProgressResolution,
} from "@lumoralingo/api";
import type { StorageAdapter } from "../platform/adapter";
import type { ReadingProgressBinding } from "./readingProgressBinding";

export interface ReadingProgressSnapshot {
  key: string;
  raw: string;
  request: ContentProgressRequest;
  savedAt: string | null;
  writeId: string | null;
  replayBasis: ReadingProgressReplayBasis | null;
  replayRejected?: boolean;
  localCoreRevision?: string;
  isCompleted?: boolean;
}

/** Native single-runtime storage uses the in-process scope queue. Browser
 * storage supplies a cross-context lock, and explicitly disables comparisons
 * when the origin cannot provide one. No network work belongs under this lock. */
export interface ReadingProgressStorage extends StorageAdapter {
  stageReadingProgressWrite?: (key: string, raw: string) => void;
  commitReadingProgressWrite?: (
    key: string,
    raw: string,
  ) => void | Promise<void>;
  removeReadingProgressIfEqual?: (
    key: string,
    raw: string,
  ) => boolean | Promise<boolean>;
  withReadingProgressLock?: <T>(
    scopeKey: string,
    work: () => Promise<T>,
  ) => Promise<T>;
  canCompareReadingProgress?: () => boolean;
  readReadingProgressKeys?: () =>
    readonly string[] | Promise<readonly string[]>;
}

function scopeKey(key: string): string {
  const parts = key.split(":");
  if (
    parts.length !== 7 ||
    parts.slice(0, 3).join(":") !== "lumoralingo:content-progress-pending:v1"
  )
    throw new Error("Invalid reading pending key");
  return `${parts.slice(0, 5).join(":")}:`;
}

function canCompare(storage: StorageAdapter): boolean {
  return (
    (storage as ReadingProgressStorage).canCompareReadingProgress?.() !== false
  );
}

export type ReadingProgressReplayBasis = Pick<
  ReadingProgressResolution,
  "source_id" | "anchor" | "total" | "content_version" | "progress_version"
>;

export function parseReadingProgressReplayBasis(
  value: unknown,
): ReadingProgressReplayBasis | null {
  if (!value || typeof value !== "object") return null;
  const basis = value as ReadingProgressReplayBasis;
  if (
    typeof basis.source_id !== "string" ||
    !basis.source_id ||
    !basis.anchor ||
    !["sentence", "page"].includes(basis.anchor.kind) ||
    !Number.isSafeInteger(basis.anchor.index) ||
    basis.anchor.index < 0 ||
    !Number.isSafeInteger(basis.total) ||
    basis.total <= basis.anchor.index ||
    typeof basis.content_version !== "string" ||
    !/^[a-f0-9]{64}$/.test(basis.content_version) ||
    typeof basis.progress_version !== "string" ||
    !/^[a-f0-9]{64}$/.test(basis.progress_version)
  )
    return null;
  return {
    source_id: basis.source_id,
    anchor: { ...basis.anchor },
    total: basis.total,
    content_version: basis.content_version,
    progress_version: basis.progress_version,
  };
}

// Storage operations are serialized per account/backend, independently of HTTP.
// This is the existing Reading pending store, not the disposable read cache.
const queues = new WeakMap<StorageAdapter, Map<string, Promise<unknown>>>();
let sequence = 0;
const processId = `${Date.now().toString(36)}:${Math.random().toString(36).slice(2)}`;
function enqueue<T>(
  storage: StorageAdapter,
  key: string,
  operation: () => Promise<T>,
): Promise<T> {
  const scope = scopeKey(key);
  let entries = queues.get(storage);
  if (!entries) {
    entries = new Map();
    queues.set(storage, entries);
  }
  const queued = (entries.get(scope) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => {
      const exclusive = (storage as ReadingProgressStorage)
        .withReadingProgressLock;
      return exclusive ? exclusive(scope, operation) : operation();
    });
  entries.set(scope, queued);
  void queued
    .finally(() => {
      if (entries.get(scope) === queued) entries.delete(scope);
    })
    .catch(() => undefined);
  return queued;
}

export function parseReadingProgressSnapshot(
  key: string,
  raw: string | null,
  sourceType: string,
  sourceId: string,
): ReadingProgressSnapshot | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as ContentProgressRequest & {
      saved_at?: unknown;
      write_id?: unknown;
      replay_basis?: unknown;
      replay_rejected?: unknown;
      local_core_revision?: unknown;
      is_completed?: unknown;
    };
    const basis =
      value.replay_basis === undefined
        ? null
        : parseReadingProgressReplayBasis(value.replay_basis);
    if (
      value.source_type !== sourceType ||
      value.source_id !== sourceId ||
      (value.anchor.kind !== "sentence" && value.anchor.kind !== "page") ||
      !Number.isSafeInteger(value.anchor.index) ||
      value.anchor.index < 0 ||
      (value.replay_basis !== undefined &&
        (!basis || !["epub", "plain_text"].includes(sourceType))) ||
      (value.replay_rejected !== undefined &&
        (value.replay_rejected !== true || !basis)) ||
      (value.local_core_revision !== undefined &&
        (typeof value.local_core_revision !== "string" ||
          !/^[a-f0-9]{64}$/.test(value.local_core_revision))) ||
      (value.is_completed !== undefined &&
        typeof value.is_completed !== "boolean") ||
      (value.document_revision !== undefined &&
        value.document_revision !== null &&
        typeof value.document_revision !== "string")
    )
      return null;
    return {
      key,
      raw,
      request: {
        source_type: sourceType,
        source_id: sourceId,
        anchor: { ...value.anchor },
        ...(value.document_revision !== undefined
          ? { document_revision: value.document_revision }
          : {}),
      },
      savedAt:
        typeof value.saved_at === "string" &&
        Number.isFinite(Date.parse(value.saved_at))
          ? value.saved_at
          : null,
      writeId: typeof value.write_id === "string" ? value.write_id : null,
      replayBasis: basis,
      ...(value.replay_rejected === true ? { replayRejected: true } : {}),
      ...(typeof value.local_core_revision === "string"
        ? { localCoreRevision: value.local_core_revision }
        : {}),
      ...(typeof value.is_completed === "boolean"
        ? { isCompleted: value.is_completed }
        : {}),
    };
  } catch {
    return null;
  }
}

/** Freeze the compare basis before the first send. A retry never replaces it
 * with a fresh server version. Keep the original key, coordinates and write ID. */
export function prepareReadingProgressReplay(
  storage: StorageAdapter,
  binding: ReadingProgressBinding,
  receipt: ReadingProgressSnapshot,
  resolution: ReadingProgressResolution,
  signal: AbortSignal,
): Promise<ReadingProgressSnapshot | null> {
  const original = parseReadingProgressSnapshot(
    receipt.key,
    receipt.raw,
    receipt.request.source_type,
    receipt.request.source_id,
  );
  const basis = parseReadingProgressReplayBasis(resolution);
  if (
    !original ||
    !basis ||
    !["epub", "plain_text"].includes(original.request.source_type) ||
    original.request.anchor.kind !== "sentence" ||
    resolution.source_type !== original.request.source_type ||
    resolution.requested_source_id !== original.request.source_id ||
    receipt.key !==
      binding.pendingKey(
        original.request.source_type,
        original.request.source_id,
      )
  )
    return Promise.reject(new Error("Invalid reading replay resolution"));
  const check = () => {
    if (!canCompare(storage))
      throw new Error("Atomic reading progress storage unavailable");
    if (signal.aborted || !binding.isCurrent())
      throw new Error("Reading progress replay retired");
  };
  return enqueue(storage, receipt.key, async () => {
    check();
    const raw = await storage.getItem(receipt.key);
    check();
    if (raw !== receipt.raw) return null;
    if (original.replayBasis) return original;
    const prepared = JSON.stringify({
      ...JSON.parse(original.raw),
      replay_basis: basis,
    });
    await storage.setItem(receipt.key, prepared);
    check();
    return parseReadingProgressSnapshot(
      receipt.key,
      prepared,
      original.request.source_type,
      original.request.source_id,
    );
  });
}

export function readReadingProgressOutbox(
  storage: StorageAdapter,
  binding: ReadingProgressBinding,
  sourceType: string,
  sourceId: string,
) {
  const key = binding.pendingKey(sourceType, sourceId);
  return enqueue(storage, key, async () =>
    parseReadingProgressSnapshot(
      key,
      await storage.getItem(key),
      sourceType,
      sourceId,
    ),
  );
}

export function writeReadingProgressOutbox(
  storage: StorageAdapter,
  binding: ReadingProgressBinding,
  request: ContentProgressRequest,
) {
  const key = binding.pendingKey(request.source_type, request.source_id);
  const raw = newReadingProgressRaw(request);
  const receipt = parseReadingProgressSnapshot(
    key,
    raw,
    request.source_type,
    request.source_id,
  );
  if (!receipt) return Promise.reject(new Error("Invalid reading progress"));
  const durable = storage as ReadingProgressStorage;
  try {
    // Browser pagehide cannot wait for an asynchronous cross-tab lock. A unique
    // immutable write-ahead entry is safe to stage synchronously before queuing.
    durable.stageReadingProgressWrite?.(key, raw);
  } catch (error) {
    return Promise.reject(error);
  }
  return enqueue(storage, key, async (): Promise<ReadingProgressSnapshot> => {
    if (durable.commitReadingProgressWrite)
      await durable.commitReadingProgressWrite(key, raw);
    else await storage.setItem(key, raw);
    return receipt;
  });
}

export function newReadingProgressWriteId(): string {
  return `${processId}:${++sequence}`;
}

function newReadingProgressRaw(request: ContentProgressRequest) {
  return JSON.stringify({
    ...request,
    saved_at: new Date().toISOString(),
    attempt_count: 0,
    // A -> B -> A may revisit the same index within one clock tick. A receipt
    // acknowledges this exact local write, not merely equal anchor coordinates.
    write_id: newReadingProgressWriteId(),
  });
}

/** Explicit user choice is a new intent, never an automatic retry with a newer
 * compare basis. Keep original coordinates and replace only the captured slot. */
export function chooseLocalReadingProgress(
  storage: ReadingProgressStorage,
  binding: ReadingProgressBinding,
  receipt: ReadingProgressSnapshot,
  resolution: ReadingProgressResolution,
  signal: AbortSignal,
): Promise<ReadingProgressSnapshot> {
  const original = parseReadingProgressSnapshot(
    receipt.key,
    receipt.raw,
    receipt.request.source_type,
    receipt.request.source_id,
  );
  const basis = parseReadingProgressReplayBasis(resolution);
  if (
    !original ||
    !basis ||
    original.request.anchor.kind !== "sentence" ||
    !["epub", "plain_text"].includes(original.request.source_type) ||
    resolution.source_type !== original.request.source_type ||
    resolution.requested_source_id !== original.request.source_id ||
    original.key !==
      binding.pendingKey(
        original.request.source_type,
        original.request.source_id,
      )
  )
    return Promise.reject(new Error("Invalid reading progress choice"));
  return withReadingProgressStore(storage, binding, signal, async (check) => {
    if ((await storage.getItem(original.key)) !== original.raw)
      throw new Error("Reading progress choice superseded");
    check();
    const raw = JSON.stringify({
      ...JSON.parse(newReadingProgressRaw(original.request)),
      replay_basis: basis,
    });
    await storage.setItem(original.key, raw);
    check();
    return parseReadingProgressSnapshot(
      original.key,
      raw,
      original.request.source_type,
      original.request.source_id,
    )!;
  });
}

/** Enumerate only this immutable account/backend scope. Pagination bounds disk
 * reads, not retention: callers must follow nextCursor and never delete malformed
 * business rows. readKeys is platform-owned (MMKV keys / localStorage keys). */
export async function listReadingProgressOutbox(
  storage: StorageAdapter,
  binding: ReadingProgressBinding,
  {
    readKeys,
    signal,
    cursor = null,
    limit = 50,
  }: {
    readKeys: () => readonly string[] | Promise<readonly string[]>;
    signal: AbortSignal;
    cursor?: string | null;
    limit?: number;
  },
): Promise<{
  receipts: ReadingProgressSnapshot[];
  invalidKeys: string[];
  nextCursor: string | null;
}> {
  const check = () => {
    if (signal.aborted || !binding.isCurrent())
      throw new Error("Reading progress enumeration retired");
  };
  check();
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw new Error("Invalid reading progress page size");
  const keys = await readKeys();
  check();
  const candidates = [...new Set(keys)]
    .filter((key) => key.startsWith(binding.pendingPrefix))
    .sort();
  const remaining = candidates.filter((key) => cursor === null || key > cursor);
  const page = remaining.slice(0, limit);
  const receipts: ReadingProgressSnapshot[] = [],
    invalidKeys: string[] = [];
  for (const key of page) {
    check();
    const parts = key.slice(binding.pendingPrefix.length).split(":");
    let sourceType = "",
      sourceId = "";
    try {
      if (parts.length === 2) {
        sourceType = decodeURIComponent(parts[0]);
        sourceId = decodeURIComponent(parts[1]);
      }
    } catch {
      /* Preserve malformed business keys for recovery. */
    }
    if (
      !sourceId ||
      !["epub", "plain_text", "pdf", "comic"].includes(sourceType) ||
      binding.pendingKey(sourceType, sourceId) !== key
    ) {
      invalidKeys.push(key);
      continue;
    }
    const row = await enqueue(storage, key, async () => {
      check();
      const raw = await storage.getItem(key);
      check();
      return {
        raw,
        receipt: parseReadingProgressSnapshot(key, raw, sourceType, sourceId),
      };
    });
    check();
    if (row.receipt) receipts.push(row.receipt);
    else if (row.raw !== null) invalidKeys.push(key);
  }
  return {
    receipts,
    invalidKeys,
    nextCursor: remaining.length > page.length ? page.at(-1)! : null,
  };
}

export function acknowledgeReadingProgressOutbox(
  storage: StorageAdapter,
  receipt: ReadingProgressSnapshot,
) {
  return enqueue(storage, receipt.key, async () => {
    if (!canCompare(storage)) return false;
    const durable = storage as ReadingProgressStorage;
    if (durable.removeReadingProgressIfEqual)
      return durable.removeReadingProgressIfEqual(receipt.key, receipt.raw);
    if ((await storage.getItem(receipt.key)) !== receipt.raw) return false;
    await storage.removeItem(receipt.key);
    return true;
  });
}

/** A known compare rejection is not an unknown network outcome. Preserve the
 * original frozen intent, but require an explicit choice before sending again. */
export function rejectReadingProgressReplay(
  storage: ReadingProgressStorage,
  binding: ReadingProgressBinding,
  receipt: ReadingProgressSnapshot,
  signal: AbortSignal,
): Promise<void> {
  return withReadingProgressStore(storage, binding, signal, async (check) => {
    if (
      !receipt.replayBasis ||
      receipt.key !==
        binding.pendingKey(
          receipt.request.source_type,
          receipt.request.source_id,
        )
    )
      throw new Error("Invalid rejected reading receipt");
    const current = await storage.getItem(receipt.key);
    check();
    if (current !== receipt.raw) return;
    await storage.setItem(
      receipt.key,
      JSON.stringify({ ...JSON.parse(receipt.raw), replay_rejected: true }),
    );
    check();
  });
}

/** Internal business-store boundary for grouped replay. Work must contain only
 * short storage operations; nested outbox calls would reacquire this same lock. */
export function withReadingProgressStore<T>(
  storage: ReadingProgressStorage,
  binding: ReadingProgressBinding,
  signal: AbortSignal,
  work: (check: () => void) => Promise<T>,
): Promise<T> {
  const check = () => {
    if (!canCompare(storage))
      throw new Error("Atomic reading progress storage unavailable");
    if (signal.aborted || !binding.isCurrent())
      throw new Error("Reading progress replay retired");
  };
  return enqueue(
    storage,
    binding.pendingKey("epub", "replay-lock"),
    async () => {
      check();
      return work(check);
    },
  );
}
