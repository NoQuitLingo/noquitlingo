import type {
  LocalBatch,
  LocalChange,
  LocalCheckpoint,
  LocalResource,
} from "./contracts";

export const ACTIVITY_REVISION_CHECKPOINT = "activity:revision";

/** Both storage adapters advance this in the event's own transaction. Upload
 * acknowledgments do not change the immutable set of local timing facts. */
export function localActivityRevision(
  batch: LocalBatch,
  sequence: number,
): LocalCheckpoint | undefined {
  if (
    batch.origin !== "local" ||
    !batch.upserts?.some((row) => row.collection === "activity-events")
  )
    return undefined;
  return {
    id: ACTIVITY_REVISION_CHECKPOINT,
    recipe: 1,
    cursor: null,
    coverage: "complete",
    snapshot: String(sequence),
    synchronizedAt: Date.now(),
  };
}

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
    ...((batch.checkpoint || localActivityRevision(batch, 0)) && {
      checkpoints: [
        ...(batch.checkpoint ? [batch.checkpoint.id] : []),
        ...(localActivityRevision(batch, 0)
          ? [ACTIVITY_REVISION_CHECKPOINT]
          : []),
      ],
    }),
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
