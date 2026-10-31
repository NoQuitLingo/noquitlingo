import { CacheReadError } from "../clientCache/errors";
import { LocalDataError, type LocalReadContext } from "./contracts";

/** A scan cursor owns fairness; this checkpoint owns one resource's retry state.
 * Keep failures across restarts without treating a failed acquisition as ready.
 * A changed revision or a foreground acquisition can recover immediately.
 */
export async function prepareResource(
  context: LocalReadContext,
  id: string,
  revision: string,
  acquire: () => Promise<boolean>,
): Promise<{ attempted: boolean; complete: boolean }> {
  const checkpoint = await context.checkpoint(id);
  const previous =
    checkpoint?.snapshot === revision
      ? (checkpoint.cursor as { failures: number; retryAt: number } | null)
      : null;
  if (!context.refreshRequested && (previous?.retryAt ?? 0) > Date.now())
    return { attempted: false, complete: checkpoint?.coverage === "complete" };

  let failures = 0;
  let complete = false;
  let retryAt = 0;
  try {
    complete = await acquire();
  } catch (error) {
    if (
      context.signal.aborted ||
      (error instanceof LocalDataError && error.code === "retired") ||
      (error instanceof CacheReadError &&
        ["obsolete", "unauthorized"].includes(error.code))
    )
      throw error;
    failures = Math.min(8, (previous?.failures ?? 0) + 1);
    // Some indexed directories return 404 while publication is pending. Give
    // denials a bounded quiet period rather than permanently blocking recovery.
    const denied =
      error instanceof CacheReadError &&
      [
        "not-found",
        "forbidden",
        "revision-changed",
        "delivery-terminal",
      ].includes(error.code);
    retryAt =
      Date.now() +
      (denied ? 30 * 60_000 : Math.min(300_000, 2000 * 2 ** failures));
  }
  await context.commit({
    origin: "remote",
    checkpoint: {
      id,
      recipe: 1,
      snapshot: revision,
      cursor: { failures, retryAt },
      coverage: complete ? "complete" : "partial",
      synchronizedAt: Date.now(),
    },
  });
  return { attempted: true, complete };
}
