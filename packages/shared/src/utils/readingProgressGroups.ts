import {
  runWithRequestDeadline,
  type ReadingProgressResolution,
} from "@lumoralingo/api";
import type { ReadingProgressBinding } from "./readingProgressBinding";
import {
  listReadingProgressOutbox,
  parseReadingProgressReplayBasis,
  withReadingProgressStore,
  type ReadingProgressSnapshot,
  type ReadingProgressStorage,
} from "./readingProgressOutbox";
import {
  replayReadingProgressReceipt,
  type ReadingProgressReplayOptions,
} from "./readingProgressReplay";
import {
  confirmReadingProgressGroup,
  recoverReadingProgressConfirmations,
} from "./readingProgressConfirmation";

type SourceType = "epub" | "plain_text";
type ResolvedReceipt = {
  receipt: ReadingProgressSnapshot;
  resolution: ReadingProgressResolution | null;
};
export type ReadingProgressGroupConflict =
  "ambiguous-order" | "prepared-order" | "remote-progress" | "server-changed";
export interface ReadingProgressReplayGroup {
  sourceType: SourceType;
  sourceId: string;
  members: ResolvedReceipt[];
  winner: ResolvedReceipt;
  conflict: ReadingProgressGroupConflict | null;
}
export interface ReadingProgressReplayPlan {
  groups: ReadingProgressReplayGroup[];
  invalidKeys: string[];
  /** Full observed scope, not just the requested/canonical pair. Used to fence
   * a new alias arriving during resolution, before the first network mutation. */
  observed: ReadingProgressSnapshot[];
}

const countedWrite = (receipt: ReadingProgressSnapshot) => {
  const id = receipt.writeId ?? "",
    split = id.lastIndexOf(":"),
    sequence = Number(id.slice(split + 1));
  return split > 0 && Number.isSafeInteger(sequence) && sequence > 0
    ? { runtime: id.slice(0, split), sequence }
    : null;
};

function selectWinner(members: ResolvedReceipt[]): {
  winner: ResolvedReceipt;
  ambiguous: boolean;
} {
  // Same runtime's counter wins even if its wall clock went backwards. Do not
  // use a non-transitive mix of counter/time in an Array.sort comparator.
  const heads = new Map<string, ResolvedReceipt>();
  let duplicateCounter = false;
  for (const member of members) {
    const counted = countedWrite(member.receipt);
    const key = counted
      ? `runtime:${counted.runtime}`
      : `key:${member.receipt.key}`;
    const previous = heads.get(key);
    if (
      previous &&
      counted &&
      counted.sequence === countedWrite(previous.receipt)?.sequence
    )
      duplicateCounter = true;
    if (
      !previous ||
      (counted && counted.sequence > countedWrite(previous.receipt)!.sequence)
    )
      heads.set(key, member);
  }
  const candidates = [...heads.values()];
  if (candidates.length === 1)
    return { winner: candidates[0], ambiguous: duplicateCounter };
  if (candidates.some(({ receipt }) => !receipt.savedAt))
    return { winner: candidates[0], ambiguous: true };
  candidates.sort(
    (a, b) => Date.parse(b.receipt.savedAt!) - Date.parse(a.receipt.savedAt!),
  );
  return {
    winner: candidates[0],
    ambiguous:
      duplicateCounter ||
      Date.parse(candidates[0].receipt.savedAt!) ===
        Date.parse(candidates[1].receipt.savedAt!),
  };
}

function makeGroup(
  sourceType: SourceType,
  sourceId: string,
  members: ResolvedReceipt[],
): ReadingProgressReplayGroup {
  const { winner, ambiguous } = selectWinner(members);
  // A previously sent older intent can have an unknown remote outcome. Never
  // replace its frozen basis with a newer GET, nor silently merge it away.
  const preparedLoser = members.some(
    (member) => member !== winner && member.receipt.replayBasis,
  );
  const remote = winner.resolution?.progress;
  const mapped = winner.resolution?.anchor;
  const differentRemote =
    remote?.anchor &&
    (remote.anchor.kind !== mapped?.kind ||
      remote.anchor.index !== mapped.index);
  return {
    sourceType,
    sourceId,
    members,
    winner,
    conflict: members.some(({ receipt }) => receipt.replayRejected)
      ? "server-changed"
      : ambiguous
        ? "ambiguous-order"
        : preparedLoser
          ? "prepared-order"
          : differentRemote
            ? "remote-progress"
            : null,
  };
}

/** Resolve each original anchor through the backend domain owner. There is no
 * client source-ID parsing/renaming, whole-library download, or HTTP in the
 * two-second local pending callback. Failures retain every business receipt. */
export function planReadingProgressReplay({
  storage,
  binding,
  sourceType,
  signal,
  resolve,
}: Pick<
  ReadingProgressReplayOptions,
  "storage" | "binding" | "signal" | "resolve"
> & {
  sourceType: SourceType;
}): Promise<ReadingProgressReplayPlan> {
  return runWithRequestDeadline(
    async (activeSignal) => {
      const check = () => {
        if (activeSignal.aborted || !binding.isCurrent())
          throw new Error("Reading progress replay retired");
      };
      check();
      if (!storage.readReadingProgressKeys)
        throw new Error("Reading progress enumeration unavailable");
      await recoverReadingProgressConfirmations(storage, binding, activeSignal);
      check();
      const observed: ReadingProgressSnapshot[] = [],
        invalidKeys: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await listReadingProgressOutbox(storage, binding, {
          readKeys: () => storage.readReadingProgressKeys!(),
          signal: activeSignal,
          cursor,
        });
        observed.push(...page.receipts);
        invalidKeys.push(...page.invalidKeys);
        cursor = page.nextCursor;
      } while (cursor !== null);
      const candidates = observed.filter(
        (receipt) =>
          receipt.request.source_type === sourceType &&
          !receipt.localCoreRevision &&
          receipt.request.anchor.kind === "sentence",
      );
      if (candidates.length && storage.canCompareReadingProgress?.() === false)
        throw new Error("Atomic reading progress storage unavailable");
      const resolved: ResolvedReceipt[] = new Array(candidates.length);
      const resolutionController = new AbortController();
      const abortResolution = () => resolutionController.abort();
      activeSignal.addEventListener("abort", abortResolution, { once: true });
      let next = 0;
      const worker = async () => {
        while (next < candidates.length) {
          const index = next++,
            receipt = candidates[index];
          check();
          if (resolutionController.signal.aborted)
            throw new Error("Reading progress replay retired");
          if (receipt.replayBasis) {
            resolved[index] = { receipt, resolution: null };
            continue;
          }
          const resolution = await runWithRequestDeadline(
            (requestSignal) =>
              resolve(
                {
                  source_type: sourceType,
                  source_id: receipt.request.source_id,
                  anchor: { ...receipt.request.anchor },
                },
                requestSignal,
              ),
            15_000,
            resolutionController.signal,
          );
          check();
          if (
            !parseReadingProgressReplayBasis(resolution) ||
            resolution.source_type !== sourceType ||
            resolution.requested_source_id !== receipt.request.source_id ||
            resolution.progress?.source_type !== sourceType ||
            resolution.progress.source_id !== resolution.source_id ||
            (resolution.progress.anchor !== null &&
              (!resolution.progress.anchor ||
                resolution.progress.anchor.kind !== "sentence" ||
                !Number.isSafeInteger(resolution.progress.anchor.index) ||
                resolution.progress.anchor.index < 0))
          )
            throw new Error("Invalid reading replay resolution");
          resolved[index] = { receipt, resolution };
        }
      };
      try {
        await Promise.all([worker(), worker()]);
      } finally {
        // Promise.all rejects on the first failure. Abort its peer before this
        // owner returns, so it cannot keep resolving the rest of the outbox.
        abortResolution();
        activeSignal.removeEventListener("abort", abortResolution);
      }
      check();
      if (storage.canCompareReadingProgress?.() !== false)
        await assertReadingProgressPlanCurrent(
          storage,
          binding,
          observed,
          invalidKeys,
          activeSignal,
        );
      const grouped = new Map<string, ResolvedReceipt[]>();
      for (const member of resolved) {
        const target = (member.receipt.replayBasis ?? member.resolution!)
          .source_id;
        const members = grouped.get(target) ?? [];
        members.push(member);
        grouped.set(target, members);
      }
      return {
        groups: [...grouped].map(([target, members]) =>
          makeGroup(sourceType, target, members),
        ),
        observed,
        invalidKeys,
      };
    },
    45_000,
    signal,
  );
}

export async function assertReadingProgressPlanCurrent(
  storage: ReadingProgressStorage,
  binding: ReadingProgressBinding,
  observed: ReadingProgressSnapshot[],
  invalidKeys: string[],
  signal: AbortSignal,
) {
  await withReadingProgressStore(storage, binding, signal, async (check) => {
    if (!storage.readReadingProgressKeys)
      throw new Error("Reading progress enumeration unavailable");
    const keys = [...new Set(await storage.readReadingProgressKeys())]
      .filter((key) => key.startsWith(binding.pendingPrefix))
      .sort();
    check();
    const expected = [...observed.map(({ key }) => key), ...invalidKeys].sort();
    if (JSON.stringify(keys) !== JSON.stringify(expected))
      throw new Error("Reading progress replay plan superseded");
    for (const receipt of observed) {
      const current = await storage.getItem(receipt.key);
      check();
      if (current !== receipt.raw)
        throw new Error("Reading progress replay plan superseded");
    }
  });
}

/** Replay only a chosen canonical group. Opening another explicit canonical
 * unit must not redirect to an unrelated old alias. Conflicts are returned by
 * planning for a product decision, never retried here with a fresh compare basis. */
export function replayReadingProgressGroup({
  storage,
  binding,
  signal,
  send,
  plan,
  group,
}: Pick<
  ReadingProgressReplayOptions,
  "storage" | "binding" | "signal" | "send"
> & {
  plan: ReadingProgressReplayPlan;
  group: ReadingProgressReplayGroup;
}) {
  if (!plan.groups.includes(group) || group.conflict || plan.invalidKeys.length)
    return Promise.reject(
      new Error("Reading progress replay needs resolution"),
    );
  return replayReadingProgressReceipt({
    storage,
    binding,
    signal,
    send,
    receipt: group.winner.receipt,
    resolve: async () => {
      if (!group.winner.resolution)
        throw new Error("Reading progress replay basis unavailable");
      return group.winner.resolution;
    },
    beforeSend: (prepared, activeSignal) =>
      assertReadingProgressPlanCurrent(
        storage,
        binding,
        plan.observed.map((receipt) =>
          receipt.key === prepared.key ? prepared : receipt,
        ),
        plan.invalidKeys,
        activeSignal,
      ),
    acknowledge: (prepared, response, activeSignal) =>
      confirmReadingProgressGroup({
        storage,
        binding,
        signal: activeSignal,
        winner: prepared,
        response,
        members: group.members.map(({ receipt }) =>
          receipt.key === prepared.key ? prepared : receipt,
        ),
      }),
  });
}
