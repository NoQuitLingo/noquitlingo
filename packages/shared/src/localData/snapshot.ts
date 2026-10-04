import { createCacheKey } from "../clientCache/identity";
import type { CacheResource } from "../clientCache/types";
import { LocalDataError, type LocalCollection, type LocalResource } from "./contracts";
import { projectedRecord, readRecord } from "./records";

/** Small, domain-declared snapshots reuse an existing strict allowlist projection.
 * This helper does not intercept requests or persist arbitrary query results.
 * Catalog pagination, commands and versioned bytes have their own owners. */
export function snapshotLocalResource<T>(feature: string, resource: CacheResource<T>, collection: LocalCollection = "resource-snapshots"): LocalResource<T> {
  const id = `${feature}:${createCacheKey(resource)}`;
  return { feature, id, collections: [collection],
    async read(context) {
      const row = await readRecord(context, collection, id);
      if (!row || !resource.validate(row.value) || (resource.validateStored && !resource.validateStored(row.value))) return { complete: false };
      return { data: row.value, complete: true };
    },
    async synchronize(context) {
      const response = await resource.fetch({ signal: context.signal, validators: {} });
      if (response.status !== "modified" || !resource.validate(response.data)) throw new LocalDataError("invalid-data");
      if (resource.validateStored && !resource.validateStored(response.data)) return;
      await context.commit({ origin: "remote", upserts: [projectedRecord(collection, id, response.data, { parent: feature })], checkpoint: {
        id, recipe: 1, cursor: null, coverage: "complete", snapshot: response.etag ?? null, synchronizedAt: Date.now(),
      } });
    },
  };
}
