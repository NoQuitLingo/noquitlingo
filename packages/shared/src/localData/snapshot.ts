import { createCacheKey } from "../clientCache/identity";
import { CacheReadError } from "../clientCache/errors";
import { CacheStorageNotStartedError } from "../clientCache/storageDeadline";
import type { CacheResource } from "../clientCache/types";
import {
  LocalDataError,
  type LocalCollection,
  type LocalReadContext,
  type LocalRecord,
  type LocalResource,
} from "./contracts";
import { projectedRecord, readRecord } from "./records";

async function retryStorageAdmission<T>(
  signal: AbortSignal,
  work: () => Promise<T>,
): Promise<T> {
  // Retry only operations that expired before starting on the native queue.
  // Keep the same admission and the same HTTP acquisition throughout.
  for (let attempt = 0; ; attempt++) {
    if (signal.aborted) throw new LocalDataError("retired");
    try {
      return await work();
    } catch (error) {
      if (attempt >= 2 || !(error instanceof CacheStorageNotStartedError))
        throw error;
    }
    await new Promise<void>((resolve) =>
      setTimeout(resolve, 250 * (attempt + 1)),
    );
  }
}

/** Complete snapshots and exact write receipts share the same monotonic floor.
 * A receipt fences a stale list without giving that list a new validation time. */
export async function snapshotRevisionFence(
  context: LocalReadContext,
  id: string,
  revision: number | undefined,
) {
  const previous = await retryStorageAdmission(context.signal, () =>
    context.checkpoint(id),
  );
  const prior = (previous?.cursor as { revision?: number } | null)?.revision;
  if (prior !== undefined && (revision === undefined || revision < prior))
    return;
  return {
    ifCheckpoint: { id, snapshot: previous?.snapshot ?? null },
    checkpoint: {
      id,
      recipe: 1,
      cursor: revision === undefined ? null : { revision },
      snapshot: revision === undefined ? null : String(revision),
      coverage: previous?.coverage ?? "partial",
      synchronizedAt: previous?.synchronizedAt ?? 0,
    },
  };
}

/** Small, domain-declared snapshots reuse an existing strict allowlist projection.
 * This helper does not intercept requests or persist arbitrary query results.
 * Catalog pagination, commands and versioned bytes have their own owners. */
export function snapshotLocalResource<T>(
  feature: string,
  resource: CacheResource<T>,
  collection: LocalCollection = "resource-snapshots",
  revisionOf?: (data: T) => number | undefined,
): LocalResource<T> {
  const id = `${feature}:${createCacheKey(resource)}`;
  const admissionId = `${id}:admission`;
  return {
    feature,
    id,
    collections: [collection],
    checkpoints: [],
    recordIds: { [collection]: [id, admissionId] },
    async read(context) {
      let records: LocalRecord[];
      try {
        // Read the payload and its display authority from one storage snapshot,
        // without re-entering the native queue between the two records.
        ({ records } = await context.query({
          collection,
          ids: [id, admissionId],
          limit: 2,
        }));
      } catch (error) {
        // A payload decode failure must not hide an authoritative restriction.
        // If even the marker is unreadable, preserve the original read error.
        const admission = await readRecord(
          context,
          collection,
          admissionId,
        ).catch(() => undefined);
        if (admission) throw new LocalDataError("restricted");
        throw error;
      }
      if (records.some((record) => record.id === admissionId))
        throw new LocalDataError("restricted");
      const row = records.find((record) => record.id === id);
      if (
        !row ||
        !resource.validate(row.value) ||
        (resource.validateStored && !resource.validateStored(row.value))
      )
        return { complete: false };
      return { data: row.value, complete: true };
    },
    async synchronize(context) {
      const commit = (batch: Parameters<typeof context.commit>[0]) =>
        retryStorageAdmission(context.signal, () => context.commit(batch));
      if (
        !context.refreshRequested &&
        (await retryStorageAdmission(context.signal, () =>
          readRecord(context, collection, admissionId),
        ))
      )
        throw new LocalDataError("restricted");
      let response: Awaited<ReturnType<typeof resource.fetch>>;
      try {
        response = await resource.fetch({
          signal: context.signal,
          validators: {},
        });
      } catch (error) {
        // A confirmed resource denial withdraws display authority, not saved
        // history. Credential expiry, transport/5xx and malformed responses do
        // not create this marker. A later valid explicit acquisition clears it.
        if (
          error instanceof CacheReadError &&
          ["forbidden", "not-found"].includes(error.code)
        ) {
          await commit({
            origin: "remote",
            upserts: [
              projectedRecord(
                collection,
                admissionId,
                { restricted: true },
                { parent: `${feature}:admission` },
              ),
            ],
          });
        }
        throw error;
      }
      if (response.status !== "modified" || !resource.validate(response.data))
        throw new LocalDataError("invalid-data");
      if (resource.validateStored && !resource.validateStored(response.data))
        return;
      const fence = revisionOf
        ? await snapshotRevisionFence(context, id, revisionOf(response.data))
        : undefined;
      if (revisionOf && !fence) return;
      await commit({
        origin: "remote",
        ifCheckpoint: fence?.ifCheckpoint,
        upserts: [
          projectedRecord(collection, id, response.data, { parent: feature }),
        ],
        removals: [{ collection, id: admissionId }],
        checkpoint: {
          id,
          recipe: 1,
          cursor: fence?.checkpoint.cursor ?? null,
          coverage: "complete",
          snapshot: fence?.checkpoint.snapshot ?? response.etag ?? null,
          synchronizedAt: Date.now(),
        },
      });
    },
  };
}
