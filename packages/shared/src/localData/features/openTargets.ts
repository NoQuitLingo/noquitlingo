import type { SourceOpenResponse, SourceShelfItem } from "@noquitlingo/api";
import { projectSourceOpenTarget } from "../../utils/sourceOpenTarget";
import { LocalDataError } from "../contracts";
import { projectedRecord, readRecord } from "../records";
import { getLocalDataRuntime } from "../runtime";
import { readingBookIdentityRecords } from "./readingBook";

/** Library, Continue/history and chapter navigation share the same trusted
 * canonical target. A URL is never synthesized from a title or local filename. */
export async function resolveLocalSourceOpenTarget(
  itemDbId: number,
  mode: string,
  resolveOnline: () => Promise<SourceOpenResponse>,
): Promise<SourceOpenResponse> {
  const runtime = getLocalDataRuntime();
  const context = runtime ? await runtime.context() : undefined;
  const item = context
    ? ((await readRecord(context, "library-items", String(itemDbId)))
        ?.value as unknown as SourceShelfItem | undefined)
    : undefined;
  const removed = context
    ? await readRecord(context, "library-memberships", `removed:${itemDbId}`)
    : undefined;
  const retainBookIdentity = async (target: SourceOpenResponse) => {
    const upserts = readingBookIdentityRecords(itemDbId, target);
    if (context && upserts.length)
      await context.commit({ origin: "remote", upserts });
    return target;
  };
  const embedded = removed
    ? undefined
    : projectSourceOpenTarget(item?.open_targets?.[mode], mode);
  if (
    embedded?.document_revision &&
    embedded.document_revision === item?.content_revision
  )
    return retainBookIdentity(embedded);
  const saved = context
    ? await readRecord(context, "open-targets", `${itemDbId}:${mode}`)
    : undefined;
  const target = projectSourceOpenTarget(saved?.value, mode);
  if (
    !removed &&
    target?.document_revision &&
    (!item ||
      (target.document_revision === item.content_revision &&
        target.canonical_source_id === item.item_id &&
        item.open_targets === undefined &&
        ["native", "derivable"].includes(item.mode_capabilities[mode]) &&
        !["discovered", "queued", "indexing", "failed"].includes(
          item.index_status ?? "",
        )))
  )
    return retainBookIdentity(target);
  const response = await resolveOnline();
  if (context?.signal.aborted) throw new LocalDataError("retired");
  const verified = projectSourceOpenTarget(response, mode);
  if (!verified) throw new LocalDataError("invalid-data");
  if (context && verified.document_revision && verified.canonical_source_id)
    await context.commit({
      origin: "remote",
      upserts: [
        projectedRecord("open-targets", `${itemDbId}:${mode}`, verified, {
          parent: String(itemDbId),
          revision: verified.document_revision,
        }),
        ...readingBookIdentityRecords(itemDbId, verified),
      ],
    });
  return verified;
}
