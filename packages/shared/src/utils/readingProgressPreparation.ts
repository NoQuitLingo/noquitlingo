import {
  contentProgressApi,
  runWithRequestDeadline,
  type ReadingProgressResolution,
} from "@lumoralingo/api";
import { CacheReadError, cacheReadErrorForStatus } from "../clientCache/errors";
import {
  assertReadingProgressPlanCurrent,
  planReadingProgressReplay,
  replayReadingProgressGroup,
  type ReadingProgressReplayGroup,
  type ReadingProgressReplayPlan,
} from "./readingProgressGroups";
import {
  chooseLocalReadingProgress,
  parseReadingProgressReplayBasis,
} from "./readingProgressOutbox";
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

export interface ReadingProgressDecisionHandle {
  readonly scope: string;
  readonly candidates: ReadonlyArray<{ index: number; savedAt: string | null }>;
  readonly remoteIndex: number | null;
  isCurrent(): boolean;
  choose(choice: "remote" | number, signal: AbortSignal): Promise<void>;
}

/** View-owned decision handle. A retry does not resolve a conflict, and no raw
 * key, source ID, backend error or token needs to be rendered as product copy. */
export class ReadingProgressConflict extends CacheReadError {
  private deciding = false;
  readonly candidates;
  readonly remoteIndex: number | null;
  get scope() {
    return this.options.binding.scope;
  }
  isCurrent() {
    return this.options.binding.isCurrent();
  }
  constructor(
    private readonly options: Options,
    private readonly plan: ReadingProgressReplayPlan,
    private readonly group: ReadingProgressReplayGroup,
    readonly reason:
      NonNullable<ReadingProgressReplayGroup["conflict"]> | "server-changed",
  ) {
    super("unavailable");
    this.name = "ReadingProgressConflict";
    this.candidates = group.members.map(({ receipt, resolution }) => ({
      index:
        (resolution ?? receipt.replayBasis)?.anchor.index ??
        receipt.request.anchor.index,
      savedAt: receipt.savedAt,
    }));
    this.remoteIndex = group.winner.resolution?.progress.anchor?.index ?? null;
  }

  /** Returns after an explicit durable decision; the page must prepare/read
   * again, not activate a writer using the old live-state Query snapshot. */
  async choose(choice: "remote" | number, signal: AbortSignal): Promise<void> {
    if (
      this.deciding ||
      (choice !== "remote" &&
        (!Number.isSafeInteger(choice) ||
          choice < 0 ||
          choice >= this.group.members.length))
    )
      throw new CacheReadError("unavailable");
    this.deciding = true;
    try {
      await runWithRequestDeadline(
        async (activeSignal) => {
          const { options, plan, group } = this;
          const check = () => {
            if (activeSignal.aborted || !options.binding.isCurrent())
              throw new CacheReadError("obsolete");
          };
          check();
          await assertReadingProgressPlanCurrent(
            options.storage,
            options.binding,
            plan.observed,
            plan.invalidKeys,
            activeSignal,
          );
          // Frozen members can have unknown outcomes. A user decision is allowed
          // a fresh comparison, but verify all captured aliases still belong to
          // this target before discarding any of them. At most two reads at once.
          const resolutions: ReadingProgressResolution[] = new Array(
            group.members.length,
          );
          const controller = new AbortController();
          const cancel = () => controller.abort();
          activeSignal.addEventListener("abort", cancel, { once: true });
          let next = 0;
          const worker = async () => {
            while (next < group.members.length) {
              const index = next++,
                member = group.members[index];
              check();
              if (controller.signal.aborted)
                throw new CacheReadError("obsolete");
              const resolution = await runWithRequestDeadline(
                (requestSignal) =>
                  options.resolve(
                    {
                      source_type: group.sourceType,
                      source_id: member.receipt.request.source_id,
                      anchor: member.receipt.request.anchor,
                    },
                    requestSignal,
                  ),
                15_000,
                controller.signal,
              );
              check();
              if (
                !parseReadingProgressReplayBasis(resolution) ||
                resolution.source_type !== group.sourceType ||
                resolution.requested_source_id !==
                  member.receipt.request.source_id ||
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
              resolutions[index] = resolution;
            }
          };
          try {
            await Promise.all([worker(), worker()]);
          } finally {
            cancel();
            activeSignal.removeEventListener("abort", cancel);
          }
          check();
          await assertReadingProgressPlanCurrent(
            options.storage,
            options.binding,
            plan.observed,
            plan.invalidKeys,
            activeSignal,
          );
          if (choice === "remote") {
            await keepRemoteReadingProgress({
              ...options,
              sourceType: group.sourceType,
              sourceId: group.sourceId,
              members: group.members.map(({ receipt }) => receipt),
              signal: activeSignal,
            });
            return;
          }
          const selected = group.members[choice];
          const receipt = await chooseLocalReadingProgress(
            options.storage,
            options.binding,
            selected.receipt,
            resolutions[choice],
            activeSignal,
          );
          check();
          const winner = { receipt, resolution: resolutions[choice] };
          const chosenGroup: ReadingProgressReplayGroup = {
            ...group,
            conflict: null,
            winner,
            members: group.members.map((member) =>
              member === selected ? winner : member,
            ),
          };
          const chosenPlan: ReadingProgressReplayPlan = {
            ...plan,
            groups: plan.groups.map((value) =>
              value === group ? chosenGroup : value,
            ),
            observed: plan.observed.map((value) =>
              value.key === receipt.key ? receipt : value,
            ),
          };
          if (
            !(await replayReadingProgressGroup({
              ...options,
              group: chosenGroup,
              plan: chosenPlan,
              signal: activeSignal,
            }))
          )
            throw new CacheReadError("unavailable");
          check();
        },
        85_000,
        signal,
      );
    } catch (error) {
      throw failure(error);
    } finally {
      this.deciding = false;
    }
  }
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
          let replayed = false;
          // Re-enumerate after ACK: a concurrent new alias must not be hidden by
          // cleanup of the captured group. Bounded contention needs an explicit retry.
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
            if (!group) return replayed;
            if (group.conflict)
              throw new ReadingProgressConflict(
                owner,
                plan,
                group,
                group.conflict,
              );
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
              // Capture the now-frozen receipt, but never replace its compare basis
              // or resubmit automatically after a server-side conflict.
              const current = await planReadingProgressReplay({
                ...owner,
                sourceType: source.source_type,
                signal: activeSignal,
              });
              const conflicted = current.groups.find(
                (value) => value.sourceId === source.source_id,
              );
              if (!conflicted || current.invalidKeys.length)
                throw new CacheReadError("unavailable");
              throw new ReadingProgressConflict(
                owner,
                current,
                conflicted,
                "server-changed",
              );
            }
            replayed = true;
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
