import { CacheReadError } from "../clientCache/errors";
import { LocalDataError, type LocalReadContext } from "./contracts";
import { localInputDigest, newLocalEvidenceId } from "./identity";
import type { LocalDataRuntime } from "./runtime";

export const BACKGROUND_PREPARATION_REFRESH_MS = 30 * 60_000;
const refreshId = (feature: string, target?: string) =>
  `preparation:refresh:${feature}${target ? `:${localInputDigest(target)}` : ""}`;

export async function preparationRevision(
  context: LocalReadContext,
  feature: string,
  input: string,
  target?: string,
): Promise<string> {
  const revision = [
    input,
    (await context.checkpoint(refreshId(feature)))?.snapshot ?? null,
  ];
  const targeted = target
    ? (await context.checkpoint(refreshId(feature, target)))?.snapshot
    : null;
  if (targeted) revision.push(targeted);
  return localInputDigest(JSON.stringify(revision));
}

/** Persist relevant accepted changes before waking the background owners. Broad
 * display invalidations such as timing uploads do not invalidate content preparation. */
export async function requestPreparationRefresh(
  runtime: LocalDataRuntime,
  scope: string,
  features: readonly string[],
  target?: string,
  recipes?: readonly string[],
) {
  const context = await runtime.context();
  if (context.scope !== scope) return;
  for (const feature of new Set(features))
    await context.commit({
      origin: "remote",
      checkpoint: {
        id: refreshId(feature, target),
        recipe: 1,
        cursor: null,
        snapshot: newLocalEvidenceId(),
        coverage: "complete",
        synchronizedAt: Date.now(),
      },
    });
  if (recipes) recipes.forEach((id) => runtime.requestRecipeRefresh(id));
  else runtime.requestRefresh(features);
}

/** A scan cursor owns fairness; this checkpoint owns one resource's retry state.
 * Keep failures across restarts without treating a failed acquisition as ready.
 * A changed revision or a foreground acquisition can recover immediately.
 */
export async function prepareResource(
  context: LocalReadContext,
  id: string,
  revision: string,
  acquire: () => Promise<boolean>,
  freshForMs = 0,
): Promise<{ attempted: boolean; complete: boolean }> {
  const checkpoint = await context.checkpoint(id);
  const previous =
    checkpoint?.snapshot === revision
      ? (checkpoint.cursor as { failures: number; retryAt: number } | null)
      : null;
  if (!context.refreshRequested && previous) {
    const age = Date.now() - (checkpoint?.synchronizedAt ?? 0);
    if (
      previous.retryAt > Date.now() ||
      (checkpoint?.coverage === "complete" && age >= 0 && age < freshForMs)
    )
      return {
        attempted: false,
        complete: checkpoint?.coverage === "complete",
      };
  }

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
