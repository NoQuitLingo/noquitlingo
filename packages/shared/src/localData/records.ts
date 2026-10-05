import { CacheReadError, cacheReadErrorForStatus } from "../clientCache/errors";
import { readBoundedCacheJson } from "../clientCache/boundedJson";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  LOCAL_DATA_LIMITS,
  normalizeLocalSearch,
  type LocalCollection,
  type LocalCursor,
  type LocalReadContext,
  type LocalRecord,
} from "./contracts";
import { localValue } from "./validation";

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
export async function readLocalWindow(
  context: LocalReadContext,
  query: { collection: LocalCollection; parent?: string; search?: string },
  limit: number,
): Promise<{ records: LocalRecord[]; hasMore: boolean }> {
  const rows: LocalRecord[] = [];
  let after: LocalCursor | undefined;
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
    snapshot: response.headers.get("X-Lumora-Collection-Revision"),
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
