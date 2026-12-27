import { contentProgressApi, runWithRequestDeadline } from "@noquitlingo/api";
import { CacheReadError, cacheReadErrorForStatus } from "../clientCache/errors";
import {
  assertReadingProgressPlanCurrent,
  planReadingProgressReplay,
  replayReadingProgressGroup,
  type ReadingProgressReplayGroup,
  type ReadingProgressReplayPlan,
} from "./readingProgressGroups";
import { parseReadingProgressReplayBasis } from "./readingProgressOutbox";
import { keepRemoteReadingProgress } from "./readingProgressConfirmation";
import type { ReadingProgressReplayOptions } from "./readingProgressReplay";

export type ReadingProgressSource = {
  source_type: "epub" | "plain_text";
  source_id: string;
};
/** A separate network preparation phase, never the bounded local pending read. */
export type PrepareReadingProgress = (
  source: ReadingProgressSource,
  signal: AbortSignal,
) => Promise<boolean>;
type Options = Pick<
  ReadingProgressReplayOptions,
  "storage" | "binding" | "resolve" | "send"
>;

const transport: Pick<Options, "resolve" | "send"> = {
  resolve: (request, signal) =>
    contentProgressApi.resolveReadingProgress(request, { signal }),
  send: (request, signal) =>
    contentProgressApi.replayReadingProgress(request, { signal }),
};
const failure = (error: unknown) => {
  if (error instanceof CacheReadError) return error;
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number"
    ? cacheReadErrorForStatus(status)
    : new CacheReadError("unavailable");
};

/** Unknown legacy ordering belongs to the server. Revalidate even frozen alias
 * mappings before recording durable retirement; never refresh their write basis
 * and force a stale intent over a newer server position. */
async function acceptRemoteGroup(
  options: Options,
  plan: ReadingProgressReplayPlan,
  group: ReadingProgressReplayGroup,
  signal: AbortSignal,
) {
  await assertReadingProgressPlanCurrent(
    options.storage,
    options.binding,
    plan.observed,
    plan.invalidKeys,
    signal,
  );
  for (const { receipt } of group.members) {
    const resolution = await runWithRequestDeadline(
      (activeSignal) =>
        options.resolve(
          {
            source_type: group.sourceType,
            source_id: receipt.request.source_id,
            anchor: receipt.request.anchor,
          },
          activeSignal,
        ),
      15_000,
      signal,
    );
    if (signal.aborted || !options.binding.isCurrent())
      throw new CacheReadError("obsolete");
    if (
      !parseReadingProgressReplayBasis(resolution) ||
      resolution.source_type !== group.sourceType ||
      resolution.requested_source_id !== receipt.request.source_id ||
      resolution.source_id !== group.sourceId ||
      resolution.progress?.source_type !== group.sourceType ||
      resolution.progress.source_id !== group.sourceId ||
      (resolution.progress.anchor !== null &&
        (!resolution.progress.anchor ||
          resolution.progress.anchor.kind !== "sentence" ||
          !Number.isSafeInteger(resolution.progress.anchor.index) ||
          resolution.progress.anchor.index < 0))
    )
      throw new CacheReadError("invalid-response");
  }
  await assertReadingProgressPlanCurrent(
    options.storage,
    options.binding,
    plan.observed,
    plan.invalidKeys,
    signal,
  );
  await keepRemoteReadingProgress({
    ...options,
    sourceType: group.sourceType,
    sourceId: group.sourceId,
    members: group.members.map(({ receipt }) => receipt),
    signal,
  });
}

export function createReadingProgressPreparer(
  options: Pick<Options, "storage" | "binding"> &
    Partial<Pick<Options, "resolve" | "send">>,
): PrepareReadingProgress {
  const owner: Options = { ...transport, ...options };
  return (source, signal) =>
    runWithRequestDeadline(
      async (activeSignal) => {
        try {
          let reconciled = false;
          // Re-enumerate after retirement/ACK so concurrent new aliases cannot
          // enable a reader using the preceding live-state snapshot.
          for (let attempt = 0; attempt < 3; attempt++) {
            const plan = await planReadingProgressReplay({
              ...owner,
              sourceType: source.source_type,
              signal: activeSignal,
            });
            if (activeSignal.aborted || !owner.binding.isCurrent())
              throw new CacheReadError("obsolete");
            if (plan.invalidKeys.length)
              throw new CacheReadError("invalid-response");
            const group = plan.groups.find(
              (value) => value.sourceId === source.source_id,
            );
            if (!group) return reconciled;
            if (group.conflict) {
              await acceptRemoteGroup(owner, plan, group, activeSignal);
            } else {
              try {
                if (
                  !(await replayReadingProgressGroup({
                    ...owner,
                    plan,
                    group,
                    signal: activeSignal,
                  }))
                )
                  throw new CacheReadError("unavailable");
              } catch (error) {
                if ((error as { status?: unknown } | null)?.status !== 409)
                  throw error;
                // The replay owner persists rejection. Next pass retires that
                // captured intent against the server, without another POST.
              }
            }
            reconciled = true;
          }
          throw new CacheReadError("unavailable");
        } catch (error) {
          if (activeSignal.aborted || !owner.binding.isCurrent())
            throw new CacheReadError("obsolete");
          throw failure(error);
        }
      },
      85_000,
      signal,
    );
}
