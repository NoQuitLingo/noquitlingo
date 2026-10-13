import type { LocalBatch, LocalChange, LocalResource } from "./contracts";

/** Bounded identities, never record payloads. Journal changes can affect pending
 * state outside the supplied upserts, so leave their record identities unknown. */
export function localBatchChanges(
  batch: LocalBatch,
): Pick<LocalChange, "records" | "checkpoints"> {
  return {
    ...(!batch.operation && !batch.receipt
      ? {
          records: [...(batch.upserts ?? []), ...(batch.removals ?? [])].map(
            ({ collection, id }) => ({ collection, id }),
          ),
        }
      : {}),
    ...(batch.checkpoint ? { checkpoints: [batch.checkpoint.id] } : {}),
  };
}

/** Unknown/legacy notifications remain conservative. Checkpoints are a separate
 * dependency: publication can accompany rows outside a reader's collections. */
export function localChangeAffectsResource(
  resource: LocalResource<unknown>,
  change: LocalChange,
): boolean {
  if (change.checkpoints?.some((id) => resource.checkpoints?.includes(id)))
    return true;
  if (change.collections.length === 0)
    return change.records === undefined || resource.checkpoints === undefined;
  return change.collections.some((collection) => {
    if (!resource.collections.includes(collection)) return false;
    const ids = resource.recordIds?.[collection];
    return (
      ids === undefined ||
      change.records === undefined ||
      change.records.some(
        (record) => record.collection === collection && ids.includes(record.id),
      )
    );
  });
}
