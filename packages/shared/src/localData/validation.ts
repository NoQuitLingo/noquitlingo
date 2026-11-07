import { createCacheScope, utf8ByteLength } from "../clientCache/identity";
import {
  LOCAL_COLLECTIONS,
  LOCAL_DATA_LIMITS,
  LocalDataError,
  normalizeLocalSearch,
  type LocalBatch,
  type LocalCheckpoint,
  type LocalCheckpointIdPageQuery,
  type LocalCollection,
  type LocalQuery,
  type LocalRecord,
  type LocalValue,
} from "./contracts";

const invalid = (): never => {
  throw new LocalDataError("invalid-data");
};
export function localString(
  value: unknown,
  maximum = 4096,
  empty = false,
): string {
  if (
    typeof value !== "string" ||
    (!empty && !value) ||
    value.length > maximum ||
    value.includes("\0")
  )
    invalid();
  return value as string;
}
export function localInteger(
  value: unknown,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > maximum
  )
    invalid();
  return value as number;
}
export function localScope(value: unknown): string {
  const scope = localString(value);
  let decoded: unknown;
  try {
    decoded = JSON.parse(scope);
  } catch {
    return invalid();
  }
  if (
    !Array.isArray(decoded) ||
    decoded.length !== 2 ||
    typeof decoded[0] !== "string" ||
    typeof decoded[1] !== "string" ||
    createCacheScope(decoded[0], decoded[1]) !== scope
  )
    invalid();
  return scope;
}
export function localCollection(value: unknown): LocalCollection {
  if (!LOCAL_COLLECTIONS.includes(value as LocalCollection)) invalid();
  return value as LocalCollection;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
function json(value: unknown, depth = 0): LocalValue {
  if (depth > 32) invalid();
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) invalid();
    return value;
  }
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    if (value.length > 20_000) invalid();
    return value.map((item) => json(item, depth + 1));
  }
  const row = object(value);
  const entries = Object.entries(row);
  if (entries.length > 1000) invalid();
  return Object.fromEntries(
    entries.map(([key, child]) => {
      if (["__proto__", "constructor", "prototype"].includes(key)) invalid();
      return [key, json(child, depth + 1)];
    }),
  );
}
export function localValue(value: unknown): LocalValue {
  const projected = json(value);
  if (utf8ByteLength(JSON.stringify(projected)) > LOCAL_DATA_LIMITS.recordBytes)
    invalid();
  return projected;
}
export function localRecord(value: unknown): LocalRecord {
  const row = object(value);
  return {
    collection: localCollection(row.collection),
    id: localString(row.id),
    parent: localString(row.parent, 4096, true),
    order: localString(row.order, 4096, true),
    search: normalizeLocalSearch(localString(row.search, 16_384, true)),
    revision: row.revision === null ? null : localString(row.revision),
    value: localValue(row.value),
    pendingOperation:
      row.pendingOperation == null
        ? null
        : localString(row.pendingOperation, LOCAL_DATA_LIMITS.operationId),
  };
}
export function localQuery(value: unknown): LocalQuery {
  const input = object(value);
  const result: LocalQuery = {
    collection: localCollection(input.collection),
    limit: localInteger(input.limit, LOCAL_DATA_LIMITS.page),
  };
  if (!result.limit) invalid();
  if (input.parent !== undefined)
    result.parent = localString(input.parent, 4096, true);
  if (input.search !== undefined)
    result.search = normalizeLocalSearch(localString(input.search, 1024, true));
  if (input.ids !== undefined) {
    if (!Array.isArray(input.ids) || input.ids.length > LOCAL_DATA_LIMITS.page)
      invalid();
    result.ids = (input.ids as unknown[]).map((id) => localString(id));
  }
  if (input.after !== undefined) {
    const cursor = object(input.after);
    result.after = {
      order: localString(cursor.order, 4096, true),
      id: localString(cursor.id),
    };
  }
  return result;
}
/** Only declared ID-membership checkpoints use the compound read seam. */
export function localCheckpointIds(checkpoint: LocalCheckpoint): string[] {
  const ids = object(checkpoint.cursor).ids;
  if (!Array.isArray(ids) || ids.length > 20_000) invalid();
  return (ids as unknown[]).map((id) => localString(id));
}
export function localCheckpointIdPageQuery(
  value: unknown,
): LocalCheckpointIdPageQuery {
  const input = object(value);
  const query = localQuery(input);
  return {
    checkpointId: localString(input.checkpointId),
    collection: query.collection,
    limit: query.limit,
  };
}
export function localBatch(value: unknown): LocalBatch {
  const input = object(value);
  if (input.origin !== "remote" && input.origin !== "local") invalid();
  const result: LocalBatch = { origin: input.origin as LocalBatch["origin"] };
  if (input.upserts !== undefined) {
    if (
      !Array.isArray(input.upserts) ||
      input.upserts.length > LOCAL_DATA_LIMITS.batchRecords
    )
      invalid();
    result.upserts = (input.upserts as unknown[]).map(localRecord);
  }
  if (input.removals !== undefined) {
    if (
      !Array.isArray(input.removals) ||
      input.removals.length > LOCAL_DATA_LIMITS.batchRecords
    )
      invalid();
    result.removals = (input.removals as unknown[]).map((value) => {
      const row = object(value);
      return {
        collection: localCollection(row.collection),
        id: localString(row.id),
      };
    });
  }
  if (input.checkpoint !== undefined) {
    const row = object(input.checkpoint);
    if (row.coverage !== "complete" && row.coverage !== "partial") invalid();
    result.checkpoint = {
      id: localString(row.id),
      recipe: localInteger(row.recipe),
      cursor: localValue(row.cursor),
      coverage: row.coverage as "complete" | "partial",
      snapshot: row.snapshot === null ? null : localString(row.snapshot),
      synchronizedAt: localInteger(row.synchronizedAt),
    };
  }
  if (input.ifCheckpoint !== undefined) {
    const fences = Array.isArray(input.ifCheckpoint)
      ? input.ifCheckpoint
      : [input.ifCheckpoint];
    if (!fences.length || fences.length > 8) invalid();
    result.ifCheckpoint = fences.map((value) => {
      const row = object(value);
      return {
        id: localString(row.id),
        snapshot: row.snapshot === null ? null : localString(row.snapshot),
      };
    });
  }
  if (input.ifRecord !== undefined) {
    const row = object(input.ifRecord);
    result.ifRecord = {
      collection: localCollection(row.collection),
      id: localString(row.id),
      revision: row.revision === null ? null : localString(row.revision),
    };
  }
  if (input.operation !== undefined) {
    if (result.origin !== "local") invalid();
    const row = object(input.operation);
    result.operation = {
      id: localString(row.id, LOCAL_DATA_LIMITS.operationId),
      command: localString(row.command, 128),
      collection: localCollection(row.collection),
      entityId: localString(row.entityId),
      payload: localValue(row.payload),
      basis: row.basis === null ? null : localString(row.basis),
    };
  }
  if (input.receipt !== undefined) {
    const row = object(input.receipt);
    result.receipt = {
      id: localString(row.id, LOCAL_DATA_LIMITS.operationId),
      sequence: localInteger(row.sequence),
    };
  }
  if (utf8ByteLength(JSON.stringify(result)) > LOCAL_DATA_LIMITS.batchBytes)
    invalid();
  return result;
}
