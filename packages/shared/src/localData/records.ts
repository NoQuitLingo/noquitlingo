import { CacheReadError, cacheReadErrorForStatus } from "../clientCache/errors";
import { readBoundedCacheJson } from "../clientCache/boundedJson";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  LOCAL_DATA_LIMITS,
  normalizeLocalSearch,
  type LocalBatch,
  type LocalCheckpoint,
  type LocalCollection,
  type LocalCursor,
  type LocalReadContext,
  type LocalRecord,
} from "./contracts";
import { localCheckpointIds, localValue } from "./validation";

/** Call only after a domain allowlist projection. Undefined optional fields are
 * omitted exactly as on the wire; no arbitrary HTTP payload may use this seam. */
export function projectedRecord(
  collection: LocalCollection,
  id: string,
  value: unknown,
  fields: Partial<
    Pick<LocalRecord, "parent" | "order" | "search" | "revision">
  > = {},
): LocalRecord {
  return {
    collection,
    id,
    parent: fields.parent ?? "",
    order: fields.order ?? id,
    search: normalizeLocalSearch(fields.search ?? ""),
    revision: fields.revision ?? null,
    value: localValue(JSON.parse(JSON.stringify(value))),
  };
}
/** Make the last entity page visible with its membership, without requiring a
 * formerly valid near-limit page and checkpoint to fit in one storage batch. */
export async function publishMembershipPage(
  context: LocalReadContext,
  upserts: LocalRecord[],
  checkpoint: LocalCheckpoint,
  ifCheckpoint?: LocalBatch["ifCheckpoint"],
) {
  // UTF-8 uses at most three bytes per UTF-16 code unit. Leave the rest of
  // the budget for the bounded checkpoint, fences and validated row fields.
  if (JSON.stringify(upserts).length > LOCAL_DATA_LIMITS.batchBytes / 4) {
    await context.commit({ origin: "remote", upserts, ifCheckpoint });
    upserts = [];
  }
  return context.commit({
    origin: "remote",
    upserts,
    checkpoint,
    ifCheckpoint,
  });
}
export function recordObject(
  record: LocalRecord | null | undefined,
): Record<string, unknown> | undefined {
  const value = record?.value;
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
export async function readRecord(
  context: LocalReadContext,
  collection: LocalCollection,
  id: string,
) {
  return (await context.query({ collection, ids: [id], limit: 1 })).records[0];
}
export async function readRecords(
  context: LocalReadContext,
  collection: LocalCollection,
  ids: readonly string[],
) {
  const rows: LocalRecord[] = [];
  for (let index = 0; index < ids.length; index += LOCAL_DATA_LIMITS.page) {
    rows.push(
      ...(
        await context.query({
          collection,
          ids: ids.slice(index, index + LOCAL_DATA_LIMITS.page),
          limit: LOCAL_DATA_LIMITS.page,
        })
      ).records,
    );
  }
  return rows;
}
/** Keep the first bounded membership page in one storage snapshot when the
 * adapter supports it. Remainders use that same checkpoint's IDs, not a new one. */
export async function readCheckpointRecords(
  context: LocalReadContext,
  checkpointId: string,
  collection: LocalCollection,
) {
  let checkpoint: LocalCheckpoint | null;
  let records: LocalRecord[] = [];
  let offset = 0;
  if (context.checkpointIdPage) {
    ({ checkpoint, records } = await context.checkpointIdPage({
      checkpointId,
      collection,
      limit: LOCAL_DATA_LIMITS.page,
    }));
    offset = LOCAL_DATA_LIMITS.page;
  } else {
    checkpoint = await context.checkpoint(checkpointId);
  }
  if (!checkpoint) return { checkpoint, records };
  const ids = localCheckpointIds(checkpoint);
  const remaining = await readRecords(context, collection, ids.slice(offset));
  return { checkpoint, records: [...records, ...remaining] };
}
export async function readLocalWindow(
  context: LocalReadContext,
  query: {
    collection: LocalCollection;
    parent?: string;
    search?: string;
    after?: LocalCursor;
  },
  limit: number,
): Promise<{ records: LocalRecord[]; hasMore: boolean }> {
  const rows: LocalRecord[] = [];
  let after = query.after;
  do {
    const page = await context.query({
      ...query,
      after,
      limit: Math.min(LOCAL_DATA_LIMITS.page, limit + 1 - rows.length),
    });
    rows.push(...page.records);
    after = page.next ?? undefined;
  } while (after && rows.length <= limit);
  return {
    records: rows.slice(0, limit),
    hasMore: rows.length > limit || after !== undefined,
  };
}
export async function requestLocalJson(
  context: LocalReadContext,
  request: NavigationRequest,
  path: string,
) {
  if (context.signal.aborted) throw new CacheReadError("obsolete");
  const response = await request(path, { signal: context.signal, headers: {} });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw cacheReadErrorForStatus(response.status);
  }
  const json = await readBoundedCacheJson(
    response,
    context.signal,
    8 * 1024 * 1024,
  );
  if (context.signal.aborted) throw new CacheReadError("obsolete");
  return {
    json,
    snapshot: response.headers.get("X-NoQuitLingo-Collection-Revision"),
  };
}
export function newestFirst(date: string | undefined, id: number): string {
  const instant = Date.parse(date ?? "");
  // Ordering is deterministic even when the publisher omits or corrupts dates.
  const epoch = Number.isFinite(instant)
    ? Math.max(0, Math.min(8_640_000_000_000_000, instant))
    : 0;
  return `${String(8_640_000_000_000_000 - epoch).padStart(16, "0")}:${String(Number.MAX_SAFE_INTEGER - id).padStart(16, "0")}`;
}
