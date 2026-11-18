import { CacheReadError } from "../clientCache/errors";

/** Resolved read outcomes are not necessarily successful network refreshes.
 * These are the single/infinite client-read Query snapshots and Promise.all
 * groups returned by domain refresh actions, not arbitrary API payloads.
 */
export type ReadRefreshOutcome =
  | void
  | {
      error?: unknown;
      data?: unknown;
    }
  | readonly ReadRefreshOutcome[];

/** Use only at explicit-action boundaries. Background reads retain their data
 * and failure state without generating user notifications or throwing anew.
 */
export function assertReadRefreshSucceeded(outcome: ReadRefreshOutcome): void {
  if (!outcome) return;
  if (Array.isArray(outcome)) {
    outcome.forEach(assertReadRefreshSucceeded);
    return;
  }
  const result = outcome as Exclude<
    ReadRefreshOutcome,
    void | readonly unknown[]
  >;
  const data = result.data as
    | {
        error?: unknown;
        result?: { refreshFailed?: boolean } | null;
        pages?: readonly { result?: { refreshFailed?: boolean } | null }[];
      }
    | undefined;
  const error = result.error ?? data?.error;
  if (error) throw error;
  if (
    data?.result?.refreshFailed ||
    data?.pages?.some((page) => page?.result?.refreshFailed)
  ) {
    throw new CacheReadError("unavailable");
  }
}
